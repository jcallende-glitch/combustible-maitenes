// Service worker de Cerezas (solo controla /cerezas*).
// Guarda la página y sus librerías en el celular para que la pesadora pueda abrir la app, entrar con su PIN
// y registrar pesadas aunque no haya internet en el huerto.
// · Página: primero internet (para recibir cambios), pero si no contesta en 4 segundos o no hay señal, la guardada.
// · Librerías (Firebase, lector QR, fuentes): las guardadas primero (cada versión tiene su propia dirección).
// · Firestore y las funciones de Netlify pasan directo (Firestore tiene su propia copia en el celular).
const VERSION = 'cerezas-v1';
const LIBS = 'cerezas-libs';
const PAGINA = '/cerezas.html';
const PRECARGA = [
  'https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js',
  'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js',
  'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.min.js'
];
const LOCALES = ['/cerezas.webmanifest', '/cerezas-192.png', '/cerezas-512.png', '/cerezas-mask.png'];
const CDN = /^(www\.gstatic\.com|cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com|fonts\.googleapis\.com|fonts\.gstatic\.com)$/;

// La página se guarda sin el rastro de redirecciones (si no, Chrome no la acepta para abrir la app)
async function guardarPagina(resp) {
  const cuerpo = await resp.blob();
  const c = await caches.open(VERSION);
  await c.put(PAGINA, new Response(cuerpo, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
}

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    try { const r = await fetch(PAGINA, { cache: 'no-cache' }); if (r.ok) await guardarPagina(r); } catch (err) {}
    const c = await caches.open(VERSION);
    await Promise.all(LOCALES.map(u => c.add(u).catch(() => {})));
    const l = await caches.open(LIBS);
    await Promise.all(PRECARGA.map(async u => { if (!(await l.match(u))) await l.add(u).catch(() => {}); }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(ks => Promise.all(ks.filter(k => k.startsWith('cerezas-') && k !== VERSION && k !== LIBS).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const esPagina = (req, url) => url.origin === self.location.origin && (req.mode === 'navigate' || url.pathname === PAGINA || url.pathname === '/cerezas');

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (esPagina(req, url)) {
    const red = fetch(req);
    // aunque se muestre la guardada, termina de bajar la nueva y la guarda para la próxima vez
    e.waitUntil(red.then(r => (r.ok && r.type === 'basic') ? guardarPagina(r.clone()) : null).catch(() => {}));
    const espera = new Promise(ok => setTimeout(() => ok(null), 4000));
    e.respondWith((async () => {
      const r = await Promise.race([red.catch(() => null), espera]);
      if (r && (r.ok || r.type === 'opaqueredirect')) return r;
      const guardada = await caches.match(PAGINA);
      return guardada || r || red;                  // sin copia guardada: lo que conteste internet
    })());
    return;
  }

  if (url.origin === self.location.origin && LOCALES.includes(url.pathname)) {
    e.respondWith(fetch(req).then(r => { if (r.ok) { const cp = r.clone(); caches.open(VERSION).then(c => c.put(req, cp)); } return r; })
      .catch(() => caches.match(req).then(m => m || new Response('', { status: 504 }))));
    return;
  }

  if (CDN.test(url.hostname)) {
    e.respondWith(caches.open(LIBS).then(async c => {
      const hit = await c.match(req);
      if (hit) return hit;
      const r = await fetch(req);
      if (r && (r.ok || r.type === 'opaque')) c.put(req, r.clone()).catch(() => {});
      return r;
    }));
  }
  // Todo lo demás (Firestore, /api/…) pasa directo.
});
