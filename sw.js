/*!
 * 代码体检 · sw.js
 * 应用壳预缓存；Pyodide（约 12MB）首次用到时再缓存，第二次打开秒开。
 * 更新版本时改 CACHE 的名字。
 */
'use strict';

const CACHE = 'studydesk-v13';
const SHELL = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './analyzer.py',
  './class.html',
  './class.css',
  './class.js',
  './class-demo.json',
  './manifest.webmanifest',
  './workbench.html',
  './desk.css',
  './desk.js',
  './workbench.css',
  './workbench.js',
  './workbench.webmanifest',
  './wb/store.js',
  './wb/seed.js',
  './wb/tools.js',
  './wb/runtime.js',
  './icons/icon-192.png',
  './icons/studydesk-192.png',
  './icons/studydesk-512.png',
  './icons/studydesk-maskable-512.png',
  './icons/studydesk-180.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './vendor/codemirror/lib/codemirror.js',
  './vendor/codemirror/lib/codemirror.css',
  './vendor/codemirror/mode/python/python.js',
  './vendor/codemirror/addon/edit/closebrackets.js',
  './vendor/codemirror/addon/edit/matchbrackets.js',
  './vendor/codemirror/addon/selection/active-line.js',
  './samples/buggy.py',
  './samples/clean.py',
  './samples/crash.py'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(req, copy));
        }
        return res;
      }).catch(() => caches.match(req).then((hit) => hit || caches.match('./index.html')))
    );
    return;
  }

  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((hit) => {
      if (hit) return hit;
      return fetch(req).then((res) => {
        if (res && res.ok && /\.(js|css|py|png|webmanifest|wasm|zip|json)$/.test(url.pathname)) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(req, copy));
        }
        return res;
      });
    })
  );
});
