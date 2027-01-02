import path from "node:path";
import { fileURLToPath } from "node:url";
import withPWAInit from "@ducanh2912/next-pwa";

/** @type {import('next').NextConfig} */

// The repo root has its own package.json/package-lock.json (cypress, percy,
// helmet) for tooling, so Turbopack inferred the repo root as the workspace
// root instead of frontend/. On Vercel that made next/font resolve
// @vercel/turbopack-next relative to the wrong tree and the build failed with
// "Module not found: Can't resolve
// '@vercel/turbopack-next/internal/font/google/font'". Pin the root to this
// config's own directory so resolution does not depend on which lockfile
// Turbopack happens to find first.
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Content-Security-Policy moved to src/middleware.js — it uses
// 'unsafe-inline' rather than a per-request nonce, because ~12 routes are
// prerendered at build time and a nonce cannot be baked into their HTML.
const securityHeaders = [
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "X-XSS-Protection", value: "1; mode=block" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), browsing-topics=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
];

const nextConfig = {

  // Phase 0: standalone output so the app can run on Railway (or any container)
  // without `npx next start`. The standalone bundle copies only the runtime
  // deps needed to serve the app — significantly smaller than the full
  // node_modules tree.
  output: 'standalone',

  turbopack: {
    root: __dirname,
  },

  // Performance
  poweredByHeader: false,

  // Always emit <title>, <meta name="description">, <meta name="robots">, and <link rel="canonical">
  // inside <head> for every visitor/bot so Cloudflare never caches streamed headless HTML.
  htmlLimitedBots: /.*/,

  async redirects() {
    return [
      {
        source: "/blog/best-isekai-manga",
        destination: "/blog/best-isekai-manga-transported-to-another-world-and-loving-every-minute",
        permanent: true,
      },
      {
        source: "/blog/best-isekai-manhwa",
        destination: "/blog/best-isekai-manhwa-korean-isekai-that-outgrew-the-genre",
        permanent: true,
      },
      {
        source: "/blog/best-martial-arts-manga",
        destination: "/blog/best-martial-arts-manga-the-art-of-combat-on-the-page",
        permanent: true,
      },
      {
        source: "/blog/best-martial-arts-manhwa",
        destination: "/blog/best-martial-arts-manhwa-korean-comics-where-technique-is-everything",
        permanent: true,
      },
      {
        source: "/blog/manga-vs-manhwa-vs-manhua-whats-the-difference",
        destination: "/blog/manga-vs-manhwa-vs-manhua-complete-differences",
        permanent: true,
      },
      {
        source: "/blog/upcoming-manga-to-watch-in-2026",
        destination: "/blog/most-anticipated-new-manga-series-in-2026",
        permanent: true,
      },
      {
        source: "/blog/upcoming-manhwa-to-watch-in-2026",
        destination: "/blog/most-anticipated-new-manhwa-series-in-2026",
        permanent: true,
      },
      {
        source: "/blog/how-to-start-reading-manga-a-complete-beginners-guide",
        destination: "/blog/how-to-start-reading-manga-manhwa-manhua",
        permanent: true,
      },
      {
        source: "/blog/what-is-cultivation-in-manhua-explained",
        destination: "/blog/wuxia-vs-xianxia-vs-xuanhuan-whats-the-difference",
        permanent: true,
      },
      {
        source: "/blog/attack-on-titan-reading-order-guide",
        destination: "/blog/complete-shonen-manga-reading-order-guide",
        permanent: true,
      },
      {
        source: "/blog/black-clover-reading-order-guide",
        destination: "/blog/complete-shonen-manga-reading-order-guide",
        permanent: true,
      },
      {
        source: "/blog/bleach-reading-order-guide",
        destination: "/blog/complete-shonen-manga-reading-order-guide",
        permanent: true,
      },
      {
        source: "/blog/blue-exorcist-reading-order-guide",
        destination: "/blog/complete-shonen-manga-reading-order-guide",
        permanent: true,
      },
      {
        source: "/blog/chainsaw-man-reading-order-guide",
        destination: "/blog/complete-shonen-manga-reading-order-guide",
        permanent: true,
      },
      {
        source: "/blog/d-gray-man-reading-order-guide",
        destination: "/blog/complete-shonen-manga-reading-order-guide",
        permanent: true,
      },
      {
        source: "/blog/demon-slayer-reading-order-guide",
        destination: "/blog/complete-shonen-manga-reading-order-guide",
        permanent: true,
      },
      {
        source: "/blog/dr-stone-reading-order-guide",
        destination: "/blog/complete-shonen-manga-reading-order-guide",
        permanent: true,
      },
      {
        source: "/blog/fire-force-reading-order-guide",
        destination: "/blog/complete-shonen-manga-reading-order-guide",
        permanent: true,
      },
      {
        source: "/blog/fullmetal-alchemist-reading-order-guide",
        destination: "/blog/complete-shonen-manga-reading-order-guide",
        permanent: true,
      },
      {
        source: "/blog/gintama-reading-order-guide",
        destination: "/blog/complete-shonen-manga-reading-order-guide",
        permanent: true,
      },
      {
        source: "/blog/hunter-hunter-reading-order-guide",
        destination: "/blog/complete-shonen-manga-reading-order-guide",
        permanent: true,
      },
      {
        source: "/blog/jujutsu-kaisen-reading-order-guide",
        destination: "/blog/complete-shonen-manga-reading-order-guide",
        permanent: true,
      },
      {
        source: "/blog/magi-reading-order-guide",
        destination: "/blog/complete-shonen-manga-reading-order-guide",
        permanent: true,
      },
      {
        source: "/blog/my-hero-academia-reading-order-guide",
        destination: "/blog/complete-shonen-manga-reading-order-guide",
        permanent: true,
      },
      {
        source: "/blog/noragami-reading-order-guide",
        destination: "/blog/complete-shonen-manga-reading-order-guide",
        permanent: true,
      },
      {
        source: "/blog/seven-deadly-sins-reading-order-guide",
        destination: "/blog/complete-shonen-manga-reading-order-guide",
        permanent: true,
      },
      {
        source: "/blog/berserk-reading-order-guide",
        destination: "/blog/complete-seinen-manga-reading-order-guide",
        permanent: true,
      },
      {
        source: "/blog/kingdom-reading-order-guide",
        destination: "/blog/complete-seinen-manga-reading-order-guide",
        permanent: true,
      },
      {
        source: "/blog/monster-reading-order-guide",
        destination: "/blog/complete-seinen-manga-reading-order-guide",
        permanent: true,
      },
      {
        source: "/blog/one-punch-man-reading-order-guide",
        destination: "/blog/complete-seinen-manga-reading-order-guide",
        permanent: true,
      },
      {
        source: "/blog/vagabond-reading-guide",
        destination: "/blog/complete-seinen-manga-reading-order-guide",
        permanent: true,
      },
      {
        source: "/blog/vinland-saga-reading-order-guide",
        destination: "/blog/complete-seinen-manga-reading-order-guide",
        permanent: true,
      },
    ];
  },

  experimental: {
    optimizeCss: true,
    optimizePackageImports: ['lucide-react', 'react-hot-toast', '@use-gesture/react', 'react-markdown', 'remark-gfm', 'rehype-sanitize'],
  },

  // Remote image sources — backend proxy + known CDNs
  images: {
    loader: 'custom',
    loaderFile: './src/utils/imageLoader.js',
    formats: ['image/avif', 'image/webp'],
    remotePatterns: [
      { protocol: "https", hostname: "**" },
      { protocol: "http", hostname: "**" },
    ],
  },

  // First-party GA & Umami proxies so ad blockers don't drop hits (see layout.tsx).
  async rewrites() {
    return [
      { source: "/series/:title*", destination: "/manga/series/:title*" },
      { source: "/a/s.js", destination: "https://www.googletagmanager.com/gtag/js" },
      { source: "/a/g/collect", destination: "https://www.google-analytics.com/g/collect" },
      { source: "/u/s.js", destination: "https://analytics.mangareader.pro/script.js" },
      { source: "/u/api/send", destination: "https://analytics.mangareader.pro/api/send" },
    ];
  },

  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
      // Next.js static assets with content hashes: cache forever (1 year)
      {
        source: "/_next/static/:path*",
        headers: [
          { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
        ],
      },
      // HTML routes: revalidate so Cloudflare never serves stale HTML pointing to dead chunks across deploys
      {
        source: "/((?!_next/static|_next/image|favicon.ico|manifest.webmanifest|icons/).*)",
        headers: [
          { key: "Cache-Control", value: "public, max-age=0, must-revalidate" },
        ],
      },
      // Static legal & information pages - cache for 1 hour with revalidation
      {
        source: "/about",
        headers: [
          { key: "Cache-Control", value: "public, max-age=3600, stale-while-revalidate=86400" },
        ],
      },
      {
        source: "/contact",
        headers: [
          { key: "Cache-Control", value: "public, max-age=3600, stale-while-revalidate=86400" },
        ],
      },
      {
        source: "/faq",
        headers: [
          { key: "Cache-Control", value: "public, max-age=3600, stale-while-revalidate=86400" },
        ],
      },
      {
        source: "/privacy",
        headers: [
          { key: "Cache-Control", value: "public, max-age=3600, stale-while-revalidate=86400" },
        ],
      },
      {
        source: "/terms",
        headers: [
          { key: "Cache-Control", value: "public, max-age=3600, stale-while-revalidate=86400" },
        ],
      },
      {
        source: "/dmca",
        headers: [
          { key: "Cache-Control", value: "public, max-age=3600, stale-while-revalidate=86400" },
        ],
      },
      // Blog index & posts: cache at CDN until purged on deploy; browsers revalidate hourly
      {
        source: "/blog",
        headers: [
          { key: "Cache-Control", value: "public, max-age=3600, s-maxage=31536000, stale-while-revalidate=86400" },
        ],
      },
      {
        source: "/blog/:path*",
        headers: [
          { key: "Cache-Control", value: "public, max-age=3600, s-maxage=31536000, stale-while-revalidate=86400" },
        ],
      },
    ];
  },
};

const withPWA = withPWAInit({
  dest: "public",
  disable: process.env.NODE_ENV === "development",
  cacheOnFrontEndNav: true,
  aggressiveFrontEndNavCaching: true,
  reloadOnOnline: true,
  workboxOptions: {
    disableDevLogs: true,
    exclude: [
      /\.mp4$/,
      /videos\//,
      /app-build-manifest\.json$/,
      /_buildManifest\.js$/,
      /_ssgManifest\.js$/,
      /middleware-manifest\.json$/,
      /\/server\//,
    ],
  },
});

export default withPWA(nextConfig);
