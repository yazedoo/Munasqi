
import { generateFirebaseLink, sendGmail } from '../../_shared/google-mail.js';

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  }
});

const htmlEscape = s => String(s).replace(/[&<>"']/g, c => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}[c]));

const memLimit = new Map();

async function rateLimit(env, key) {
  const now = Date.now();

  // لو ما فيه KV نستخدم عدّاد بالذاكرة (أقل دقة لكنه يشتغل بدون إعداد)
  if (!env.EMAIL_RATE_LIMIT) {
    const cur = memLimit.get(key);
    if (cur && cur.until > now && cur.count >= 10) return false;
    memLimit.set(key, cur && cur.until > now
      ? { count: cur.count + 1, until: cur.until }
      : { count: 1, until: now + 60 * 60 * 1000 });
    if (memLimit.size > 500) memLimit.clear();
    return true;
  }

  const k = `email:${key}`;
  const current = await env.EMAIL_RATE_LIMIT.get(k, 'json');

  if (current && current.until > now && current.count >= 10) {
    return false;
  }

  const next = current && current.until > now
    ? { count: current.count + 1, until: current.until }
    : { count: 1, until: now + 60 * 60 * 1000 };

  await env.EMAIL_RATE_LIMIT.put(
    k,
    JSON.stringify(next),
    { expirationTtl: 3600 }
  );

  return true;
}

async function lookupUser(apiKey, idToken) {
  const r = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idToken })
    }
  );

  const d = await r.json();
  return r.ok ? d.users?.[0] : null;
}

export async function onRequestPost({ request, env }) {
  try {
    const origin = request.headers.get('Origin');
    const url = new URL(request.url);

    if (origin !== url.origin) {
      return json({ error: 'Forbidden' }, 403);
    }

    if (
      !env.FIREBASE_SERVICE_ACCOUNT ||
      !env.GMAIL_SENDER ||
      !env.GMAIL_CLIENT_ID ||
      !env.GMAIL_CLIENT_SECRET ||
      !env.GMAIL_REFRESH_TOKEN
    ) {
      return json({ error: 'Email service is not configured' }, 503);
    }

    const body = await request.json();
    const action = body.action;
    const email = String(body.email || '').trim().toLowerCase();

    if (
      !['verify', 'resend', 'reset'].includes(action) ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ) {
      return json({ error: 'Invalid request' }, 400);
    }

    if (!await rateLimit(env, email)) {
      return json({
        error: 'Too many requests. Try again later.'
      }, 429);
    }

    if (action !== 'reset') {
      const auth = request.headers.get('Authorization') || '';
      const idToken = auth.startsWith('Bearer ')
        ? auth.slice(7)
        : '';

      if (!idToken) {
        return json({ error: 'Unauthorized' }, 401);
      }

      const user = await lookupUser(
        'AIzaSyAftQjZ3Zs0b_mUHIjJ1_3D6a4k4mFOSJI',
        idToken
      );

      if (!user || user.email?.toLowerCase() !== email) {
        return json({ error: 'Unauthorized' }, 401);
      }

      if (user.emailVerified) {
        return json({ ok: true });
      }
    }

    const continueUrl = `${url.origin}/`;

    const firebaseLink = await generateFirebaseLink(
      env,
      email,
      action === 'reset' ? 'reset' : 'verify',
      continueUrl
    );

    const firebaseUrl = new URL(firebaseLink);
    const actionMode = firebaseUrl.searchParams.get('mode');
    const actionCode = firebaseUrl.searchParams.get('oobCode');

    if (!actionMode || !actionCode) {
      throw new Error('FIREBASE_ACTION_LINK_INVALID');
    }

    const custom = new URL('/', url.origin);
    custom.searchParams.set('munsqiEmailAction', '1');
    custom.searchParams.set('mode', actionMode);
    custom.searchParams.set('oobCode', actionCode);

    const link = custom.toString();
    const safeEmail = htmlEscape(email);
    const isReset = action === 'reset';

    const subject = isReset
      ? 'استعادة كلمة المرور | منسقي'
      : 'تأكيد بريدك الإلكتروني | منسقي';

    const heading = isReset
      ? 'إعادة تعيين كلمة المرور'
      : 'تأكيد بريدك الإلكتروني';

    const intro = isReset
      ? 'اضغط الزر أدناه لاختيار كلمة مرور جديدة لحسابك.'
      : 'أهلًا بك في منسقي. أكّد بريدك الإلكتروني لتفعيل حسابك.';

    const html = `<!doctype html>
<html lang="ar" dir="rtl">
<meta charset="utf-8">
<body style="margin:0;background:#f5f6fa;font-family:Arial,sans-serif;color:#202438">
<div style="max-width:560px;margin:32px auto;background:#fff;border-radius:18px;padding:32px">
<h1 style="color:#5546c8">منسقي</h1>
<h2>${heading}</h2>
<p>${intro}</p>
<p style="color:#667085">${safeEmail}</p>
<p style="margin:28px 0">
<a href="${link}" style="background:#5546c8;color:white;padding:14px 24px;border-radius:10px;text-decoration:none">
${isReset ? 'إعادة تعيين كلمة المرور' : 'تأكيد البريد الإلكتروني'}
</a>
</p>
<p style="font-size:13px;color:#667085">إذا لم تطلب هذه الرسالة، يمكنك تجاهلها.</p>
</div>
</body>
</html>`;

    await sendGmail(env, email, subject, html);

    return json({ ok: true });

  } catch (e) {
    console.error(
      'EMAIL_SEND_ERROR:',
      e?.message,
      e?.stack
    );

    const message = String(e?.message || 'INTERNAL_ERROR');

    if (message === 'RATE_LIMIT_NOT_CONFIGURED') {
      return json({
        error: 'Email rate-limit storage is not configured'
      }, 503);
    }

    return json({
      error: message
    }, 502);
  }
}
