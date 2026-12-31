import React from "react";
import Image from "next/image";
import Link from "next/link";
import dynamic from "next/dynamic";
import { headers } from "next/headers";
import { ALL_GENRES, abbr } from "@/data/mockData";
import { slugify } from "@/utils/slugify";
import { getMangaHref, isBlockedManga } from "@/lib/dmcaBlacklist";
import { proxyImage, fetchHomeSection } from "@/utils/api";
import { getMangaList, getRecentMangaList } from "@/utils/anilist";
import MangaCard from "@/components/MangaCard";
import HomeGenreFilter from "@/components/HomeGenreFilter";
import HomeAuthNudge from "@/components/HomeAuthNudge";
import PartnerMangaCard from "@/components/PartnerMangaCard";
import { getSiteConfig } from "@/lib/site-config";

const Footer = dynamic(() => import("@/components/Footer"));

export const revalidate = 60;

const withTimeout = (promise, ms) =>
  Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error("timeout")), ms)
    ),
  ]);

const HOME_CACHE = new Map();
const HOME_CACHE_TTL_MS = 5 * 60 * 1000;
const HOME_INFLIGHT = new Map();

async function loadHomeSections(domain, countryOfOrigin) {
  const key = domain || "mangareader.pro";
  const cached = HOME_CACHE.get(key);
  if (cached && (Date.now() - cached.ts < HOME_CACHE_TTL_MS)) {
    return cached.data;
  }
  if (cached) {
    // Stale-while-revalidate: always return cached immediately and refresh in background
    if (!HOME_INFLIGHT.has(key)) {
      const bg = fetchHomeDataFresh(domain, countryOfOrigin)
        .then((data) => {
          if (data.popularNow.length || data.trending.length) {
            HOME_CACHE.set(key, { data, ts: Date.now() });
          }
          return data;
        })
        .catch(() => cached.data)
        .finally(() => HOME_INFLIGHT.delete(key));
      HOME_INFLIGHT.set(key, bg);
    }
    return cached.data;
  }

  let inflight = HOME_INFLIGHT.get(key);
  if (!inflight) {
    inflight = fetchHomeDataFresh(domain, countryOfOrigin)
      .then((data) => {
        if (data.popularNow.length || data.trending.length) {
          HOME_CACHE.set(key, { data, ts: Date.now() });
        }
        return data;
      })
      .catch(() => ({ popularNow: [], trending: [], popularOverall: [], recentlyAdded: [] }))
      .finally(() => HOME_INFLIGHT.delete(key));
    HOME_INFLIGHT.set(key, inflight);
  }
  return inflight;
}

async function fetchHomeDataFresh(domain, countryOfOrigin) {
  let popularNow = [];
  let trending = [];
  let popularOverall = [];
  let recentlyAdded = [];

  if (countryOfOrigin) {
    try {
      const [trendData, popData, recentData] = await withTimeout(
        Promise.all([
          getMangaList({ perPage: 15, sort: ["TRENDING_DESC", "POPULARITY_DESC"], countryOfOrigin }),
          getMangaList({ perPage: 15, sort: ["POPULARITY_DESC", "SCORE_DESC"], countryOfOrigin }),
          getRecentMangaList({ perPage: 6, countryOfOrigin }),
        ]),
        3500
      );
      popularNow = trendData?.media || [];
      trending = trendData?.media || [];
      popularOverall = popData?.media || [];
      recentlyAdded = recentData?.media || [];
    } catch (e) {
      console.warn(`AniList fetch failed for ${domain} (${countryOfOrigin}):`, e);
    }
  } else {
    try {
      const [popularNowData, readersAlsoLoveData, trendingRes, recentRes] =
        await withTimeout(
          Promise.all([
            fetchHomeSection('popular_now').catch(() => ({ data: [] })),
            fetchHomeSection('readers_also_love').catch(() => ({ data: [] })),
            fetchHomeSection('trending').catch(() => ({ data: [] })),
            fetchHomeSection('recently_added').catch(() => ({ data: [] })),
          ]),
          3000
        );

      popularNow = popularNowData?.data?.length > 0 ? popularNowData.data : [];
      popularOverall = readersAlsoLoveData?.data?.length > 0 ? readersAlsoLoveData.data : [];
      trending = trendingRes?.data?.length > 0 ? trendingRes.data : [];
      recentlyAdded = recentRes?.data?.length > 0 ? recentRes.data.slice(0, 5) : [];
    } catch {
      // leave empty — fallback below handles it
    }
  }

  if (popularNow.length === 0 || trending.length === 0) {
    try {
      const [trendData, popData, recentData] = await withTimeout(
        Promise.all([
          getMangaList({ perPage: 15, sort: ["TRENDING_DESC", "POPULARITY_DESC"], countryOfOrigin }),
          getMangaList({ perPage: 15, sort: ["POPULARITY_DESC", "SCORE_DESC"], countryOfOrigin }),
          getRecentMangaList({ perPage: 6, countryOfOrigin }),
        ]),
        3500
      );
      if (popularNow.length === 0) popularNow = trendData?.media || [];
      if (trending.length === 0) trending = trendData?.media || [];
      if (popularOverall.length === 0) popularOverall = popData?.media || [];
      if (recentlyAdded.length === 0) recentlyAdded = recentData?.media || [];
    } catch (e) {
      console.warn("AniList direct fallback for home failed:", e);
    }
  }

  return { popularNow, trending, popularOverall, recentlyAdded };
}

export default async function Home() {
  let domain = 'mangareader.pro';
  let countryOfOrigin = undefined;
  try {
    const headersList = await headers();
    const host = headersList.get('x-forwarded-host') || headersList.get('host') || '';
    if (host.includes('mangaread.pro')) {
      domain = 'mangaread.pro';
      countryOfOrigin = 'CN';
    } else if (host.includes('manireader.online') || host.includes('manireader.pro')) {
      domain = 'manireader.online';
      countryOfOrigin = 'KR';
    } else if (host.includes('mangafire.pro')) {
      domain = 'mangafire.pro';
      countryOfOrigin = 'JP';
    }
  } catch {}

  const config = getSiteConfig(domain);
  const isKR = countryOfOrigin === 'KR';
  const isCN = countryOfOrigin === 'CN';
  const isJP = countryOfOrigin === 'JP';

  const typeName = isKR ? 'Manhwa' : isCN ? 'Manhua' : 'Manga';
  const browseBase = countryOfOrigin ? `/browse?country=${countryOfOrigin}` : '/browse';
  const trendingBrowse = countryOfOrigin ? `/browse?sort=trending&country=${countryOfOrigin}` : '/browse?sort=trending';

  let { popularNow, trending, popularOverall, recentlyAdded } = await loadHomeSections(domain, countryOfOrigin);

  // Filter out any DMCA-reported titles so they never appear on the public homepage
  const filterSafe = (list) => (list || []).filter(item => {
    const title = item.t || item.title?.english || item.title?.romaji || (typeof item.title === 'string' ? item.title : '');
    return !isBlockedManga(title);
  });

  popularNow = filterSafe(popularNow);
  trending = filterSafe(trending);
  popularOverall = filterSafe(popularOverall);
  recentlyAdded = filterSafe(recentlyAdded);

  // Guarantee Readers Also Love always has 11 safe entries by backfilling from other safe pools
  if (popularOverall.length < 11) {
    const seenIds = new Set(popularOverall.map(m => m.id || m.slug || m.t));
    for (const item of [...trending, ...popularNow]) {
      if (popularOverall.length >= 11) break;
      const key = item.id || item.slug || item.t;
      if (!seenIds.has(key)) {
        seenIds.add(key);
        popularOverall.push(item);
      }
    }
  }

  let finalPopularNow = popularNow.slice(0, 9);
  let finalTrending = trending.slice(0, 12);
  let finalPopularOverall = popularOverall.slice(0, 11);
  const finalRecentlyAdded = recentlyAdded.slice(0, 5);

  const featuredHero = finalPopularNow[0];
  const desktopHero = finalTrending[0];

  const heroEyebrow = isKR ? "Fast manhwa & webtoons" : isCN ? "Discover top manhua" : isJP ? "High-res manga scans" : "Reading, elevated";

  return (
    <>
      {featuredHero?.cover && (
        <link rel="preload" as="image" href={proxyImage(featuredHero.cover, 300)} media="(max-width: 768px)" />
      )}
      {desktopHero?.cover && (
        <link rel="preload" as="image" href={proxyImage(desktopHero.cover, 800)} media="(min-width: 769px)" />
      )}
      <div>
      {/* MOBILE HERO VIEWPORT */}
      <div className="mob-hero">
        {featuredHero ? (
          <Link href={getMangaHref(featuredHero.t || featuredHero.title, featuredHero.cover)} className="mob-resume" style={{ textDecoration: 'none', color: 'inherit' }}>
            <div
              className="mob-cov"
              style={
                featuredHero.cover
                  ? { position: "relative", overflow: "hidden" }
                  : {}
              }
            >
                 {featuredHero.cover ? (
                   <img
                      src={proxyImage(featuredHero.cover, 300)}
                      alt={`Cover for ${featuredHero.t}`}
                      style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: "center" }}
                      loading="eager"
                      fetchPriority="high"
                      referrerPolicy="no-referrer"
                    />
                 ) : (
                 "表"
               )}
            </div>
            <div className="mob-resume-info">
              <div className="mob-eyebrow">🔥 Trending #1</div>
              <div className="mob-resume-title">{featuredHero.t}</div>
              <div className="mob-resume-sub">
                ★ {Number(featuredHero.rating ?? 0).toFixed(1)} · {featuredHero.ch || "N/A"} · {featuredHero.ongoing ? "Ongoing" : "Completed"}
              </div>
            </div>
            <div className="mob-play" style={{ background: "var(--accent)", display: "flex", alignItems: "center", justifyContent: "center", borderRadius: "50%", width: "24px", height: "24px" }}>
              <svg width="11" height="11" viewBox="0 0 24 24" fill="#fff">
                <path d="M8 5v14l11-7z" />
              </svg>
            </div>
          </Link>
        ) : (
          <div style={{ padding: "40px", textAlign: "center", color: "var(--text3)" }}>Loading hero...</div>
        )}
      </div>

      {/* DESKTOP/TABLET HERO VIEWPORT */}
      <section className="hero">
        <div>
          <div className="eyebrow">{heroEyebrow}</div>
          <h1>
            Your {typeName.toLowerCase()}.
            <br />
            <span className="ac">{isKR ? 'Instantly' : isCN ? 'Discovered' : isJP ? 'Uncensored' : 'Beautifully'}</span>
            <br />
            anywhere.
          </h1>
          <p className="hero-sub">
            {config.seo?.description || "Sync reading across devices. Bookmark chapters, track progress, and discover new series with fast updates."}
          </p>
          <div className="hero-btns">
            <Link href={browseBase} className="btn btn-p" style={{ textDecoration: 'none' }}>
              Start Reading
            </Link>
            <Link href={browseBase} className="btn btn-s" style={{ textDecoration: 'none' }}>
              Browse Titles
            </Link>
          </div>
          <div className="stat-strip">
            <div className="stat-item">
              <b>1,000,000+</b>
              <span>Chapters</span>
            </div>
            <div className="stat-item">
              <b>27,000+</b>
              <span>Titles</span>
            </div>
            <div className="stat-item">
              <b>250K+</b>
              <span>Active Readers</span>
            </div>
          </div>
        </div>

        {desktopHero && (
          <Link href={getMangaHref(desktopHero.t || desktopHero.title, desktopHero.cover)} className="hero-stack" style={{ textDecoration: 'none', color: 'inherit' }}>
            <div className="hc-back"></div>
            <div className="hc-mid"></div>
            <div className="hc-front">
              <div
                className="hc-img"
                style={
                  desktopHero.cover
                    ? { position: "relative", overflow: "hidden" }
                    : {}
                }
              >
                  {desktopHero.cover ? (
                    <img
                       src={proxyImage(desktopHero.cover, 800)}
                       alt={`Cover for ${desktopHero.t}`}
                       style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: "center" }}
                       loading="eager"
                       fetchPriority="high"
                       referrerPolicy="no-referrer"
                      />
                  ) : (
                   "表紙"
                 )}
                 <div className="hc-rating" style={{ position: "relative", zIndex: 1 }}>★ {Number(desktopHero.rating ?? 0).toFixed(1)}</div>
              </div>
              <div className="hc-info">
                <div className="hc-title">{desktopHero.t}</div>
                <div className="hc-ch">{desktopHero.ch} · {desktopHero.ongoing ? "Ongoing" : "Completed"}</div>
              </div>
            </div>
          </Link>
        )}
      </section>

      {/* CONTINUOUS STRIP ROW (POPULAR RIGHT NOW - 7 ITEMS) */}
      {finalPopularNow.length > 0 && (
        <div className="now-bar">
          <div className="bar-label">Popular {typeName} Right Now</div>
          <div className="reading-list">
            {finalPopularNow.map((r) => (
              <Link href={getMangaHref(r.t || r.title, r.cover)} key={r.id} className="r-item" style={{ textDecoration: 'none', color: 'inherit' }}>
                <div
                  className="r-cov"
                  style={
                    r.cover
                      ? { position: "relative", overflow: "hidden" }
                      : {}
                  }
                >
                    {r.cover ? (
                      <Image
                        src={proxyImage(r.cover, 80)}
                        alt={`Cover for ${r.t}`}
                        fill
                         sizes="(max-width: 768px) 32px, 38px"
                         style={{ objectFit: "cover", objectPosition: "center" }}
                         loading="lazy"
                         decoding="async"
                       />
                    ) : (
                      abbr(r.t)
                    )}
                </div>
                <div className="r-info">
                  <div className="r-title">{r.t}</div>
                  <div className="r-bar">
                    <div className="r-fill" style={{ width: "100%", opacity: 0.15 }}></div>
                  </div>
                  <div className="r-ch">{r.ch}</div>
                </div>
              </Link>
            ))}
          </div>
        </div>
      )}

      {finalPopularNow.length > 0 && <div className="divider"></div>}

      {/* TRENDING SECTION (12 ITEMS) */}
      {finalTrending.length > 0 && (
        <div className="section">
          <div className="s-hd">
            <div className="s-title">Trending {typeName} This Week</div>
            <Link href={trendingBrowse} className="s-link" style={{ textDecoration: 'none' }}>
              See all →
            </Link>
          </div>
          <div className="manga-grid">
            {finalTrending.map((m, idx) => (
              <MangaCard key={m.id} manga={m} index={idx} />
            ))}
          </div>
        </div>
      )}

      {finalTrending.length > 0 && <div className="divider"></div>}

      <HomeGenreFilter countryOfOrigin={countryOfOrigin} />

      <div className="divider"></div>

      {/* READERS ALSO LOVE (12 ITEMS) */}
      {finalPopularOverall.length > 0 && (
        <div className="section">
          <div className="s-hd">
            <div className="s-title">Readers Also Love</div>
            <Link href={browseBase} className="s-link" style={{ textDecoration: 'none' }}>
              See all →
            </Link>
          </div>
          <div className="manga-grid">
            <PartnerMangaCard />
            {finalPopularOverall.map((m, idx) => (
              <MangaCard key={m.id} manga={m} index={idx} />
            ))}
          </div>
          <HomeAuthNudge />
        </div>
      )}

      {finalPopularOverall.length > 0 && <div className="divider"></div>}

      {/* RECENTLY ADDED (10 ITEMS) */}
      {finalRecentlyAdded.length > 0 && (
        <div className="section">
          <div className="s-hd">
            <div className="s-title">Recently Added</div>
          </div>
          <div className="recent-list">
            {finalRecentlyAdded.map((r, idx) => (
              <Link href={getMangaHref(r.t || r.title, r.cover)} key={r.id} className="rc-row" style={{ textDecoration: 'none', color: 'inherit' }}>
                <div
                  className="rc-cov"
                  style={
                    r.cover
                      ? { position: "relative", overflow: "hidden" }
                      : {}
                  }
                >
                    {r.cover ? (
                      <Image
                        src={proxyImage(r.cover, 64)}
                        alt={`Cover for ${r.t}`}
                        fill
                         sizes="32px"
                         style={{ objectFit: "cover", objectPosition: "center" }}
                         loading="lazy"
                         decoding="async"
                       />
                    ) : (
                      abbr(r.t)
                    )}
                </div>
                <div className="rc-body">
                  <div className="rc-title">{r.t}</div>
                  <div className="rc-sub">{r.ch} · {r.g}</div>
                </div>
                {r.latest_source ? (
                  <div className="rc-new">NEW</div>
                ) : (
                  r.hot && <div className="rc-new">HOT</div>
                )}
                <div className="rc-time">Recently</div>
              </Link>
            ))}
          </div>
        </div>
      )}

      <div className="divider"></div>

      {/* ALL GENRES TILES */}
      <div className="section">
        <div className="s-hd">
          <div className="s-title">All Genres</div>
        </div>
        <div className="genre-tiles">
          {ALL_GENRES.map((g, idx) => (
            <Link href={countryOfOrigin ? `/browse?genre=${g}&country=${countryOfOrigin}` : `/browse?genre=${g}`} key={idx} className="genre-tile" style={{ textDecoration: 'none' }}>
              {g}
            </Link>
          ))}
        </div>
      </div>

      <Footer />
    </div>
    </>
  );
}
