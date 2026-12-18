// POST /api/auth/exchange
// يستلم Firebase ID Token، يتحقق منه (توقيع Google + المشروع + البريد الموثّق)،
// يربطه بنفس مستخدم Supabase القديم عبر البريد (نفس الـ id والبيانات والصلاحيات)،
// يرفض المحظور، ثم يرجّع جلسة Supabase أصلية (access/refresh) متوافقة مع باقي النظام.
// السر الوحيد المستخدم: SUPABASE_SERVICE_KEY (موجود مسبقاً في Cloudflare Secrets).

const SUPA = "https://shzersgqukwbqrxnagrr.supabase.co";
const PUB = "sb_publishable_v5O4BVtBkFx8gS_lSYiejg_EPR9dBKA"; // مفتاح عام
const FB_PROJECT = "munsqii";
const JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const PROVIDERS = ["google.com", "password"];

const json = (o, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const fail = (error, message, status, extra = {}) => json({ error, message, ...extra }, status);

const b64 = (s) => {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(s + "=".repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
};
const part = (s) => JSON.parse(new TextDecoder().decode(b64(s)));

async function verifyFirebase(token) {
  const [h, p, s] = String(token || "").split(".");
  if (!h || !p || !s) throw new Error("bad token");
  const head = part(h), c = part(p);
  if (head.alg !== "RS256" || !head.kid) throw new Error("bad header");
  const jwks = await (await fetch(JWKS_URL, { cf: { cacheTtl: 3600, cacheEverything: true } })).json();
  const jwk = (jwks.keys || []).find((k) => k.kid === head.kid);
  if (!jwk) throw new Error("unknown key");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64(s), new TextEncoder().encode(h + "." + p));
  const now = Math.floor(Date.now() / 1000);
  if (!ok || c.aud !== FB_PROJECT || c.iss !== "https://securetoken.google.com/" + FB_PROJECT) throw new Error("invalid");
  if (!c.sub || c.exp <= now || c.iat > now + 60) throw new Error("expired");
  return c;
}

export async function onRequestPost({ request: req, env }) {
  const url = new URL(req.url);
  const origin = req.headers.get("origin");
  if (origin && new URL(origin).host !== url.host) return fail("origin", "origin", 403);
  if (!env.SUPABASE_SERVICE_KEY) return fail("server", "server key missing", 500);

  const auth = req.headers.get("authorization") || "";
  let c;
  try {
    c = await verifyFirebase(auth.replace(/^Bearer\s+/i, ""));
  } catch {
    return fail("token", "تعذّر التحقق من تسجيل الدخول", 401);
  }
  const email = String(c.email || "").trim().toLowerCase();
  if (!email) return fail("email", "لا يوجد بريد في الحساب", 403);
  if (c.email_verified !== true) return fail("email_not_verified", "وثّق بريدك الإلكتروني أولاً", 403);
  if (!PROVIDERS.includes(c.firebase?.sign_in_provider)) return fail("provider", "طريقة الدخول غير مدعومة", 403);

  const secret = env.SUPABASE_SERVICE_KEY;
  // المفاتيح الجديدة sb_secret_... مو JWT، لازم تنرسل في apikey فقط بدون Authorization
  const adm = { apikey: secret, "Content-Type": "application/json" };
  if (!secret.startsWith("sb_secret_")) adm.Authorization = `Bearer ${secret}`;
  try {
    // 1) المستخدم القديم بنفس البريد (يُنشأ تلقائياً فقط لو ما كان موجود). لا يُرسل أي بريد.
    const g = await fetch(`${SUPA}/auth/v1/admin/generate_link`, {
      method: "POST",
      headers: adm,
      body: JSON.stringify({ type: "magiclink", email, data: { full_name: c.name || "" } }),
    });
    const gj = await g.json().catch(() => ({}));
    const hashed = gj.hashed_token || gj.properties?.hashed_token;
    const uid = gj.id || gj.user?.id;
    if (!g.ok || !hashed || !uid) throw new Error("generate_link " + g.status);

    // 2) الحظر: حقل GoTrue + جدول الحظر الخاص بالموقع (ban_status)
    const until = gj.banned_until || gj.user?.banned_until;
    let ban = until && new Date(until) > new Date() ? { banned: true } : null;
    if (!ban) {
      const b = await fetch(`${SUPA}/rest/v1/rpc/ban_status`, { method: "POST", headers: adm, body: JSON.stringify({ p_uid: uid }) });
      if (!b.ok) throw new Error("ban_status " + b.status);
      const x = await b.json();
      if (x && x.banned) ban = x;
    }
    if (ban) return fail("banned", "banned", 403, { uid, email, reason: ban.reason || "", status: ban.status || "" });

    // 3) جلسة Supabase أصلية لنفس الـ user id (نفس التوكن اللي يتحقق منه /api/* وقاعدة البيانات)
    const v = await fetch(`${SUPA}/auth/v1/verify`, {
      method: "POST",
      headers: { apikey: PUB, "Content-Type": "application/json" },
      body: JSON.stringify({ type: "magiclink", token_hash: hashed }),
    });
    const s = await v.json().catch(() => ({}));
    if (!v.ok || !s.access_token) {
      if (s.error_code === "user_banned" || /banned/i.test(s.msg || s.message || "")) return fail("banned", "banned", 403, { uid, email });
      throw new Error("verify " + v.status);
    }
    return json({ access_token: s.access_token, refresh_token: s.refresh_token, expires_in: s.expires_in, token_type: "bearer" });
  } catch (e) {
    console.error(e.message);
    return fail("exchange", "تعذّر تسجيل الدخول، جرّب مرة ثانية [" + e.message + "]", 500);
  }
}
