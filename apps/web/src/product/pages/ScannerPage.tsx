import { useEffect, useMemo, useRef, useState } from "react";

import {
  cn,
  formatDate,
  formatTime,
  isUpcoming,
  shortAddress,
} from "../lib/format";
import {
  CheckoutApiError,
  checkInBackendQr,
  checkInBackendTicket,
} from "../lib/checkoutApi";
import type { CheckInResult, EventItem, TicketRecord } from "../lib/types";
import { Link, useRouter } from "../router";
import { useApp } from "../store/AppStore";
import { Brand } from "../components/SiteHeader";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  CheckCircle,
  Clock,
  Close,
  MapPin,
  QrCode,
  Scan,
  Shield,
  Sparkles,
  Ticket,
  User,
  Users,
} from "../components/Icons";
import { Badge, Button } from "../components/ui";

type ScanOutcome = CheckInResult & {
  reason?: string;
  scannedAt: string;
};

const BACKEND_TICKET_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STAFF_TOKEN_KEY = "reune.staffToken";

function getStaffToken(): string | null {
  try {
    const stored = window.localStorage.getItem(STAFF_TOKEN_KEY)?.trim();
    if (stored) return stored;
    const entered = window
      .prompt("Enter the staff check-in token (CHECKIN_TOKEN) for live tickets:")
      ?.trim();
    if (!entered) return null;
    window.localStorage.setItem(STAFF_TOKEN_KEY, entered);
    return entered;
  } catch {
    return null;
  }
}

function clearStaffToken(): void {
  try {
    window.localStorage.removeItem(STAFF_TOKEN_KEY);
  } catch {
    // Storage may be unavailable in private browsing; nothing to clear.
  }
}

interface HistoryEntry {
  id: string;
  code: string;
  result: "valid" | "already" | "invalid";
  name: string;
  at: string;
}

export function ScannerPage() {
  const { user, myEvents, tickets, checkIn, setTicketStatus, loginDemo } = useApp();
  const { search, navigate } = useRouter();
  const initialEvent = search.get("event");
  const [eventFilter, setEventFilter] = useState(
    initialEvent && myEvents.some((event) => event.id === initialEvent)
      ? initialEvent
      : "all",
  );
  const [value, setValue] = useState("");
  const [result, setResult] = useState<ScanOutcome | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  const selectedEvent = useMemo(
    () => myEvents.find((event) => event.id === eventFilter),
    [myEvents, eventFilter],
  );

  const sampleTickets = useMemo(
    () =>
      tickets
        .filter(
          (ticket) =>
            ticket.status === "VALID" &&
            (eventFilter === "all" || ticket.eventId === eventFilter) &&
            (eventFilter !== "all" || myEvents.some((event) => event.id === ticket.eventId)),
        )
        .slice(0, 3),
    [tickets, eventFilter, myEvents],
  );

  const nextEvent = useMemo(
    () =>
      myEvents
        .filter((event) => event.status === "PUBLISHED" && isUpcoming(event.startsAt))
        .sort((a, b) => +new Date(a.startsAt) - +new Date(b.startsAt))[0],
    [myEvents],
  );

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  if (!user) {
    return (
      <div className="scanner-page">
        <div className="scanner-gate">
          <span className="scanner-gate-icon">
            <Scan size={30} />
          </span>
          <h1>Door scanner</h1>
          <p>Sign in as an event creator to open the check-in scanner.</p>
          <Link to={`/login?role=creator&next=/scan`} className="scan-btn scan-btn-lime">
            Log in <ArrowRight size={17} />
          </Link>
        </div>
      </div>
    );
  }

  if (user.role !== "creator") {
    return (
      <div className="scanner-page">
        <div className="scanner-gate">
          <span className="scanner-gate-icon">
            <Shield size={30} />
          </span>
          <h1>Creator-only scanner</h1>
          <p>Switch to the demo creator to try the check-in states.</p>
          <Button variant="primary" onClick={() => loginDemo("creator")}>
            Open creator demo
          </Button>
          <Link to="/wallet" className="scan-gate-link">
            Back to my wallet
          </Link>
        </div>
      </div>
    );
  }

  const applyOutcome = (outcome: ScanOutcome, scannedCode?: string) => {
    setResult(outcome);
    setHistory((current) =>
      [
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          code: outcome.ticket?.code ?? (scannedCode?.trim() || value.trim() || "—"),
          result: outcome.result,
          name: outcome.ticket?.holderName ?? "Unknown pass",
          at: outcome.scannedAt,
        },
        ...current,
      ].slice(0, 8),
    );
    window.setTimeout(() => inputRef.current?.focus(), 50);
  };

  const scan = async (raw: string) => {
    const code = raw.trim();
    if (!code) return;
    const scannedAt = new Date().toISOString();
    const finish = (outcome: ScanOutcome) => {
      applyOutcome(outcome, code);
      setValue("");
    };

    // Server-signed QR token from a backend-issued ticket.
    if (code.startsWith("reuneqr.v1.")) {
      const staffToken = getStaffToken();
      if (!staffToken) {
        finish({
          result: "invalid",
          reason: "Staff check-in token is required for signed passes.",
          scannedAt,
        });
        return;
      }
      try {
        const checked = await checkInBackendQr(code, staffToken);
        const local = tickets.find((ticket) => ticket.id === checked.ticketId);
        if (local) setTicketStatus(local.id, "CHECKED_IN");
        const updated = local
          ? { ...local, status: "CHECKED_IN" as const, checkedInAt: checked.checkedInAt }
          : undefined;
        finish({
          result: "valid",
          ticket: updated,
          event: updated
            ? myEvents.find((event) => event.id === updated.eventId)
            : undefined,
          reason: "Signed pass verified by the server and checked in.",
          scannedAt,
        });
      } catch (error) {
        if (error instanceof CheckoutApiError && error.code === "unauthorized") {
          clearStaffToken();
          finish({
            result: "invalid",
            reason: "Staff check-in token was rejected. Scan again to re-enter it.",
            scannedAt,
          });
        } else if (error instanceof CheckoutApiError && error.code === "ALREADY_CHECKED_IN") {
          finish({
            result: "already",
            reason: "This pass was already used at the door.",
            scannedAt,
          });
        } else {
          finish({
            result: "invalid",
            reason: error instanceof Error ? error.message : "Check-in failed.",
            scannedAt,
          });
        }
      }
      return;
    }

    const normalized = code.toUpperCase();
    const target = tickets.find(
      (ticket) =>
        ticket.code.toUpperCase() === normalized || ticket.id.toUpperCase() === normalized,
    );

    if (!target) {
      finish({
        result: "invalid",
        reason: "No ticket matches this code.",
        scannedAt,
      });
      return;
    }

    if (eventFilter !== "all" && target.eventId !== eventFilter) {
      finish({
        result: "invalid",
        ticket: target,
        event: myEvents.find((event) => event.id === target.eventId),
        reason: "This pass belongs to a different event.",
        scannedAt,
      });
      return;
    }

    // Backend-issued live tickets are checked in by the API (single-use row lock).
    if (BACKEND_TICKET_ID_PATTERN.test(target.id)) {
      const staffToken = getStaffToken();
      if (!staffToken) {
        finish({
          result: "invalid",
          ticket: target,
          event: myEvents.find((event) => event.id === target.eventId),
          reason: "Staff check-in token is required for live tickets.",
          scannedAt,
        });
        return;
      }
      const targetEvent = myEvents.find((event) => event.id === target.eventId);
      try {
        const checked = await checkInBackendTicket(target.id, staffToken);
        setTicketStatus(target.id, "CHECKED_IN");
        finish({
          result: "valid",
          ticket: {
            ...target,
            status: "CHECKED_IN",
            checkedInAt: checked.checkedInAt,
          },
          event: targetEvent,
          reason: "Pass verified by the server and checked in.",
          scannedAt,
        });
      } catch (error) {
        if (error instanceof CheckoutApiError && error.code === "unauthorized") {
          clearStaffToken();
          finish({
            result: "invalid",
            ticket: target,
            event: targetEvent,
            reason: "Staff check-in token was rejected. Scan again to re-enter it.",
            scannedAt,
          });
        } else if (error instanceof CheckoutApiError && error.code === "ALREADY_CHECKED_IN") {
          setTicketStatus(target.id, "CHECKED_IN");
          finish({
            result: "already",
            ticket: { ...target, status: "CHECKED_IN" },
            event: targetEvent,
            reason: "This pass was already used at the door.",
            scannedAt,
          });
        } else {
          finish({
            result: "invalid",
            ticket: target,
            event: targetEvent,
            reason:
              error instanceof Error ? error.message : "Check-in failed.",
            scannedAt,
          });
        }
      }
      return;
    }

    // Local demo tickets keep the offline demo check-in path.
    const outcome = checkIn(code);
    finish({
      ...outcome,
      reason:
        outcome.result === "already"
          ? "This pass was already used at the door."
          : outcome.result === "invalid"
            ? "This ticket is void and cannot be admitted."
            : undefined,
      scannedAt,
    });
  };

  const reset = () => {
    setResult(null);
    setValue("");
    window.requestAnimationFrame(() => inputRef.current?.focus());
  };

  const resultEvent: EventItem | undefined =
    result?.event ??
    (result?.ticket
      ? myEvents.find((event) => event.id === result.ticket?.eventId)
      : selectedEvent);

  const typeName = result?.ticket
    ? resultEvent?.ticketTypes.find((type) => type.id === result.ticket?.ticketTypeId)?.name
    : undefined;

  return (
    <div className="scanner-page">
      <header className="scanner-header">
        <div className="scanner-header-left">
          <Link to="/dashboard" className="scan-back">
            <ArrowLeft size={16} /> Dashboard
          </Link>
          <Brand size="sm" />
          <span className="scan-live">
            <span className="scan-live-dot" /> Door mode
          </span>
        </div>
        <div className="scanner-header-right">
          <label className="scan-event-select">
            <Calendar size={15} />
            <select
              value={eventFilter}
              onChange={(event) => {
                setEventFilter(event.target.value);
                setResult(null);
              }}
              aria-label="Filter by event"
            >
              <option value="all">All my events</option>
              {myEvents.map((event) => (
                <option key={event.id} value={event.id}>
                  {event.title}
                </option>
              ))}
            </select>
          </label>
          <Link to="/dashboard" className="scan-exit" aria-label="Exit scanner">
            <Close size={18} />
          </Link>
        </div>
      </header>

      <div className="scanner-shell">
        <section className="scan-main">
          <div className="scan-main-head">
            <span className="scan-eyebrow">
              <Scan size={15} /> Check-in
            </span>
            <h1>Scan a pass.</h1>
            <p>
              {selectedEvent
                ? `Admitting for ${selectedEvent.title}.`
                : "Enter or scan an attendee pass code to admit them."}
            </p>
          </div>

          <div className="scan-frame">
            <span className="scan-corner scan-corner-tl" />
            <span className="scan-corner scan-corner-tr" />
            <span className="scan-corner scan-corner-bl" />
            <span className="scan-corner scan-corner-br" />
            <div className="scan-beam" aria-hidden="true" />
            <div className="scan-frame-icon" aria-hidden="true">
              <QrCode size={54} />
            </div>
            <form
              className="scan-form"
              onSubmit={(event) => {
                event.preventDefault();
                void scan(value);
              }}
            >
              <input
                ref={inputRef}
                value={value}
                onChange={(event) => setValue(event.target.value)}
                placeholder="Enter or scan ticket code"
                aria-label="Ticket code"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
              />
              <button type="submit" className="scan-submit" disabled={!value.trim()}>
                <ArrowRight size={19} />
              </button>
            </form>
          </div>

          <div className="scan-demo">
            <span className="scan-demo-label">
              <Sparkles size={14} /> Demo passes
            </span>
            {sampleTickets.length === 0 ? (
              <p>
                No demo passes loaded for this selection. Try the demo attendee
                checkout, or switch to the creator demo to load sample attendees.
              </p>
            ) : (
              <div className="scan-demo-list">
                {sampleTickets.map((ticket) => (
                  <button
                    key={ticket.id}
                    type="button"
                    className="scan-demo-chip"
                    onClick={() => void scan(ticket.code)}
                  >
                    <span>
                      <strong>{ticket.holderName}</strong>
                      <small>{ticket.code}</small>
                    </span>
                    <ArrowRight size={15} />
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              className="scan-invalid-chip"
              onClick={() => void scan("REUNE-NOT-A-REAL-PASS")}
            >
              <AlertTriangle size={14} /> Test an invalid code
            </button>
          </div>
        </section>

        <aside className="scan-side">
          <div className={cn("scan-result", result ? `scan-result-${result.result}` : "scan-result-idle")}>
            {!result ? (
              <div className="scan-result-idle-body">
                <span className="scan-result-idle-icon">
                  <QrCode size={34} />
                </span>
                <Badge tone="outline">Ready</Badge>
                <h2>Waiting for a pass</h2>
                <p>
                  Point the scanner at a ticket QR or type the code. Each pass can
                  be admitted once.
                </p>
                {nextEvent && (
                  <div className="scan-next-event">
                    <span>Next up</span>
                    <strong>{nextEvent.title}</strong>
                    <small>
                      {formatDate(nextEvent.startsAt)} · {formatTime(nextEvent.startsAt)}
                    </small>
                  </div>
                )}
              </div>
            ) : result.result === "valid" ? (
              <div className="scan-result-body">
                <span className="scan-result-icon scan-result-icon-valid">
                  <Check size={36} />
                </span>
                <span className="scan-result-kicker">Admitted</span>
                <h2>Welcome in.</h2>
                <p>{result.reason ?? "Pass is valid and has been checked in."}</p>
                <div className="scan-pass-card">
                  <div className="scan-pass-person">
                    <span className="scan-pass-avatar">
                      {result.ticket?.holderName
                        .split(" ")
                        .slice(0, 2)
                        .map((part) => part[0]?.toUpperCase())
                        .join("")}
                    </span>
                    <span>
                      <strong>{result.ticket?.holderName ?? "Guest"}</strong>
                      <small>{result.ticket?.holderEmail}</small>
                    </span>
                  </div>
                  <div className="scan-pass-rows">
                    <span>
                      <Ticket size={14} /> {typeName ?? "Ticket"}
                    </span>
                    <span>
                      <Calendar size={14} /> {resultEvent?.title ?? "Event"}
                    </span>
                    <span>
                      <Clock size={14} /> Checked in at {formatTime(result.scannedAt)}
                    </span>
                    <span>
                      <Shield size={14} /> {result.ticket?.code}
                    </span>
                  </div>
                </div>
                <Button variant="primary" size="lg" block onClick={reset}>
                  Scan next pass <ArrowRight size={17} />
                </Button>
              </div>
            ) : result.result === "already" ? (
              <div className="scan-result-body">
                <span className="scan-result-icon scan-result-icon-already">
                  <Clock size={36} />
                </span>
                <span className="scan-result-kicker">Already used</span>
                <h2>Already scanned.</h2>
                <p>{result.reason ?? "This pass has already been admitted."}</p>
                <div className="scan-pass-card">
                  <div className="scan-pass-person">
                    <span className="scan-pass-avatar">
                      {result.ticket?.holderName
                        .split(" ")
                        .slice(0, 2)
                        .map((part) => part[0]?.toUpperCase())
                        .join("")}
                    </span>
                    <span>
                      <strong>{result.ticket?.holderName ?? "Guest"}</strong>
                      <small>{result.ticket?.holderEmail}</small>
                    </span>
                  </div>
                  <div className="scan-pass-rows">
                    <span>
                      <Calendar size={14} /> {resultEvent?.title ?? "Event"}
                    </span>
                    <span>
                      <Clock size={14} />{" "}
                      {result.ticket?.checkedInAt
                        ? `First scanned at ${formatTime(result.ticket.checkedInAt)}`
                        : "Previously admitted"}
                    </span>
                    <span>
                      <Shield size={14} /> {result.ticket?.code}
                    </span>
                  </div>
                </div>
                <Button variant="dark" size="lg" block onClick={reset}>
                  Scan another pass <ArrowRight size={17} />
                </Button>
              </div>
            ) : (
              <div className="scan-result-body">
                <span className="scan-result-icon scan-result-icon-invalid">
                  <AlertTriangle size={36} />
                </span>
                <span className="scan-result-kicker">Invalid</span>
                <h2>Not admitted.</h2>
                <p>{result.reason ?? "This pass is not valid for admission."}</p>
                <div className="scan-pass-card scan-pass-card-invalid">
                  <div className="scan-pass-rows">
                    <span>
                      <Close size={14} /> Ticket could not be validated
                    </span>
                    {result.ticket && (
                      <>
                        <span>
                          <User size={14} /> {result.ticket.holderName}
                        </span>
                        <span>
                          <Calendar size={14} /> {resultEvent?.title ?? "Unknown event"}
                        </span>
                        <span>
                          <Shield size={14} /> {result.ticket.code}
                        </span>
                      </>
                    )}
                  </div>
                </div>
                <Button variant="primary" size="lg" block onClick={reset}>
                  Try again <ArrowRight size={17} />
                </Button>
              </div>
            )}
          </div>

          <div className="scan-history">
            <div className="scan-history-head">
              <h3>Recent scans</h3>
              <Badge tone="outline">{history.length}</Badge>
            </div>
            {history.length === 0 ? (
              <p className="scan-history-empty">Scans from this session will appear here.</p>
            ) : (
              <div className="scan-history-list">
                {history.map((entry) => (
                  <div key={entry.id} className={cn("scan-history-row", `scan-history-${entry.result}`)}>
                    <span className="scan-history-dot" />
                    <div>
                      <strong>{entry.name}</strong>
                      <small>{entry.code}</small>
                    </div>
                    <span className="scan-history-time">{formatTime(entry.at)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>
      </div>

      <footer className="scanner-foot">
        <span>
          <Shield size={14} /> Check-in · single-use admission
        </span>
        <span>
          <Users size={14} /> {history.filter((entry) => entry.result === "valid").length} admitted this session
        </span>
        <span>
          <Shield size={14} /> {shortAddress(user.id)} · staff session
        </span>
      </footer>
    </div>
  );
}
