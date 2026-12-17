import { useEffect, useRef, useState } from "react";

import {
  cn,
  formatCkb,
  formatDate,
  formatDateLong,
  formatTime,
  shortAddress,
} from "../lib/format";
import {
  createBackendInvoice,
  createBackendOrder,
  getBackendOrder,
  getCkbAssetId,
  mapBackendTicket,
  refreshBackendPayment,
} from "../lib/checkoutApi";
import { liveIdsFor, productIdsFor } from "../lib/liveCatalog";
import type { TicketRecord } from "../lib/types";
import { Link, useRouter } from "../router";
import { useApp } from "../store/AppStore";
import { Brand } from "../components/SiteHeader";
import {
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  CheckCircle,
  Lock,
  MapPin,
  QrCode,
  Shield,
  Sparkles,
  Ticket,
  Wallet,
  Zap,
} from "../components/Icons";
import { Badge, Button, Spinner } from "../components/ui";

type Phase = "review" | "connecting" | "processing" | "issued";

const PROCESS_STEPS = [
  "Building payment request",
  "Waiting for wallet approval",
  "Confirming on Fiber",
  "Issuing your ticket",
];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function PaymentPage({ orderId }: { orderId: string }) {
  const {
    user,
    tickets,
    findOrder,
    findEventById,
    connectWallet,
    settleOrder,
    setOrderWallet,
    setOrderBackend,
    settleLiveOrder,
  } = useApp();
  const { navigate } = useRouter();
  const order = findOrder(orderId);
  const event = order ? findEventById(order.eventId) : undefined;
  const ticketType = event?.ticketTypes.find((type) => type.id === order?.ticketTypeId);
  const liveIds = order ? liveIdsFor(order.eventId, order.ticketTypeId) : null;
  const isLive = Boolean(order?.live && liveIds);

  const [wallet, setWallet] = useState(
    isLive ? "" : order?.walletAddress ?? user?.walletAddress ?? "",
  );
  const [phase, setPhase] = useState<Phase>(
    order?.status === "ISSUED" ? "issued" : "review",
  );
  const [step, setStep] = useState(0);
  const [settledTickets, setSettledTickets] = useState<TicketRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState("");
  const timers = useRef<number[]>([]);
  const settlementStarted = useRef(false);

  useEffect(
    () => () => {
      timers.current.forEach((timer) => window.clearTimeout(timer));
    },
    [],
  );

  if (!order || !event) {
    return (
      <div className="pay-page">
        <div className="pay-empty">
          <span className="pay-empty-icon">
            <Ticket size={30} />
          </span>
          <h1>Order not found</h1>
          <p>
            This checkout session has expired or the link is incomplete. Start
            again from the event page.
          </p>
          <Link to="/discover" className="pay-btn pay-btn-lime">
            Browse events <ArrowRight size={17} />
          </Link>
        </div>
      </div>
    );
  }

  const isFree = order.totalCkb === 0;
  const orderTickets =
    phase === "issued"
      ? settledTickets.length > 0
        ? settledTickets
        : tickets.filter((ticket) => ticket.orderId === order.id)
      : [];
  const anyIssuing = orderTickets.some((ticket) => ticket.status === "ISSUING");

  const connect = async () => {
    if (phase !== "review") return;
    setError(null);
    if (!isLive) {
      setPhase("connecting");
      const timer = window.setTimeout(() => {
        const address = connectWallet();
        setWallet(address);
        setPhase("review");
      }, 850);
      timers.current.push(timer);
      return;
    }

    setPhase("connecting");
    try {
      const session = await import("../lib/fiberSession");
      const prepared = await session.prepareWallet(setStatusMessage);
      setWallet(prepared.wallet.address);
      setOrderWallet(order.id, prepared.wallet.address);
      setStatusMessage("");
      setPhase("review");
    } catch (cause) {
      setStatusMessage("");
      setError(errorText(cause));
      setPhase("review");
    }
  };

  const pay = async () => {
    if (phase !== "review" || settlementStarted.current) return;
    settlementStarted.current = true;
    setError(null);
    setStep(0);

    if (!isLive || !liveIds) {
      setPhase("processing");
      timers.current.push(window.setTimeout(() => setStep(1), isFree ? 400 : 900));
      timers.current.push(window.setTimeout(() => setStep(2), isFree ? 800 : 1900));
      timers.current.push(window.setTimeout(() => setStep(3), isFree ? 1100 : 2800));
      timers.current.push(
        window.setTimeout(() => {
          const result = settleOrder(order.id);
          setSettledTickets(result.tickets);
          setPhase("issued");
        }, isFree ? 1500 : 3500),
      );
      return;
    }

    setPhase("processing");
    try {
      const session = await import("../lib/fiberSession");

      let backendOrderId = order.backendOrderId;
      let invoice = order.invoice;
      let paymentHash = order.paymentHash;

      if (!backendOrderId || !invoice || !paymentHash) {
        const assetId = await getCkbAssetId();
        const signed = await session.signCheckoutIntent({
          backendEventId: liveIds.eventId,
          backendTicketTypeId: liveIds.ticketTypeId,
          assetId,
        });

        if (!backendOrderId) {
          const created = await createBackendOrder(signed, `order:${order.id}`);
          backendOrderId = created.order.id;
          setOrderBackend(order.id, { backendOrderId });
        }

        if (!invoice || !paymentHash) {
          const createdInvoice = await createBackendInvoice(backendOrderId, signed);
          invoice = createdInvoice.invoice;
          paymentHash = createdInvoice.paymentHash;
          setOrderBackend(order.id, {
            backendOrderId,
            invoice,
            paymentHash,
          });
        }
      }

      // If a previous attempt already settled, do not send a second payment.
      const beforePay = await refreshBackendPayment(paymentHash);
      if (beforePay.invoiceStatus !== "Paid") {
        if (
          beforePay.invoiceStatus === "Expired" ||
          beforePay.invoiceStatus === "Cancelled"
        ) {
          throw new Error(
            `The payment request is ${beforePay.invoiceStatus.toLowerCase()}. Start checkout again.`,
          );
        }

        setStep(1);
        await session.payInvoice(invoice);
      }

      setStep(2);
      const deadline = Date.now() + 60_000;
      let paid = false;
      while (Date.now() < deadline) {
        const result = await refreshBackendPayment(paymentHash);
        if (result.invoiceStatus === "Paid") {
          paid = true;
          break;
        }
        if (
          result.invoiceStatus === "Expired" ||
          result.invoiceStatus === "Cancelled"
        ) {
          throw new Error(
            `The payment request is ${result.invoiceStatus.toLowerCase()}.`,
          );
        }
        await sleep(2000);
      }
      if (!paid) {
        throw new Error(
          "Payment was sent, but the merchant node has not reported Paid yet. Retry to refresh the status.",
        );
      }

      setStep(3);
      let view = await getBackendOrder(backendOrderId);
      const ticketDeadline = Date.now() + 15_000;
      while (!view.ticket && Date.now() < ticketDeadline) {
        await sleep(1000);
        view = await getBackendOrder(backendOrderId);
      }
      if (!view.ticket) {
        throw new Error("Payment is Paid, but no ticket was created yet.");
      }

      let backendTicket = view.ticket;
      const issueDeadline = Date.now() + 15_000;
      while (
        backendTicket.status !== "ISSUED" &&
        backendTicket.status !== "CHECKED_IN" &&
        backendTicket.status !== "CANCELLED" &&
        Date.now() < issueDeadline
      ) {
        await sleep(2000);
        const next = await getBackendOrder(backendOrderId);
        if (next.ticket) backendTicket = next.ticket;
      }

      const productIds = productIdsFor(
        backendTicket.eventId,
        backendTicket.ticketTypeId,
      ) ?? { eventId: order.eventId, ticketTypeId: order.ticketTypeId };
      const mapped = mapBackendTicket({
        ticket: backendTicket,
        productEventId: productIds.eventId,
        productTicketTypeId: productIds.ticketTypeId,
        holderName: order.holderName,
        holderEmail: order.holderEmail,
        walletAddress: wallet || order.walletAddress || "",
        pricePaidCkb: order.unitPriceCkb,
      });
      const ticket: TicketRecord = { ...mapped, orderId: order.id };
      settleLiveOrder(order.id, [ticket]);
      setSettledTickets([ticket]);
      setPhase("issued");
    } catch (cause) {
      settlementStarted.current = false;
      setPhase("review");
      setError(errorText(cause));
      setStatusMessage("");
    }
  };

  const timeline = [
    {
      title: "Payment request created",
      detail: isFree ? "Free ticket — no payment required" : `${formatCkb(order.totalCkb)} on Fiber`,
      done: true,
    },
    {
      title: "Wallet connected",
      detail: wallet ? shortAddress(wallet) : "Connect a CKB wallet",
      done: Boolean(wallet),
    },
    {
      title: "Payment confirmed",
      detail: isFree
        ? "Nothing to settle"
        : isLive
          ? "Confirmed by the merchant node"
          : "Settled through the merchant node",
      done: phase === "issued" || (phase === "processing" && step >= 2),
    },
    {
      title: "Ticket issued",
      detail: isLive ? "Recorded by Reune" : "Added to your Reune wallet",
      done: phase === "issued",
    },
  ];
  const activeIndex = timeline.findIndex((item) => !item.done);

  if (phase === "issued") {
    return (
      <div className="pay-page">
        <header className="pay-header">
          <Brand size="sm" />
          <span className="pay-secure">
            <Shield size={15} /> Secure checkout
          </span>
        </header>

        <div className="pay-success">
          <div className="pay-success-card">
            <span className="pay-success-icon">
              <CheckCircle size={40} />
            </span>
            <Badge tone="lime">Payment complete</Badge>
            <h1>You&apos;re in.</h1>
            <p>
              {anyIssuing
                ? "Payment is confirmed on Fiber. Your ticket is being issued on CKB."
                : orderTickets.length > 1
                  ? `${orderTickets.length} tickets are in your wallet. Show the QR pass at the door — the code is single-use.`
                  : "Your ticket is in your wallet. Show the QR pass at the door — the code is single-use."}
            </p>

            <div className="pay-success-event">
              <img src={event.coverUrl} alt="" />
              <div>
                <strong>{event.title}</strong>
                <span>
                  <Calendar size={14} /> {formatDate(event.startsAt)} · {formatTime(event.startsAt)}
                </span>
                <span>
                  <MapPin size={14} /> {event.venue}, {event.city}
                </span>
              </div>
            </div>

            <div className="pay-success-tickets">
              {orderTickets.map((ticket) => (
                <Link key={ticket.id} to={`/tickets/${ticket.id}`} className="pay-success-ticket">
                  <span>
                    <QrCode size={18} />
                    {ticketType?.name ?? "Ticket"}
                  </span>
                  <span className="pay-success-code">{ticket.code}</span>
                  <ArrowRight size={16} />
                </Link>
              ))}
            </div>

            <div className="pay-success-actions">
              <Link
                to={orderTickets[0] ? `/tickets/${orderTickets[0].id}` : "/wallet"}
                className="pay-btn pay-btn-lime"
              >
                <QrCode size={17} /> View ticket
              </Link>
              <button
                type="button"
                className="pay-btn pay-btn-ghost"
                onClick={() => navigate("/wallet")}
              >
                <Wallet size={17} /> Open wallet
              </button>
            </div>

            <p className="pay-success-foot">
              <Lock size={13} /> A receipt has been prepared for {order.holderEmail}.
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="pay-page">
      <header className="pay-header">
        <div className="pay-header-left">
          <Link to={`/events/${event.slug}`} className="pay-back">
            <ArrowLeft size={16} /> Back
          </Link>
          <Brand size="sm" />
        </div>
        <span className="pay-secure">
          <Lock size={15} /> Secure checkout
          <span className="pay-demo-tag">{isLive ? "testnet" : "demo"}</span>
        </span>
      </header>

      <div className="pay-shell">
        <div className="pay-copy">
          <span className="pay-eyebrow">
            <Zap size={14} /> Fiber checkout
          </span>
          <h1>
            One tap.
            <br />
            <span>Then you&apos;re in.</span>
          </h1>
          <p className="pay-lede">
            {formatDateLong(event.startsAt)} at {event.venue}. Pay with CKB over
            Fiber and your ticket lands in your wallet immediately.
          </p>

          <div className="pay-event-chip">
            <img src={event.coverUrl} alt="" />
            <div>
              <strong>{event.title}</strong>
              <span>
                {ticketType?.name ?? "Ticket"} × {order.quantity}
              </span>
            </div>
            <span className="pay-event-price">
              {order.totalCkb === 0 ? "Free" : formatCkb(order.totalCkb)}
            </span>
          </div>

          <div className="pay-note">
            <Sparkles size={16} />
            <p>
              {isLive ? (
                <>
                  <strong>Testnet checkout.</strong> Your wallet signs the order
                  and sends a Fiber payment to the Reune merchant node. A ticket
                  is recorded only after the merchant reports Paid.
                </>
              ) : (
                <>
                  <strong>This is a demo environment.</strong> No real funds move. The
                  flow mirrors the testnet Fiber payment states so you can see exactly
                  how checkout feels.
                </>
              )}
            </p>
          </div>
        </div>

        <div className="pay-panel">
          <div className="pay-card">
            <div className="pay-card-head">
              <span className="pay-card-label">Payment method</span>
              <Badge tone="lime">Fiber</Badge>
            </div>

            <button
              type="button"
              className={cn("pay-wallet", wallet && "pay-wallet-connected")}
              onClick={() => void connect()}
              disabled={phase !== "review" || Boolean(wallet)}
            >
              <span className="pay-wallet-icon">
                {phase === "connecting" ? (
                  <Spinner />
                ) : wallet ? (
                  <Check size={18} />
                ) : (
                  <Wallet size={18} />
                )}
              </span>
              <span className="pay-wallet-body">
                <strong>
                  {wallet
                    ? "Wallet connected"
                    : phase === "connecting"
                      ? "Opening wallet…"
                      : "Connect CKB wallet"}
                </strong>
                <small>
                  {phase === "connecting"
                    ? statusMessage || "Connecting JoyID…"
                    : wallet
                      ? shortAddress(wallet)
                      : "Wallet authorises the payment. Keys never leave your device."}
                </small>
              </span>
              {!wallet && phase === "review" && <ArrowRight size={17} />}
            </button>

            <div className="pay-asset">
              <span className="pay-asset-icon">CKB</span>
              <span>
                <strong>Native CKB</strong>
                <small>Only enabled asset for this event</small>
              </span>
              <Check size={16} />
            </div>

            <div className="pay-timeline">
              {timeline.map((item, index) => {
                const active = index === activeIndex;
                return (
                  <div
                    key={item.title}
                    className={cn(
                      "pay-step",
                      item.done && "pay-step-done",
                      active && "pay-step-active",
                    )}
                  >
                    <span className="pay-step-dot">
                      {item.done ? (
                        <Check size={12} />
                      ) : active && phase === "processing" ? (
                        <span className="pay-step-pulse" />
                      ) : (
                        <span className="pay-step-idle" />
                      )}
                    </span>
                    <span className="pay-step-body">
                      <strong>{item.title}</strong>
                      <small>{item.detail}</small>
                    </span>
                  </div>
                );
              })}
            </div>

            {phase === "processing" ? (
              <div className="pay-processing">
                <Spinner label={PROCESS_STEPS[Math.min(step, PROCESS_STEPS.length - 1)]} />
              </div>
            ) : (
              <Button
                variant="primary"
                size="lg"
                block
                onClick={() => void pay()}
                disabled={!wallet}
                className="pay-submit"
              >
                {isFree ? "Claim free ticket" : `Pay ${formatCkb(order.totalCkb)}`}
                <ArrowRight size={18} />
              </Button>
            )}

            {error && (
              <p className="pay-error" role="alert">
                {error}
              </p>
            )}

            {!wallet && phase === "review" && (
              <p className="pay-hint">Connect your wallet to continue.</p>
            )}
          </div>

          <div className="pay-summary">
            <span className="pay-card-label">Order summary</span>
            <dl>
              <div>
                <dt>
                  {ticketType?.name ?? "Ticket"} × {order.quantity}
                </dt>
                <dd>{order.unitPriceCkb === 0 ? "Free" : formatCkb(order.unitPriceCkb * order.quantity)}</dd>
              </div>
              <div>
                <dt>Service fee</dt>
                <dd>{order.serviceFeeCkb === 0 ? "Free" : formatCkb(order.serviceFeeCkb)}</dd>
              </div>
              <div>
                <dt>Network fee</dt>
                <dd>Included</dd>
              </div>
            </dl>
            <div className="pay-total">
              <span>Total</span>
              <strong>{order.totalCkb === 0 ? "Free" : formatCkb(order.totalCkb)}</strong>
            </div>
            {order.invoice && (
              <div className="pay-invoice">
                <span>Fiber invoice</span>
                <code>
                  {order.invoice.length > 20
                    ? `${order.invoice.slice(0, 12)}…${order.invoice.slice(-6)}`
                    : order.invoice}
                </code>
              </div>
            )}
            {order.paymentHash && (
              <div className="pay-invoice">
                <span>Payment hash</span>
                <code>{shortAddress(order.paymentHash)}</code>
              </div>
            )}
            <p className="pay-secure-note">
              <Shield size={14} /> Ticket issued only after the payment is
              confirmed by the merchant node.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
