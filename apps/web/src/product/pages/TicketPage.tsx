import { useEffect, useMemo, useState } from "react";

import {
  formatCkb,
  formatDateLong,
  formatTime,
  shortAddress,
} from "../lib/format";
import { qrMatrix } from "../lib/qr";
import { getBackendTicket, ticketStatusFromBackend } from "../lib/checkoutApi";
import { Link } from "../router";
import { useApp } from "../store/AppStore";
import {
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  Clock,
  Copy,
  MapPin,
  QrCode,
  Shield,
  Sparkles,
  Ticket,
  User,
} from "../components/Icons";
import { Avatar, Badge, Button, EmptyState } from "../components/ui";

function TicketQr({ value }: { value: string }) {
  const matrix = useMemo(() => qrMatrix(value), [value]);
  return (
    <svg
      className="ticket-qr-svg"
      viewBox="-4 -4 41 41"
      role="img"
      aria-label={`QR pass ${value}`}
    >
      <rect x="-4" y="-4" width="41" height="41" fill="#ffffff" />
      {matrix.map((row, y) =>
        row.map((dark, x) =>
          dark ? (
            <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" fill="#171717" />
          ) : null,
        ),
      )}
    </svg>
  );
}

export function TicketPage({ ticketId }: { ticketId: string }) {
  const { findTicket, findEventById, setTicketStatus } = useApp();
  const [copied, setCopied] = useState(false);
  const ticket = findTicket(ticketId);
  const event = ticket ? findEventById(ticket.eventId) : undefined;

  useEffect(() => {
    if (!ticket || ticket.status !== "ISSUING") return;
    let cancelled = false;
    const refresh = async () => {
      try {
        const { ticket: backend } = await getBackendTicket(ticket.id);
        if (cancelled) return;
        const mapped = ticketStatusFromBackend(backend.status);
        if (mapped !== ticket.status) setTicketStatus(ticket.id, mapped);
      } catch {
        // Issuing state stays visible; the next poll or page reload retries.
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 4000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [ticket, setTicketStatus]);

  if (!ticket) {
    return (
      <div className="app-page narrow-page">
        <EmptyState
          icon={<Ticket size={30} />}
          title="Pass not found"
          description="This ticket may belong to a different account, or the link is incomplete."
          action={
            <Link to="/wallet" className="btn btn-primary">
              Open my wallet
            </Link>
          }
        />
      </div>
    );
  }

  const type = event?.ticketTypes.find((entry) => entry.id === ticket.ticketTypeId);
  const checkedIn = ticket.status === "CHECKED_IN";
  const voided = ticket.status === "VOID";
  const issuing = ticket.status === "ISSUING";

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(ticket.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="app-page ticket-page">
      <div className="detail-topbar">
        <Link to="/wallet" className="back-link">
          <ArrowLeft size={17} /> Back to wallet
        </Link>
        <div className="detail-topbar-actions">
          <button type="button" className="ghost-button" onClick={copyCode}>
            {copied ? <Check size={16} /> : <Copy size={16} />}
            {copied ? "Code copied" : "Copy code"}
          </button>
        </div>
      </div>

      <div className="ticket-pass">
        <div className="ticket-pass-main">
          <div className="ticket-pass-cover">
            {event?.coverUrl ? <img src={event.coverUrl} alt="" /> : null}
            <div className="ticket-pass-cover-top">
              <Badge tone="lime">
                <Sparkles size={13} /> Reune pass
              </Badge>
              <Badge tone={checkedIn ? "neutral" : voided ? "warn" : issuing ? "neutral" : "ink"}>
                {checkedIn ? "Checked in" : voided ? "Void" : issuing ? "Issuing" : "Valid"}
              </Badge>
            </div>
          </div>

          <div className="ticket-pass-body">
            <span className="eyebrow">Admit one</span>
            <h1>{event?.title ?? "Event pass"}</h1>

            <div className="ticket-pass-facts">
              <div>
                <span className="fact-icon">
                  <Calendar size={17} />
                </span>
                <span>
                  <small>Date</small>
                  <strong>
                    {event ? formatDateLong(event.startsAt) : "Date unavailable"}
                  </strong>
                  {event && (
                    <em>
                      {formatTime(event.startsAt)} – {formatTime(event.endsAt)}
                    </em>
                  )}
                </span>
              </div>
              <div>
                <span className="fact-icon">
                  <MapPin size={17} />
                </span>
                <span>
                  <small>Venue</small>
                  <strong>{event?.venue ?? "Venue unavailable"}</strong>
                  <em>
                    {event ? `${event.city}, ${event.country}` : "Location unavailable"}
                  </em>
                </span>
              </div>
              <div>
                <span className="fact-icon">
                  <User size={17} />
                </span>
                <span>
                  <small>Ticket holder</small>
                  <strong>{ticket.holderName}</strong>
                  <em>{ticket.holderEmail}</em>
                </span>
              </div>
              <div>
                <span className="fact-icon">
                  <Ticket size={17} />
                </span>
                <span>
                  <small>Ticket type</small>
                  <strong>{type?.name ?? "General admission"}</strong>
                  <em>{ticket.pricePaidCkb === 0 ? "Free ticket" : formatCkb(ticket.pricePaidCkb)}</em>
                </span>
              </div>
            </div>

            <div className="ticket-pass-organizer">
              {event ? (
                <>
                  <Avatar
                    src={event.organizer.avatarUrl}
                    name={event.organizer.name}
                    size={36}
                  />
                  <span>
                    Hosted by <strong>{event.organizer.name}</strong>
                  </span>
                </>
              ) : null}
            </div>
          </div>
        </div>

        <aside className="ticket-pass-stub">
          <div className="ticket-stub-top">
            <span className="ticket-stub-label">Scan at the door</span>
            <div className="ticket-qr-frame">
              <TicketQr value={ticket.code} />
              {checkedIn && (
                <div className="ticket-qr-overlay">
                  <Check size={30} />
                  <span>Already scanned</span>
                </div>
              )}
              {issuing && (
                <div className="ticket-qr-overlay">
                  <Clock size={30} />
                  <span>Issuing on CKB</span>
                </div>
              )}
              {voided && (
                <div className="ticket-qr-overlay ticket-qr-void">
                  <Shield size={30} />
                  <span>Void ticket</span>
                </div>
              )}
            </div>
            <span className="ticket-code">{ticket.code}</span>
            <span className="ticket-code-note">Single-use admission code</span>
          </div>

          <div className="ticket-stub-perf" aria-hidden="true" />

          <div className="ticket-stub-bottom">
            {issuing ? (
              <div className="ticket-status-note ticket-status-issuing">
                <Clock size={16} />
                <span>
                  <strong>Issuing on CKB</strong>
                  <small>Payment confirmed — finalizing your ticket</small>
                </span>
              </div>
            ) : checkedIn && ticket.checkedInAt ? (
              <div className="ticket-status-note ticket-status-checked">
                <Clock size={16} />
                <span>
                  <strong>Checked in</strong>
                  <small>{formatTime(ticket.checkedInAt)}</small>
                </span>
              </div>
            ) : voided ? (
              <div className="ticket-status-note ticket-status-void">
                <Shield size={16} />
                <span>
                  <strong>Ticket void</strong>
                  <small>Contact the organizer</small>
                </span>
              </div>
            ) : (
              <div className="ticket-status-note ticket-status-valid">
                <QrCode size={16} />
                <span>
                  <strong>Ready to scan</strong>
                  <small>Show this pass at the door</small>
                </span>
              </div>
            )}

            <div className="ticket-stub-meta">
              <span>Order</span>
              <code>{shortAddress(ticket.orderId)}</code>
            </div>
            <div className="ticket-stub-meta">
              <span>Wallet</span>
              <code>{shortAddress(ticket.walletAddress)}</code>
            </div>

            <Link to="/wallet" className="btn btn-dark btn-sm btn-block">
              Back to wallet <ArrowRight size={15} />
            </Link>
          </div>
        </aside>
      </div>

      <div className="ticket-page-foot">
        <div className="ticket-foot-note">
          <Shield size={18} />
          <div>
            <strong>Your pass is tied to your wallet</strong>
            <span>
              A screenshot is not a ticket. The QR code is checked once and
              marked used at the door.
            </span>
          </div>
        </div>
        <div className="ticket-foot-actions">
          <Button variant="soft" size="sm" onClick={copyCode}>
            <Copy size={15} /> Copy pass code
          </Button>
          <Link to="/discover" className="btn btn-outline btn-sm">
            Discover more <ArrowRight size={15} />
          </Link>
        </div>
      </div>
    </div>
  );
}
