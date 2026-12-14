import { useEffect, useMemo, useState } from "react";

import { cn, isUpcoming } from "../lib/format";
import { CATEGORIES } from "../lib/images";
import type { EventItem } from "../lib/types";
import { useRouter } from "../router";
import { useApp } from "../store/AppStore";
import { EventCard, eventRemaining } from "../components/EventCard";
import { Close, Compass, Filter, MapPin, Search, Sparkles } from "../components/Icons";
import { Badge, Button, EmptyState, Select } from "../components/ui";

type DateFilter = "any" | "week" | "weekend" | "month";
type SortOption = "soonest" | "price" | "popular";

const DATE_OPTIONS: Array<{ value: DateFilter; label: string }> = [
  { value: "any", label: "Any date" },
  { value: "week", label: "Next 7 days" },
  { value: "weekend", label: "This weekend" },
  { value: "month", label: "Next 30 days" },
];

const SORT_OPTIONS: Array<{ value: SortOption; label: string }> = [
  { value: "soonest", label: "Soonest first" },
  { value: "price", label: "Lowest price" },
  { value: "popular", label: "Most popular" },
];

function minPrice(event: EventItem): number {
  if (event.ticketTypes.length === 0) return Number.POSITIVE_INFINITY;
  return Math.min(...event.ticketTypes.map((type) => type.priceCkb));
}

function soldCount(event: EventItem): number {
  return event.ticketTypes.reduce((total, type) => total + type.sold, 0);
}

function matchesDate(event: EventItem, filter: DateFilter): boolean {
  const start = new Date(event.startsAt);
  const now = new Date();
  const days = (start.getTime() - now.getTime()) / 86_400_000;
  if (filter === "any") return true;
  if (days < 0) return false;
  if (filter === "week") return days <= 7;
  if (filter === "month") return days <= 30;
  if (filter === "weekend") {
    const day = start.getDay();
    return days <= 10 && (day === 0 || day === 6);
  }
  return true;
}

export function DiscoverPage() {
  const { events } = useApp();
  const { search } = useRouter();
  const searchString = search.toString();

  const [query, setQuery] = useState(() => search.get("q") ?? "");
  const [category, setCategory] = useState(() => search.get("category") ?? "All");
  const [city, setCity] = useState(() => search.get("city") ?? "All cities");
  const [date, setDate] = useState<DateFilter>("any");
  const [sort, setSort] = useState<SortOption>("soonest");
  const [mobileFilters, setMobileFilters] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(searchString);
    setQuery(params.get("q") ?? "");
    setCategory(params.get("category") ?? "All");
    setCity(params.get("city") ?? "All cities");
  }, [searchString]);

  const published = useMemo(
    () => events.filter((event) => event.status === "PUBLISHED"),
    [events],
  );

  const cities = useMemo(
    () => Array.from(new Set(published.map((event) => event.city))).sort(),
    [published],
  );

  const results = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = published.filter((event) => {
      if (category !== "All" && event.category !== category) return false;
      if (city !== "All cities" && event.city !== city) return false;
      if (!matchesDate(event, date)) return false;
      if (!needle) return true;
      const haystack = [
        event.title,
        event.summary,
        event.description,
        event.venue,
        event.city,
        event.category,
        event.organizer.name,
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(needle);
    });

    return filtered.sort((a, b) => {
      if (sort === "price") return minPrice(a) - minPrice(b);
      if (sort === "popular") return soldCount(b) - soldCount(a);
      return +new Date(a.startsAt) - +new Date(b.startsAt);
    });
  }, [published, query, category, city, date, sort]);

  const activeFilters =
    (query.trim() ? 1 : 0) +
    (category !== "All" ? 1 : 0) +
    (city !== "All cities" ? 1 : 0) +
    (date !== "any" ? 1 : 0);

  const clearAll = () => {
    setQuery("");
    setCategory("All");
    setCity("All cities");
    setDate("any");
  };

  return (
    <div className="discover-page">
      <div className="discover-hero">
        <div>
          <Badge tone="lime">
            <Sparkles size={13} /> {published.filter((event) => isUpcoming(event.startsAt)).length} events live
          </Badge>
          <h1>Find something worth showing up for.</h1>
          <p>
            Meetups, workshops, conferences and nights out — filtered by what
            you actually care about.
          </p>
        </div>
        <div className="discover-hero-mark" aria-hidden="true">
          <Compass size={64} />
        </div>
      </div>

      <div className="search-panel">
        <div className="search-bar">
          <Search size={20} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search events, cities, organizers…"
            aria-label="Search events"
          />
          {query && (
            <button
              type="button"
              className="search-clear"
              onClick={() => setQuery("")}
              aria-label="Clear search"
            >
              <Close size={16} />
            </button>
          )}
        </div>

        <button
          type="button"
          className={cn("mobile-filter-toggle", mobileFilters && "is-open")}
          onClick={() => setMobileFilters((open) => !open)}
        >
          <Filter size={17} /> Filters
          {activeFilters > 0 && <span className="filter-count">{activeFilters}</span>}
        </button>

        <div className={cn("search-filters", mobileFilters && "search-filters-open")}>
          <div className="select-with-icon">
            <MapPin size={17} />
            <Select value={city} onChange={(event) => setCity(event.target.value)} aria-label="City">
              <option>All cities</option>
              {cities.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </Select>
          </div>
          <div className="select-with-icon">
            <Compass size={17} />
            <Select
              value={date}
              onChange={(event) => setDate(event.target.value as DateFilter)}
              aria-label="Date"
            >
              {DATE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="select-with-icon">
            <Filter size={17} />
            <Select
              value={sort}
              onChange={(event) => setSort(event.target.value as SortOption)}
              aria-label="Sort"
            >
              {SORT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>
        </div>
      </div>

      <div className="category-chips" role="tablist" aria-label="Categories">
        {CATEGORIES.map((item) => (
          <button
            key={item}
            type="button"
            role="tab"
            aria-selected={category === item}
            className={cn("category-chip", category === item && "category-chip-active")}
            onClick={() => setCategory(item)}
          >
            {item}
          </button>
        ))}
      </div>

      <div className="results-head">
        <p>
          <strong>{results.length}</strong> {results.length === 1 ? "event" : "events"}
          {category !== "All" && <> in <strong>{category}</strong></>}
          {city !== "All cities" && <> · <strong>{city}</strong></>}
        </p>
        {activeFilters > 0 && (
          <Button variant="ghost" size="sm" onClick={clearAll}>
            <Close size={15} /> Clear filters
          </Button>
        )}
      </div>

      {results.length === 0 ? (
        <EmptyState
          icon={<Search size={30} />}
          title="No events match those filters"
          description="Try a broader search, a different city, or clear the filters to see everything happening."
          action={
            <Button variant="primary" onClick={clearAll}>
              Reset filters
            </Button>
          }
        />
      ) : (
        <div className="event-grid event-grid-discover">
          {results.map((event) => (
            <div key={event.id} className="event-cell">
              <EventCard event={event} />
              {eventRemaining(event) > 0 && eventRemaining(event) <= 12 && (
                <span className="event-urgency">Only {eventRemaining(event)} left</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
