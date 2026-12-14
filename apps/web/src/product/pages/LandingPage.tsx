import { cn, formatDate, formatTime } from "../lib/format";
import { covers } from "../lib/images";
import { isUpcoming } from "../lib/format";
import { Link } from "../router";
import { useApp } from "../store/AppStore";
import { EventCard } from "../components/EventCard";
import {
  ArrowRight,
  ArrowUpRight,
  Calendar,
  Check,
  Compass,
  Globe,
  QrCode,
  Shield,
  Sparkles,
  Ticket,
  Wallet,
  Zap,
} from "../components/Icons";
import { Badge, SectionHeading } from "../components/ui";

const steps = [
  {
    number: "01",
    title: "Find your people",
    body: "Browse by category, city and date. Every listing shows the venue, the organizer and the real ticket price — before you commit.",
    icon: <Compass size={26} />,
    tone: "lime",
  },
  {
    number: "02",
    title: "Reserve in seconds",
    body: "Pick a ticket type and see the full breakdown up front. No surprise fees, no account maze, no crypto jargon.",
    icon: <Ticket size={26} />,
    tone: "coral",
  },
  {
    number: "03",
    title: "Show up and scan",
    body: "Your ticket and QR pass live in your wallet. Organizers check you in from the scanner in a single tap.",
    icon: <QrCode size={26} />,
    tone: "ink",
  },
];

const values = [
  {
    title: "Real-world first",
    body: "Reune is built for rooms with chairs, coffee and hallway conversations — not another endless feed.",
    icon: <Globe size={22} />,
  },
  {
    title: "Transparent by default",
    body: "Ticket price, fees and what is included are visible before checkout. What you see is what you pay.",
    icon: <Shield size={22} />,
  },
  {
    title: "Creators keep control",
    body: "Organizers own their inventory, pricing and attendee data. Blockchain stays behind the scenes.",
    icon: <Wallet size={22} />,
  },
];

const marquee = [
  "Meetups",
  "Workshops",
  "Conferences",
  "Music",
  "Art",
  "Blockchain",
  "Wellness",
  "Community",
];

export function LandingPage() {
  const { events } = useApp();
  const featured = events
    .filter((event) => event.status === "PUBLISHED" && isUpcoming(event.startsAt))
    .sort((a, b) => +new Date(a.startsAt) - +new Date(b.startsAt))
    .slice(0, 3);
  const spotlight = featured[0];

  return (
    <div className="landing">
      <section className="hero">
        <div className="hero-copy">
          <div className="hero-eyebrow">
            <span className="hero-eyebrow-dot" />
            Community-first event marketplace
          </div>
          <h1 className="hero-title">
            Find your next
            <br />
            <span className="hero-highlight">good room.</span>
          </h1>
          <p className="hero-lede">
            Discover meetups, workshops and conferences worth leaving the house
            for. Tickets live in your wallet, and payments stay quietly in the
            background.
          </p>
          <div className="hero-actions">
            <Link to="/discover" className="btn btn-primary btn-lg">
              Explore events <ArrowRight size={18} />
            </Link>
            <Link to="/signup?role=creator" className="btn btn-outline btn-lg">
              Create an event <ArrowUpRight size={18} />
            </Link>
          </div>
          <div className="hero-proof">
            <div className="hero-proof-avatars" aria-hidden="true">
              <span className="proof-avatar proof-1" />
              <span className="proof-avatar proof-2" />
              <span className="proof-avatar proof-3" />
              <span className="proof-avatar proof-4" />
            </div>
            <div>
              <strong>1,200+ gatherings hosted</strong>
              <span>across 38 cities and counting</span>
            </div>
          </div>
        </div>

        <div className="hero-visual" aria-label="Featured event preview">
          <div className="hero-orb hero-orb-lime" aria-hidden="true" />
          <div className="hero-orb hero-orb-coral" aria-hidden="true" />

          {spotlight ? (
            <Link to={`/events/${spotlight.slug}`} className="hero-poster">
              <img src={spotlight.coverUrl} alt="" />
              <div className="hero-poster-overlay">
                <Badge tone="ink">{spotlight.category}</Badge>
                <div>
                  <p className="hero-poster-date">
                    {formatDate(spotlight.startsAt)} · {formatTime(spotlight.startsAt)}
                  </p>
                  <h3>{spotlight.title}</h3>
                  <p className="hero-poster-venue">
                    {spotlight.venue}, {spotlight.city}
                  </p>
                </div>
              </div>
            </Link>
          ) : (
            <div className="hero-poster hero-poster-fallback">
              <img src={covers.conference} alt="" />
            </div>
          )}

          <div className="hero-sticker hero-sticker-lime">
            <Sparkles size={20} />
            <span>
              <strong>Tickets on CKB</strong>
              <small>Owned by you, not a screenshot.</small>
            </span>
          </div>

          <div className="hero-sticker hero-sticker-coral">
            <Zap size={20} />
            <span>
              <strong>Fiber-fast checkout</strong>
              <small>Pay in seconds.</small>
            </span>
          </div>

          <div className="hero-ticketstub">
            <div>
              <span>ADMIT ONE</span>
              <strong>Reune Pass</strong>
            </div>
            <QrCode size={34} />
          </div>
        </div>
      </section>

      <div className="marquee" aria-hidden="true">
        <div className="marquee-track">
          {[...marquee, ...marquee].map((item, index) => (
            <span key={`${item}-${index}`} className="marquee-item">
              {item}
              <Sparkles size={16} />
            </span>
          ))}
        </div>
      </div>

      <section className="section discover-preview" id="discover">
        <SectionHeading
          eyebrow="Discover events"
          title="Happening soon"
          description="A rotating pick of the most interesting rooms to be in this month."
          action={
            <Link to="/discover" className="link-arrow">
              See all events <ArrowRight size={17} />
            </Link>
          }
        />
        <div className="event-grid">
          {featured.map((event) => (
            <EventCard key={event.id} event={event} />
          ))}
        </div>
        <div className="category-strip">
          {["Meetups", "Workshops", "Conferences", "Music", "Art", "Blockchain", "Wellness"].map(
            (category) => (
              <Link
                key={category}
                to={`/discover?category=${encodeURIComponent(category)}`}
                className="category-pill"
              >
                {category}
                <ArrowUpRight size={14} />
              </Link>
            ),
          )}
        </div>
      </section>

      <section className="section how-it-works" id="how-it-works">
        <SectionHeading
          eyebrow="How it works"
          title="From discovery to the door, in three steps."
          description="No wallet setup ceremony. No fifteen-field checkout. Just the good part."
        />
        <div className="steps-grid">
          {steps.map((step) => (
            <div key={step.number} className={cn("step-card", `step-${step.tone}`)}>
              <div className="step-top">
                <span className="step-number">{step.number}</span>
                <span className="step-icon">{step.icon}</span>
              </div>
              <h3>{step.title}</h3>
              <p>{step.body}</p>
            </div>
          ))}
        </div>
        <div className="how-strip">
          <span>
            <Check size={16} /> Transparent pricing
          </span>
          <span>
            <Check size={16} /> Instant ticket delivery
          </span>
          <span>
            <Check size={16} /> QR check-in built in
          </span>
          <span>
            <Check size={16} /> Creator-friendly tools
          </span>
        </div>
      </section>

      <section className="section about" id="about">
        <div className="about-grid">
          <div className="about-statement">
            <span className="eyebrow">About us</span>
            <h2>
              Built for the rooms that make <span className="mark-coral">communities</span>.
            </h2>
            <p>
              Reune started with a simple frustration: the best events are often
              the hardest to find, and the checkout is where momentum dies. We
              are building a calmer, more human marketplace for the people who
              organize and the people who show up.
            </p>
            <p>
              Under the hood, tickets are verifiable digital assets and payments
              settle over Fiber. You never have to think about it — you just get
              a ticket you actually own.
            </p>
            <div className="about-stats">
              <div>
                <strong>1.2k+</strong>
                <span>events hosted</span>
              </div>
              <div>
                <strong>38</strong>
                <span>cities</span>
              </div>
              <div>
                <strong>0</strong>
                <span>hidden fees</span>
              </div>
            </div>
          </div>
          <div className="about-visual">
            <div className="about-photo about-photo-main">
              <img src={covers.meetup} alt="People gathered at a community event" />
            </div>
            <div className="about-photo about-photo-small">
              <img src={covers.workshop} alt="A hands-on workshop" />
            </div>
            <div className="about-badge">
              <Calendar size={20} />
              <span>
                <strong>Every week</strong>
                <small>new rooms, new people</small>
              </span>
            </div>
          </div>
        </div>
        <div className="values-grid">
          {values.map((value) => (
            <div key={value.title} className="value-card">
              <span className="value-icon">{value.icon}</span>
              <h3>{value.title}</h3>
              <p>{value.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="section cta-banner">
        <div className="cta-banner-inner">
          <div>
            <span className="eyebrow">For organizers</span>
            <h2>Have something worth gathering for?</h2>
            <p>
              Create an event, set your inventory and start selling in minutes.
              We will handle the ticketing, the QR check-in and the quiet parts.
            </p>
          </div>
          <div className="cta-banner-actions">
            <Link to="/signup?role=creator" className="btn btn-dark btn-lg">
              Start creating <ArrowRight size={18} />
            </Link>
            <Link to="/discover" className="btn btn-ghost btn-lg cta-ghost">
              Browse events
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
