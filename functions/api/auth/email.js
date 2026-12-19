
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

    const subject = isReset
      ? 'استعادة كلمة المرور | منسقي'
      : 'تأكيد بريدك الإلكتروني | منسقي';

    const heading = isReset
      ? 'إعادة تعيين كلمة المرور'
      : 'تأكيد بريدك الإلكتروني';

    const intro = isReset
      ? 'اضغط الزر أدناه لاختيار كلمة مرور جديدة لحسابك.'
      : 'أهلًا بك في منسقي. أكّد بريدك الإلكتروني لتفعيل حسابك.';

    const logoUrl = `${url.origin}/apple-touch-icon.png`;

    const html = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${heading} | منسّقي</title>
</head>
<body style="margin:0;padding:0;background-color:#11110f;color:#f2f0eb;font-family:Tahoma,Arial,sans-serif;direction:rtl;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">
    ${heading} — منسّقي
  </div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#11110f;">
    <tr>
      <td align="center" style="padding:34px 16px 38px;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px;">
          <tr>
            <td align="center" style="padding:4px 0 26px;">
              <img src="${logoUrl}" width="76" height="76" alt="شعار منسّقي" style="display:block;width:76px;height:76px;border:0;object-fit:contain;">
              <div style="padding-top:9px;color:#d2ad6b;font-size:25px;font-weight:700;letter-spacing:0.2px;">منسّقي</div>
            </td>
          </tr>
          <tr>
            <td style="background-color:#1b1b19;border:1px solid #30302c;border-radius:18px;padding:38px 30px 34px;text-align:right;">
              <div style="height:2px;width:42px;background-color:#c5a15f;margin:0 0 25px auto;"></div>
              <h1 style="margin:0 0 22px;color:#f3f1ec;font-size:27px;line-height:1.65;font-weight:700;">
                ${heading}
              </h1>
              <p style="margin:0 0 17px;color:#c8c6c0;font-size:16px;line-height:2;">
                ${intro}
              </p>
              <p dir="ltr" style="margin:0 0 27px;text-align:right;word-break:break-word;">
                <a href="mailto:${safeEmail}" style="color:#d2ad6b;text-decoration:none;font-size:15px;">${safeEmail}</a>
              </p>
              <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 26px;">
                <tr>
                  <td align="center" bgcolor="#c8a45f" style="border-radius:9px;">
                    <a href="${link}" style="display:inline-block;padding:15px 27px;color:#171510;text-decoration:none;font-size:16px;font-weight:700;line-height:1.5;">
                      ${isReset ? 'إعادة تعيين كلمة المرور' : 'تأكيد البريد الإلكتروني'}
                    </a>
                  </td>
                </tr>
              </table>
              <p style="margin:0;color:#92918b;font-size:13px;line-height:1.9;">
                ${isReset
                  ? 'إذا لم تطلب إعادة تعيين كلمة المرور، يمكنك تجاهل هذه الرسالة.'
                  : 'إذا لم تكن أنت من طلب إنشاء هذا الحساب، يمكنك تجاهل هذه الرسالة.'}
              </p>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:25px 12px 0;">
              <div style="height:1px;background-color:#292925;margin:0 0 19px;"></div>
              <div style="color:#c8a45f;font-size:17px;font-weight:700;">منسّقي</div>
              <div style="margin-top:7px;color:#77766f;font-size:12px;line-height:1.8;">تنظيم أذكى .. لإطلالة أجمل</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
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
