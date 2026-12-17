import { useEffect, useRef, useState } from "react";

import { cn } from "../lib/format";
import { Link, useRouter } from "../router";
import { useApp } from "../store/AppStore";
import {
  Chart,
  Close,
  Compass,
  Grid,
  LogOut,
  Menu,
  Plus,
  Scan,
  Sparkles,
  Ticket,
  User,
  Wallet,
  Zap,
} from "./Icons";
import { Avatar, Badge, Button, buttonClass } from "./ui";

export function Brand({ size = "md" }: { size?: "sm" | "md" | "lg" }) {
  return (
    <Link to="/" className={cn("brand", `brand-${size}`)} aria-label="Reune home">
      <span className="brand-mark" aria-hidden="true">
        <Sparkles size={size === "lg" ? 26 : 20} strokeWidth={2.4} />
      </span>
      <span className="brand-word">reune</span>
    </Link>
  );
}

export function SiteHeader() {
  const { user, logout } = useApp();
  const { pathname } = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const [userOpen, setUserOpen] = useState(false);
  const userMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMenuOpen(false);
    setUserOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!userOpen) return;
    const handler = (event: MouseEvent) => {
      if (!userMenuRef.current?.contains(event.target as Node)) setUserOpen(false);
    };
    window.addEventListener("mousedown", handler);
    return () => window.removeEventListener("mousedown", handler);
  }, [userOpen]);

  const primaryHref = user?.role === "creator" ? "/dashboard" : "/wallet";
  const isDemo = user?.email.endsWith("reune.demo");

  return (
    <header className="site-header">
      <div className="header-inner">
        <Brand />

        <nav className={cn("header-nav", menuOpen && "header-nav-open")} aria-label="Main">
          <Link
            to="/discover"
            className={cn("nav-link", pathname.startsWith("/discover") && "nav-link-active")}
          >
            <Compass size={17} /> Discover
          </Link>
          <Link
            to="/fiber"
            className={cn("nav-link", pathname === "/fiber" && "nav-link-active")}
          >
            <Zap size={17} /> Fiber channel
          </Link>
          <Link to="/#how-it-works" className="nav-link">
            How it works
          </Link>
          <Link to="/#about" className="nav-link">
            About
          </Link>
          {user?.role === "creator" && (
            <Link
              to="/scan"
              className={cn("nav-link", pathname === "/scan" && "nav-link-active")}
            >
              <Scan size={17} /> Scan
            </Link>
          )}
          <div className="header-mobile-actions">
            {user ? (
              <Link to={primaryHref} className={buttonClass("dark", "md", true)}>
                {user.role === "creator" ? "Dashboard" : "My tickets"}
              </Link>
            ) : (
              <>
                <Link to="/login" className={buttonClass("outline", "md", true)}>
                  Log in
                </Link>
                <Link to="/signup" className={buttonClass("primary", "md", true)}>
                  Sign up
                </Link>
              </>
            )}
          </div>
        </nav>

        <div className="header-actions">
          {user ? (
            <>
              <Link
                to={user.role === "creator" ? "/dashboard/events/new" : "/discover"}
                className="header-quick-link"
              >
                {user.role === "creator" ? (
                  <>
                    <Plus size={16} /> New event
                  </>
                ) : (
                  <>
                    <Compass size={16} /> Find events
                  </>
                )}
              </Link>
              <div className="user-menu" ref={userMenuRef}>
                <button
                  type="button"
                  className="user-menu-trigger"
                  onClick={() => setUserOpen((open) => !open)}
                  aria-haspopup="menu"
                  aria-expanded={userOpen}
                >
                  <Avatar src={undefined} name={user.name} size={34} />
                  <span className="user-menu-name">
                    {user.name.split(" ")[0]}
                    {isDemo && <Badge tone="lime" className="demo-badge">demo</Badge>}
                  </span>
                </button>
                {userOpen && (
                  <div className="user-dropdown" role="menu">
                    <div className="user-dropdown-head">
                      <Avatar name={user.name} size={38} />
                      <div>
                        <strong>{user.name}</strong>
                        <span>{user.email}</span>
                      </div>
                    </div>
                    <div className="user-dropdown-role">
                      <Badge tone={user.role === "creator" ? "coral" : "lime"}>
                        {user.role === "creator" ? "Event creator" : "Attendee"}
                      </Badge>
                    </div>
                    <Link to={primaryHref} className="user-dropdown-item" role="menuitem">
                      {user.role === "creator" ? <Grid size={17} /> : <Wallet size={17} />}
                      {user.role === "creator" ? "Creator dashboard" : "Ticket wallet"}
                    </Link>
                    <Link
                      to={user.role === "creator" ? "/scan" : "/discover"}
                      className="user-dropdown-item"
                      role="menuitem"
                    >
                      {user.role === "creator" ? <Scan size={17} /> : <Ticket size={17} />}
                      {user.role === "creator" ? "Check-in scanner" : "Discover events"}
                    </Link>
                    {user.role === "creator" && (
                      <Link to="/dashboard" className="user-dropdown-item" role="menuitem">
                        <Chart size={17} /> Sales & attendees
                      </Link>
                    )}
                    <button
                      type="button"
                      className="user-dropdown-item user-dropdown-logout"
                      onClick={() => {
                        logout();
                        setUserOpen(false);
                      }}
                      role="menuitem"
                    >
                      <LogOut size={17} /> Log out
                    </button>
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              <Link to="/login" className="header-login">
                Log in
              </Link>
              <Link to="/signup" className={buttonClass("primary", "sm")}>
                Sign up
              </Link>
            </>
          )}
          <button
            type="button"
            className="header-menu-toggle"
            aria-label={menuOpen ? "Close menu" : "Open menu"}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}
          >
            {menuOpen ? <Close size={22} /> : <Menu size={22} />}
          </button>
        </div>
      </div>
    </header>
  );
}

export function requireRoleHref(role: "attendee" | "creator"): string {
  return role === "creator" ? "/dashboard" : "/wallet";
}

export const HeaderIcons = { User, Grid, Chart };
