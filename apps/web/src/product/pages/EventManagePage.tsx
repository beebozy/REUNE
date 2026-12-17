import { useMemo, useState } from "react";

import {
  cn,
  formatCkb,
  formatDateLong,
  formatNumber,
  formatTime,
  isUpcoming,
  percent,
} from "../lib/format";
import type { EventStatus } from "../lib/types";
import { Link } from "../router";
import { useApp } from "../store/AppStore";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  Clock,
  Copy,
  Edit,
  Eye,
  MapPin,
  QrCode,
  Scan,
  Sparkles,
  Ticket,
  TrendingUp,
  Users,
} from "../components/Icons";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  Progress,
  StatCard,
} from "../components/ui";

const statusTone: Record<string, "lime" | "coral" | "neutral" | "warn" | "ink"> = {
  PUBLISHED: "lime",
  DRAFT: "neutral",
  CANCELLED: "warn",
  ENDED: "ink",
};

export function EventManagePage({ eventId }: { eventId: string }) {
  const {
    user,
    organizerToken,
    findEventById,
    tickets,
    setEventStatus,
    setOrganizerEventStatus,
    loginDemo,
  } = useApp();
  const event = findEventById(eventId);
  const [query, setQuery] = useState("");
  const [copied, setCopied] = useState(false);

  const eventTickets = useMemo(
    () => tickets.filter((ticket) => ticket.eventId === eventId),
    [tickets, eventId],
  );

  if (!user) {
    return (
      <div className="app-page narrow-page">
        <EmptyState
          icon={<Calendar size={30} />}
          title="Sign in to manage this event"
          description="Creator tools are available to event creator accounts."
          action={
            <Link to={`/login?role=creator&next=/dashboard/events/${eventId}/manage`} className="btn btn-primary">
              Log in as creator
            </Link>
          }
        />
      </div>
    );
  }

  if (user.role !== "creator") {
    return (
      <div className="app-page narrow-page">
        <EmptyState
          icon={<Sparkles size={30} />}
          title="Switch to a creator account"
          description="Open the creator demo to manage events, inventory and attendees."
          action={<Button onClick={() => loginDemo("creator")}>Open creator demo</Button>}
        />
      </div>
    );
  }

  if (!event) {
    return (
      <div className="app-page narrow-page">
        <EmptyState
          icon={<Calendar size={30} />}
          title="Event not found"
          description="It may have been deleted, or the link is incomplete."
          action={
            <Link to="/dashboard" className="btn btn-primary">
              Back to dashboard
            </Link>
          }
        />
      </div>
    );
  }

  if (event.organizerId !== user.id) {
    return (
      <div className="app-page narrow-page">
        <EmptyState
          icon={<AlertTriangle size={30} />}
          title="You do not manage this event"
          description="Only the organizer who created an event can manage it."
          action={
            <Link to="/dashboard" className="btn btn-primary">
              Back to my events
            </Link>
          }
        />
      </div>
    );
  }

  const sold = event.ticketTypes.reduce((total, type) => total + type.sold, 0);
  const capacity = event.ticketTypes.reduce((total, type) => total + type.capacity, 0);
  const revenue = event.ticketTypes.reduce(
    (total, type) => total + type.sold * type.priceCkb,
    0,
  );
  const checkedIn = eventTickets.filter((ticket) => ticket.status === "CHECKED_IN").length;
  const past = !isUpcoming(event.startsAt) || event.status === "ENDED";

  const filteredTickets = eventTickets
    .filter((ticket) => {
      const needle = query.trim().toLowerCase();
      if (!needle) return true;
      return [ticket.holderName, ticket.holderEmail, ticket.code]
        .join(" ")
        .toLowerCase()
        .includes(needle);
    })
    .sort((a, b) => +new Date(b.purchasedAt) - +new Date(a.purchasedAt));

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/events/${event.slug}`);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const changeStatus = async (nextStatus: EventStatus) => {
    try {
      if (organizerToken) {
        await setOrganizerEventStatus(event.id, nextStatus);
      } else {
        setEventStatus(event.id, nextStatus);
      }
    } catch (error) {
      window.alert(
        error instanceof Error ? error.message : "Could not update event status.",
      );
    }
  };

  const cancelEvent = () => {
    if (
      window.confirm(
        "Cancel this event? It will be hidden from discovery and marked cancelled. Attendee records are kept.",
      )
    ) {
      void changeStatus("CANCELLED");
    }
  };

  return (
    <div className="app-page manage-page">
      <div className="app-topbar">
        <Link to="/dashboard" className="back-link">
          <ArrowLeft size={17} /> Dashboard
        </Link>
        <div className="app-topbar-actions">
          <Link to={`/dashboard/events/${event.id}/edit`} className="btn btn-outline btn-sm">
            <Edit size={15} /> Edit event
          </Link>
          <Link to={`/events/${event.slug}`} className="btn btn-outline btn-sm">
            <Eye size={15} /> Public page
          </Link>
        </div>
      </div>

      <section className="manage-hero">
        <div className="manage-hero-cover">
          <img src={event.coverUrl} alt="" />
          <span className="manage-hero-cover-badge">
            <Badge tone={statusTone[event.status] ?? "neutral"}>{event.status}</Badge>
          </span>
        </div>
        <div className="manage-hero-copy">
          <span className="eyebrow">
            <Sparkles size={13} /> {event.category}
          </span>
          <h1>{event.title}</h1>
          <p className="manage-hero-summary">{event.summary}</p>
          <div className="manage-hero-meta">
            <span>
              <Calendar size={16} /> {formatDateLong(event.startsAt)} · {formatTime(event.startsAt)}
            </span>
            <span>
              <MapPin size={16} /> {event.venue}, {event.city}
            </span>
            <span>
              <Users size={16} /> {formatNumber(sold)} of {formatNumber(capacity)} tickets sold
            </span>
          </div>
          <div className="manage-hero-actions">
            <Link to={`/scan?event=${event.id}`} className="btn btn-primary">
              <Scan size={17} /> Open scanner
            </Link>
            <button type="button" className="btn btn-outline" onClick={copyLink}>
              {copied ? <Check size={16} /> : <Copy size={16} />}
              {copied ? "Link copied" : "Copy event link"}
            </button>
          </div>
        </div>
      </section>

      <div className="stat-grid">
        <StatCard
          label="Tickets sold"
          value={formatNumber(sold)}
          hint={`${formatNumber(Math.max(0, capacity - sold))} remaining`}
          icon={<Ticket size={18} />}
          tone="lime"
        />
        <StatCard
          label="Revenue"
          value={formatCkb(revenue)}
          hint="Ticket sales only"
          icon={<TrendingUp size={18} />}
          tone="coral"
        />
        <StatCard
          label="Checked in"
          value={formatNumber(checkedIn)}
          hint={sold > 0 ? `${percent(checkedIn, sold)}% of sold` : "No scans yet"}
          icon={<Scan size={18} />}
          tone="ink"
        />
        <StatCard
          label="Capacity used"
          value={`${percent(sold, capacity)}%`}
          hint={`${formatNumber(capacity)} total seats`}
          icon={<Users size={18} />}
          tone="plain"
        />
      </div>

      <div className="manage-grid">
        <main className="manage-main">
          <Card className="manage-card">
            <div className="manage-card-head">
              <div>
                <h2>Ticket types &amp; inventory</h2>
                <p>Live inventory, pricing and revenue by tier.</p>
              </div>
              <Badge tone="outline">{event.ticketTypes.length} types</Badge>
            </div>

            <div className="tt-table">
              <div className="tt-table-head">
                <span>Ticket</span>
                <span>Price</span>
                <span>Sold</span>
                <span>Revenue</span>
              </div>
              {event.ticketTypes.map((type) => {
                const typeRemaining = Math.max(0, type.capacity - type.sold);
                return (
                  <div key={type.id} className="tt-table-row">
                    <div className="tt-table-ticket">
                      <strong>{type.name}</strong>
                      <span>{type.description || "No description"}</span>
                      <div className="tt-table-progress">
                        <Progress
                          value={percent(type.sold, type.capacity)}
                          tone={typeRemaining === 0 ? "coral" : "lime"}
                        />
                        <small>
                          {formatNumber(type.sold)} / {formatNumber(type.capacity)} ·{" "}
                          {typeRemaining === 0 ? "Sold out" : `${formatNumber(typeRemaining)} left`}
                        </small>
                      </div>
                    </div>
                    <span className="tt-table-cell">
                      {type.priceCkb === 0 ? "Free" : formatCkb(type.priceCkb)}
                    </span>
                    <span className="tt-table-cell">{formatNumber(type.sold)}</span>
                    <span className="tt-table-cell">
                      {type.sold * type.priceCkb === 0
                        ? "—"
                        : formatCkb(type.sold * type.priceCkb)}
                    </span>
                  </div>
                );
              })}
            </div>
          </Card>

          <Card className="manage-card">
            <div className="manage-card-head">
              <div>
                <h2>Attendees</h2>
                <p>
                  {eventTickets.length === 0
                    ? "Tickets appear here as soon as someone checks out."
                    : `${formatNumber(eventTickets.length)} sample passes in this workspace.`}
                </p>
              </div>
              <div className="manage-attendee-search">
                <Input
                  value={query}
                  onChange={(input) => setQuery(input.target.value)}
                  placeholder="Search name, email or code"
                  aria-label="Search attendees"
                />
              </div>
            </div>

            {filteredTickets.length === 0 ? (
              <div className="manage-attendee-empty">
                <Ticket size={24} />
                <strong>{eventTickets.length === 0 ? "No attendees yet" : "No matching attendees"}</strong>
                <span>
                  {eventTickets.length === 0
                    ? "Share the event link or run the demo attendee checkout to generate a pass."
                    : "Try a different name, email or ticket code."}
                </span>
              </div>
            ) : (
              <div className="attendee-table">
                <div className="attendee-head">
                  <span>Attendee</span>
                  <span>Ticket</span>
                  <span>Status</span>
                  <span>Code</span>
                </div>
                {filteredTickets.map((ticket) => {
                  const type = event.ticketTypes.find(
                    (entry) => entry.id === ticket.ticketTypeId,
                  );
                  return (
                    <div key={ticket.id} className="attendee-row">
                      <div className="attendee-person">
                        <span className="attendee-avatar">
                          {ticket.holderName
                            .split(" ")
                            .slice(0, 2)
                            .map((part) => part[0]?.toUpperCase())
                            .join("")}
                        </span>
                        <span>
                          <strong>{ticket.holderName}</strong>
                          <small>{ticket.holderEmail}</small>
                        </span>
                      </div>
                      <span className="attendee-type">{type?.name ?? "Ticket"}</span>
                      <span>
                        <Badge
                          tone={
                            ticket.status === "CHECKED_IN" || ticket.status === "ISSUING"
                              ? "neutral"
                              : ticket.status === "VOID"
                                ? "warn"
                                : "lime"
                          }
                        >
                          {ticket.status === "CHECKED_IN"
                            ? "Checked in"
                            : ticket.status === "ISSUING"
                              ? "Issuing"
                              : ticket.status}
                        </Badge>
                      </span>
                      <span className="attendee-code">
                        <code>{ticket.code}</code>
                        <Link to={`/tickets/${ticket.id}`} aria-label="View pass">
                          <QrCode size={15} />
                        </Link>
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </main>

        <aside className="manage-aside">
          <Card className="manage-side-card">
            <div className="manage-side-head">
              <h3>Event status</h3>
              <Badge tone={statusTone[event.status] ?? "neutral"}>{event.status}</Badge>
            </div>
            <p className="manage-side-note">
              {event.status === "PUBLISHED"
                ? "This event is live in discovery and accepting orders."
                : event.status === "DRAFT"
                  ? "Drafts are hidden from discovery. Publish when the details are ready."
                  : "This event is no longer selling tickets."}
            </p>
            {event.status === "DRAFT" && (
              <Button
                variant="primary"
                block
                onClick={() => void changeStatus("PUBLISHED")}
              >
                Publish event <ArrowRight size={16} />
              </Button>
            )}
            {event.status === "PUBLISHED" && (
              <Button
                variant="soft"
                block
                onClick={() => void changeStatus("DRAFT")}
              >
                Unpublish to draft
              </Button>
            )}
            {event.status !== "CANCELLED" && event.status !== "ENDED" && (
              <button type="button" className="manage-cancel" onClick={cancelEvent}>
                <AlertTriangle size={14} /> Cancel event
              </button>
            )}
          </Card>

          <Card className="manage-side-card">
            <h3>Event overview</h3>
            <div className="manage-overview">
              <div>
                <Calendar size={16} />
                <span>
                  <small>Starts</small>
                  <strong>{formatDateLong(event.startsAt)}</strong>
                  <em>{formatTime(event.startsAt)}</em>
                </span>
              </div>
              <div>
                <Clock size={16} />
                <span>
                  <small>Ends</small>
                  <strong>{formatDateLong(event.endsAt)}</strong>
                  <em>{formatTime(event.endsAt)}</em>
                </span>
              </div>
              <div>
                <MapPin size={16} />
                <span>
                  <small>Venue</small>
                  <strong>{event.venue}</strong>
                  <em>
                    {event.city}, {event.country}
                  </em>
                </span>
              </div>
            </div>
            <Link to={`/dashboard/events/${event.id}/edit`} className="btn btn-outline btn-block">
              <Edit size={15} /> Edit details
            </Link>
          </Card>

          <Card className="manage-side-card manage-side-scan">
            <span className="manage-side-scan-icon">
              <Scan size={22} />
            </span>
            <h3>Door check-in</h3>
            <p>
              Open the dark scanner on the door phone. Valid, invalid and
              already-used passes each get a clear state.
            </p>
            <Link to={`/scan?event=${event.id}`} className="btn btn-primary btn-block">
              Open scanner <ArrowRight size={16} />
            </Link>
            {past && (
              <span className="manage-side-footnote">
                This event is in the past. Scans are for record only.
              </span>
            )}
          </Card>
        </aside>
      </div>
    </div>
  );
}
