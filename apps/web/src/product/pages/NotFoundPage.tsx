import { Link } from "../router";
import { ArrowLeft, Compass, Sparkles } from "../components/Icons";
import { buttonClass } from "../components/ui";

export function NotFoundPage() {
  return (
    <div className="notfound-page">
      <div className="notfound-card">
        <span className="notfound-mark" aria-hidden="true">
          <Sparkles size={34} />
        </span>
        <span className="eyebrow">404 · Off the map</span>
        <h1>This room doesn&apos;t exist.</h1>
        <p>
          The page you were looking for may have moved, sold out, or never
          happened in the first place. The good stuff is still one click away.
        </p>
        <div className="notfound-actions">
          <Link to="/discover" className={buttonClass("primary", "lg")}>
            <Compass size={18} /> Discover events
          </Link>
          <Link to="/" className={buttonClass("outline", "lg")}>
            <ArrowLeft size={18} /> Back home
          </Link>
        </div>
      </div>
    </div>
  );
}
