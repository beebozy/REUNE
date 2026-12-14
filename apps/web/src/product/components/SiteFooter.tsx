import { Link } from "../router";
import { ArrowUpRight, Sparkles } from "./Icons";

const columns = [
  {
    title: "Discover",
    links: [
      { label: "All events", to: "/discover" },
      { label: "Meetups", to: "/discover?category=Meetups" },
      { label: "Workshops", to: "/discover?category=Workshops" },
      { label: "Conferences", to: "/discover?category=Conferences" },
    ],
  },
  {
    title: "For creators",
    links: [
      { label: "Creator dashboard", to: "/dashboard" },
      { label: "Create an event", to: "/dashboard/events/new" },
      { label: "Check-in scanner", to: "/scan" },
      { label: "Pricing", to: "/#about" },
    ],
  },
  {
    title: "Company",
    links: [
      { label: "About us", to: "/#about" },
      { label: "How it works", to: "/#how-it-works" },
      { label: "Community", to: "/discover?category=Community" },
      { label: "Contact", to: "/#about" },
    ],
  },
];

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="footer-top">
        <div className="footer-brand">
          <Link to="/" className="brand brand-lg">
            <span className="brand-mark" aria-hidden="true">
              <Sparkles size={26} strokeWidth={2.4} />
            </span>
            <span className="brand-word">reune</span>
          </Link>
          <p>
            A modern home for community events, workshops, conferences and the
            people who make them happen.
          </p>
          <div className="footer-badges">
            <span className="footer-badge">CKB-native tickets</span>
            <span className="footer-badge">Fiber payments</span>
          </div>
        </div>

        <div className="footer-columns">
          {columns.map((column) => (
            <div className="footer-column" key={column.title}>
              <h4>{column.title}</h4>
              {column.links.map((link) => (
                <Link key={link.label} to={link.to}>
                  {link.label}
                </Link>
              ))}
            </div>
          ))}
        </div>

        <div className="footer-cta">
          <h4>Get the good stuff</h4>
          <p>New events, creator tips and community stories. No spam.</p>
          <form
            className="footer-signup"
            onSubmit={(event) => event.preventDefault()}
          >
            <input type="email" placeholder="you@email.com" aria-label="Email" />
            <button type="submit" aria-label="Subscribe">
              <ArrowUpRight size={18} />
            </button>
          </form>
        </div>
      </div>

      <div className="footer-bottom">
        <span>© {new Date().getFullYear()} Reune. Built for real-world gatherings.</span>
        <div>
          <a href="#privacy">Privacy</a>
          <a href="#terms">Terms</a>
          <a href="#status">Status</a>
        </div>
      </div>
    </footer>
  );
}
