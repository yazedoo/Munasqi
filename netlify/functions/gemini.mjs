const ALLOWED_MODELS = ["gemini-3.5-flash-lite", "gemini-3.6-flash", "gemini-3.5-flash", "gemini-3.1-flash-image"];
const MAX_BODY = 5.5 * 1024 * 1024;

const json = (o, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });

export default async (req) => {
  if (req.method !== "POST") return json({ error: { message: "method" } }, 405);

  const origin = req.headers.get("origin");
  if (origin && new URL(origin).host !== new URL(req.url).host) return json({ error: { message: "origin" } }, 403);

  const m = new URL(req.url).pathname.match(/\/([\w.-]+):generateContent$/);
  if (!m || !ALLOWED_MODELS.includes(m[1])) return json({ error: { message: "model" } }, 404);

  const key = Netlify.env.get("GEMINI_KEY");
  if (!key) return json({ error: { message: "server key missing" } }, 500);

  const body = await req.text();
  if (body.length > MAX_BODY) return json({ error: { message: "big" } }, 413);

  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m[1]}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body,
  });
  return new Response(r.body, { status: r.status, headers: { "Content-Type": "application/json" } });
};

export const config = {
  path: "/api/*",
  rateLimit: { windowLimit: 20, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
