import { useMemo, useState } from "react";

import {
  cn,
  formatCkb,
  formatDate,
  formatNumber,
  formatTime,
  isUpcoming,
  percent,
} from "../lib/format";
import { Link } from "../router";
import { useApp } from "../store/AppStore";
import {
  ArrowRight,
  Calendar,
  Chart,
  Check,
  Clock,
  Compass,
  Copy,
  Edit,
  Eye,
  MapPin,
  Plus,
  Scan,
  Sparkles,
  Ticket,
  TrendingUp,
  Users,
  Wallet,
  Zap,
} from "../components/Icons";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Progress,
  StatCard,
  Tabs,
} from "../components/ui";

const statusTone: Record<string, "lime" | "coral" | "neutral" | "warn" | "ink"> = {
  PUBLISHED: "lime",
  DRAFT: "neutral",
  CANCELLED: "warn",
  ENDED: "ink",
};

const orderTone: Record<string, "lime" | "coral" | "neutral" | "warn"> = {
  ISSUED: "lime",
  PAID: "coral",
  PENDING: "neutral",
};

export function DashboardPage() {
  const {
    user,
    organizerToken,
    myEvents,
    tickets,
    orders,
    loginDemo,
    setEventStatus,
    setOrganizerEventStatus,
  } = useApp();
  const [tab, setTab] = useState("all");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const eventIds = useMemo(() => new Set(myEvents.map((event) => event.id)), [myEvents]);

  const eventTickets = useMemo(
    () => tickets.filter((ticket) => eventIds.has(ticket.eventId)),
    [tickets, eventIds],
  );

  const recentOrders = useMemo(
    () => orders.filter((order) => eventIds.has(order.eventId)).slice(0, 6),
    [orders, eventIds],
  );

  if (!user) {
    return (
      <div className="app-page narrow-page">
        <EmptyState
          icon={<Chart size={30} />}
          title="Creator tools need a sign-in"
          description="Log in as an event creator to manage events, inventory, sales and check-in."
          action={
            <div className="inline-actions">
              <Link to="/login?role=creator&next=/dashboard" className="btn btn-primary">
                Log in
              </Link>
              <Link to="/signup?role=creator" className="btn btn-outline">
                Join as a creator
              </Link>
            </div>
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
          title="This is the creator workspace"
          description="Your account is set up as an attendee. Switch to the demo creator to explore event management, or keep discovering events."
          action={
            <div className="inline-actions">
              <Button
                variant="primary"
                onClick={() => loginDemo("creator")}
              >
                Try the creator demo
              </Button>
              <Link to="/wallet" className="btn btn-outline">
                Back to my wallet
              </Link>
            </div>
          }
        />
      </div>
    );
  }

  const sold = myEvents.reduce(
    (total, event) => total + event.ticketTypes.reduce((sum, type) => sum + type.sold, 0),
    0,
  );
  const capacity = myEvents.reduce(
    (total, event) =>
      total + event.ticketTypes.reduce((sum, type) => sum + type.capacity, 0),
    0,
  );
  const revenue = myEvents.reduce(
    (total, event) =>
      total +
      event.ticketTypes.reduce((sum, type) => sum + type.sold * type.priceCkb, 0),
    0,
  );
  const checkedIn = eventTickets.filter((ticket) => ticket.status === "CHECKED_IN").length;
  const live = myEvents.filter(
    (event) => event.status === "PUBLISHED" && isUpcoming(event.startsAt),
  ).length;

  const visibleEvents = myEvents
    .filter((event) => {
      if (tab === "live") return event.status === "PUBLISHED";
      if (tab === "draft") return event.status === "DRAFT";
      if (tab === "past") return event.status === "ENDED" || !isUpcoming(event.startsAt);
      return true;
    })
    .sort((a, b) => {
      const weight = (status: string) =>
        status === "PUBLISHED" ? 0 : status === "DRAFT" ? 1 : 2;
      const byStatus = weight(a.status) - weight(b.status);
      if (byStatus !== 0) return byStatus;
      return +new Date(a.startsAt) - +new Date(b.startsAt);
    });

  const publishEvent = async (id: string) => {
    try {
      if (organizerToken) {
        await setOrganizerEventStatus(id, "PUBLISHED");
      } else {
        setEventStatus(id, "PUBLISHED");
      }
    } catch (error) {
      window.alert(
        error instanceof Error ? error.message : "Could not publish the event.",
      );
    }
  };

  const copyLink = async (slug: string, id: string) => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/events/${slug}`);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1600);
    } catch {
      setCopiedId(null);
    }
  };

  const firstName = user.name.split(" ")[0];

  return (
    <div className="app-page dashboard-page">
      <section className="dash-hero">
        <div>
          <span className="eyebrow">
            <Chart size={13} /> Creator workspace
          </span>
          <h1>Good to see you, {firstName}.</h1>
          <p>
            Here is how your rooms are filling up. Create an event, tune your
            inventory and scan people in from one place.
          </p>
          <div className="dash-hero-actions">
            <Link to="/dashboard/events/new" className="btn btn-primary">
              <Plus size={17} /> Create event
            </Link>
            <Link to="/scan" className="btn btn-dark">
              <Scan size={17} /> Open scanner
            </Link>
          </div>
        </div>
        <div className="dash-hero-side">
          <div className="dash-hero-badge">
            <Zap size={18} />
            <div>
              <strong>{live} live {live === 1 ? "event" : "events"}</strong>
              <span>Settling through Fiber</span>
            </div>
          </div>
          <div className="dash-hero-mini">
            <span>Next event</span>
            {myEvents
              .filter((event) => event.status === "PUBLISHED" && isUpcoming(event.startsAt))
              .sort((a, b) => +new Date(a.startsAt) - +new Date(b.startsAt))
              .slice(0, 1)
              .map((event) => (
                <strong key={event.id}>
                  {event.title}
                  <small>
                    {formatDate(event.startsAt)} · {event.city}
                  </small>
                </strong>
              ))}
          </div>
        </div>
      </section>

      <div className="demo-notice">
        <Sparkles size={16} />
        <p>
          {organizerToken ? (
            <>
              <strong>Creator workspace is connected to the live backend.</strong>{" "}
              Events you create or edit here are stored in PostgreSQL and appear
              in public discovery when published.
            </>
          ) : (
            <>
              <strong>Creator workspace is running on local demo data.</strong>{" "}
              Sales, attendees and payouts are simulated in your browser so you
              can explore the full flow without moving funds.
            </>
          )}
        </p>
      </div>

      <div className="stat-grid">
        <StatCard
          label="Tickets sold"
          value={formatNumber(sold)}
          hint={`${formatNumber(capacity - sold)} still available`}
          icon={<Ticket size={18} />}
          tone="lime"
        />
        <StatCard
          label="Ticket revenue"
          value={formatCkb(revenue)}
          hint="Net of fees"
          icon={<TrendingUp size={18} />}
          tone="coral"
        />
        <StatCard
          label="Checked in"
          value={formatNumber(checkedIn)}
          hint={sold > 0 ? `${percent(checkedIn, sold)}% of sold tickets` : "No scans yet"}
          icon={<Scan size={18} />}
          tone="ink"
        />
        <StatCard
          label="Live events"
          value={formatNumber(live)}
          hint={`${myEvents.length} total in workspace`}
          icon={<Calendar size={18} />}
          tone="plain"
        />
      </div>

      <div className="dash-grid">
        <section className="dash-events">
          <div className="dash-section-head">
            <div>
              <h2>Your events</h2>
              <p>Everything you are building, in one list.</p>
            </div>
            <Tabs
              tabs={[
                { id: "all", label: "All", count: myEvents.length },
                { id: "live", label: "Live" },
                { id: "draft", label: "Drafts" },
                { id: "past", label: "Past" },
              ]}
              active={tab}
              onChange={setTab}
            />
          </div>

          {visibleEvents.length === 0 ? (
            <EmptyState
              icon={<Calendar size={28} />}
              title="Nothing here yet"
              description="Create your first event and it will show up in this workspace."
              action={
                <Link to="/dashboard/events/new" className="btn btn-primary">
                  <Plus size={16} /> Create event
                </Link>
              }
            />
          ) : (
            <div className="dash-event-list">
              {visibleEvents.map((event) => {
                const eventSold = event.ticketTypes.reduce((sum, type) => sum + type.sold, 0);
                const eventCapacity = event.ticketTypes.reduce(
                  (sum, type) => sum + type.capacity,
                  0,
                );
                const eventRevenue = event.ticketTypes.reduce(
                  (sum, type) => sum + type.sold * type.priceCkb,
                  0,
                );
                return (
                  <article key={event.id} className="dash-event-row">
                    <div className="dash-event-cover">
                      <img src={event.coverUrl} alt="" />
                      <span className="dash-event-date">
                        {formatDate(event.startsAt)}
                      </span>
                    </div>

                    <div className="dash-event-body">
                      <div className="dash-event-top">
                        <Badge tone={statusTone[event.status] ?? "neutral"}>
                          {event.status}
                        </Badge>
                        <span className="dash-event-category">{event.category}</span>
                      </div>
                      <h3>{event.title}</h3>
                      <div className="dash-event-meta">
                        <span>
                          <MapPin size={14} /> {event.venue}, {event.city}
                        </span>
                        <span>
                          <Clock size={14} /> {formatTime(event.startsAt)}
                        </span>
                      </div>
                      <div className="dash-event-progress">
                        <Progress
                          value={percent(eventSold, eventCapacity)}
                          tone={event.status === "DRAFT" ? "coral" : "lime"}
                        />
                        <span>
                          {formatNumber(eventSold)} / {formatNumber(eventCapacity)} sold
                          <em>· {eventRevenue === 0 ? "No revenue yet" : formatCkb(eventRevenue)}</em>
                        </span>
                      </div>
                    </div>

                    <div className="dash-event-actions">
                      <Link
                        to={`/dashboard/events/${event.id}/manage`}
                        className="btn btn-dark btn-sm"
                      >
                        Manage <ArrowRight size={15} />
                      </Link>
                      <div className="dash-event-icon-row">
                        <Link
                          to={`/dashboard/events/${event.id}/edit`}
                          className="icon-button"
                          aria-label={`Edit ${event.title}`}
                          title="Edit event"
                        >
                          <Edit size={16} />
                        </Link>
                        <Link
                          to={`/events/${event.slug}`}
                          className="icon-button"
                          aria-label={`View ${event.title}`}
                          title="View public page"
                        >
                          <Eye size={16} />
                        </Link>
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={`Copy link to ${event.title}`}
                          title="Copy public link"
                          onClick={() => copyLink(event.slug, event.id)}
                        >
                          {copiedId === event.id ? <Check size={16} /> : <Copy size={16} />}
                        </button>
                      </div>
                      {event.status === "DRAFT" && (
                        <button
                          type="button"
                          className="dash-publish"
                          onClick={() => void publishEvent(event.id)}
                        >
                          Publish now
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        <aside className="dash-aside">
          <Card className="dash-aside-card">
            <div className="dash-aside-head">
              <h3>Quick actions</h3>
              <Sparkles size={16} />
            </div>
            <Link to="/dashboard/events/new" className="dash-quick-link">
              <span className="dash-quick-icon dash-quick-lime">
                <Plus size={17} />
              </span>
              <span>
                <strong>Create an event</strong>
                <small>Draft it, price it, publish it.</small>
              </span>
              <ArrowRight size={15} />
            </Link>
            <Link to="/scan" className="dash-quick-link">
              <span className="dash-quick-icon dash-quick-coral">
                <Scan size={17} />
              </span>
              <span>
                <strong>Check people in</strong>
                <small>Open the door scanner.</small>
              </span>
              <ArrowRight size={15} />
            </Link>
            <Link to="/discover" className="dash-quick-link">
              <span className="dash-quick-icon dash-quick-ink">
                <Compass size={17} />
              </span>
              <span>
                <strong>Browse the marketplace</strong>
                <small>See what else is happening.</small>
              </span>
              <ArrowRight size={15} />
            </Link>
          </Card>

          <Card className="dash-aside-card">
            <div className="dash-aside-head">
              <h3>Recent orders</h3>
              <Badge tone="outline">{recentOrders.length}</Badge>
            </div>
            {recentOrders.length === 0 ? (
              <p className="dash-empty-note">
                Orders will appear here after an attendee checks out. The demo
                attendee flow creates a live order you can follow.
              </p>
            ) : (
              <div className="dash-orders">
                {recentOrders.map((order) => {
                  const event = myEvents.find((item) => item.id === order.eventId);
                  return (
                    <div key={order.id} className="dash-order">
                      <span className="dash-order-dot" />
                      <div>
                        <strong>{order.holderName}</strong>
                        <span>
                          {event?.title ?? "Event"} · {order.quantity} ×{" "}
                          {order.unitPriceCkb === 0 ? "Free" : formatCkb(order.unitPriceCkb)}
                        </span>
                      </div>
                      <Badge tone={orderTone[order.status] ?? "neutral"}>{order.status}</Badge>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>

          <Card className="dash-settlement">
            <div className="dash-settlement-head">
              <span className="dash-settlement-icon">
                <Wallet size={18} />
              </span>
              <div>
                <strong>Payouts</strong>
                <span>Fiber settlement</span>
              </div>
            </div>
            <div className="dash-settlement-value">{formatCkb(revenue)}</div>
            <p>
              Ticket sales settle to the merchant node, then reconcile against
              issued tickets. No keys are stored in the app.
            </p>
            <div className="dash-settlement-foot">
              <Badge tone="lime">
                <Check size={12} /> Reconciled
              </Badge>
              <span>{formatNumber(sold)} tickets</span>
            </div>
          </Card>
        </aside>
      </div>
    </div>
  );
}
