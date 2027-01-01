import { cache } from "react";
import { prisma } from "@/lib/prisma";
import { isBlockedManga } from "@/lib/dmcaBlacklist";
import seriesMeta from "../../meta data.json";

const MANGA_CACHE = new Map();
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes

// ponytail: per-process in-memory catalog mesh cache resets on PM2 restart; move to Redis if running multiple instances.
let CATALOG_POOL = null;
let CATALOG_POOL_TS = 0;
let CATALOG_INFLIGHT = null;
const CATALOG_TTL_MS = 60 * 60 * 1000; // 1 hour

const NSFW_SLUG_RE = /(?:^|-)(cum|cumdump|sex|sexual|sexy|hentai|porn|milf|incest|ntr|rape|ecchi|erotic|eroge|blowjob|creampie|gangbang|boobs|tits|dick|pussy|fuck|fucked|fucking|slut|slutty|whore|bitch|femdom|bondage|doms|breeder|saimin|hypnotic|explicit|loli|shota|stepmom|yuri-h|yaoi-h)(?:-|$)/i;
const JUNK_SLUG_RE = /^(?:\d+|slug-name)$/i;
const CHORDAL_OFFSETS = [1, 2, 7, 29, 113, 389, -1, -7];

function normalizeDisplayTitle(t) {
  const s = String(t || "").trim();
  if (s && /[a-z]/.test(s) && s === s.toLowerCase()) {
    return s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
  }
  return s;
}

function toSlug(title) {
  return String(title || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function slugBucket(slug, mod) {
  let hash = 2166136261;
  for (let i = 0; i < slug.length; i++) {
    hash ^= slug.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % mod;
}

function formatSlugTitle(slug) {
  return String(slug || "")
    .replace(/-/g, " ")
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

async function fetchCatalogPoolFresh() {
  const rows = await prisma.$queryRawUnsafe(`
    WITH sitemap_pool AS (
      (
        SELECT title, country, popularity
        FROM manga
        WHERE country = 'CN' AND title IS NOT NULL
        LIMIT 150
      )
      UNION ALL
      (
        SELECT title, NULL::text AS country, 0::int AS popularity
        FROM discovered_manga
        WHERE (slug ILIKE '%martial%' OR slug ILIKE '%cultivat%' OR slug ILIKE '%wuxia%' OR slug ILIKE '%xianxia%' OR slug ILIKE '%immortal%' OR slug ILIKE '%peerless%' OR slug ILIKE '%invincible%' OR slug ILIKE '%alchemist%' OR slug ILIKE '%sect%')
          AND title IS NOT NULL
        LIMIT 200
      )
      UNION ALL
      (
        SELECT title, country, popularity
        FROM manga
        WHERE country = 'KR' AND title IS NOT NULL
        ORDER BY popularity DESC NULLS LAST
        LIMIT 350
      )
      UNION ALL
      (
        SELECT title, country, popularity
        FROM manga
        WHERE title IS NOT NULL
          AND (popularity BETWEEN 20 AND 600 OR popularity IS NULL)
          AND (
            title ILIKE '%isekai%' OR title ILIKE '%reincarnat%' OR title ILIKE '%villainess%'
            OR title ILIKE '%level%' OR title ILIKE '%dungeon%' OR title ILIKE '%sword%'
            OR title ILIKE '%magic%' OR title ILIKE '%knight%' OR title ILIKE '%prince%'
            OR title ILIKE '%demon%' OR title ILIKE '%hero%' OR title ILIKE '%monster%'
            OR title ILIKE '%academy%' OR title ILIKE '%hunter%' OR title ILIKE '%tower%'
            OR title ILIKE '%love%' OR title ILIKE '%sweet%' OR title ILIKE '%heart%'
            OR popularity BETWEEN 50 AND 350
          )
        ORDER BY popularity DESC NULLS LAST
        LIMIT 400
      )
      UNION ALL
      (
        SELECT title, country, popularity
        FROM manga
        WHERE title IS NOT NULL AND country NOT IN ('CN', 'KR')
        ORDER BY popularity DESC NULLS LAST
        LIMIT 200
      )
    )
    SELECT DISTINCT ON (title) title, country, popularity FROM sitemap_pool
    ORDER BY title ASC
  `);

  const pool = [];
  const seen = new Set();

  if (Array.isArray(rows)) {
    const sorted = [...rows].sort((a, b) => (b.popularity || 0) - (a.popularity || 0));
    for (const r of sorted) {
      if (!r?.title) continue;
      const slug = toSlug(r.title);
      if (!slug || seen.has(slug) || isBlockedManga(slug) || NSFW_SLUG_RE.test(slug) || JUNK_SLUG_RE.test(slug)) continue;
      seen.add(slug);
      pool.push({ slug, title: normalizeDisplayTitle(r.title) });
    }
  }

  for (const rawSlug of Object.keys(seriesMeta || {})) {
    const slug = rawSlug.toLowerCase();
    if (!slug || seen.has(slug) || isBlockedManga(slug) || NSFW_SLUG_RE.test(slug) || JUNK_SLUG_RE.test(slug)) continue;
    seen.add(slug);
    pool.push({ slug, title: formatSlugTitle(slug) });
  }

  return pool;
}

async function getCatalogPool() {
  if (CATALOG_POOL && Date.now() - CATALOG_POOL_TS < CATALOG_TTL_MS) {
    return CATALOG_POOL;
  }
  if (CATALOG_POOL && !CATALOG_INFLIGHT) {
    const prevPool = CATALOG_POOL;
    CATALOG_INFLIGHT = fetchCatalogPoolFresh()
      .then((pool) => {
        if (pool.length > 0) {
          CATALOG_POOL = pool;
          CATALOG_POOL_TS = Date.now();
        }
        return CATALOG_POOL || prevPool;
      })
      .catch(() => prevPool)
      .finally(() => {
        CATALOG_INFLIGHT = null;
      });
    return prevPool;
  }
  if (!CATALOG_INFLIGHT) {
    CATALOG_INFLIGHT = fetchCatalogPoolFresh()
      .then((pool) => {
        if (pool.length > 0) {
          CATALOG_POOL = pool;
          CATALOG_POOL_TS = Date.now();
        }
        return pool;
      })
      .catch(() => CATALOG_POOL || [])
      .finally(() => {
        CATALOG_INFLIGHT = null;
      });
  }
  return CATALOG_INFLIGHT;
}

export async function getCatalogMeshLinks(currentSlug) {
  const pool = await getCatalogPool();
  const n = pool.length;
  if (n < 2) return [];

  const clean = String(currentSlug || "").toLowerCase();
  let idx = pool.findIndex((item) => item.slug === clean);
  if (idx === -1) idx = slugBucket(clean || "manga", n);

  const out = [];
  const used = new Set([clean]);
  for (const offset of CHORDAL_OFFSETS) {
    if (out.length >= 8) break;
    const targetIdx = ((idx + offset) % n + n) % n;
    const item = pool[targetIdx];
    if (item && !used.has(item.slug)) {
      used.add(item.slug);
      out.push(item);
    }
  }
  return out;
}

export const getMangaServerData = cache(async (titleSlug) => {
  if (!titleSlug) return null;
  const cached = MANGA_CACHE.get(titleSlug);
  if (cached && (Date.now() - cached.ts < CACHE_TTL_MS)) {
    return cached.data;
  }

  let m = null;
  let initialChapters = [];
  let initialSourceId = "";
  let meta = null;

  try {
    const rows = await prisma.$queryRaw`
      SELECT
        m.id, m.title, m.country, m.cover, m.description, m.status, m.rating, m.popularity, m.total_chapters,
        md.english_title, md.romaji_title, md.synonyms,
        cc.source_id, cc.chapters
      FROM manga m
      LEFT JOIN LATERAL (
        SELECT english_title, romaji_title, synonyms
        FROM metadata
        WHERE manga_id = m.id::text
        LIMIT 1
      ) md ON true
      LEFT JOIN LATERAL (
        SELECT source_id, chapters
        FROM chapters_cache
        WHERE manga_id = m.id::text
        ORDER BY fetched_at DESC
        LIMIT 1
      ) cc ON true
      WHERE TRIM(BOTH '-' FROM LOWER(REGEXP_REPLACE(m.title, '[^a-zA-Z0-9]+', '-', 'g'))) = ${titleSlug}
         OR m.id = ${titleSlug}
      ORDER BY m.popularity DESC NULLS LAST
      LIMIT 1
    `;
    if (Array.isArray(rows) && rows.length > 0) {
      const row = rows[0];
      m = {
        id: row.id,
        title: row.title,
        country: row.country,
        cover: row.cover,
        description: row.description,
        status: row.status,
        rating: row.rating,
        popularity: row.popularity,
        total_chapters: row.total_chapters,
      };
      if (row.english_title || row.romaji_title || row.synonyms) {
        meta = {
          english_title: row.english_title,
          romaji_title: row.romaji_title,
          synonyms: row.synonyms,
        };
      }
      if (Array.isArray(row.chapters)) {
        initialChapters = row.chapters;
        initialSourceId = row.source_id || "";
      }
    }
  } catch {}

  if (!m) {
    try {
      const dRows = await prisma.$queryRaw`
        SELECT slug, title, chapter_count
        FROM discovered_manga
        WHERE slug = ${titleSlug}
        LIMIT 1
      `;
      if (Array.isArray(dRows) && dRows.length > 0) {
        m = {
          title: dRows[0].title,
          total_chapters: dRows[0].chapter_count,
        };
      }
    } catch {}
  }

  // Fallback: Query AniList directly if country or description is missing (capped at 1.5s)
  if (!m?.country || !m?.description) {
    try {
      const cleanTitle = (m?.title || decodeURIComponent(titleSlug)).replace(/-/g, " ");
      const res = await fetch("https://graphql.anilist.co", {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": "Mozilla/5.0" },
        body: JSON.stringify({
          query: `query ($search: String) { Media(search: $search, type: MANGA) { id countryOfOrigin genres description(asHtml: false) status averageScore popularity coverImage { extraLarge large } title { english romaji userPreferred } } }`,
          variables: { search: cleanTitle },
        }),
        signal: AbortSignal.timeout(1500),
        next: { revalidate: 86400 },
      });
      if (res.ok) {
        const data = await res.json();
        const media = data?.data?.Media;
        if (media) {
          m = {
            ...(m || {}),
            id: m?.id || `anilist-${media.id}`,
            title: media.title?.english || m?.title || media.title?.romaji || media.title?.userPreferred || cleanTitle,
            country: m?.country || media.countryOfOrigin,
            cover: m?.cover || media.coverImage?.extraLarge || media.coverImage?.large || "",
            description: m?.description || media.description || "",
            status: m?.status || media.status || "RELEASING",
            rating: m?.rating || (media.averageScore ? Number((media.averageScore / 10).toFixed(1)) : undefined),
            popularity: m?.popularity || media.popularity,
            genres: media.genres || [],
          };
        }
      }
    } catch {}
  }

  const parsedSynonyms = Array.isArray(meta?.synonyms)
    ? meta.synonyms
    : typeof meta?.synonyms === "string"
      ? (() => { try { return JSON.parse(meta.synonyms); } catch { return []; } })()
      : [];

  const result = m
    ? {
        ...m,
        title: normalizeDisplayTitle(meta?.english_title || m.title),
        englishTitle: meta?.english_title || "",
        romajiTitle: meta?.romaji_title || m.title || "",
        synonyms: parsedSynonyms,
        initialChapters,
        initialSourceId,
      }
    : null;

  MANGA_CACHE.set(titleSlug, { data: result, ts: Date.now() });
  if (MANGA_CACHE.size > 3000) {
    const firstKey = MANGA_CACHE.keys().next().value;
    MANGA_CACHE.delete(firstKey);
  }

  return result;
});
