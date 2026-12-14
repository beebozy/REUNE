import { useState } from "react";

import { cn, formatCkb, formatDate, formatTime } from "../lib/format";
import type { EventItem } from "../lib/types";
import { Link } from "../router";
import { Calendar, MapPin } from "./Icons";
import { Avatar, Badge } from "./ui";

const MONTH = new Intl.DateTimeFormat("en-US", { month: "short" });
const DAY = new Intl.DateTimeFormat("en-US", { day: "numeric" });

export function eventPriceLabel(event: EventItem): string {
  const prices = event.ticketTypes.map((type) => type.priceCkb);
  if (prices.length === 0) return "—";
  const min = Math.min(...prices);
  if (min === 0) return "Free";
  return `from ${formatCkb(min)}`;
}

export function eventRemaining(event: EventItem): number {
  return event.ticketTypes.reduce(
    (total, type) => total + Math.max(0, type.capacity - type.sold),
    0,
  );
}

export function EventCard({
  event,
  variant = "grid",
}: {
  event: EventItem;
  variant?: "grid" | "row";
}) {
  const [imageFailed, setImageFailed] = useState(false);
  const soldOut = eventRemaining(event) < 1;
  const start = new Date(event.startsAt);
  const almostGone =
    !soldOut &&
    event.ticketTypes.some(
      (type) => type.capacity - type.sold > 0 && type.capacity - type.sold <= 12,
    );

  return (
    <Link to={`/events/${event.slug}`} className={cn("event-card", `event-card-${variant}`)}>
      <div className="event-cover">
        {imageFailed ? (
          <div className={cn("event-cover-fallback", `accent-bg-${event.accent}`)}>
            <span>{event.category}</span>
          </div>
        ) : (
          <img
            src={event.coverUrl}
            alt=""
            loading="lazy"
            onError={() => setImageFailed(true)}
          />
        )}
        <div className="event-cover-top">
          <Badge tone={event.accent === "ink" ? "ink" : event.accent}>{event.category}</Badge>
          {soldOut && <Badge tone="ink">Sold out</Badge>}
          {almostGone && <Badge tone="coral">Almost gone</Badge>}
        </div>
        <div className="event-date-badge" aria-hidden="true">
          <span className="event-date-day">{DAY.format(start)}</span>
          <span className="event-date-month">{MONTH.format(start)}</span>
        </div>
      </div>
      <div className="event-body">
        <h3 className="event-title">{event.title}</h3>
        <p className="event-summary">{event.summary}</p>
        <div className="event-meta-row">
          <span>
            <MapPin size={16} />
            {event.venue}, {event.city}
          </span>
          <span>
            <Calendar size={16} />
            {formatDate(event.startsAt)} · {formatTime(event.startsAt)}
          </span>
        </div>
        <div className="event-foot">
          <span className="event-organizer">
            <Avatar src={event.organizer.avatarUrl} name={event.organizer.name} size={24} />
            {event.organizer.name}
          </span>
          <span className={cn("event-price", soldOut && "event-price-soldout")}>
            {soldOut ? "Sold out" : eventPriceLabel(event)}
          </span>
        </div>
      </div>
    </Link>
  );
}
