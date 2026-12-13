const SUPA = "https://shzersgqukwbqrxnagrr.supabase.co";
const PUB = "sb_publishable_v5O4BVtBkFx8gS_lSYiejg_EPR9dBKA"; // مفتاح عام
const MODELS = ["gemini-3.5-flash-lite", "gemini-3.6-flash", "gemini-3.5-flash"]; // نص فقط، الصور مقفلة
const DAILY = 30, MONTHLY = 300, TEXT_DAILY = 150;

const json = (o, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
const fail = (message, status) => json({ error: { message } }, status);

export async function onRequest({ request: req, env }) {
  const url = new URL(req.url);
  const me = req.method === "GET" && url.pathname === "/api/me";
  const m = url.pathname.match(/\/([\w.-]+):generateContent$/);
  const origin = req.headers.get("origin");
  if (origin && new URL(origin).host !== url.host) return fail("origin", 403);
  if (!me && (req.method !== "POST" || !m || !MODELS.includes(m[1]))) return fail("غير متاح", 404);
  if (!env.GEMINI_KEY || !env.SUPABASE_SERVICE_KEY) return fail("server key missing", 500);

  const auth = req.headers.get("authorization") || "";
  const u = await fetch(`${SUPA}/auth/v1/user`, { headers: { apikey: PUB, Authorization: auth } });
  if (!u.ok) return fail("login", 401);
  const { id } = await u.json();

  const secret = env.SUPABASE_SERVICE_KEY;
  const rpc = async (name, args) => {
    const r = await fetch(`${SUPA}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: { apikey: secret, Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
      body: JSON.stringify(args),
    });
    if (!r.ok) throw new Error(`${name} ${r.status}`);
    return r.json();
  };

  try {
    if (me) return json(await rpc("consume_credit", { p_user: id, p_cost: 0, p_daily: DAILY, p_monthly: MONTHLY }));
    if (!(await rpc("consume_text", { p_user: id, p_limit: TEXT_DAILY })))
      return fail("وصلت الحد اليومي للتنسيق، ارجع بكرة 🤍", 402);
  } catch (e) {
    console.error(e.message);
    return fail("credits unavailable", 500);
  }

  const body = await req.text();
  if (body.length > 5500000) return fail("big", 413);
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m[1]}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_KEY },
    body,
  });
  return new Response(r.body, { status: r.status, headers: { "Content-Type": "application/json" } });
}
