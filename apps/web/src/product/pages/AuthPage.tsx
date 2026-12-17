import { useState } from "react";

import { cn } from "../lib/format";
import { createAuthChallenge, verifyAuth } from "../lib/checkoutApi";
import type { Role } from "../lib/types";
import { Link, useRouter, withQuery } from "../router";
import { useApp } from "../store/AppStore";
import { Brand } from "../components/SiteHeader";
import {
  ArrowRight,
  Calendar,
  Check,
  Compass,
  Lock,
  Mail,
  Sparkles,
  Ticket,
  User,
} from "../components/Icons";
import { Badge, Button, Field, Input } from "../components/ui";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const welcomePoints = [
  "One wallet for every ticket you own",
  "Transparent pricing with no hidden fees",
  "QR check-in that works on any phone",
];

export function AuthPage({ mode }: { mode: "login" | "signup" }) {
  const { signUp, login, loginDemo, loginOrganizer, user, logout } = useApp();
  const { search, navigate } = useRouter();
  const isSignup = mode === "signup";
  const next = search.get("next");
  const initialRole: Role = search.get("role") === "creator" ? "creator" : "attendee";

  const [role, setRole] = useState<Role>(initialRole);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<{ name?: string; email?: string; password?: string }>({});
  const [organizerBusy, setOrganizerBusy] = useState(false);
  const [organizerError, setOrganizerError] = useState<string | null>(null);

  const destination = (nextRole: Role) =>
    next || (nextRole === "creator" ? "/dashboard" : "/wallet");

  const switchLink = withQuery(isSignup ? "/login" : "/signup", {
    role,
    next: next ?? undefined,
  });

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const nextErrors: typeof errors = {};
    if (isSignup && name.trim().length < 2) nextErrors.name = "Tell us what to call you.";
    if (!EMAIL_PATTERN.test(email.trim())) nextErrors.email = "Enter a valid email address.";
    if (password.length < 8) nextErrors.password = "Use at least 8 characters.";
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    const account = isSignup
      ? signUp({ name, email, role })
      : login(email, role);
    navigate(destination(account.role), { replace: true });
  };

  const quickLogin = (nextRole: Role) => {
    const account = loginDemo(nextRole);
    navigate(destination(account.role), { replace: true });
  };

  const organizerWalletLogin = async () => {
    if (organizerBusy) return;
    setOrganizerBusy(true);
    setOrganizerError(null);
    try {
      const fiberSession = await import("../lib/fiberSession");
      const wallet = await fiberSession.connectWallet();
      const challenge = await createAuthChallenge(wallet.address, wallet.lockHash);
      const signature = await fiberSession.signWalletMessage(challenge.message);
      const session = await verifyAuth({
        address: wallet.address,
        lockHash: wallet.lockHash,
        nonce: challenge.nonce,
        signature,
      });
      if (!session.user.isOrganizer) {
        setOrganizerError(
          `Wallet ${wallet.address} is not on the organizer allowlist yet. Ask the operator to approve it, then try again.`,
        );
        return;
      }
      await loginOrganizer(session);
      navigate(destination("creator"), { replace: true });
    } catch (error) {
      setOrganizerError(
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      setOrganizerBusy(false);
    }
  };

  return (
    <div className="auth-page">
      <aside className="auth-aside">
        <div className="auth-aside-top">
          <Brand size="lg" />
          <Badge tone="lime" className="auth-aside-badge">
            <Sparkles size={13} /> Community-first
          </Badge>
        </div>

        <div className="auth-aside-copy">
          <h1>
            The good room is
            <br />
            <span className="mark-lime">closer than you think.</span>
          </h1>
          <p>
            Join the people who make things happen — and the people who show up.
            Reune keeps discovery, tickets and check-in in one calm place.
          </p>
          <ul className="auth-points">
            {welcomePoints.map((point) => (
              <li key={point}>
                <Check size={15} /> {point}
              </li>
            ))}
          </ul>
        </div>

        <div className="auth-aside-ticket" aria-hidden="true">
          <div className="auth-ticket-main">
            <span>ADMIT ONE</span>
            <strong>Your next good night out</strong>
          </div>
          <div className="auth-ticket-stub">
            <Ticket size={26} />
          </div>
        </div>
      </aside>

      <main className="auth-main">
        <div className="auth-card">
          {user && (
            <div className="auth-current">
              <span>
                Signed in as <strong>{user.name}</strong>
              </span>
              <div>
                <Link to={destination(user.role)} className="auth-current-link">
                  Continue
                </Link>
                <button type="button" onClick={logout} className="auth-current-logout">
                  Log out
                </button>
              </div>
            </div>
          )}

          <div className="auth-card-head">
            <Badge tone={isSignup ? "coral" : "lime"}>
              {isSignup ? "Create account" : "Welcome back"}
            </Badge>
            <h2>{isSignup ? "Join Reune" : "Log in to Reune"}</h2>
            <p>
              {isSignup
                ? "Pick how you want to join. You can always explore first."
                : "Pick up where you left off — your tickets are waiting."}
            </p>
          </div>

          <div className="auth-role">
            <span className="auth-role-label">I am joining as</span>
            <div className="role-picker" role="radiogroup" aria-label="Account type">
              <button
                type="button"
                role="radio"
                aria-checked={role === "attendee"}
                className={cn("role-option", role === "attendee" && "role-option-active")}
                onClick={() => setRole("attendee")}
              >
                <span className="role-icon">
                  <Ticket size={20} />
                </span>
                <span>
                  <strong>Attendee</strong>
                  <small>Discover events and keep every ticket in one wallet.</small>
                </span>
                <span className="role-check" aria-hidden="true">
                  {role === "attendee" && <Check size={14} />}
                </span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={role === "creator"}
                className={cn("role-option", role === "creator" && "role-option-active")}
                onClick={() => setRole("creator")}
              >
                <span className="role-icon">
                  <Calendar size={20} />
                </span>
                <span>
                  <strong>Event creator</strong>
                  <small>Create events, manage inventory and scan people in.</small>
                </span>
                <span className="role-check" aria-hidden="true">
                  {role === "creator" && <Check size={14} />}
                </span>
              </button>
            </div>
          </div>

          <form className="auth-form" onSubmit={submit} noValidate>
            {isSignup && (
              <Field label="Full name" htmlFor="auth-name" error={errors.name}>
                <div className="input-with-icon">
                  <User size={17} />
                  <Input
                    id="auth-name"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="Maya Okafor"
                    autoComplete="name"
                  />
                </div>
              </Field>
            )}
            <Field label="Email" htmlFor="auth-email" error={errors.email}>
              <div className="input-with-icon">
                <Mail size={17} />
                <Input
                  id="auth-email"
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="you@email.com"
                  autoComplete="email"
                />
              </div>
            </Field>
            <Field
              label="Password"
              htmlFor="auth-password"
              error={errors.password}
              hint="Demo only — nothing is sent or stored remotely."
            >
              <div className="input-with-icon">
                <Lock size={17} />
                <Input
                  id="auth-password"
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="At least 8 characters"
                  autoComplete={isSignup ? "new-password" : "current-password"}
                />
              </div>
            </Field>

            <Button type="submit" variant="primary" size="lg" block>
              {isSignup ? "Create my account" : "Log in"}
              <ArrowRight size={18} />
            </Button>
          </form>

          {role === "creator" && (
            <div className="auth-organizer">
              <div className="auth-divider">
                <span>or connect an approved organizer wallet</span>
              </div>
              <Button
                type="button"
                variant="outline"
                size="lg"
                block
                onClick={() => void organizerWalletLogin()}
                disabled={organizerBusy}
              >
                {organizerBusy
                  ? "Waiting for wallet signature…"
                  : "Continue with JoyID wallet"}
                <ArrowRight size={17} />
              </Button>
              {organizerError && (
                <p className="pay-error" role="alert">
                  {organizerError}
                </p>
              )}
              <p className="auth-switch">
                Uses a JoyID testnet wallet. The wallet must be on the Reune
                organizer allowlist.
              </p>
            </div>
          )}

          <div className="auth-divider">
            <span>or skip ahead with a demo account</span>
          </div>

          <div className="auth-demo-grid">
            <button
              type="button"
              className="demo-login demo-login-attendee"
              onClick={() => quickLogin("attendee")}
            >
              <span className="demo-login-icon">
                <Ticket size={19} />
              </span>
              <span>
                <strong>Demo attendee</strong>
                <small>Maya · tickets loaded</small>
              </span>
              <ArrowRight size={16} />
            </button>
            <button
              type="button"
              className="demo-login demo-login-creator"
              onClick={() => quickLogin("creator")}
            >
              <span className="demo-login-icon">
                <Compass size={19} />
              </span>
              <span>
                <strong>Demo creator</strong>
                <small>Lena · events & sales</small>
              </span>
              <ArrowRight size={16} />
            </button>
          </div>

          <p className="auth-switch">
            {isSignup ? "Already have an account?" : "New to Reune?"}{" "}
            <Link to={switchLink}>{isSignup ? "Log in" : "Create an account"}</Link>
          </p>
        </div>
      </main>
    </div>
  );
}
