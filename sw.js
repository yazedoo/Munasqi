// منسّقي — Service Worker (يخلّي التطبيق يفتح بدون إنترنت)
// غيّر رقم النسخة كل ما عدّلت index.html لتتحدّث الكاش عند المستخدمين
const VERSION = 'munsqi-v1';
const SHELL = ['./', './index.html'];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(VERSION)
      .then((c) => c.addAll(SHELL))
      .then(() => self.skipWaiting())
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

  // فتح الصفحة: الشبكة أولاً (تحديثات فورية)، وإذا ما فيه نت نرجع للنسخة المحفوظة
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put('./index.html', copy));
          return res;
        })
        .catch(() =>
          caches.match('./index.html', { ignoreSearch: true })
            .then((r) => r || caches.match('./', { ignoreSearch: true }))
        )
    );
    return;
  }

  // باقي الملفات من نفس الموقع: من الكاش مع تحديثها بالخلفية
  e.respondWith(
    caches.match(req).then((cached) => {
      const network = fetch(req)
        .then((res) => {
          if (res && res.ok) {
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
