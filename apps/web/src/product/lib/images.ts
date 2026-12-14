// Curated, license-friendly demo imagery (Unsplash CDN) and category metadata.
// Remote images are used only for the demo marketplace; a real deployment would
// serve organizer-uploaded covers from storage.

const unsplash = (id: string, width = 1200) =>
  `https://images.unsplash.com/${id}?auto=format&fit=crop&w=${width}&q=80`;

export const covers = {
  conference: unsplash("photo-1540575467063-178a50c2df87"),
  hackathon: unsplash("photo-1504384308090-c894fdcc538d"),
  workshop: unsplash("photo-1524178232363-1fb2b075b655"),
  concert: unsplash("photo-1470229722913-7c0e2dbbafd3"),
  art: unsplash("photo-1549490349-8643362247b5"),
  blockchain: unsplash("photo-1518546305927-5a555bb7020d"),
  meetup: unsplash("photo-1515187029135-18ee286d815b"),
  wellness: unsplash("photo-1544367567-0f2fcb009e0b"),
  food: unsplash("photo-1555939594-58d7cb561ad1"),
  startup: unsplash("photo-1556761175-b413da4baf72"),
  festival: unsplash("photo-1459749411175-04bf5292ceea"),
  design: unsplash("photo-1558655146-9f40138edfeb"),
  ai: unsplash("photo-1677442136019-21780ecad995"),
  outdoors: unsplash("photo-1500530855697-b586d89ba3ee"),
  film: unsplash("photo-1489599849927-2ee91cede3ba"),
} as const;

export const coverOptions: Array<{ label: string; url: string }> = [
  { label: "Conference hall", url: covers.conference },
  { label: "Hackathon", url: covers.hackathon },
  { label: "Workshop", url: covers.workshop },
  { label: "Live music", url: covers.concert },
  { label: "Art gallery", url: covers.art },
  { label: "Blockchain", url: covers.blockchain },
  { label: "Community meetup", url: covers.meetup },
  { label: "Wellness", url: covers.wellness },
  { label: "Food & drink", url: covers.food },
  { label: "Startup", url: covers.startup },
  { label: "Festival", url: covers.festival },
  { label: "Design studio", url: covers.design },
  { label: "AI / tech", url: covers.ai },
  { label: "Outdoors", url: covers.outdoors },
  { label: "Film night", url: covers.film },
];

export const avatars = [
  "https://i.pravatar.cc/160?img=12",
  "https://i.pravatar.cc/160?img=32",
  "https://i.pravatar.cc/160?img=5",
  "https://i.pravatar.cc/160?img=45",
  "https://i.pravatar.cc/160?img=15",
  "https://i.pravatar.cc/160?img=68",
];

export const CATEGORIES = [
  "All",
  "Meetups",
  "Workshops",
  "Conferences",
  "Music",
  "Art",
  "Blockchain",
  "Wellness",
  "Community",
] as const;

export type Category = (typeof CATEGORIES)[number];

/** Category → accent used for chips, tags and detail highlights. */
export const categoryAccent: Record<string, "lime" | "coral" | "ink"> = {
  Meetups: "lime",
  Workshops: "coral",
  Conferences: "ink",
  Music: "coral",
  Art: "lime",
  Blockchain: "lime",
  Wellness: "lime",
  Community: "coral",
  Hackathon: "ink",
};

export const countryCities: Record<string, string[]> = {
  Germany: ["Berlin", "Munich"],
  Portugal: ["Lisbon", "Porto"],
  Nigeria: ["Lagos", "Abuja"],
  Kenya: ["Nairobi"],
  "South Korea": ["Seoul"],
  Mexico: ["Mexico City"],
  "United States": ["New York", "San Francisco"],
  Indonesia: ["Bali"],
  Spain: ["Barcelona", "Madrid"],
  "United Kingdom": ["London"],
};
