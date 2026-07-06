/**
 * Service Worker — PWA 离线支持
 * 缓存策略：Cache First（优先缓存）+ Network Fallback
 */
const CACHE_NAME = 'fridge-pwa-v1';
const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './food-data.js',
  './manifest.json'
];

// 安装：预缓存核心资源
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      console.log('📦 缓存核心资源...');
      return cache.addAll(ASSETS_TO_CACHE);
    }).then(() => self.skipWaiting())
  );
});

// 激活：清理旧缓存
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))
      );
    }).then(() => self.clients.claim())
  );
});

// 请求拦截：缓存优先
self.addEventListener('fetch', (event) => {
  // 不缓存 API 请求和 chrome-extension
  if (event.request.url.includes('/v1/') ||
      event.request.url.includes('dashscope') ||
      event.request.url.includes('deepseek') ||
      event.request.url.startsWith('chrome-extension://')) {
    return; // 让浏览器正常处理 API 请求
  }

  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) {
        // 缓存命中，同时后台更新缓存
        const fetchPromise = fetch(event.request).then(response => {
          if (response.ok) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
          }
          return response;
        }).catch(() => null);
        return cached;
      }
      // 缓存未命中，请求网络
      return fetch(event.request).then(response => {
        if (!response || !response.ok) return response;
        const clone = response.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
        return response;
      }).catch(() => {
        // 离线且无缓存，返回默认页面
        if (event.request.mode === 'navigate') {
          return caches.match('./index.html');
        }
        return new Response('Offline', { status: 503 });
      });
    })
  );
});
