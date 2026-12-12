import { useEffect, useRef, useState } from "react";
import { ccc } from "@ckb-ccc/ccc";
import { BrowserStorage } from "fiber-lsp-sdk";
import type { ChannelInfo, ParsedInvoice, PaymentInfo, TenantInfo } from "fiber-lsp-sdk";
import { config, FIBT_NETWORK } from "./lib/config";
import { createCkbClient, createJoyIdSigner } from "./lib/ccc";
import { createChainProvider } from "./lib/chainProvider";
import { createFundingWallet } from "./lib/fundingWallet";
import { createRegistration } from "./lib/registration";
import { createFiberLsp } from "./lib/fiber";
import { fetchCapacity } from "./lib/ckb";

type Busy = "connect" | "register" | "open" | "pay" | null;

const SHANNONS = 100_000_000n;

function formatCkb(shannons: bigint): string {
  const whole = shannons / SHANNONS;
  const fraction = (shannons % SHANNONS).toString().padStart(8, "0").slice(0, 2);
  return `${whole}.${fraction} CKB`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const TENANT_KEY = `reune.tenant.${config.lspNodePublicKey.slice(0, 12)}`;

export default function App() {
  const [client] = useState(() => createCkbClient());
  const [signer] = useState(() => createJoyIdSigner(client));

  const lspRef = useRef<ReturnType<typeof createFiberLsp>>();
  const storageRef = useRef<BrowserStorage>();

  const [address, setAddress] = useState<string>();
  const [balance, setBalance] = useState<bigint>();
  const [tenant, setTenant] = useState<TenantInfo>();
  const [channel, setChannel] = useState<ChannelInfo>();
  const [invoiceInput, setInvoiceInput] = useState("");
  const [parsed, setParsed] = useState<ParsedInvoice>();
  const [payment, setPayment] = useState<PaymentInfo>();
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string>();
  const [log, setLog] = useState<string[]>([]);

  function addLog(message: string) {
    const stamp = new Date().toLocaleTimeString();
    setLog((previous) => [...previous, `[${stamp}] ${message}`]);
  }

  async function run(kind: Busy, action: () => Promise<void>) {
    setBusy(kind);
    setError(undefined);
    try {
      await action();
    } catch (cause) {
      const message = errorMessage(cause);
      setError(message);
      addLog(`ERROR: ${message}`);
    } finally {
      setBusy(null);
    }
  }

  async function refreshBalance() {
    const addressObject = await signer.getRecommendedAddressObj();
    const capacity = await fetchCapacity(config.ckbRpcUrl, {
      code_hash: addressObject.script.codeHash,
      hash_type: addressObject.script.hashType,
      args: addressObject.script.args,
    });
    setBalance(capacity);
    addLog(`Balance: ${formatCkb(capacity)}`);
  }

  // Restore a previously approved JoyID connection (CCC persists it locally).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (!(await signer.isConnected())) return;
        const addressObject = await signer.getRecommendedAddressObj();
        if (cancelled) return;
        setAddress(addressObject.toString());
        await refreshBalance();
      } catch {
        // No restored connection; the user can connect manually.
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // `openChannel` returns once the funding transaction is submitted, which is
  // not the same as the channel being usable. Poll the SDK until the channel is
  // actually ready, so the UI cannot sit on "opening" while nothing progresses.
  useEffect(() => {
    if (!channel || channel.ready || channel.closed || !tenant) return;
    const lsp = lspRef.current;
    if (!lsp) return;

    const fiberClient = lsp.createClient(tenant.tenantId);
    const targetId = channel.channelId;
    let cancelled = false;
    let attempts = 0;
    const timer = window.setInterval(async () => {
      if (cancelled) return;
      attempts += 1;
      try {
        const channels = await fiberClient.listChannels();
        if (cancelled) return;
        const match =
          (targetId && channels.find((c) => c.channelId === targetId)) ||
          channels.find((c) => !c.closed && c.state !== "failed") ||
          channels[0];
        if (match) {
          setChannel(match);
          addLog(
            `Channel ${match.channelId ?? "(pending)"} state=${match.state} ready=${String(match.ready)}`,
          );
          if (match.ready || match.closed || match.state === "failed") {
            window.clearInterval(timer);
          }
        }
      } catch (cause) {
        addLog(`Channel poll failed: ${errorMessage(cause)}`);
      }
      if (attempts >= 90) {
        addLog("Stopped polling after 3 minutes: channel is still not ready.");
        window.clearInterval(timer);
      }
    }, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [channel?.channelId, channel?.ready, channel?.closed, tenant?.tenantId]);

  function getLsp() {
    if (!lspRef.current) {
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
      storageRef.current = storage;
      lspRef.current = createFiberLsp({
        storage,
        chain: createChainProvider(config.ckbRpcUrl),
        // Spike only: auto-approve most SDK confirmations. Payments require an
        // explicit user confirmation because they move channel funds.
        onConfirm: async (request) => {
          addLog(`SDK confirmation: ${request.kind}`);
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
    return lspRef.current;
  }

  function currentFiberLsp() {
    return {
      rpcUrl: config.lspRpcUrl,
      nodePublicKey: config.lspNodePublicKey,
      network: FIBT_NETWORK,
    };
  }

  // Hosted-tenant access tokens have a server-side lifetime, and the SDK returns
  // a cached token without refreshing it. Re-register with the *same* identity to
  // get a fresh token before anything that moves funds; this rotates the token
  // epoch but keeps the tenant id, keys and channels.
  async function refreshTenantCredential(): Promise<TenantInfo> {
    if (!tenant) throw new Error("Register a tenant first.");
    const lsp = getLsp();
    addLog("Refreshing tenant credential (same identity)…");
    const info = await lsp.setup({
      tenantId: tenant.tenantId,
      fiberLsp: currentFiberLsp(),
      registration: createRegistration(config.registerUrl),
      refresh: true,
    });
    setTenant(info);
    addLog(`Credential refreshed (status: ${info.credentialStatus}).`);
    await restoreChannel(info.tenantId);
    return info;
  }

  async function restoreChannel(tenantId: string) {
    try {
      const fiberClient = getLsp().createClient(tenantId);
      const channels = await fiberClient.listChannels();
      const existing = channels.find((c) => !c.closed && c.state !== "failed");
      if (existing) {
        setChannel(existing);
        addLog(
          `Restored channel ${existing.channelId ?? "(pending)"} ` +
            `state=${existing.state} ready=${String(existing.ready)}`,
        );
      } else {
        setChannel(undefined);
      }
    } catch (cause) {
      addLog(`Channel restore failed: ${errorMessage(cause)}`);
    }
  }

  const connect = () =>
    run("connect", async () => {
      addLog("Requesting JoyID connection (popup)…");
      await signer.connect();
      const addressObject = await signer.getRecommendedAddressObj();
      setAddress(addressObject.toString());
      addLog(`Connected: ${addressObject.toString()}`);
      await refreshBalance();
    });

  const register = () =>
    run("register", async () => {
      if (!config.lspNodePublicKey) {
        throw new Error(
          "Set VITE_LSP_NODE_PUBKEY in apps/web/.env (LSP public node id, no 0x).",
        );
      }
      const lsp = getLsp();
      const fiberLsp = currentFiberLsp();
      const registration = createRegistration(config.registerUrl);

      const storedTenantId = localStorage.getItem(TENANT_KEY);
      let info: TenantInfo | undefined;

      if (storedTenantId) {
        try {
          addLog(`Restoring tenant ${storedTenantId}…`);
          // Force a token refresh: a cached tenant record may hold an expired
          // access token, and re-registration keeps the same identity/channels.
          info = await lsp.setup({
            tenantId: storedTenantId,
            fiberLsp,
            registration,
            refresh: true,
          });
        } catch (cause) {
          addLog(
            `Restore failed (${errorMessage(cause)}); creating a new tenant.`,
          );
          localStorage.removeItem(TENANT_KEY);
        }
      }

      if (!info) {
        addLog("Registering a hosted tenant through the backend proxy…");
        info = await lsp.setup({ fiberLsp, registration });
        localStorage.setItem(TENANT_KEY, info.tenantId);
      }

      setTenant(info);
      addLog(
        `Tenant ready: ${info.tenantId} (credential: ${info.credentialStatus})`,
      );

      // Channel state lives on the LSP, not in React/localStorage, so reloading
      // the page loses it. Re-attach to an existing channel so the pay step is
      // usable without opening a second channel.
      await restoreChannel(info.tenantId);
    });

  const openChannel = () =>
    run("open", async () => {
      if (!tenant) throw new Error("Register a tenant first.");
      if (!address) throw new Error("Connect JoyID first.");

      // A cached credential may be expired; refresh before opening/interacting.
      const activeTenant = await refreshTenantCredential();
      const lsp = getLsp();
      const fiberClient = lsp.createClient(activeTenant.tenantId);
      const wallet = createFundingWallet({
        signer,
        client,
        config: {
          channelCkb: config.channelCkb,
          remoteFundingCkb: config.remoteFundingCkb,
        },
      });

      addLog(
        `Opening channel: you fund ${config.channelCkb} CKB; LSP adds ` +
          `${config.remoteFundingCkb} CKB fully reserved.`,
      );
      addLog("Waiting for the LSP to freeze the funding transaction…");

      const info = await fiberClient.openChannel({ wallet });
      setChannel(info);
      addLog(
        `Channel ${info.channelId ?? "(pending)"} state=${info.state} ready=${info.ready}`,
      );
      addLog(
        `Local ${formatCkb(info.localBalance)} · remote ${formatCkb(
          info.remoteBalance,
        )}`,
      );
      await refreshBalance();
    });

  function forgetTenant() {
    localStorage.removeItem(TENANT_KEY);
    setTenant(undefined);
    setChannel(undefined);
    setInvoiceInput("");
    setParsed(undefined);
    setPayment(undefined);
    addLog(
      "Removed stored tenant id. To wipe encrypted state, also clear site data (IndexedDB).",
    );
  }

  function onInvoiceChange(value: string) {
    setInvoiceInput(value);
    setPayment(undefined);
    const trimmed = value.trim();
    if (!trimmed || !tenant) {
      setParsed(undefined);
      return;
    }
    try {
      const fiberClient = getLsp().createClient(tenant.tenantId);
      setParsed(fiberClient.parseInvoice(trimmed));
    } catch {
      // Incomplete or malformed invoice while typing; clear the preview.
      setParsed(undefined);
    }
  }

  const payInvoice = () =>
    run("pay", async () => {
      if (!tenant) throw new Error("Register a tenant first.");
      if (!channel?.channelId || !channel.ready) {
        throw new Error("Wait for the channel to be ready before paying.");
      }
      const invoice = invoiceInput.trim();
      if (!invoice) throw new Error("Paste a Fiber invoice first.");

      // Refresh the tenant token first; paying can take long enough that a
      // cached token expires mid-signing, which surfaces as "credential rejected".
      const activeTenant = await refreshTenantCredential();
      const fiberClient = getLsp().createClient(activeTenant.tenantId);
      const invoiceTerms = fiberClient.parseInvoice(invoice);
      if (invoiceTerms.amount === null) {
        throw new Error("Invoices without an amount are not supported in this spike.");
      }
      setParsed(invoiceTerms);

      const maxFee = config.maxPaymentFeeCkb * SHANNONS;
      addLog(
        `Paying ${formatCkb(invoiceTerms.amount)} to ` +
          `${invoiceTerms.payeePublicKey.slice(0, 16)}… (fee budget ${formatCkb(maxFee)}).`,
      );

      const started = await fiberClient.payInvoice({
        channelId: channel.channelId,
        invoice,
        maxFee,
      });
      setPayment(started);
      addLog(
        `Payment ${started.paymentHash ?? "(pending hash)"} status=${started.status} ` +
          `complete=${String(started.complete)}`,
      );
      if (!started.paymentHash) {
        throw new Error("The SDK did not return a payment hash; cannot track settlement.");
      }

      // Settlement is interactive: the payer must stay online and keep polling
      // so the channel update can complete. `status=Success` can precede the
      // local `complete=true` reconciliation.
      const deadline = Date.now() + 180_000;
      let latest = started;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        const next = await fiberClient.getPayment({
          paymentHash: started.paymentHash,
          direction: "outgoing",
        });
        if (!next) {
          addLog("Payment record not found yet; continuing to poll.");
          continue;
        }
        latest = next;
        setPayment(latest);
        addLog(
          `Payment status=${latest.status} complete=${String(latest.complete)}` +
            (latest.failureReason ? ` reason=${latest.failureReason}` : ""),
        );
        if (
          latest.complete ||
          latest.status === "Failed" ||
          latest.status === "Expired"
        ) {
          break;
        }
      }
      if (!latest.complete && latest.status !== "Failed" && latest.status !== "Expired") {
        addLog("Stopped polling after 3 minutes: payment is still pending.");
      }

      const channels = await fiberClient.listChannels();
      const match = channels.find((c) => c.channelId === channel.channelId);
      if (match) setChannel(match);
      await refreshBalance();
    });

  const disabled = busy !== null;

  return (
    <div className="app">
      <header className="header">
        <h1>Reune — JoyID funding spike</h1>
        <p className="subtitle">
          Proves the browser can register a hosted Fiber tenant and open a
          channel by signing the funding transaction with JoyID (popup) via CCC.
          Not yet a checkout flow.
        </p>
      </header>

      {!config.lspNodePublicKey && (
        <div className="notice">
          <strong>Configuration needed.</strong> Copy{" "}
          <code>apps/web/.env.example</code> to <code>apps/web/.env</code> and set{" "}
          <code>VITE_LSP_NODE_PUBKEY</code>.
        </div>
      )}

      <section className="card">
        <div className="card-head">
          <h2>1 · Wallet</h2>
          <button onClick={connect} disabled={disabled}>
            {busy === "connect" ? "Connecting…" : "Connect JoyID"}
          </button>
        </div>
        {address ? (
          <dl className="kv">
            <dt>Address</dt>
            <dd>
              <code>{address}</code>
            </dd>
            <dt>Balance</dt>
            <dd>{balance === undefined ? "—" : formatCkb(balance)}</dd>
          </dl>
        ) : (
          <p className="muted">Connect a JoyID testnet wallet to begin.</p>
        )}
        <div className="actions">
          <button
            className="secondary"
            onClick={() => run(null, refreshBalance)}
            disabled={disabled || !address}
          >
            Refresh balance
          </button>
          <a
            className="link"
            href="https://faucet.nervos.org/"
            target="_blank"
            rel="noreferrer"
          >
            Testnet faucet ↗
          </a>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>2 · Hosted tenant</h2>
          <button onClick={register} disabled={disabled || !!tenant}>
            {busy === "register" ? "Registering…" : "Register / restore tenant"}
          </button>
        </div>
        {tenant ? (
          <dl className="kv">
            <dt>Tenant id</dt>
            <dd>
              <code>{tenant.tenantId}</code>
            </dd>
            <dt>Credential</dt>
            <dd>{tenant.credentialStatus}</dd>
          </dl>
        ) : (
          <p className="muted">
            Registration is proven in the browser and finalized by the Reune API
            (which holds the operator token).
          </p>
        )}
        {tenant && (
          <div className="actions">
            <button
              className="secondary"
              onClick={() =>
                run("register", async () => {
                  await refreshTenantCredential();
                })
              }
              disabled={disabled}
            >
              Refresh credential
            </button>
            <button className="secondary" onClick={forgetTenant} disabled={disabled}>
              Forget tenant id
            </button>
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>3 · Channel</h2>
          <button onClick={openChannel} disabled={disabled || !tenant || !address}>
            {busy === "open" ? "Opening…" : `Open ${config.channelCkb} CKB channel`}
          </button>
        </div>
        {channel ? (
          <dl className="kv">
            <dt>Channel</dt>
            <dd>
              <code>{channel.channelId ?? "(pending)"}</code>
            </dd>
            <dt>State</dt>
            <dd>
              {channel.state} · ready={String(channel.ready)}
            </dd>
            <dt>Local / remote</dt>
            <dd>
              {formatCkb(channel.localBalance)} / {formatCkb(channel.remoteBalance)}
            </dd>
          </dl>
        ) : (
          <p className="muted">
            Keep the tab open: Fiber settlement is interactive, and this step
            signs the funding transaction with JoyID.
          </p>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>4 · Pay invoice</h2>
          <button
            onClick={() => void payInvoice()}
            disabled={disabled || !tenant || !channel?.ready || !invoiceInput.trim()}
          >
            {busy === "pay" ? "Paying…" : "Pay invoice"}
          </button>
        </div>
        <label className="field">
          <span>Fiber invoice</span>
          <textarea
            className="invoice-input"
            value={invoiceInput}
            onChange={(event) => onInvoiceChange(event.target.value)}
            placeholder="Paste a Fiber invoice to pay from this channel"
            spellCheck={false}
            rows={4}
          />
        </label>
        {parsed ? (
          <dl className="kv">
            <dt>Payee</dt>
            <dd>
              <code>{parsed.payeePublicKey}</code>
            </dd>
            <dt>Amount</dt>
            <dd>{parsed.amount === null ? "any" : formatCkb(parsed.amount)}</dd>
            <dt>Currency</dt>
            <dd>{parsed.currency}</dd>
            <dt>Expires</dt>
            <dd>{new Date(parsed.expiresAt * 1000).toLocaleString()}</dd>
          </dl>
        ) : (
          <p className="muted">
            Paste a merchant invoice to pay it from this channel. The payment
            runs over the LSP and settles on-chain.
          </p>
        )}
        {payment && (
          <dl className="kv">
            <dt>Payment</dt>
            <dd>
              <code>{payment.paymentHash ?? "(pending hash)"}</code>
            </dd>
            <dt>Status</dt>
            <dd>
              {payment.status} · complete={String(payment.complete)}
            </dd>
            {payment.fee !== undefined && (
              <>
                <dt>Fee</dt>
                <dd>{formatCkb(payment.fee)}</dd>
              </>
            )}
            {payment.failureReason && (
              <>
                <dt>Failure</dt>
                <dd className="danger-text">{payment.failureReason}</dd>
              </>
            )}
          </dl>
        )}
      </section>

      {error && <div className="error">{error}</div>}

      <section className="log">
        <h2>Log</h2>
        <pre>{log.length ? log.join("\n") : "No activity yet."}</pre>
      </section>
    </div>
  );
}
