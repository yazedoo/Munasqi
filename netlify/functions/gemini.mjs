// Netlify Function — وسيط Gemini لتطبيق منسّقي
// المفتاح سرّي في Netlify (GEMINI_KEY) ولا يوصل للمستخدم.
const ALLOWED_MODELS = ["gemini-3.5-flash-lite", "gemini-3.6-flash", "gemini-3.5-flash", "gemini-3.1-flash-image"];
const MAX_BODY = 5.5 * 1024 * 1024; // حد Netlify للطلب حوالي 6MB

const SUPA = "https://shzersgqukwbqrxnagrr.supabase.co";
const SUPA_KEY = "sb_publishable_v5O4BVtBkFx8gS_lSYiejg_EPR9dBKA"; // مفتاح عام
const IMAGES_ENABLED = false; // خلّها true لما تخلي NOIMG=false
const IMAGE_COST = 10, DAILY = 30, MONTHLY = 300; // يعني 3 صور باليوم و30 بالشهر
const TEXT_DAILY = 150; // حد عادل لطلبات النص

const json = (o, status = 200, extra = {}) =>
  new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json", ...extra } });
const fail = (message, status) => json({ error: { message } }, status);

async function rpc(name, args, secret) {
  const r = await fetch(`${SUPA}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { apikey: secret, Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  if (!r.ok) throw new Error(`${name} ${r.status} ${await r.text()}`);
  return r.json();
}

export default async (req) => {
  // يقبل فقط الطلبات من نفس موقعك
  const origin = req.headers.get("origin");
  if (origin && new URL(origin).host !== new URL(req.url).host) return json({ error: { message: "origin" } }, 403);

  const path = new URL(req.url).pathname;
  const me = req.method === "GET" && path === "/api/me";
  if (!me && req.method !== "POST") return fail("method", 405);
  const m = path.match(/\/([\w.-]+):generateContent$/);
  if (!me && (!m || !ALLOWED_MODELS.includes(m[1]))) return fail("model", 404);
  const isImage = !me && m[1].includes("image");
  if (isImage && !IMAGES_ENABLED) return fail("ميزات الصور لسه ما انفتحت", 402);

  // التحقق من تسجيل الدخول
  const auth = req.headers.get("authorization") || "";
  if (!auth.startsWith("Bearer ")) return fail("login", 401);
  const u = await fetch(`${SUPA}/auth/v1/user`, { headers: { apikey: SUPA_KEY, Authorization: auth } });
  if (u.status === 401 || u.status === 403) return fail("login", 401);
  if (!u.ok) return fail("auth unavailable", 503);
  const { id } = await u.json();
  const secret = Netlify.env.get("SUPABASE_SERVICE_KEY");
  if (!secret) return fail("server key missing", 500);

  const key = Netlify.env.get("GEMINI_KEY");
  if (!key) return json({ error: { message: "server key missing" } }, 500);

  const body = me ? "" : await req.text();
  if (body.length > MAX_BODY) return json({ error: { message: "big" } }, 413);

  // الخصم قبل الطلب
  let left = {};
  try {
    const c = await rpc("consume_credit", { p_user: id, p_cost: isImage ? IMAGE_COST : 0, p_daily: DAILY, p_monthly: MONTHLY }, secret);
    if (me) return json(c);
    left = { "x-daily-left": String(c.daily_left), "x-monthly-left": String(c.monthly_left) };
    if (isImage && !c.ok) return json({ error: { message: "خلص رصيد الصور، يتجدد لاحقاً" } }, 402, left);
    if (!isImage && !(await rpc("consume_text", { p_user: id, p_limit: TEXT_DAILY }, secret)))
      return fail("وصلت الحد اليومي للتنسيق، ارجع بكرة 🤍", 402);
  } catch (e) {
    console.error(e.message);
    return fail("credits unavailable", 500);
  }

  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m[1]}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body,
  });
  return new Response(r.body, { status: r.status, headers: { "Content-Type": "application/json", ...left } });
};

export const config = {
  path: "/api/*",
  rateLimit: { windowLimit: 20, windowSize: 60, aggregateBy: ["ip", "domain"] }, // 20 طلب/دقيقة لكل IP
};
