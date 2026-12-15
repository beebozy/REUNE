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
      onUnlock: ({ reason }) => {
        const promptText =
          reason === "create"
            ? "Create a passphrase to encrypt your local channel state:"
            : "Enter your passphrase to unlock your local channel state:";
        const passphrase = window.prompt(promptText);
        if (!passphrase) {
          throw new Error("A passphrase is required to store channel state.");
        }
        return passphrase;
      },
    });
    lspManager = createFiberLsp({
      storage,
      chain: createChainProvider(config.ckbRpcUrl),
      onConfirm: async (request) => {
        if (request.kind === "payInvoice") {
          const { amount, feeBudget } = request.details;
          return window.confirm(
            `Pay ${formatCkb(amount)} with a fee budget of ${formatCkb(feeBudget)}?`,
          );
        }
        return true;
      },
    });
  }
  return lspManager;
}

function formatCkb(shannons: bigint): string {
  const whole = shannons / SHANNONS;
  const fraction = (shannons % SHANNONS).toString().padStart(8, "0").slice(0, 2);
  return `${whole}.${fraction} CKB`;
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

/** Clear in-memory session state (indexedDB/localStorage are intentionally kept). */
export function resetSessionMemory(): void {
  activeTenant = undefined;
  activeChannel = undefined;
  connectedWallet = undefined;
}
