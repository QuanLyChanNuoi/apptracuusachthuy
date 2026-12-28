// Service Worker chỉ lưu bộ nhớ đệm giao diện tĩnh (app shell).
// TUYỆT ĐỐI KHÔNG lưu trữ dữ liệu sách/tài liệu, kho lưu trữ hoặc phản hồi /api/*.
const SHELL_CACHE = 'tracuu-shell-v2';
const BASE = new URL(self.registration.scope).pathname;
const SHELL_ASSETS = [
  BASE,
  BASE + 'manifest.webmanifest',
  BASE + 'icon.svg',
  BASE + 'apple-touch-icon.png',
  BASE + 'icons/icon-192x192.png',
  BASE + 'icons/icon-512x512.png',
  BASE + 'icons/icon-maskable-192x192.png',
  BASE + 'icons/icon-maskable-512x512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => undefined)
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key !== SHELL_CACHE).map((key) => caches.delete(key)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Không bao giờ lưu bộ nhớ đệm các API tra cứu, thống kê hoặc quản trị
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith(BASE + 'admin')) {
    return;
  }

  // Điều hướng trang: ưu tiên mạng, quay về trang vỏ nếu mất mạng
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(async () => {
        const cached = await caches.match(BASE);
        return cached || Response.error();
      })
    );
    return;
  }

  // Tài nguyên tĩnh (biểu tượng, tệp bundle giao diện): cache-first có cập nhật nền
  const isStaticAsset =
    url.pathname.startsWith(BASE + 'icons/') ||
    url.pathname.startsWith(BASE + 'assets/') ||
    url.pathname === BASE + 'manifest.webmanifest' ||
    url.pathname === BASE + 'icon.svg' ||
    url.pathname === BASE + 'apple-touch-icon.png';

  if (isStaticAsset) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (response && response.ok && response.type === 'basic') {
            const copy = response.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy)).catch(() => undefined);
          }
          return response;
        });
      })
    );
  }
});
