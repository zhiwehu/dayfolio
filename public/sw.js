self.addEventListener("install", (e) =>
  e.waitUntil(
    caches.open("dayfolio-static-v2").then((c) => c.add("/dayfolio.png")),
  ),
);
self.addEventListener("fetch", (e) => {
  if (e.request.url === self.location.origin + "/dayfolio.png")
    e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request)));
});
