self.addEventListener("install", (e) =>
  e.waitUntil(
    caches.open("dayfolio-static-v1").then((c) => c.add("/icon.svg")),
  ),
);
self.addEventListener("fetch", (e) => {
  if (e.request.url === self.location.origin + "/icon.svg")
    e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request)));
});
