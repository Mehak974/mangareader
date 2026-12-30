import { cache } from "react";
import { prisma } from "@/lib/prisma";

const MANGA_CACHE = new Map();
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes

function normalizeDisplayTitle(t) {
  const s = String(t || "").trim();
  if (s && /[a-z]/.test(s) && s === s.toLowerCase()) {
    return s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
  }
  return s;
}

export const getMangaServerData = cache(async (titleSlug) => {
  if (!titleSlug) return null;
  const cached = MANGA_CACHE.get(titleSlug);
  if (cached && (Date.now() - cached.ts < CACHE_TTL_MS)) {
    return cached.data;
  }

  let m = null;
  try {
    const rows = await prisma.$queryRaw`
      SELECT id, title, country, cover, description, status, rating, popularity, total_chapters
      FROM manga
      WHERE TRIM(BOTH '-' FROM LOWER(REGEXP_REPLACE(title, '[^a-zA-Z0-9]+', '-', 'g'))) = ${titleSlug}
         OR id = ${titleSlug}
      ORDER BY popularity DESC NULLS LAST
      LIMIT 1
    `;
    if (Array.isArray(rows) && rows.length > 0) {
      m = rows[0];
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

  // Fallback: Query AniList directly if country or description is missing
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

  let initialChapters = [];
  let initialSourceId = "";
  let meta = null;
  if (m?.id) {
    try {
      const metaRows = await prisma.$queryRaw`
        SELECT english_title, romaji_title, synonyms
        FROM metadata
        WHERE manga_id = ${String(m.id)}
        LIMIT 1
      `;
      if (Array.isArray(metaRows) && metaRows.length > 0) {
        meta = metaRows[0];
      }
    } catch {}
    try {
      const cRows = await prisma.$queryRaw`
        SELECT source_id, chapters
        FROM chapters_cache
        WHERE manga_id = ${String(m.id)}
        ORDER BY fetched_at DESC
        LIMIT 1
      `;
      if (Array.isArray(cRows) && cRows.length > 0 && Array.isArray(cRows[0].chapters)) {
        initialChapters = cRows[0].chapters;
        initialSourceId = cRows[0].source_id || "";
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
