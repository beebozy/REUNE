import { useMemo, useState } from "react";

import {
  cn,
  formatCkb,
  formatDate,
  formatTime,
  parseQuantity,
} from "../lib/format";
import { liveIdsFor } from "../lib/liveCatalog";
import { Link, useRouter } from "../router";
import { useApp } from "../store/AppStore";
import {
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  Lock,
  MapPin,
  Minus,
  Plus,
  Shield,
  Ticket,
} from "../components/Icons";
import { Badge, Button, Card, EmptyState, Field, Input } from "../components/ui";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function CheckoutPage({ slug }: { slug: string }) {
  const { findEventBySlug, user, createOrder } = useApp();
  const { search, navigate } = useRouter();
  const event = findEventBySlug(slug);

  const typeId = search.get("type");
  const initialQuantity = parseQuantity(search.get("qty") ?? "1", 6);

  const [name, setName] = useState(user?.name ?? "");
  const [email, setEmail] = useState(user?.email ?? "");
  const [quantity, setQuantity] = useState(initialQuantity);
  const [agreed, setAgreed] = useState(false);
  const [errors, setErrors] = useState<{ name?: string; email?: string; agree?: string }>({});

  const ticketType = useMemo(() => {
    if (!event) return undefined;
    return (
      event.ticketTypes.find((type) => type.id === typeId) ??
      event.ticketTypes.find((type) => type.capacity - type.sold > 0)
    );
  }, [event, typeId]);

  if (!event || !ticketType) {
    return (
      <div className="narrow-page">
        <EmptyState
          icon={<Ticket size={30} />}
          title="Ticket unavailable"
          description="This ticket type is missing or no longer on sale. Pick another option from the event page."
          action={
            <Link to={event ? `/events/${event.slug}` : "/discover"} className="btn btn-primary">
              Back to event
            </Link>
          }
        />
      </div>
    );
  }

  const remaining = ticketType.capacity - ticketType.sold;
  const live = ticketType.priceCkb > 0 && liveIdsFor(event.id, ticketType.id) !== null;
  const maxQuantity = live ? 1 : Math.min(Math.max(remaining, 1), 6);
  // The backend order API is one-ticket-per-order in the MVP. Keep the UI
  // consistent even when a deep link passes `qty=2`.
  const effectiveQuantity = live ? 1 : quantity;
  const subtotal = ticketType.priceCkb * effectiveQuantity;
  const fee = 0;
  const total = subtotal + fee;

  const submit = () => {
    const nextErrors: typeof errors = {};
    if (!name.trim()) nextErrors.name = "Add the name on the ticket.";
    if (!EMAIL_PATTERN.test(email.trim())) nextErrors.email = "Enter a valid email.";
    if (!agreed) nextErrors.agree = "Please accept the ticket terms.";
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    const order = createOrder({
      eventId: event.id,
      ticketTypeId: ticketType.id,
      quantity: effectiveQuantity,
      holderName: name,
      holderEmail: email,
      live,
    });
    navigate(`/pay/${order.id}`);
  };

  return (
    <div className="checkout-page">
      <div className="checkout-topbar">
        <Link to={`/events/${event.slug}`} className="back-link">
          <ArrowLeft size={17} /> Back to event
        </Link>
        <ol className="checkout-steps">
          <li className="is-done">
            <span>1</span> Tickets
          </li>
          <li className="is-current">
            <span>2</span> Details
          </li>
          <li>
            <span>3</span> Payment
          </li>
        </ol>
      </div>

      <div className="checkout-grid">
        <main className="checkout-main">
          <div className="checkout-heading">
            <span className="eyebrow">Checkout</span>
            <h1>Almost there.</h1>
            <p>Add your details and we will hold your tickets while you pay.</p>
          </div>

          <Card className="checkout-event-mini">
            <img src={event.coverUrl} alt="" />
            <div>
              <Badge tone={event.accent === "ink" ? "ink" : event.accent}>{event.category}</Badge>
              <h2>{event.title}</h2>
              <span>
                <Calendar size={15} /> {formatDate(event.startsAt)} · {formatTime(event.startsAt)}
              </span>
              <span>
                <MapPin size={15} /> {event.venue}, {event.city}
              </span>
            </div>
          </Card>

          <section className="checkout-section">
            <div className="checkout-section-head">
              <h2>Your ticket</h2>
              <span>{ticketType.name}</span>
            </div>
            <div className="checkout-ticket-row">
              <div>
                <strong>{ticketType.name}</strong>
                <span>{ticketType.description}</span>
              </div>
              <span className="checkout-ticket-price">
                {ticketType.priceCkb === 0 ? "Free" : formatCkb(ticketType.priceCkb)}
              </span>
            </div>
            <div className="quantity-row quantity-row-checkout">
              <span>Quantity</span>
              <div className="stepper">
                <button
                  type="button"
                  aria-label="Decrease quantity"
                  onClick={() => setQuantity((value) => parseQuantity(String(value - 1), maxQuantity))}
                  disabled={effectiveQuantity <= 1}
                >
                  <Minus size={15} />
                </button>
                <span>{effectiveQuantity}</span>
                <button
                  type="button"
                  aria-label="Increase quantity"
                  onClick={() => setQuantity((value) => parseQuantity(String(value + 1), maxQuantity))}
                  disabled={effectiveQuantity >= maxQuantity}
                >
                  <Plus size={15} />
                </button>
              </div>
            </div>
            {live && (
              <p className="summary-note">
                Live Fiber checkout currently issues one ticket per order.
              </p>
            )}
            {remaining <= 12 && (
              <p className="checkout-scarcity">Only {remaining} of this ticket type left.</p>
            )}
          </section>

          <section className="checkout-section">
            <div className="checkout-section-head">
              <h2>Attendee details</h2>
              <span>Tickets are sent here</span>
            </div>
            <div className="form-grid">
              <Field label="Full name" error={errors.name} htmlFor="checkout-name">
                <Input
                  id="checkout-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Maya Okafor"
                  autoComplete="name"
                />
              </Field>
              <Field label="Email" error={errors.email} htmlFor="checkout-email">
                <Input
                  id="checkout-email"
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="you@email.com"
                  autoComplete="email"
                />
              </Field>
            </div>
            <label className={cn("checkbox-row", errors.agree && "checkbox-row-error")}>
              <input
                type="checkbox"
                checked={agreed}
                onChange={(event) => setAgreed(event.target.checked)}
              />
              <span>
                I agree to the ticket terms and the organizer&apos;s refund policy.
              </span>
            </label>
            {errors.agree && <span className="field-error">{errors.agree}</span>}
          </section>

          <div className="checkout-assurance">
            <Shield size={18} />
            <div>
              <strong>Secure, wallet-ready checkout</strong>
              <span>
                Your ticket is issued to your wallet after payment. No private
                keys ever leave your device.
              </span>
            </div>
          </div>
        </main>

        <aside className="checkout-aside">
          <Card className="order-summary">
            <h2>Order summary</h2>
            <div className="summary-event">
              <img src={event.coverUrl} alt="" />
              <div>
                <strong>{event.title}</strong>
                <span>{formatDate(event.startsAt)}</span>
              </div>
            </div>
            <dl className="summary-lines">
              <div>
                <dt>
                  {ticketType.name} × {effectiveQuantity}
                </dt>
                <dd>{subtotal === 0 ? "Free" : formatCkb(subtotal)}</dd>
              </div>
              <div>
                <dt>Service fee</dt>
                <dd>{fee === 0 ? "Free" : formatCkb(fee)}</dd>
              </div>
              <div>
                <dt>Network fee</dt>
                <dd>Paid at checkout</dd>
              </div>
            </dl>
            <div className="summary-total">
              <span>Total</span>
              <strong>{total === 0 ? "Free" : formatCkb(total)}</strong>
            </div>
            <Button variant="primary" size="lg" block onClick={submit}>
              Continue to payment <ArrowRight size={18} />
            </Button>
            <p className="summary-note">
              <Lock size={13} /> You will connect a wallet on the next step to
              authorize payment.
            </p>
            <ul className="summary-perks">
              <li>
                <Check size={14} /> Instant ticket delivery
              </li>
              <li>
                <Check size={14} /> QR check-in at the door
              </li>
              <li>
                <Check size={14} /> Refund if the event is cancelled
              </li>
            </ul>
          </Card>
        </aside>
      </div>
    </div>
  );
}
