export default {
  outputFileTracingRoot: process.cwd(),
  devIndicators: false,
  logging: false,
  // A signed desktop bundle is immutable. Static route/image cache stays in memory.
  experimental: { isrFlushToDisk: false },
  serverExternalPackages: ["sharp", "postgres"],
  async headers() {
    return [
      {
        source: "/:path*",
        headers: Object.entries({
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "private, no-store",
          "Content-Security-Policy":
            "default-src 'self'; img-src 'self' data: blob: https://*.r2.cloudflarestorage.com; connect-src 'self' https://*.r2.cloudflarestorage.com " +
            (process.env.NODE_ENV === "development" ? "ws:" : "") +
            "; script-src 'self' 'unsafe-inline' " +
            (process.env.NODE_ENV === "development" ? "'unsafe-eval'" : "") +
            "; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
        }).map(([key, value]) => ({ key, value })),
      },
      ...["/cat.webp", "/seaside.webp", "/dayfolio.png", "/icon.svg"].map(
        (source) => ({
          source,
          headers: [
            {
              key: "Cache-Control",
              value: "public, max-age=3600, stale-while-revalidate=86400",
            },
          ],
        }),
      ),
    ];
  },
};
