/**
 * layout.tsx — Domain-aware root layout
 *
 * Replaces src/app/layout.js
 *
 * Changes from the original:
 *  - All brand strings come from site-config.ts (name, description, OG image)
 *  - Google / Bing / Hilltop verification meta tags injected per domain
 *  - Google Font chosen per domain (DM Sans / Inter / Plus Jakarta Sans)
 *  - AAdsBanner (A-ADS) + AdScriptLoader (Hilltop) already use site-config internally
 */

import dynamic from 'next/dynamic';
import type { Metadata, Viewport } from 'next';
import Script from 'next/script';
import './globals.css';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#a855f7',
};
import { AppProvider }       from '@/context/AppContext';
import AnalyticsProvider   from '@/components/AnalyticsProvider';
import { Toaster }          from 'react-hot-toast';
import Header               from '@/components/Header';
import JsonLd               from '@/components/JsonLd';
import MaintenanceGuard     from '@/components/MaintenanceGuard';
import UmamiAnalytics       from '@/components/UmamiAnalytics';
import { Analytics }        from '@vercel/analytics/react';
import { headers } from 'next/headers';
import {
  SITE_NAME, SITE_URL, SEO, AD_CONFIG,
  siteConfig, getSiteConfig,
} from '@/lib/site-config';
import { organizationSchema, websiteSchema } from '@/lib/seo';

// ── hreflang alternates between the 3 domains ──────────────────────────────────
// All three serve identical content; without these tags Google treats them as
// duplicates. x-default points to the primary (mangareader.pro).
const HREFLANG_PROFILES = ['mangareader.pro', 'mangaread.pro', 'manireader.online'];
const HREFLANG_ALTERNATES: Record<string, string> = {
  'x-default': 'https://mangareader.pro',
  'en':       'https://mangareader.pro',
  'en-US':    'https://mangareader.pro',
  'en-GB':    'https://mangareader.pro',
};
for (const profile of HREFLANG_PROFILES) {
  HREFLANG_ALTERNATES[profile] = `https://${profile}`;
}

// ── Self-hosted fonts per domain ──────────────────────────────────────────────
// Local files (not next/font/google): the Docker build on the VPS intermittently
// timed out fetching Google Fonts and failed the whole deploy.
import localFont from 'next/font/local';

const dmSans = localFont({
  src: '../../node_modules/@fontsource-variable/dm-sans/files/dm-sans-latin-wght-normal.woff2',
  variable: '--font-dm-sans',
  weight: '100 1000',
  display: 'swap',
});
const inter = localFont({
  src: '../../node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2',
  variable: '--font-inter',
  weight: '100 900',
  display: 'swap',
});
const plusJakarta = localFont({
  src: '../../node_modules/@fontsource-variable/plus-jakarta-sans/files/plus-jakarta-sans-latin-wght-normal.woff2',
  variable: '--font-plus-jakarta',
  weight: '200 800',
  display: 'swap',
});

const FONT_MAP: Record<string, { variable: string; className: string }> = {
  'DM Sans':            dmSans,
  'Inter':              inter,
  'Plus Jakarta Sans':  plusJakarta,
};
const activeFont = FONT_MAP[siteConfig.theme.fontFamily] ?? dmSans;

// ── Dynamic components ────────────────────────────────────────────────────────
const Sidebar         = dynamic(() => import('@/components/Sidebar'));
const MobileNav       = dynamic(() => import('@/components/MobileNav'));
const InkDots         = dynamic(() => import('@/components/InkDots'));
const AchievementToast= dynamic(() => import('@/components/AchievementToast'));
const PWAInstall      = dynamic(() => import('@/components/PWAInstall'));
const LibraryPicker   = dynamic(() => import('@/components/LibraryPicker'));
const MirrorSpillover = dynamic(() => import('@/components/MirrorSpillover'));
const AAdsBanner      = dynamic(() => import('@/components/AAdsBanner'));
const AdScriptLoader  = dynamic(() => import('@/components/AdScriptLoader'));

// ── Dynamic root metadata (all domains canonicalize to https://mangareader.pro to consolidate ranking signals) ─────
export async function generateMetadata(): Promise<Metadata> {
  let domain = 'mangareader.pro';
  try {
    const headersList = await headers();
    const host = headersList.get('x-forwarded-host') || headersList.get('host') || '';
    if (host.includes('mangaread.pro')) {
      domain = 'mangaread.pro';
    } else if (host.includes('manireader.online') || host.includes('manireader.pro')) {
      domain = 'manireader.online';
    } else if (host.includes('mangafire.pro')) {
      domain = 'mangafire.pro';
    }
  } catch {}

  const config = getSiteConfig(domain);
  const domainUrl = `https://${domain}`;

  return {
    metadataBase: new URL(domainUrl),

    title: {
      default:  config.seo.title,
      template: `%s | ${config.name}`,
    },
    description: config.seo.description,
    keywords:    config.seo.keywords,
    applicationName: config.name,

    verification: {
      google: config.ads.googleVerification || undefined,
      other: {
        ...(config.ads.bingVerification ? { 'msvalidate.01': config.ads.bingVerification } : {}),
        ...(config.ads.hilltopVerification
          ? {
              hltp: config.ads.hilltopVerification,
              [config.ads.hilltopVerification]: config.ads.hilltopVerification,
            }
          : {}),
      },
    },

    openGraph: {
      type:        'website',
      url:         domainUrl,
      siteName:    config.name,
      title:       config.seo.title,
      description: config.seo.description,
      images: [{ url: config.seo.ogImage, width: 1200, height: 630 }],
    },
    twitter: {
      card:        'summary_large_image',
      site:        `@${config.seo.twitterHandle}`,
      title:       config.seo.title,
      description: config.seo.description,
      images:      [config.seo.ogImage],
    },

    alternates: {
      canonical: 'https://mangareader.pro',
    },

    robots: {
      index:  true,
      follow: true,
      googleBot: {
        index:              true,
        follow:             true,
        'max-video-preview': -1,
        'max-image-preview': 'large',
        'max-snippet':       -1,
      },
    },

    manifest: '/manifest.webmanifest',
    icons: {
      icon:  [{ url: '/icon.png' }],
      apple: [{ url: '/apple-icon.png' }],
    },
  };
}

// ── Layout ────────────────────────────────────────────────────────────────────
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      className={`${activeFont.variable}`}
      data-scroll-behavior="smooth"
      suppressHydrationWarning
    >
      <head suppressHydrationWarning>
        {/* Ad network preconnects to eliminate popunder initialization delay (<5-10s) */}
        <link rel="dns-prefetch" href="//purple-text.com" />
        <link rel="preconnect" href="https://purple-text.com" />
        <link rel="dns-prefetch" href="//untimely-promotion.com" />
        <link rel="dns-prefetch" href="//elderly-craft.com" />

        {/* Structured data */}
        <JsonLd data={organizationSchema()} />
        <JsonLd data={websiteSchema()} />

        {/* Ahrefs Web Analytics */}
        <script src="https://analytics.ahrefs.com/analytics.js" data-key="Fa0DzEqSYJFzCbTroXlhVA" async />

        {/* CSS custom properties & instant domain theme detector */}
        <script dangerouslySetInnerHTML={{ __html: `
          (function() {
            try {
              var h = window.location.hostname.toLowerCase();
              var s = window.location.search.toLowerCase();
              var root = document.documentElement;
              if (h.includes('mangaread.pro') || s.includes('domain=mangaread')) {
                root.style.setProperty('--accent', '#38bdf8');
                root.style.setProperty('--accent2', '#7dd3fc');
                root.style.setProperty('--accent-hover', '#0ea5e9');
                root.style.setProperty('--bg-dark', '#0c1220');
                root.style.setProperty('--bg-card', '#111827');
                root.style.setProperty('--accent-bg', 'rgba(56, 189, 248, 0.1)');
                root.style.setProperty('--accent-border', 'rgba(56, 189, 248, 0.25)');
              } else if (h.includes('manireader.online') || h.includes('manireader.pro') || s.includes('domain=manireader')) {
                root.style.setProperty('--accent', '#f97316');
                root.style.setProperty('--accent2', '#fb923c');
                root.style.setProperty('--accent-hover', '#ea580c');
                root.style.setProperty('--bg-dark', '#0e0f14');
                root.style.setProperty('--bg-card', '#16171f');
                root.style.setProperty('--accent-bg', 'rgba(249, 115, 22, 0.1)');
                root.style.setProperty('--accent-border', 'rgba(249, 115, 22, 0.25)');
              } else if (h.includes('mangafire.pro') || s.includes('domain=mangafire')) {
                root.style.setProperty('--accent', '#ff5722');
                root.style.setProperty('--accent2', '#ff7043');
                root.style.setProperty('--accent-hover', '#e64a19');
                root.style.setProperty('--bg-dark', '#0d0e12');
                root.style.setProperty('--bg-card', '#15171e');
                root.style.setProperty('--accent-bg', 'rgba(255, 87, 34, 0.1)');
                root.style.setProperty('--accent-border', 'rgba(255, 87, 34, 0.25)');
              }
            } catch(e) {}
          })();
        `}} />
        <style
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: `
          :root {
            --accent: ${siteConfig.theme.accentColor};
            --accent-hover: ${siteConfig.theme.accentHover};
            --bg-dark: ${siteConfig.theme.bgDark};
            --bg-card: ${siteConfig.theme.bgCard};
          }
        `}} />
      </head>

      <body className={`${activeFont.className} antialiased`} suppressHydrationWarning>
        {/* Early PWA registration & beforeinstallprompt capture to never miss prompt */}
        <Script
          id="pwa-early-init"
          strategy="afterInteractive"
          dangerouslySetInnerHTML={{
            __html: `if(typeof window!=='undefined'){window.addEventListener('beforeinstallprompt',function(e){e.preventDefault();window.__deferredInstallPrompt=e;window.dispatchEvent(new CustomEvent('pwa-prompt-available',{detail:e}));});if(window.location.hostname==='localhost'||window.location.hostname==='127.0.0.1'){if('serviceWorker' in navigator){navigator.serviceWorker.getRegistrations().then(function(regs){for(var r of regs){r.unregister();}});if('caches' in window){caches.keys().then(function(names){for(var n of names){caches.delete(n);}});}}}else if('serviceWorker' in navigator){function reg(){navigator.serviceWorker.register('/sw.js').then(function(r){if(r)r.update().catch(function(){});}).catch(function(){});}if(document.readyState==='complete'){reg();}else{window.addEventListener('load',reg);}}}`,
          }}
        />

        {/* Self-healing guard: if any browser/PWA cached an internal :3000 URL, immediately bounce to clean apex */}
        <Script
          id="port-bounce-guard"
          strategy="afterInteractive"
          dangerouslySetInnerHTML={{
            __html: `if(typeof window!=="undefined"&&window.location.port==="3000"&&!window.location.hostname.includes("localhost")&&!window.location.hostname.includes("127.0.0.1")){window.location.replace("https://"+window.location.hostname+window.location.pathname+window.location.search+window.location.hash);}`,
          }}
        />
        {/* Google Analytics 4 (Production only — avoids localhost connection refused on port 80) */}
        {process.env.NODE_ENV === 'production' && (() => {
          const gaId = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID || 'G-XX0H13PM0H';
          return (
            <>
              <Script
                src={`/a/s.js?id=${gaId}`}
                strategy="lazyOnload"
              />
              <Script
                id="gtag-init"
                strategy="lazyOnload"
              >
                {`
                  window.dataLayer = window.dataLayer || [];
                  function gtag(){dataLayer.push(arguments);}
                  gtag('js', new Date());
                  gtag('config', '${gaId}', {
                    send_page_view: false,
                    transport_url: location.origin + '/a',
                    first_party_collection: true,
                  });
                  window.__gaLast = location.pathname + location.search;
                  gtag('event', 'page_view', {
                    page_location: window.location.href,
                    page_title: document.title,
                  });
                `}
              </Script>
            </>
          );
        })()}

        {/* Umami Analytics — domain-aware dynamic client tracker */}
        <UmamiAnalytics />

        {/* Cloudflare Web Analytics (Production only — avoids CORS errors on localhost:3000) */}
        {process.env.NODE_ENV === 'production' && (
          <Script
            src="https://static.cloudflareinsights.com/beacon.min.js"
            data-cf-beacon='{"token": "3d1e523ea68c46bc8be8ad71ac5a0a6c", "spa": true}'
            strategy="lazyOnload"
          />
        )}

        <AppProvider>
          <MaintenanceGuard>
            <Header />
            <Sidebar />
            <MobileNav />
            <InkDots />
            <AchievementToast />
            <PWAInstall />
            <LibraryPicker />
            <MirrorSpillover />

            {/* Hilltop script (purple-text.com) — domain-specific */}
            <AdScriptLoader />

            {/* A-ADS banner (domain-specific unit ID + colors) — top banner for non-reader pages */}
            <AAdsBanner hideOnReader />

            <main>{children}</main>

            <Toaster position="bottom-right" />
          </MaintenanceGuard>
        </AppProvider>

        <AnalyticsProvider />
      </body>
    </html>
  );
}
