const VERSION = "0.2.0";
const CACHE = `lumia-${VERSION}`;
const MODELS_CACHE = "modelos-v1";
const MODELS_HOST = "cdn.jsdelivr.net";
const ASSETS = [
  "./",
  "./assets/icons/arrow-line-down-dark.svg",
  "./assets/icons/arrow-line-down.svg",
  "./assets/icons/arrows-clockwise-dark.svg",
  "./assets/icons/arrows-clockwise.svg",
  "./assets/icons/arrows-out-cardinal-dark.svg",
  "./assets/icons/arrows-out-cardinal.svg",
  "./assets/icons/arrows-out-simple-dark.svg",
  "./assets/icons/arrows-out-simple.svg",
  "./assets/icons/cube.svg",
  "./assets/icons/floppy-disk-dark.svg",
  "./assets/icons/floppy-disk.svg",
  "./assets/icons/image-dark.svg",
  "./assets/icons/image.svg",
  "./assets/icons/play-dark.svg",
  "./assets/icons/play.svg",
  "./assets/icons/plus-dark.svg",
  "./assets/icons/plus.svg",
  "./assets/icons/record-dark.svg",
  "./assets/icons/record.svg",
  "./assets/icons/ruler-dark.svg",
  "./assets/icons/ruler.svg",
  "./assets/icons/sliders-horizontal-dark.svg",
  "./assets/icons/sliders-horizontal.svg",
  "./assets/icons/sparkle-dark.svg",
  "./assets/icons/sparkle.svg",
  "./assets/icons/stop-dark.svg",
  "./assets/icons/stop.svg",
  "./assets/icons/trash-dark.svg",
  "./assets/icons/trash.svg",
  "./assets/models/catalog.json",
  "./assets/opengraph/favicon.png",
  "./assets/opengraph/icon-192.png",
  "./assets/opengraph/icon-512-maskable.png",
  "./assets/opengraph/icon-512.png",
  "./assets/opengraph/logo.png",
  "./assets/opengraph/opengraph.png",
  "./css/style.css",
  "./fonts/nunito-latin-400-normal.woff2",
  "./fonts/nunito-latin-700-normal.woff2",
  "./index.html",
  "./js/ai.js",
  "./js/main.js",
  "./js/sources.js",
  "./js/vendor/BufferGeometryUtils.js",
  "./js/vendor/GLTFLoader.js",
  "./js/vendor/LineMaterial.js",
  "./js/vendor/LineSegments2.js",
  "./js/vendor/LineSegmentsGeometry.js",
  "./js/vendor/SkeletonUtils.js",
  "./js/vendor/TransformControls.js",
  "./js/vendor/meshopt_decoder.module.js",
  "./js/vendor/mp4-muxer.mjs",
  "./js/vendor/three.core.js",
  "./js/vendor/three.module.js",
  "./js/vendor/webm-muxer.mjs",
  "./manifest.json",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE && key !== MODELS_CACHE)
            .map((key) => caches.delete(key)),
        ),
      ),
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.hostname === MODELS_HOST) {
    event.respondWith(
      fetchModel(event.request, url.pathname.endsWith("models.json")),
    );
    return;
  }
  event.respondWith(
    caches
      .match(event.request)
      .then((cached) => cached || fetch(event.request)),
  );
});

// Models live in their own cache so app updates never remove them
async function fetchModel(request, networkFirst) {
  const cache = await caches.open(MODELS_CACHE);
  const cached = await cache.match(request);
  if (cached && !networkFirst) return cached;
  try {
    const response = await fetch(request);
    if (response.ok) cache.put(request, response.clone());
    return response;
  } catch (error) {
    if (cached) return cached;
    throw error;
  }
}
