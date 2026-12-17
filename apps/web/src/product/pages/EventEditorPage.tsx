import { useState } from "react";

import {
  cn,
  daysFromNow,
  formatCkb,
  formatDate,
  formatTime,
  isoToLocalInput,
  localInputToIso,
  uid,
} from "../lib/format";
import { CATEGORIES, coverOptions } from "../lib/images";
import type { Accent, EventStatus, NewEventInput, TicketType } from "../lib/types";
import { Link, useRouter } from "../router";
import { useApp } from "../store/AppStore";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  Eye,
  MapPin,
  Plus,
  Sparkles,
  Ticket,
  Trash,
} from "../components/Icons";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Select,
  Textarea,
} from "../components/ui";

interface DraftTicket {
  key: string;
  id?: string;
  name: string;
  description: string;
  price: string;
  capacity: string;
  perks: string;
}

const ACCENTS: Array<{ value: Accent; label: string }> = [
  { value: "lime", label: "Electric lime" },
  { value: "coral", label: "Coral" },
  { value: "ink", label: "Ink" },
];

const CATEGORY_OPTIONS = CATEGORIES.filter((category) => category !== "All");

function blankTicket(): DraftTicket {
  return {
    key: uid("draft"),
    name: "General admission",
    description: "",
    price: "0",
    capacity: "50",
    perks: "",
  };
}

function toDraft(type: TicketType): DraftTicket {
  return {
    key: uid("draft"),
    id: type.id,
    name: type.name,
    description: type.description,
    price: String(type.priceCkb),
    capacity: String(type.capacity),
    perks: type.perks.join(", "),
  };
}

export function EventEditorPage({ eventId }: { eventId?: string }) {
  const {
    user,
    organizerToken,
    findEventById,
    createEvent,
    updateEvent,
    createOrganizerEvent,
    updateOrganizerEvent,
    loginDemo,
  } = useApp();
  const { navigate } = useRouter();
  const existing = eventId ? findEventById(eventId) : undefined;

  const [title, setTitle] = useState(existing?.title ?? "");
  const [summary, setSummary] = useState(existing?.summary ?? "");
  const [description, setDescription] = useState(existing?.description ?? "");
  const [category, setCategory] = useState(existing?.category ?? "Meetups");
  const [venue, setVenue] = useState(existing?.venue ?? "");
  const [city, setCity] = useState(existing?.city ?? "");
  const [country, setCountry] = useState(existing?.country ?? "");
  const [startsAt, setStartsAt] = useState(
    isoToLocalInput(existing?.startsAt ?? daysFromNow(30, 18, 0)),
  );
  const [endsAt, setEndsAt] = useState(
    isoToLocalInput(existing?.endsAt ?? daysFromNow(30, 21, 0)),
  );
  const [coverUrl, setCoverUrl] = useState(existing?.coverUrl ?? coverOptions[0].url);
  const [accent, setAccent] = useState<Accent>(existing?.accent ?? "lime");
  const [status, setStatus] = useState<EventStatus>(existing?.status ?? "DRAFT");
  const [ticketDrafts, setTicketDrafts] = useState<DraftTicket[]>(() =>
    existing && existing.ticketTypes.length > 0
      ? existing.ticketTypes.map(toDraft)
      : [blankTicket()],
  );
  const [errors, setErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const patchTicket = (key: string, patch: Partial<DraftTicket>) => {
    setTicketDrafts((current) =>
      current.map((ticket) => (ticket.key === key ? { ...ticket, ...patch } : ticket)),
    );
  };

  const soldFor = (id?: string) =>
    id ? existing?.ticketTypes.find((type) => type.id === id)?.sold ?? 0 : 0;

  const buildInput = (nextStatus: EventStatus): NewEventInput => ({
    title: title.trim(),
    summary: summary.trim(),
    description: description.trim(),
    category,
    venue: venue.trim(),
    city: city.trim(),
    country: country.trim(),
    startsAt: localInputToIso(startsAt),
    endsAt: localInputToIso(endsAt),
    timezone: "local",
    coverUrl,
    accent,
    status: nextStatus,
    ticketTypes: ticketDrafts
      .filter((draft) => draft.name.trim().length > 0)
      .map((draft) => ({
        id: draft.id,
        name: draft.name.trim(),
        description: draft.description.trim(),
        priceCkb: Math.max(0, Number(draft.price) || 0),
        capacity: Math.max(1, Math.floor(Number(draft.capacity) || 1)),
        perks: draft.perks
          .split(",")
          .map((perk) => perk.trim())
          .filter(Boolean),
      })),
  });

  const save = async () => {
    if (saving) return;
    const nextErrors: string[] = [];
    if (title.trim().length < 3) nextErrors.push("Give the event a title (at least 3 characters).");
    if (!venue.trim()) nextErrors.push("Add the venue name.");
    if (!city.trim()) nextErrors.push("Add the city.");
    if (!country.trim()) nextErrors.push("Add the country.");
    if (!startsAt) nextErrors.push("Set a start date and time.");
    if (!endsAt) nextErrors.push("Set an end date and time.");
    if (startsAt && endsAt) {
      const start = new Date(localInputToIso(startsAt)).getTime();
      const end = new Date(localInputToIso(endsAt)).getTime();
      if (Number.isFinite(start) && Number.isFinite(end) && end <= start) {
        nextErrors.push("The end time must be after the start time.");
      }
    }
    if (ticketDrafts.filter((draft) => draft.name.trim()).length === 0) {
      nextErrors.push("Add at least one ticket type.");
    }
    setErrors(nextErrors);
    if (nextErrors.length > 0) return;

    const input = buildInput(status);
    setSaving(true);
    try {
      if (organizerToken) {
        const saved = existing
          ? await updateOrganizerEvent(existing.id, input)
          : await createOrganizerEvent(input);
        if (!saved) throw new Error("This event could not be saved.");
        navigate(`/dashboard/events/${saved.id}/manage`);
        return;
      }
      const saved = existing ? updateEvent(existing.id, input) : createEvent(input);
      if (!saved) {
        setErrors(["This event could not be saved. Check that you are the organizer."]);
        return;
      }
      navigate(`/dashboard/events/${saved.id}/manage`);
    } catch (error) {
      setErrors([
        error instanceof Error ? error.message : "This event could not be saved.",
      ]);
    } finally {
      setSaving(false);
    }
  };

  if (!user) {
    return (
      <div className="app-page narrow-page">
        <EmptyState
          icon={<Calendar size={30} />}
          title="Sign in to create an event"
          description="Creator tools are available to event creator accounts."
          action={
            <Link to="/login?role=creator&next=/dashboard" className="btn btn-primary">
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
          description="The demo attendee cannot create events. Try the creator demo to explore this editor."
          action={
            <div className="inline-actions">
              <Button onClick={() => loginDemo("creator")}>Open creator demo</Button>
              <Link to="/wallet" className="btn btn-outline">
                My wallet
              </Link>
            </div>
          }
        />
      </div>
    );
  }

  if (eventId && !existing) {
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

  if (existing && existing.organizerId !== user.id) {
    return (
      <div className="app-page narrow-page">
        <EmptyState
          icon={<AlertTriangle size={30} />}
          title="You do not manage this event"
          description="Only the organizer who created an event can edit it."
          action={
            <Link to="/dashboard" className="btn btn-primary">
              Back to my events
            </Link>
          }
        />
      </div>
    );
  }

  const previewDate = startsAt ? new Date(localInputToIso(startsAt)) : new Date();
  const previewValid = !Number.isNaN(previewDate.getTime());

  return (
    <div className="app-page editor-page">
      <div className="app-topbar">
        <Link to="/dashboard" className="back-link">
          <ArrowLeft size={17} /> Dashboard
        </Link>
        <Badge tone={existing ? "coral" : "lime"}>
          {existing ? "Editing event" : "New event"}
        </Badge>
      </div>

      <div className="editor-head">
        <div>
          <span className="eyebrow">
            <Sparkles size={13} /> Event creator
          </span>
          <h1>{existing ? "Edit your event" : "Create something worth gathering for."}</h1>
          <p>
            Set the essentials, choose your ticket types and publish when you are
            ready. You can keep working on a draft.
          </p>
        </div>
        {existing && (
          <Link to={`/events/${existing.slug}`} className="btn btn-outline">
            <Eye size={16} /> View public page
          </Link>
        )}
      </div>

      {errors.length > 0 && (
        <div className="form-error-summary" role="alert">
          <AlertTriangle size={19} />
          <div>
            <strong>Almost there — check these fields:</strong>
            <ul>
              {errors.map((error) => (
                <li key={error}>{error}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      <div className="editor-grid">
        <main className="editor-main">
          <section className="editor-section">
            <div className="editor-section-head">
              <span className="editor-section-number">01</span>
              <div>
                <h2>Event basics</h2>
                <p>The name, the promise and the story.</p>
              </div>
            </div>
            <Field label="Event title" htmlFor="event-title">
              <Input
                id="event-title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="CKB Builders Night"
                maxLength={90}
              />
            </Field>
            <Field
              label="Short summary"
              htmlFor="event-summary"
              hint="One sentence shown on event cards."
            >
              <Textarea
                id="event-summary"
                rows={2}
                value={summary}
                onChange={(event) => setSummary(event.target.value)}
                placeholder="An evening of cell scripts, wallets and on-chain demos."
                maxLength={180}
              />
            </Field>
            <Field label="Full description" htmlFor="event-description">
              <Textarea
                id="event-description"
                rows={6}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="What happens, who it is for, what to bring…"
              />
            </Field>
            <div className="form-grid form-grid-2">
              <Field label="Category" htmlFor="event-category">
                <Select
                  id="event-category"
                  value={category}
                  onChange={(event) => setCategory(event.target.value)}
                >
                  {CATEGORY_OPTIONS.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Accent" htmlFor="event-accent" hint="Used for tags and highlights.">
                <div className="accent-picker">
                  {ACCENTS.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      aria-label={option.label}
                      aria-pressed={accent === option.value}
                      className={cn(
                        "accent-swatch",
                        `accent-swatch-${option.value}`,
                        accent === option.value && "accent-swatch-active",
                      )}
                      onClick={() => setAccent(option.value)}
                    >
                      {accent === option.value && <Check size={14} />}
                    </button>
                  ))}
                </div>
              </Field>
            </div>
          </section>

          <section className="editor-section">
            <div className="editor-section-head">
              <span className="editor-section-number">02</span>
              <div>
                <h2>When &amp; where</h2>
                <p>Give people a real place and time to show up.</p>
              </div>
            </div>
            <div className="form-grid form-grid-2">
              <Field label="Starts" htmlFor="event-starts">
                <Input
                  id="event-starts"
                  type="datetime-local"
                  value={startsAt}
                  onChange={(event) => setStartsAt(event.target.value)}
                />
              </Field>
              <Field label="Ends" htmlFor="event-ends">
                <Input
                  id="event-ends"
                  type="datetime-local"
                  value={endsAt}
                  onChange={(event) => setEndsAt(event.target.value)}
                />
              </Field>
            </div>
            <Field label="Venue" htmlFor="event-venue">
              <Input
                id="event-venue"
                value={venue}
                onChange={(event) => setVenue(event.target.value)}
                placeholder="The Foundry"
              />
            </Field>
            <div className="form-grid form-grid-2">
              <Field label="City" htmlFor="event-city">
                <Input
                  id="event-city"
                  value={city}
                  onChange={(event) => setCity(event.target.value)}
                  placeholder="Lagos"
                />
              </Field>
              <Field label="Country" htmlFor="event-country">
                <Input
                  id="event-country"
                  value={country}
                  onChange={(event) => setCountry(event.target.value)}
                  placeholder="Nigeria"
                />
              </Field>
            </div>
          </section>

          <section className="editor-section">
            <div className="editor-section-head">
              <span className="editor-section-number">03</span>
              <div>
                <h2>Cover image</h2>
                <p>Pick a visual that sets the tone.</p>
              </div>
            </div>
            <div className="cover-picker">
              {coverOptions.map((option) => (
                <button
                  key={option.url}
                  type="button"
                  className={cn(
                    "cover-option",
                    coverUrl === option.url && "cover-option-active",
                  )}
                  onClick={() => setCoverUrl(option.url)}
                  aria-pressed={coverUrl === option.url}
                  title={option.label}
                >
                  <img src={option.url} alt={option.label} loading="lazy" />
                  {coverUrl === option.url && (
                    <span className="cover-option-check">
                      <Check size={14} />
                    </span>
                  )}
                </button>
              ))}
            </div>
          </section>

          <section className="editor-section">
            <div className="editor-section-head">
              <span className="editor-section-number">04</span>
              <div>
                <h2>Ticket types &amp; inventory</h2>
                <p>Price each tier and set a hard capacity.</p>
              </div>
            </div>

            <div className="tt-editor-list">
              {ticketDrafts.map((draft, index) => (
                <div key={draft.key} className="tt-editor">
                  <div className="tt-editor-head">
                    <span className="tt-editor-index">
                      <Ticket size={15} /> Ticket type {index + 1}
                    </span>
                    {ticketDrafts.length > 1 && (
                      <button
                        type="button"
                        className="tt-remove"
                        onClick={() =>
                          setTicketDrafts((current) =>
                            current.filter((item) => item.key !== draft.key),
                          )
                        }
                      >
                        <Trash size={15} /> Remove
                      </button>
                    )}
                  </div>
                  <div className="form-grid form-grid-3">
                    <Field label="Name" className="tt-name-field">
                      <Input
                        value={draft.name}
                        onChange={(event) => patchTicket(draft.key, { name: event.target.value })}
                        placeholder="General admission"
                      />
                    </Field>
                    <Field label="Price (CKB)" hint="0 = free">
                      <Input
                        type="number"
                        min={0}
                        step={1}
                        value={draft.price}
                        onChange={(event) => patchTicket(draft.key, { price: event.target.value })}
                      />
                    </Field>
                    <Field
                      label="Capacity"
                      hint={draft.id ? `${soldFor(draft.id)} already sold` : undefined}
                    >
                      <Input
                        type="number"
                        min={1}
                        step={1}
                        value={draft.capacity}
                        onChange={(event) =>
                          patchTicket(draft.key, { capacity: event.target.value })
                        }
                      />
                    </Field>
                  </div>
                  <Field label="Description">
                    <Input
                      value={draft.description}
                      onChange={(event) =>
                        patchTicket(draft.key, { description: event.target.value })
                      }
                      placeholder="What is included with this ticket?"
                    />
                  </Field>
                  <Field label="Perks" hint="Comma separated, e.g. Lunch, Priority seating">
                    <Input
                      value={draft.perks}
                      onChange={(event) => patchTicket(draft.key, { perks: event.target.value })}
                      placeholder="Lunch, Coffee, Starter kit"
                    />
                  </Field>
                </div>
              ))}
            </div>

            <Button
              variant="outline"
              onClick={() => setTicketDrafts((current) => [...current, blankTicket()])}
            >
              <Plus size={16} /> Add another ticket type
            </Button>
          </section>
        </main>

        <aside className="editor-aside">
          <Card className="editor-preview">
            <div className="editor-preview-head">
              <span className="eyebrow">Live preview</span>
              <Badge tone={status === "PUBLISHED" ? "lime" : "neutral"}>{status}</Badge>
            </div>
            <div className="editor-preview-cover">
              <img src={coverUrl} alt="" />
              <span className={cn("editor-preview-accent", `accent-bg-${accent}`)}>
                {category}
              </span>
            </div>
            <div className="editor-preview-body">
              <h3>{title.trim() || "Your event title"}</h3>
              <p>{summary.trim() || "A short, clear summary will appear here."}</p>
              <div className="editor-preview-meta">
                <span>
                  <Calendar size={14} />{" "}
                  {previewValid ? formatDate(previewDate.toISOString()) : "Date TBC"}
                  {previewValid ? ` · ${formatTime(previewDate.toISOString())}` : ""}
                </span>
                <span>
                  <MapPin size={14} /> {venue.trim() || "Venue TBC"}
                  {city.trim() ? `, ${city.trim()}` : ""}
                </span>
              </div>
              <div className="editor-preview-foot">
                <span>{user.name}</span>
                <strong>
                  {(() => {
                    const prices = ticketDrafts
                      .map((draft) => Number(draft.price) || 0)
                      .filter((price) => Number.isFinite(price));
                    if (prices.length === 0) return "—";
                    const min = Math.min(...prices);
                    return min === 0 ? "Free" : `from ${formatCkb(min)}`;
                  })()}
                </strong>
              </div>
            </div>
          </Card>

          <Card className="editor-publish">
            <h3>Ready to publish?</h3>
            <Field label="Visibility" htmlFor="event-status">
              <Select
                id="event-status"
                value={status}
                onChange={(event) => setStatus(event.target.value as EventStatus)}
              >
                <option value="DRAFT">Draft — hidden from discovery</option>
                <option value="PUBLISHED">Published — live on the marketplace</option>
                {existing?.status === "ENDED" && <option value="ENDED">Ended</option>}
                {existing?.status === "CANCELLED" && (
                  <option value="CANCELLED">Cancelled</option>
                )}
              </Select>
            </Field>
            <Button variant="primary" size="lg" block onClick={() => void save()} disabled={saving}>
              {existing ? "Save changes" : status === "PUBLISHED" ? "Publish event" : "Create draft"}
              <ArrowRight size={17} />
            </Button>
            <Link to="/dashboard" className="btn btn-ghost btn-block">
              Cancel
            </Link>
            <p className="editor-publish-note">
              <Sparkles size={13} /> Publishing puts the event in discovery and
              opens ticket sales immediately.
            </p>
          </Card>
        </aside>
      </div>
    </div>
  );
}
