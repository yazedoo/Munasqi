const SUPA = "https://shzersgqukwbqrxnagrr.supabase.co";
const PUB = "sb_publishable_v5O4BVtBkFx8gS_lSYiejg_EPR9dBKA"; // مفتاح عام
const MODELS = ["gemini-3.5-flash-lite", "gemini-3.6-flash", "gemini-3.5-flash"]; // نص فقط، الصور مقفلة
// الحدود تتغير من لوحة المطوّر (تبويب الرصيد)

const json = (o, status = 200, extra = {}) =>
  new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json", ...extra } });
const fail = (message, status) => json({ error: { message } }, status);
const percentLeft = (used, max) => (max > 0 ? Math.max(0, Math.ceil(100 - (used * 100) / max)) : 0);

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

  let dev = false, limit = 0;
  try {
    // المطوّر = نفس فحص لوحة المطوّر: قاعدة البيانات ترفض admin_stats لغيره
    const a = await fetch(`${SUPA}/rest/v1/rpc/admin_stats`, {
      method: "POST",
      headers: { apikey: PUB, Authorization: auth, "Content-Type": "application/json" },
      body: "{}",
    });
    dev = a.ok;
    const L = dev ? null : await rpc("get_limits", { p_user: id });
    if (L && !me && L.ai_off) return fail("الذكاء الاصطناعي متوقف مؤقتاً، جرّب بعد شوي 🤍", 402);
    if (L?.unlimited) dev = true; // مستخدم عطاه المطوّر رصيد مفتوح

    if (dev) {
      if (me) return json({ unlimited: true, percent_left: 100 });
    } else {
      const used = Number(await rpc("add_tokens", { p_user: id, p_tokens: 0 }));
      if (me) return json({ unlimited: false, percent_left: percentLeft(used, L.monthly) });
      limit = L.monthly;
      if (used >= limit) return fail("خلص رصيدك لهذا الشهر، يتجدد أول الشهر الجاي 🤍", 402);
      if (!(await rpc("consume_text", { p_user: id, p_limit: L.daily })))
        return fail("وصلت الحد اليومي للتنسيق، ارجع بكرة 🤍", 402);
    }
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
  const text = await r.text();
  const headers = { "Content-Type": "application/json" };
  if (dev) headers["x-unlimited"] = "1";
  else if (r.ok) {
    try {
      const tokens = Number(JSON.parse(text).usageMetadata?.totalTokenCount) || 0;
      const used = Number(await rpc("add_tokens", { p_user: id, p_tokens: tokens }));
      headers["x-percent-left"] = String(percentLeft(used, limit));
    } catch (e) {
      console.error(e.message);
    }
  }
  return new Response(text, { status: r.status, headers });
}
