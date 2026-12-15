// Service worker: app mở được khi mất mạng và hiện số liệu của lần tải gần nhất.
// Tệp này phải nằm ở gốc (/sw.js) để quản lý cả trang, và không được lưu đệm lâu (server trả no-cache).
const SHELL = 'shell-v1', DATA = 'data-v1';
const VERSIONED = /\/v\/([0-9a-f]+)\//g;

self.addEventListener('install', (e) => e.waitUntil(refreshShell().catch(() => {}).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (![SHELL, DATA].includes(k)) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('fetch', (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  if (req.mode === 'navigate') e.respondWith(page(e));
  else if (url.pathname === '/api/data') e.respondWith(data(e));
  else if (/^\/api\/activities\/\d+\/file$/.test(url.pathname)) e.respondWith(cacheFirst(req, DATA));
  else if (url.pathname.startsWith('/v/')) e.respondWith(cacheFirst(req, SHELL)); // tên tệp có mã nội dung, không bao giờ đổi
  else if (!url.pathname.startsWith('/api/') && url.pathname !== '/sw.js') e.respondWith(networkFirst(req, SHELL));
});

/** Chờ mạng tối đa `ms`, quá thì trả `null` (yêu cầu vẫn chạy tiếp). */
const within = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r(null), ms))]);

/** Lấy trang mới, lưu lại cùng mọi JS/CSS nó dùng, rồi xóa JS/CSS của các bản cũ. */
async function refreshShell(res) {
  res ??= await fetch('/', { cache: 'no-cache' });
  if (!res.ok || !res.headers.get('content-type')?.includes('text/html')) return res;
  const html = await res.clone().text(), cache = await caches.open(SHELL);
  const urls = [...new Set(html.match(/(?:href|src)="\/v\/[^"]+"/g)?.map((m) => m.slice(m.indexOf('"') + 1, -1)) ?? [])];
  const ver = [...html.matchAll(VERSIONED)][0]?.[1];
  await cache.put('/', res.clone());
  await Promise.all(urls.map(async (u) => (await cache.match(u)) || cache.add(u).catch(() => {})));
  if (ver) for (const k of await cache.keys()) { const m = new URL(k.url).pathname.match(/^\/v\/([0-9a-f]+)\//); if (m && m[1] !== ver) await cache.delete(k); }
  return res;
}

// Trang: ưu tiên bản mới; mạng chậm quá 3 giây hoặc mất mạng thì mở bản đã lưu.
async function page(e) {
  const net = fetch(e.request).then(async (r) => { if (r.ok) e.waitUntil(refreshShell(r.clone())); return r; });
  e.waitUntil(net.catch(() => {}));
  const saved = await caches.match('/');
  if (!saved) return net;
  return (await within(net.catch(() => null), 3000)) ?? saved;
}

// Số liệu: ưu tiên mạng; mất mạng (hoặc chậm quá 6 giây) thì trả bản lưu kèm giờ lưu để app báo cho người xem.
async function data(e) {
  const cache = await caches.open(DATA);
  const net = fetch(e.request).then(async (r) => {
    if (r.ok) {
      const headers = new Headers(r.headers);
      headers.set('x-saved-at', String(Date.now()));
      await cache.put('/api/data', new Response(await r.clone().blob(), { status: 200, headers }));
    } else if (r.status === 401) await caches.delete(DATA); // đã đăng xuất hoặc hết phiên: không giữ số liệu trên máy
    return r;
  });
  e.waitUntil(net.catch(() => {}));
  const saved = await cache.match('/api/data');
  if (!saved) return net;
  const fresh = await within(net.catch(() => null), 6000);
  if (fresh) return fresh;
  const headers = new Headers(saved.headers);
  headers.set('x-offline', '1');
  return new Response(saved.body, { status: 200, headers });
}

async function cacheFirst(req, name) {
  const hit = await caches.match(req);
  if (hit) return hit;
  const r = await fetch(req);
  if (r.ok) { const c = await caches.open(name); await c.put(req, r.clone()); }
  return r;
}

async function networkFirst(req, name) {
  try {
    const r = await fetch(req);
    if (r.ok) { const c = await caches.open(name); await c.put(req, r.clone()); }
    return r;
  } catch (e) { return (await caches.match(req)) ?? Promise.reject(e); }
}
