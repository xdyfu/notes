"use strict";

// 快取版本號：修正離線重整讀到舊版 index.html 的問題，升級到 v6
// 啟用後會自動刪除舊版快取，避免裝置一直讀到舊畫面
const CACHE_NAME = "multi-tag-notes-v6";

// 第一次安裝離線小幫手時，要預先存進快取的核心檔案清單（皆使用相對路徑）
const PRECACHE_URLS = [
  "./",
  "./index.html",
  "./manifest.json",
  "./vendor/dexie.min.js",
  "./vendor/rxjs.umd.min.js",
  "./vendor/dexie-cloud-addon.min.js",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/apple-touch-icon.png"
];

// 1. 安裝階段（install）：把核心檔案全部存進瀏覽器快取空間
self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        await cache.addAll(PRECACHE_URLS);
      } catch (err) {
        // 如果任何一個檔案找不到（例如 vendor 檔名拼錯或多出 .txt），會停在這裡方便按 F12 排查
        console.error(
          "[SW] 預存核心檔案失敗，請檢查 vendor/、manifest.json 與 icons/ 內的檔名與路徑：",
          err
        );
        throw err;
      }
      // 準備完成後不必等所有舊分頁關閉，直接進入下一步準備接手
      await self.skipWaiting();
    })()
  );
});

// 2. 啟用階段（activate）：清掉舊版本號的快取，釋放空間並避免讀到舊畫面
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
          return Promise.resolve();
        })
      );
      // 讓新版 Service Worker 立即接管目前開著的頁面
      await self.clients.claim();
    })()
  );
});

// 3. 攔截請求階段（fetch）：決定每個檔案要走「網路優先」或「快取優先」
self.addEventListener("fetch", (event) => {
  const request = event.request;

  // 只處理單純讀取資料的 GET 請求，避免影響雲端同步的新增／修改請求
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // 只快取同一個網站底下的檔案，絕不攔截雲端資料庫（*.dexie.cloud）的連線
  if (url.origin !== self.location.origin) return;

  // 不要攔截 sw.js 本身，讓瀏覽器每次都能直接檢查離線小幫手有沒有新版本
  if (url.pathname.endsWith("/sw.js")) return;

  // 頁面導覽（打開或重整網頁）採用「網路優先」：有網路抓最新版，沒網路才退回快取
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        try {
          const networkResponse = await fetch(request);
          // 只在確認回應正常（status 200 且同源 basic）時才更新快取副本
          if (networkResponse && networkResponse.ok && networkResponse.type === "basic") {
            // 同時更新 ./index.html 與 ./，避免離線重整 /notes/ 時拿到舊快取
            await cache.put("./index.html", networkResponse.clone());
            await cache.put("./", networkResponse.clone());
          }
          return networkResponse;
        } catch {
          // 斷網時優先讀取最新更新的 ./index.html，找不到再退回 ./ 或原請求網址
          const cached =
            (await cache.match("./index.html")) ||
            (await cache.match("./")) ||
            (await cache.match(request, { ignoreSearch: true }));
          if (cached) return cached;

          return new Response("目前為離線狀態，且找不到已快取的頁面。", {
            status: 503,
            headers: { "Content-Type": "text/plain; charset=utf-8" }
          });
        }
      })()
    );
    return;
  }

  // 其他同源靜態檔案（如 vendor/ 套件、圖示與 manifest.json）採用「快取優先」：先秒開快取，找不到才連網
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);
      if (cached) return cached;

      try {
        const networkResponse = await fetch(request);
        if (networkResponse && networkResponse.ok && networkResponse.type === "basic") {
          await cache.put(request, networkResponse.clone());
        }
        return networkResponse;
      } catch {
        return new Response("目前處於離線狀態，且此檔案尚未快取。", {
          status: 503,
          headers: { "Content-Type": "text/plain; charset=utf-8" }
        });
      }
    })()
  );
});