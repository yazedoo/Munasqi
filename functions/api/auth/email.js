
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
      !env.MAIL_SCRIPT_URL ||
      !env.MAIL_SECRET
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
    const logoUrl = `${url.origin}/logo-email.png`;

    const subject = isReset
      ? 'استعادة كلمة المرور | منسقي'
      : 'تأكيد بريدك الإلكتروني | منسقي';

    const heading = isReset
      ? 'إعادة تعيين كلمة المرور'
      : 'تأكيد بريدك الإلكتروني';

    const intro = isReset
      ? 'وصلنا طلب لإعادة تعيين كلمة المرور لحسابك. اضغط الزر لاختيار كلمة مرور جديدة.'
      : 'أهلًا بك في منسقي. أكّد بريدك الإلكتروني لتفعيل حسابك.';

    const button = isReset ? 'إعادة تعيين كلمة المرور' : 'تأكيد البريد الإلكتروني';
    const note = isReset
      ? 'إذا لم تطلب ذلك، تجاهل هذه الرسالة وستبقى كلمة مرورك كما هي.'
      : 'إذا لم تكن أنت من طلب إنشاء هذا الحساب، يمكنك تجاهل هذه الرسالة.';

    // النص الذي يظهر في قائمة البريد بجانب العنوان
    const preheader = htmlEscape(intro) + '&zwnj;&nbsp;'.repeat(60);

    // نكسر البريد بوسم span حتى لا يحوّله Gmail لرابط أزرق
    const emailShown = safeEmail.replace('@', '<span>@</span>');

    const html = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light only">
<meta name="supported-color-schemes" content="light only">
<title>${htmlEscape(subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f6f4ef;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:#f6f4ef;font-size:1px;line-height:1px;">${preheader}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f6f4ef;">
<tr><td align="center" style="padding:36px 16px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;">
    <tr><td align="center" style="padding-bottom:22px;">
      <img src="${logoUrl}" width="72" height="72" alt="منسقي" style="display:block;border:0;outline:none;width:72px;height:72px;">
    </td></tr>
    <tr><td style="background-color:#ffffff;border:1px solid #e7e2d8;border-radius:16px;padding:34px 28px;text-align:right;font-family:Tahoma,Arial,sans-serif;">
      <div style="width:44px;height:3px;background-color:#b8935a;margin:0 0 22px 0;"></div>
      <h1 style="margin:0 0 14px 0;font-size:24px;line-height:1.5;color:#1c1a17;font-weight:700;">${heading}</h1>
      <p style="margin:0 0 6px 0;font-size:16px;line-height:1.9;color:#4a463f;">${intro}</p>
      <p style="margin:0 0 26px 0;font-size:14px;line-height:1.6;color:#8a6a2f;direction:ltr;text-align:right;text-decoration:none;">${emailShown}</p>
      <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
        <td align="center" bgcolor="#8a6a2f" style="background-color:#8a6a2f;border-radius:10px;">
          <a href="${link}" style="display:inline-block;padding:14px 30px;font-family:Tahoma,Arial,sans-serif;font-size:16px;font-weight:700;color:#ffffff;text-decoration:none;">${button}</a>
        </td>
      </tr></table>
      <p style="margin:26px 0 0 0;font-size:13px;line-height:1.8;color:#8f8a80;">${note}</p>
    </td></tr>
    <tr><td align="center" style="padding:22px 8px 0 8px;font-family:Tahoma,Arial,sans-serif;font-size:12px;line-height:1.8;color:#8f8a80;">
      منسقي · تنظيم أذكى .. لإطلالة أجمل
    </td></tr>
  </table>
</td></tr>
</table>
</body>
</html>`;

    const text = `${heading}\n\n${intro}\n\n${button}:\n${link}\n\n${note}\n\nمنسقي`;

    await sendGmail(env, email, subject, html, text);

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
