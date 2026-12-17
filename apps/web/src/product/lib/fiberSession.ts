// Browser-side Fiber session shared by the product payment flow.
//
// This reuses the validated JoyID/CCC + hosted-LSP stack from `src/App.tsx`,
// but exposes plain async functions instead of spike UI state. The tenant id is
// stored under the same localStorage key as the spike so an existing tenant and
// channel can be reused. Channel signing keys and state stay in BrowserStorage
// (IndexedDB), encrypted with the user's passphrase.

import { BrowserStorage } from "fiber-lsp-sdk";
import type { ChannelInfo, PaymentInfo, TenantInfo } from "fiber-lsp-sdk";

import { createCkbClient, createJoyIdSigner } from "../../lib/ccc";
import { createChainProvider } from "../../lib/chainProvider";
import { config, FIBT_NETWORK } from "../../lib/config";
import { createFiberLsp } from "../../lib/fiber";
import { createFundingWallet } from "../../lib/fundingWallet";
import { createRegistration } from "../../lib/registration";
import {
  canonicalIntent,
  randomNonce,
  type SignedCheckoutRequest,
} from "./checkoutApi";
import { requestFiberConfirm, requestPassphrase } from "./fiberDialogs";

const SHANNONS = 100_000_000n;
const TENANT_KEY = `reune.tenant.${config.lspNodePublicKey.slice(0, 12)}`;

export interface ConnectedWallet {
  address: string;
  lockHash: string;
}

export interface PreparedFiberSession {
  wallet: ConnectedWallet;
  tenantId: string;
  channelId: string;
}

export interface FiberChannelSummary {
  operationId: string;
  channelId: string | null;
  state: string;
  ready: boolean;
  closed: boolean;
  /** Attendee's spendable channel balance in shannons (decimal string). */
  localBalance: string;
  /** Counterparty (LSP) channel balance in shannons (decimal string). */
  remoteBalance: string;
  fundingOutpoint: string | null;
  shutdownTxHash: string | null;
  failureReason?: string;
}

export interface FiberAccountSummary {
  wallet: ConnectedWallet;
  tenantId: string | null;
  channels: FiberChannelSummary[];
  activeChannel: FiberChannelSummary | null;
}

function serializeChannel(info: ChannelInfo): FiberChannelSummary {
  const raw = info.raw as Record<string, unknown> | undefined;
  const outpoint =
    typeof raw?.channel_outpoint === "string" ? raw.channel_outpoint : null;
  const shutdown =
    typeof raw?.shutdown_transaction_hash === "string" &&
    raw.shutdown_transaction_hash !== "0x0"
      ? raw.shutdown_transaction_hash
      : null;
  return {
    operationId: info.operationId,
    channelId: info.channelId,
    state: info.state,
    ready: info.ready,
    closed: info.closed,
    localBalance: info.localBalance.toString(),
    remoteBalance: info.remoteBalance.toString(),
    fundingOutpoint: outpoint,
    shutdownTxHash: shutdown,
    ...(info.failureReason ? { failureReason: info.failureReason } : {}),
  };
}

let client: ReturnType<typeof createCkbClient> | undefined;
let signer: ReturnType<typeof createJoyIdSigner> | undefined;
let lspManager: ReturnType<typeof createFiberLsp> | undefined;
let activeTenant: TenantInfo | undefined;
let activeChannel: ChannelInfo | undefined;
let connectedWallet: ConnectedWallet | undefined;

function getClient() {
  if (!client) client = createCkbClient();
  return client;
}

function getSigner() {
  if (!signer) signer = createJoyIdSigner(getClient());
  return signer;
}

function getLsp(): ReturnType<typeof createFiberLsp> {
  if (!lspManager) {
    const storage = new BrowserStorage({
      onUnlock: ({ reason }) => requestPassphrase(reason),
    });
    lspManager = createFiberLsp({
      storage,
      chain: createChainProvider(config.ckbRpcUrl),
      onConfirm: async (request) => {
        if (request.kind === "payInvoice") {
          return requestFiberConfirm({
            kind: "pay",
            amount: request.details.amount,
            feeBudget: request.details.feeBudget,
          });
        }
        if (request.kind === "closeChannel") {
          return requestFiberConfirm({
            kind: "close",
            fee: request.details.fee,
            localAmount: request.details.localAmount,
            remoteAmount: request.details.remoteAmount,
          });
        }
        if (request.kind === "openChannel") {
          return requestFiberConfirm({
            kind: "open",
            fundingAmount: request.details.terms.fundingAmount,
            remoteFundingAmount: request.details.terms.remoteFundingAmount,
            maxFundingFee: request.details.terms.maxFundingFee,
          });
        }
        return true;
      },
    });
  }
  return lspManager;
}

function fiberLspConfig() {
  return {
    rpcUrl: config.lspRpcUrl,
    nodePublicKey: config.lspNodePublicKey,
    network: FIBT_NETWORK,
  };
}

/** Connect JoyID and return the address + lock hash used for signed intents. */
export async function connectWallet(): Promise<ConnectedWallet> {
  if (connectedWallet) return connectedWallet;
  const joyId = getSigner();
  await joyId.connect();
  const addressObj = await joyId.getRecommendedAddressObj();
  const lockHash = addressObj.script.hash();
  connectedWallet = {
    address: addressObj.toString(),
    lockHash: lockHash.startsWith("0x") ? lockHash : `0x${lockHash}`,
  };
  return connectedWallet;
}

async function ensureTenant(): Promise<TenantInfo> {
  if (activeTenant) return activeTenant;
  if (!config.lspNodePublicKey) {
    throw new Error(
      "Set VITE_LSP_NODE_PUBKEY in apps/web/.env (LSP public node id, no 0x).",
    );
  }
  const lsp = getLsp();
  const registration = createRegistration(config.registerUrl);
  const fiberLsp = fiberLspConfig();
  const storedTenantId = window.localStorage.getItem(TENANT_KEY);
  let info: TenantInfo | undefined;

  if (storedTenantId) {
    try {
      info = await lsp.setup({
        tenantId: storedTenantId,
        fiberLsp,
        registration,
        refresh: true,
      });
    } catch {
      window.localStorage.removeItem(TENANT_KEY);
    }
  }
  if (!info) {
    info = await lsp.setup({ fiberLsp, registration });
    window.localStorage.setItem(TENANT_KEY, info.tenantId);
  }
  activeTenant = info;
  return info;
}

async function refreshTenant(): Promise<TenantInfo> {
  if (!activeTenant) return ensureTenant();
  const info = await getLsp().setup({
    tenantId: activeTenant.tenantId,
    fiberLsp: fiberLspConfig(),
    registration: createRegistration(config.registerUrl),
    refresh: true,
  });
  activeTenant = info;
  return info;
}

async function waitForReadyChannel(
  tenantId: string,
  channelId?: string,
): Promise<ChannelInfo> {
  const fiberClient = getLsp().createClient(tenantId);
  const deadline = Date.now() + 180_000;
  let last: ChannelInfo | undefined;

  while (Date.now() < deadline) {
    const channels = await fiberClient.listChannels();
    const match =
      (channelId ? channels.find((item) => item.channelId === channelId) : undefined) ??
      channels.find((item) => !item.closed && item.state !== "failed");
    if (match) {
      last = match;
      if (match.ready) {
        activeChannel = match;
        return match;
      }
      if (match.closed || match.state === "failed") {
        throw new Error(
          `Fiber channel ${match.channelId ?? "(pending)"} ${match.state}.`,
        );
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }

  throw new Error(
    last?.channelId
      ? "Fiber channel is still not ready after 3 minutes."
      : "Fiber channel did not appear after 3 minutes.",
  );
}

async function ensureChannel(tenantId: string): Promise<ChannelInfo> {
  if (activeChannel?.ready) return activeChannel;
  const activeTenantInfo = await refreshTenant();
  const fiberClient = getLsp().createClient(activeTenantInfo.tenantId);
  const channels = await fiberClient.listChannels();
  const existing = channels.find((item) => !item.closed && item.state !== "failed");
  if (existing) {
    activeChannel = existing;
    return existing.ready
      ? existing
      : waitForReadyChannel(tenantId, existing.channelId ?? undefined);
  }

  const wallet = createFundingWallet({
    signer: getSigner(),
    client: getClient(),
    config: {
      channelCkb: config.channelCkb,
      remoteFundingCkb: config.remoteFundingCkb,
    },
  });
  const started = await fiberClient.openChannel({ wallet });
  activeChannel = started;
  return waitForReadyChannel(tenantId, started.channelId ?? undefined);
}

/** Connect JoyID, restore/register the hosted tenant and ensure a ready channel. */
export async function prepareWallet(
  onProgress?: (message: string) => void,
): Promise<PreparedFiberSession> {
  onProgress?.("Connecting JoyID…");
  const wallet = await connectWallet();
  onProgress?.("Registering your hosted LSP tenant…");
  const tenant = await ensureTenant();
  onProgress?.("Checking your Fiber channel…");
  const channel = await ensureChannel(tenant.tenantId);
  if (!channel.channelId) {
    throw new Error("Fiber channel has no id yet.");
  }
  onProgress?.("Fiber channel ready.");
  return {
    wallet,
    tenantId: tenant.tenantId,
    channelId: channel.channelId,
  };
}

/** Sign an arbitrary UTF-8 message with the connected JoyID wallet. */
export async function signWalletMessage(message: string): Promise<{
  signature: string;
  identity: string;
  signType: string;
}> {
  await connectWallet();
  const signature = await getSigner().signMessage(message);
  return {
    signature: signature.signature,
    identity: signature.identity,
    signType: signature.signType,
  };
}

/** Sign the canonical checkout intent with the connected JoyID wallet. */
export async function signCheckoutIntent(input: {
  backendEventId: string;
  backendTicketTypeId: string;
  assetId: string;
}): Promise<SignedCheckoutRequest> {
  const wallet = await connectWallet();
  const intent = {
    v: 1 as const,
    network: "testnet" as const,
    eventId: input.backendEventId,
    ticketTypeId: input.backendTicketTypeId,
    assetId: input.assetId,
    quantity: 1 as const,
    recipientAddress: wallet.address,
    recipientLockHash: wallet.lockHash,
    nonce: randomNonce(),
    expiresAt: new Date(Date.now() + 45 * 60_000).toISOString(),
  };
  const signature = await getSigner().signMessage(canonicalIntent(intent));
  return {
    user: { address: wallet.address, lockHash: wallet.lockHash },
    intent,
    signature: {
      signature: signature.signature,
      identity: signature.identity,
      signType: signature.signType,
    },
  };
}

/** Pay a Fiber invoice from the attendee's hosted channel and wait for the SDK result. */
export async function payInvoice(invoice: string): Promise<PaymentInfo> {
  const tenant = await refreshTenant();
  if (!activeChannel?.channelId || !activeChannel.ready) {
    const prepared = await prepareWallet();
    if (!activeChannel?.channelId) {
      throw new Error("Fiber channel is not ready.");
    }
    void prepared;
  }
  if (!activeChannel?.channelId) throw new Error("Fiber channel is not ready.");

  const fiberClient = getLsp().createClient(tenant.tenantId);
  const parsed = fiberClient.parseInvoice(invoice);
  if (parsed.amount === null) {
    throw new Error("Invoices without an amount are not supported.");
  }

  const maxFee = config.maxPaymentFeeCkb * SHANNONS;
  const started = await fiberClient.payInvoice({
    channelId: activeChannel.channelId,
    invoice,
    maxFee,
  });
  if (!started.paymentHash) {
    throw new Error("The SDK did not return a payment hash.");
  }

  const deadline = Date.now() + 180_000;
  let latest = started;
  while (Date.now() < deadline) {
    if (
      latest.complete ||
      latest.status === "Failed" ||
      latest.status === "Expired"
    ) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const next = await fiberClient.getPayment({
      paymentHash: started.paymentHash,
      direction: "outgoing",
    });
    if (next) latest = next;
  }

  const channels = await fiberClient.listChannels();
  const match = channels.find((item) => item.channelId === activeChannel?.channelId);
  if (match) activeChannel = match;

  if (!latest.complete && latest.status !== "Success") {
    throw new Error(
      latest.failureReason ||
        `Fiber payment did not complete (status: ${latest.status}).`,
    );
  }
  return latest;
}

/**
 * Load the browser's hosted tenant and channel balances without opening a new
 * channel. Requires the connected JoyID wallet and BrowserStorage passphrase.
 */
export async function loadFiberAccount(): Promise<FiberAccountSummary> {
  const wallet = await connectWallet();
  const tenantId = window.localStorage.getItem(TENANT_KEY);
  if (!tenantId) {
    return { wallet, tenantId: null, channels: [], activeChannel: null };
  }
  const lsp = getLsp();
  const info = await lsp.setup({
    tenantId,
    fiberLsp: fiberLspConfig(),
    registration: createRegistration(config.registerUrl),
    refresh: true,
  });
  activeTenant = info;
  const fiberClient = lsp.createClient(info.tenantId);
  const channels = await fiberClient.listChannels();
  const active =
    channels.find((channel) => channel.ready && !channel.closed) ??
    channels[channels.length - 1];
  activeChannel = active;
  return {
    wallet,
    tenantId: info.tenantId,
    channels: channels.map(serializeChannel),
    activeChannel: active ? serializeChannel(active) : null,
  };
}

/**
 * Cooperatively close the active ready channel and return its local balance to
 * the JoyID wallet funded shutdown script (minus the close fee, after CKB
 * confirmation). Refuses to run while the SDK reports a channel not ready.
 */
export async function closeActiveFiberChannel(): Promise<{
  channel: FiberChannelSummary;
  channels: FiberChannelSummary[];
}> {
  const account = await loadFiberAccount();
  if (!account.tenantId) {
    throw new Error("No hosted Fiber tenant was found in this browser.");
  }
  const lsp = getLsp();
  const fiberClient = lsp.createClient(account.tenantId);
  const current = (await fiberClient.listChannels()).find(
    (channel) => channel.ready && !channel.closed && channel.channelId,
  );
  if (!current?.channelId) {
    throw new Error("No ready Fiber channel is available to close.");
  }
  const channelId = current.channelId;
  await fiberClient.closeChannel(channelId);

  let latest = current;
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const channels = await fiberClient.listChannels();
    const match = channels.find((channel) => channel.channelId === channelId);
    if (match) latest = match;
    if (latest.closed || latest.state === "Closed" || latest.state === "closed") {
      break;
    }
    if (latest.state === "failed") {
      throw new Error(latest.failureReason ?? "Channel close failed.");
    }
  }

  const channels = await fiberClient.listChannels();
  activeChannel = channels.find((channel) => channel.channelId === channelId) ?? activeChannel;
  return {
    channel: serializeChannel(latest),
    channels: channels.map(serializeChannel),
  };
}

/** Clear in-memory session state (indexedDB/localStorage are intentionally kept). */
export function resetSessionMemory(): void {
  activeTenant = undefined;
  activeChannel = undefined;
  connectedWallet = undefined;
}
