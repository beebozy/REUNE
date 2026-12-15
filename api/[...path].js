// Vercel serverless proxy: forwards same-origin `/api/*` requests to the local
// Reune API tunnel. The browser never calls the tunnel directly, so there is no
// CORS preflight and free-tunnel browser screening pages cannot break fetch().
//
// Set REUNE_API_TUNNEL_URL in the Vercel project environment to the public
// HTTPS tunnel URL pointing at localhost:8787 (e.g. a Pinggy URL).

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

// Headers we do not forward to the upstream Reune API.
const REQUEST_SKIP = new Set([
  "host",
  "origin",
  "referer",
  "user-agent",
  "content-length",
  "accept-encoding",
]);

const RESPONSE_SKIP = new Set([
  ...HOP_BY_HOP,
  "content-encoding",
  "content-length",
  "access-control-allow-origin",
  "access-control-allow-credentials",
  "access-control-allow-headers",
  "access-control-allow-methods",
  "vary",
]);

async function readBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (Buffer.isBuffer(req.body)) return req.body;
    if (typeof req.body === "string") return Buffer.from(req.body);
    return Buffer.from(JSON.stringify(req.body));
  }
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

module.exports = async function handler(req, res) {
  const base = process.env.REUNE_API_TUNNEL_URL;
  if (!base) {
    res.statusCode = 500;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ error: "proxy_not_configured" }));
    return;
  }

  const url = `${base.replace(/\/+$/, "")}${req.url ?? "/"}`;
  const method = (req.method ?? "GET").toUpperCase();

  const headers = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (REQUEST_SKIP.has(lower) || HOP_BY_HOP.has(lower)) continue;
    headers[lower] = Array.isArray(value) ? value.join(", ") : value;
  }
  // Skip Pinggy's free-tier browser screening page for server-side proxying.
  headers["x-pinggy-no-screen"] = "1";
  headers["user-agent"] = "reune-vercel-proxy/1.0";

  const init = { method, headers, redirect: "manual" };
  if (method !== "GET" && method !== "HEAD") {
    init.body = await readBody(req);
  }

  let upstream;
  try {
    upstream = await fetch(url, init);
  } catch (error) {
    res.statusCode = 502;
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        error: "upstream_unreachable",
        message: error instanceof Error ? error.message : String(error),
      }),
    );
    return;
  }

  res.statusCode = upstream.status;
  upstream.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (RESPONSE_SKIP.has(lower)) return;
    res.setHeader(key, value);
  });
  // Keep responses uncached so payment/order status polling stays fresh.
  if ((req.url ?? "").startsWith("/api/")) {
    res.setHeader("cache-control", "no-store");
  }

  const body = Buffer.from(await upstream.arrayBuffer());
  res.setHeader("content-length", String(body.length));
  res.end(body);
};
