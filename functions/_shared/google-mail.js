
const enc = new TextEncoder();

const b64u = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

function pemBytes(pem) {
  const body = pem.replace(
    /-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g,
    ''
  );
  const raw = atob(body);
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}

async function googleAccessToken(sa, env) {
  const now = Math.floor(Date.now() / 1000);

  const header = b64u(enc.encode(JSON.stringify({
    alg: 'RS256',
    typ: 'JWT'
  })));

  const claim = b64u(enc.encode(JSON.stringify({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/identitytoolkit',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600
  })));

  const unsigned = `${header}.${claim}`;

  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemBytes(sa.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    enc.encode(unsigned)
  );

  const assertion = `${unsigned}.${b64u(signature)}`;

  const response = await fetch(
    'https://oauth2.googleapis.com/token',
    {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded'
      },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion
      })
    }
  );

  const data = await response.json();

  if (!response.ok || !data.access_token) {
    throw new Error('STEP1_GOOGLE_TOKEN: ' + (data.error_description || data.error || response.status));
  }

  return data.access_token;
}

export async function generateFirebaseLink(env, email, type, continueUrl) {
  const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);
  const token = await googleAccessToken(sa, env);

  const response = await fetch(
    'https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode',
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        requestType: type === 'reset'
          ? 'PASSWORD_RESET'
          : 'VERIFY_EMAIL',
        email,
        targetProjectId: sa.project_id,
        continueUrl,
        canHandleCodeInApp: true,
        returnOobLink: true
      })
    }
  );

  const data = await response.json();

  if (!response.ok || !data.oobLink) {
    console.error('FIREBASE_LINK_ERROR:', data);
    throw new Error(
      'STEP2_FIREBASE_LINK ' + response.status + ': ' + (data.error?.message || 'FAILED')
    );
  }

  return data.oobLink;
}

export async function sendGmail(env, to, subject, html, text) {
  const response = await fetch(env.MAIL_SCRIPT_URL, {
    method: 'POST',
    redirect: 'follow',
    headers: { 'content-type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      secret: env.MAIL_SECRET,
      to,
      subject,
      html,
      text,
      name: 'منسقي'
    })
  });

  const raw = await response.text().catch(() => '');
  let data = {};
  try { data = JSON.parse(raw); } catch (e) {}

  if (!response.ok || !data.ok) {
    console.error('MAIL_SCRIPT_ERROR:', response.status, raw.slice(0, 300));
    throw new Error('MAIL_SCRIPT ' + response.status + ': ' + (data.error || raw.slice(0, 150)));
  }
}
