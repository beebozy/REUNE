import { useState } from "react";

import {
  Badge,
  Button,
  Card,
  Spinner,
} from "../components/ui";
import { ArrowRight, Shield, Wallet, Zap } from "../components/Icons";
import { shortAddress } from "../lib/format";

interface ChannelSummary {
  operationId: string;
  channelId: string | null;
  state: string;
  ready: boolean;
  closed: boolean;
  localBalance: string;
  remoteBalance: string;
  fundingOutpoint: string | null;
  shutdownTxHash: string | null;
  failureReason?: string;
}

interface AccountSummary {
  wallet: { address: string; lockHash: string };
  tenantId: string | null;
  channels: ChannelSummary[];
  activeChannel: ChannelSummary | null;
}

const SHANNONS = 100_000_000n;

function formatShannons(value: string): string {
  try {
    const amount = BigInt(value);
    const whole = amount / SHANNONS;
    const fraction = (amount % SHANNONS).toString().padStart(8, "0").slice(0, 2);
    return `${whole}.${fraction} CKB`;
  } catch {
    return "—";
  }
}

export function FiberChannelPage() {
  const [account, setAccount] = useState<AccountSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [closing, setClosing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = async () => {
    if (loading || closing) return;
    setLoading(true);
    setError(null);
    try {
      const session = await import("../lib/fiberSession");
      const summary = await session.loadFiberAccount();
      setAccount(summary as AccountSummary);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  };

  const closeChannel = async () => {
    if (closing || loading) return;
    setClosing(true);
    setError(null);
    setNotice(null);
    try {
      const session = await import("../lib/fiberSession");
      const result = await session.closeActiveFiberChannel();
      setAccount((current) =>
        current
          ? {
              ...current,
              channels: result.channels as ChannelSummary[],
              activeChannel:
                (result.channels.find(
                  (channel) => channel.channelId === result.channel.channelId,
                ) as ChannelSummary | undefined) ??
                (result.channel as ChannelSummary),
            }
          : current,
      );
      setNotice(
        result.channel.closed
          ? "Channel closed. Your remaining balance was returned on-chain to your JoyID wallet (minus the close fee)."
          : "Closing requested. Once the closing transaction confirms on CKB, your remaining balance will appear in your JoyID wallet. Click Refresh to check again.",
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setClosing(false);
    }
  };

  const active = account?.activeChannel ?? null;
  const closable = Boolean(active && active.ready && !active.closed);

  return (
    <div className="app-page narrow-page fiber-channel-page">
      <div className="editor-head">
        <div>
          <span className="eyebrow">
            <Zap size={13} /> Fiber channel
          </span>
          <h1>Your ticket balance lives in your Fiber channel.</h1>
          <p>
            Funding a channel locks CKB on-chain once. Ticket payments spend from
            your channel <strong>local balance</strong>; the LSP&apos;s balance is the
            counterparty <strong>remote balance</strong>. Close the channel cooperatively
            to return whatever remains to your JoyID wallet after the closing
            transaction confirms on CKB (minus the close fee).
          </p>
        </div>
      </div>

      <Card>
        <div className="fiber-channel-actions">
          <Button
            variant="primary"
            size="lg"
            onClick={() => void load()}
            disabled={loading || closing}
          >
            {loading ? (
              <>
                <Spinner /> Checking channel…
              </>
            ) : (
              <>
                <Wallet size={17} /> {account ? "Refresh channel" : "Load my Fiber channel"}
              </>
            )}
          </Button>
          {account && (
            <Button
              variant="outline"
              size="lg"
              onClick={() => void load()}
              disabled={loading || closing}
            >
              Refresh
            </Button>
          )}
          {closable && (
            <Button
              variant="dark"
              size="lg"
              onClick={() => void closeChannel()}
              disabled={closing || loading}
            >
              {closing ? (
                <>
                  <Spinner /> Closing channel…
                </>
              ) : (
                <>
                  <Shield size={17} /> Close channel &amp; return balance
                </>
              )}
            </Button>
          )}
        </div>

        {error && (
          <p className="pay-error" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="pay-hint" role="status">
            {notice}
          </p>
        )}

        {account && (
          <div className="fiber-channel-body">
            <div className="fiber-channel-meta">
              <div>
                <span>Connected wallet</span>
                <strong>{shortAddress(account.wallet.address)}</strong>
                <code>{account.wallet.address}</code>
              </div>
              <div>
                <span>Hosted tenant</span>
                <strong>{account.tenantId ? shortAddress(account.tenantId) : "None in this browser"}</strong>
                {account.tenantId && <code>{account.tenantId}</code>}
              </div>
            </div>

            {!account.tenantId && (
              <p className="pay-hint">
                No hosted Fiber tenant is stored in this browser yet. Connect
                your wallet from a paid checkout to create a tenant and open a
                channel.
              </p>
            )}

            {account.channels.length === 0 && account.tenantId && (
              <p className="pay-hint">
                No Fiber channels found for this tenant.
              </p>
            )}

            <div className="fiber-channel-list">
              {account.channels
                .slice()
                .reverse()
                .map((channel) => {
                  const isActive = channel.channelId === active?.channelId;
                  return (
                    <div
                      key={`${channel.operationId}:${channel.channelId ?? "pending"}`}
                      className={`fiber-channel-row${isActive ? " is-active" : ""}`}
                    >
                      <div className="fiber-channel-row-head">
                        <span>
                          <strong>
                            {channel.channelId
                              ? shortAddress(channel.channelId)
                              : "Channel pending"}
                          </strong>
                          {isActive && <Badge tone="lime">Active</Badge>}
                        </span>
                        <Badge
                          tone={
                            channel.closed
                              ? "neutral"
                              : channel.ready
                                ? "lime"
                                : "warn"
                          }
                        >
                          {channel.closed ? "Closed" : channel.state}
                        </Badge>
                      </div>
                      <div className="fiber-balance-grid">
                        <div>
                          <span>Your channel balance (local)</span>
                          <strong>{formatShannons(channel.localBalance)}</strong>
                        </div>
                        <div>
                          <span>Counterparty balance (LSP remote)</span>
                          <strong>{formatShannons(channel.remoteBalance)}</strong>
                        </div>
                      </div>
                      <dl className="fiber-channel-facts">
                        {channel.channelId && (
                          <div>
                            <dt>Channel ID</dt>
                            <dd>
                              <code>{channel.channelId}</code>
                            </dd>
                          </div>
                        )}
                        {channel.fundingOutpoint && (
                          <div>
                            <dt>Funding outpoint</dt>
                            <dd>
                              <code>{channel.fundingOutpoint}</code>
                            </dd>
                          </div>
                        )}
                        {channel.shutdownTxHash && (
                          <div>
                            <dt>Shutdown tx</dt>
                            <dd>
                              <code>{channel.shutdownTxHash}</code>
                            </dd>
                          </div>
                        )}
                        {channel.failureReason && (
                          <div>
                            <dt>Failure</dt>
                            <dd>{channel.failureReason}</dd>
                          </div>
                        )}
                      </dl>
                    </div>
                  );
                })}
            </div>

            {active && !active.closed && (
              <p className="pay-secure-note">
                <Shield size={14} /> Closing is cooperative: both your wallet and
                the hosted LSP sign. Make sure no payment is still in flight. The
                returned amount is your remaining local balance minus the close
                fee, sent to your JoyID lock by the closing transaction.
              </p>
            )}
          </div>
        )}
      </Card>

      {!account && !loading && !error && (
        <p className="pay-hint">
          Click <strong>Load my Fiber channel</strong> to connect your JoyID wallet
          and unlock local channel state. This does not open a new channel or move
          any funds.
        </p>
      )}

      <p className="pay-hint">
        Looking for the public marketplace? <a href="/discover">Browse events</a>{" "}
        <ArrowRight size={12} />
      </p>
    </div>
  );
}
