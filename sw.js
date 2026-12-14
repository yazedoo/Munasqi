// منسّقي — Service Worker (يخلّي التطبيق يفتح بدون إنترنت)
// غيّر رقم النسخة كل ما عدّلت index.html لتتحدّث الكاش عند المستخدمين
const VERSION = 'munsqi-v3';
const PAGE_KEY = './index.html';

// سفاري يرفض أي رد "فيه تحويل" عند فتح الصفحة، فنعيد بناء الرد نظيفاً قبل حفظه أو عرضه
async function clean(res) {
  if (!res.redirected) return res;
  const body = await res.blob();
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

self.addEventListener('install', (e) => {
  e.waitUntil(
    (async () => {
      const cache = await caches.open(VERSION);
      const res = await fetch('./', { cache: 'reload' });
      if (res.ok) await cache.put(PAGE_KEY, await clean(res));
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // لا نلمس طلبات الخدمات الخارجية (Supabase / Gemini / الطقس): تمرّ مباشرة للشبكة
  if (url.origin !== self.location.origin) return;
  // ولا طلبات الخدمة الداخلية /api (الرصيد والذكاء الاصطناعي): دايماً من الشبكة، ما نحفظها
  if (url.pathname.startsWith('/api')) return;

  // فتح الصفحة: الشبكة أولاً، وإذا ما فيه نت نرجع للنسخة المحفوظة
  if (req.mode === 'navigate') {
    e.respondWith(
      (async () => {
        try {
          const res = await fetch(req);
          // نحفظ فقط الردود السليمة (مو التحويلات)
          if (res.ok && res.type === 'basic') {
            const copy = await clean(res.clone());
            const cache = await caches.open(VERSION);
            await cache.put(PAGE_KEY, copy);
          }
          return res;
        } catch (err) {
          const cached = await caches.match(PAGE_KEY);
          if (cached) return cached;
          throw err;
        }
      })()
    );
    return;
  }

  // باقي الملفات من نفس الموقع: من الكاش مع تحديثها بالخلفية
  e.respondWith(
    caches.match(req).then((cached) => {
      const network = fetch(req)
        .then(async (res) => {
          if (res && res.ok && !res.redirected) {
            const copy = res.clone();
            caches.open(VERSION).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});
