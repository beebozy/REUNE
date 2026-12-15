import { useMemo, useState } from "react";

import {
  cn,
  formatCkb,
  formatDate,
  formatTime,
  isUpcoming,
  shortAddress,
} from "../lib/format";
import { Link } from "../router";
import { useApp } from "../store/AppStore";
import {
  ArrowRight,
  Calendar,
  Compass,
  MapPin,
  QrCode,
  Sparkles,
  Ticket,
  Wallet,
} from "../components/Icons";
import { Avatar, Badge, Button, EmptyState, Tabs } from "../components/ui";

const MONTH = new Intl.DateTimeFormat("en-US", { month: "short" });
const DAY = new Intl.DateTimeFormat("en-US", { day: "numeric" });

type TicketRow = {
  ticketId: string;
  code: string;
  status: string;
  pricePaidCkb: number;
  purchasedAt: string;
  eventId: string;
  title: string;
  startsAt: string;
  endsAt: string;
  venue: string;
  city: string;
  coverUrl: string;
  typeName: string;
  organizer: string;
};

export function WalletPage() {
  const { user, myTickets, findEventById, connectWallet, logout } = useApp();
  const [tab, setTab] = useState("upcoming");

  const rows = useMemo<TicketRow[]>(() => {
    return myTickets.map((ticket) => {
      const event = findEventById(ticket.eventId);
      const type = event?.ticketTypes.find((entry) => entry.id === ticket.ticketTypeId);
      return {
        ticketId: ticket.id,
        code: ticket.code,
        status: ticket.status,
        pricePaidCkb: ticket.pricePaidCkb,
        purchasedAt: ticket.purchasedAt,
        eventId: ticket.eventId,
        title: event?.title ?? "Event removed",
        startsAt: event?.startsAt ?? ticket.purchasedAt,
        endsAt: event?.endsAt ?? ticket.purchasedAt,
        venue: event?.venue ?? "Venue unavailable",
        city: event?.city ?? "",
        coverUrl: event?.coverUrl ?? "",
        typeName: type?.name ?? "Ticket",
        organizer: event?.organizer.name ?? "Reune",
      };
    });
  }, [myTickets, findEventById]);

  if (!user) {
    return (
      <div className="app-page narrow-page">
        <EmptyState
          icon={<Wallet size={30} />}
          title="Log in to open your wallet"
          description="Your tickets live in your Reune wallet. Sign in to see upcoming events, past passes and QR codes."
          action={
            <div className="inline-actions">
              <Link to="/login?next=/wallet" className="btn btn-primary">
                Log in
              </Link>
              <Link to="/signup?next=/wallet" className="btn btn-outline">
                Create account
              </Link>
            </div>
          }
        />
      </div>
    );
  }

  const upcoming = rows
    .filter((row) => isUpcoming(row.startsAt) && row.status !== "VOID")
    .sort((a, b) => +new Date(a.startsAt) - +new Date(b.startsAt));
  const past = rows
    .filter((row) => !isUpcoming(row.startsAt) || row.status === "VOID")
    .sort((a, b) => +new Date(b.startsAt) - +new Date(a.startsAt));

  const activeList = tab === "past" ? past : upcoming;
  const spent = rows.reduce((total, row) => total + row.pricePaidCkb, 0);
  const firstName = user.name.split(" ")[0];

  return (
    <div className="app-page wallet-page">
      <section className="wallet-hero">
        <div className="wallet-hero-copy">
          <span className="eyebrow">
            <Sparkles size={13} /> Ticket wallet
          </span>
          <h1>Hey {firstName}. Your next room is waiting.</h1>
          <p>
            Every ticket you own, in one place. Open a pass to show the QR code
            at the door.
          </p>
          <div className="wallet-hero-actions">
            <Link to="/discover" className="btn btn-dark">
              <Compass size={17} /> Find more events
            </Link>
            <button type="button" className="ghost-button" onClick={logout}>
              Switch account
            </button>
          </div>
        </div>

        <div className="wallet-hero-card">
          <div className="wallet-hero-card-top">
            <Avatar name={user.name} size={42} />
            <div>
              <strong>{user.name}</strong>
              <span>{user.handle}</span>
            </div>
            <Badge tone={user.role === "creator" ? "coral" : "lime"}>
              {user.role === "creator" ? "Creator" : "Attendee"}
            </Badge>
          </div>
          {user.walletAddress ? (
            <div className="wallet-address">
              <Wallet size={16} />
              <span>{shortAddress(user.walletAddress)}</span>
              <Badge tone="outline">Connected</Badge>
            </div>
          ) : (
            <button
              type="button"
              className="wallet-connect"
              onClick={() => connectWallet()}
            >
              <Wallet size={16} /> Connect CKB wallet
            </button>
          )}
          <div className="wallet-hero-stats">
            <div>
              <strong>{upcoming.length}</strong>
              <span>upcoming</span>
            </div>
            <div>
              <strong>{past.length}</strong>
              <span>past</span>
            </div>
            <div>
              <strong>{spent === 0 ? "0" : formatCkb(spent)}</strong>
              <span>ticket spend</span>
            </div>
          </div>
        </div>
      </section>

      <div className="wallet-tabs-row">
        <Tabs
          tabs={[
            { id: "upcoming", label: "Upcoming", count: upcoming.length },
            { id: "past", label: "Past", count: past.length },
          ]}
          active={tab}
          onChange={setTab}
        />
        {tab === "upcoming" && upcoming.length > 0 && (
          <span className="wallet-tabs-note">
            Passes stay available offline once opened.
          </span>
        )}
      </div>

      {activeList.length === 0 ? (
        <EmptyState
          icon={<Ticket size={30} />}
          title={tab === "past" ? "No past tickets yet" : "No upcoming tickets"}
          description={
            tab === "past"
              ? "Once you have attended an event, the pass will appear here as a keepsake."
              : "Find something worth showing up for and your ticket will land here instantly."
          }
          action={
            <Link to="/discover" className="btn btn-primary">
              <Compass size={17} /> Discover events
            </Link>
          }
        />
      ) : (
        <div className="wallet-list">
          {activeList.map((row) => {
            const start = new Date(row.startsAt);
            const checkedIn = row.status === "CHECKED_IN";
            const issuing = row.status === "ISSUING";
            return (
              <article
                key={row.ticketId}
                className={cn("wallet-ticket", checkedIn && "wallet-ticket-used")}
              >
                <div className="wallet-ticket-date" aria-hidden="true">
                  <strong>{DAY.format(start)}</strong>
                  <span>{MONTH.format(start)}</span>
                </div>

                <div className="wallet-ticket-cover">
                  {row.coverUrl ? <img src={row.coverUrl} alt="" /> : null}
                </div>

                <div className="wallet-ticket-body">
                  <div className="wallet-ticket-top">
                    <Badge
                      tone={
                        checkedIn || issuing
                          ? "neutral"
                          : row.status === "VOID"
                            ? "warn"
                            : "lime"
                      }
                    >
                      {checkedIn
                        ? "Checked in"
                        : row.status === "VOID"
                          ? "Void"
                          : issuing
                            ? "Issuing on CKB"
                            : "Valid pass"}
                    </Badge>
                    <span className="wallet-ticket-type">{row.typeName}</span>
                  </div>
                  <h3>{row.title}</h3>
                  <p className="wallet-ticket-line">
                    <MapPin size={15} /> {row.venue}
                    {row.city ? `, ${row.city}` : ""}
                  </p>
                  <p className="wallet-ticket-line">
                    <Calendar size={15} /> {formatDate(row.startsAt)} · {formatTime(row.startsAt)}
                    <span className="wallet-ticket-dot">·</span> {row.organizer}
                  </p>
                </div>

                <div className="wallet-ticket-actions">
                  <span className="wallet-ticket-price">
                    {row.pricePaidCkb === 0 ? "Free" : formatCkb(row.pricePaidCkb)}
                  </span>
                  <Link
                    to={`/tickets/${row.ticketId}`}
                    className={cn(
                      "btn",
                      row.status === "VOID" ? "btn-soft" : "btn-dark",
                      "btn-sm",
                    )}
                  >
                    <QrCode size={15} /> View pass
                  </Link>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <div className="wallet-foot-note">
        <Badge tone="outline">
          <Wallet size={13} /> Owned by your wallet
        </Badge>
        <p>
          Tickets are verifiable digital assets. On-chain state stays behind the
          scenes — you only ever see the pass.
        </p>
        <Button variant="ghost" size="sm" onClick={() => connectWallet()}>
          Refresh wallet
        </Button>
      </div>
    </div>
  );
}
