import { useMemo, useState } from "react";

import {
  cn,
  formatCkb,
  formatDateLong,
  formatTime,
  isUpcoming,
  parseQuantity,
} from "../lib/format";
import { Link, useRouter } from "../router";
import { useApp } from "../store/AppStore";
import {
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  ChevronRight,
  Clock,
  Copy,
  MapPin,
  Minus,
  Plus,
  Shield,
  Sparkles,
  Ticket,
  Users,
} from "../components/Icons";
import { Avatar, Badge, Button, Card, EmptyState } from "../components/ui";

export function EventDetailPage({ slug }: { slug: string }) {
  const { findEventBySlug } = useApp();
  const { navigate } = useRouter();
  const event = findEventBySlug(slug);
  const [copied, setCopied] = useState(false);

  const firstAvailable = useMemo(
    () => event?.ticketTypes.find((type) => type.capacity - type.sold > 0),
    [event],
  );
  const [selectedId, setSelectedId] = useState<string | undefined>(firstAvailable?.id);
  const [quantity, setQuantity] = useState(1);

  if (!event) {
    return (
      <div className="narrow-page">
        <EmptyState
          icon={<Ticket size={30} />}
          title="Event not found"
          description="This event may have been removed or the link is incomplete."
          action={
            <Link to="/discover" className="btn btn-primary">
              Browse events
            </Link>
          }
        />
      </div>
    );
  }

  const selected =
    event.ticketTypes.find((type) => type.id === selectedId) ?? firstAvailable;
  const remaining = selected ? selected.capacity - selected.sold : 0;
  const maxQuantity = Math.min(Math.max(remaining, 1), 6);
  const total = selected ? selected.priceCkb * quantity : 0;
  const soldOut = event.ticketTypes.every((type) => type.capacity - type.sold <= 0);
  const past = !isUpcoming(event.startsAt) || event.status === "ENDED";

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const goCheckout = () => {
    if (!selected) return;
    navigate(
      `/checkout/${event.slug}?type=${encodeURIComponent(selected.id)}&qty=${quantity}`,
    );
  };

  const doorsOpen = new Date(new Date(event.startsAt).getTime() - 30 * 60_000).toISOString();
  const wrapUp = new Date(new Date(event.endsAt).getTime() - 30 * 60_000).toISOString();

  return (
    <div className="event-detail-page">
      <div className="detail-topbar">
        <Link to="/discover" className="back-link">
          <ArrowLeft size={17} /> Back to discover
        </Link>
        <div className="detail-topbar-actions">
          <button type="button" className="ghost-button" onClick={copyLink}>
            {copied ? <Check size={16} /> : <Copy size={16} />}
            {copied ? "Link copied" : "Copy link"}
          </button>
        </div>
      </div>

      <div className="detail-cover">
        <img src={event.coverUrl} alt="" />
        <div className="detail-cover-tags">
          <Badge tone={event.accent === "ink" ? "ink" : event.accent}>{event.category}</Badge>
          {past && <Badge tone="neutral">Past event</Badge>}
          {!past && event.status === "PUBLISHED" && <Badge tone="lime">On sale</Badge>}
        </div>
      </div>

      <div className="detail-grid">
        <main className="detail-main">
          <div className="detail-head">
            <h1>{event.title}</h1>
            <p className="detail-summary">{event.summary}</p>
            <div className="detail-meta">
              <span>
                <Calendar size={18} />
                <span>
                  <strong>{formatDateLong(event.startsAt)}</strong>
                  <small>
                    {formatTime(event.startsAt)} – {formatTime(event.endsAt)}
                  </small>
                </span>
              </span>
              <span>
                <MapPin size={18} />
                <span>
                  <strong>{event.venue}</strong>
                  <small>
                    {event.city}, {event.country}
                  </small>
                </span>
              </span>
              <span>
                <Users size={18} />
                <span>
                  <strong>Hosted by {event.organizer.name}</strong>
                  <small>{event.organizer.handle}</small>
                </span>
              </span>
            </div>
          </div>

          <div className="detail-organizer-card">
            <Avatar src={event.organizer.avatarUrl} name={event.organizer.name} size={48} />
            <div>
              <strong>{event.organizer.name}</strong>
              <span>
                {event.organizer.handle}
                {event.organizer.verified && (
                  <Badge tone="lime" className="verified-badge">
                    Verified
                  </Badge>
                )}
              </span>
            </div>
            <span className="organizer-events">Community organizer</span>
          </div>

          <section className="detail-section">
            <h2>About this event</h2>
            {event.description.split("\n\n").map((paragraph) => (
              <p key={paragraph.slice(0, 24)}>{paragraph}</p>
            ))}
          </section>

          <section className="detail-section">
            <h2>What to expect</h2>
            <div className="expect-grid">
              {[
                {
                  icon: <Users size={18} />,
                  title: "A real room",
                  body: "Small enough to meet people, big enough to feel alive.",
                },
                {
                  icon: <Clock size={18} />,
                  title: `${formatTime(doorsOpen)} doors`,
                  body: "Come early, settle in and grab a drink before we start.",
                },
                {
                  icon: <Sparkles size={18} />,
                  title: "Zero crypto homework",
                  body: "Your ticket just works. The chain stays out of your way.",
                },
              ].map((item) => (
                <div key={item.title} className="expect-item">
                  <span className="expect-icon">{item.icon}</span>
                  <div>
                    <strong>{item.title}</strong>
                    <p>{item.body}</p>
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="detail-section">
            <h2>Running order</h2>
            <ul className="agenda">
              <li>
                <span className="agenda-time">{formatTime(doorsOpen)}</span>
                <span>
                  <strong>Doors open</strong>
                  <small>Check in with your QR pass.</small>
                </span>
              </li>
              <li>
                <span className="agenda-time">{formatTime(event.startsAt)}</span>
                <span>
                  <strong>Main programme</strong>
                  <small>Talks, demos or the main session.</small>
                </span>
              </li>
              <li>
                <span className="agenda-time">{formatTime(wrapUp)}</span>
                <span>
                  <strong>Wrap &amp; mingle</strong>
                  <small>Stay for the hallway track.</small>
                </span>
              </li>
            </ul>
          </section>

          <section className="detail-section">
            <h2>Venue</h2>
            <Card className="venue-card">
              <div className="venue-map" aria-hidden="true">
                <MapPin size={26} />
                <span>{event.city}</span>
              </div>
              <div className="venue-body">
                <strong>{event.venue}</strong>
                <span>
                  {event.city}, {event.country}
                </span>
                <p>
                  Accessible venue · public transport nearby · exact directions
                  are sent with your ticket confirmation.
                </p>
              </div>
            </Card>
          </section>
        </main>

        <aside className="detail-aside">
          <Card className="ticket-panel">
            <div className="ticket-panel-head">
              <div>
                <span className="ticket-panel-eyebrow">
                  {past ? "Event finished" : soldOut ? "Sold out" : "Tickets"}
                </span>
                <strong className="ticket-panel-price">
                  {soldOut
                    ? "Sold out"
                    : selected
                      ? selected.priceCkb === 0
                        ? "Free"
                        : formatCkb(selected.priceCkb)
                      : "—"}
                </strong>
              </div>
              {!soldOut && (
                <Badge tone="lime">
                  {event.ticketTypes.reduce(
                    (totalRemaining, type) =>
                      totalRemaining + Math.max(0, type.capacity - type.sold),
                    0,
                  )}{" "}
                  left
                </Badge>
              )}
            </div>

            {soldOut || past ? (
              <p className="ticket-panel-note">
                {past
                  ? "This event has already happened. Check out what else is coming up."
                  : "Every ticket type is currently sold out."}
              </p>
            ) : (
              <>
                <div className="ticket-type-list">
                  {event.ticketTypes.map((type) => {
                    const typeRemaining = type.capacity - type.sold;
                    const disabled = typeRemaining <= 0;
                    return (
                      <label
                        key={type.id}
                        className={cn(
                          "ticket-type",
                          selected?.id === type.id && "ticket-type-selected",
                          disabled && "ticket-type-disabled",
                        )}
                      >
                        <input
                          type="radio"
                          name="ticket-type"
                          value={type.id}
                          checked={selected?.id === type.id}
                          disabled={disabled}
                          onChange={() => {
                            setSelectedId(type.id);
                            setQuantity(1);
                          }}
                        />
                        <span className="ticket-type-body">
                          <span className="ticket-type-top">
                            <strong>{type.name}</strong>
                            <span>{type.priceCkb === 0 ? "Free" : formatCkb(type.priceCkb)}</span>
                          </span>
                          <small>{type.description}</small>
                          {type.perks.length > 0 && (
                            <ul className="ticket-perks">
                              {type.perks.map((perk) => (
                                <li key={perk}>
                                  <Check size={13} /> {perk}
                                </li>
                              ))}
                            </ul>
                          )}
                          <span className="ticket-type-remaining">
                            {disabled
                              ? "Sold out"
                              : typeRemaining <= 12
                                ? `Only ${typeRemaining} left`
                                : `${typeRemaining} available`}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>

                <div className="quantity-row">
                  <span>Quantity</span>
                  <div className="stepper">
                    <button
                      type="button"
                      aria-label="Decrease quantity"
                      onClick={() => setQuantity((value) => parseQuantity(String(value - 1), maxQuantity))}
                      disabled={quantity <= 1}
                    >
                      <Minus size={15} />
                    </button>
                    <span>{quantity}</span>
                    <button
                      type="button"
                      aria-label="Increase quantity"
                      onClick={() => setQuantity((value) => parseQuantity(String(value + 1), maxQuantity))}
                      disabled={quantity >= maxQuantity}
                    >
                      <Plus size={15} />
                    </button>
                  </div>
                </div>

                <div className="ticket-total">
                  <span>Total</span>
                  <strong>{total === 0 ? "Free" : formatCkb(total)}</strong>
                </div>
                <p className="ticket-fee-note">No service fee. Price shown is what you pay.</p>

                <Button variant="primary" size="lg" block onClick={goCheckout}>
                  Get tickets <ArrowRight size={18} />
                </Button>
              </>
            )}

            <div className="ticket-assurance">
              <Shield size={16} />
              <span>Secure checkout · ticket delivered instantly to your wallet</span>
            </div>
          </Card>

          <Card className="aside-note">
            <h3>Good to know</h3>
            <ul>
              <li>
                <ChevronRight size={15} /> Tickets are tied to your wallet, not a screenshot.
              </li>
              <li>
                <ChevronRight size={15} /> Free transfers until 24 hours before doors.
              </li>
              <li>
                <ChevronRight size={15} /> Full refund if the organizer cancels.
              </li>
            </ul>
          </Card>
        </aside>
      </div>
    </div>
  );
}
