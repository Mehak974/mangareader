import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { isBlockedManga } from '@/lib/dmcaBlacklist';
import { submitPathsToAllDomains } from '@/lib/indexnow';
import { isBlogOwnedByDomain, isMangaOwnedByDomain } from '@/lib/seo';
import seriesMeta from '../../../meta data.json';

export const dynamic = 'force-dynamic';

const today = new Date().toISOString().slice(0, 10);

const STATIC_ROUTES = [
  { path: '', changeFrequency: 'daily', priority: '1.0', lastModified: today },
  { path: '/browse', changeFrequency: 'daily', priority: '0.9', lastModified: today },
  { path: '/blog', changeFrequency: 'daily', priority: '0.8', lastModified: today },
  { path: '/about', changeFrequency: 'monthly', priority: '0.5', lastModified: '2026-11-20' },
  { path: '/contact', changeFrequency: 'monthly', priority: '0.5', lastModified: '2026-11-20' },
  { path: '/faq', changeFrequency: 'monthly', priority: '0.5', lastModified: '2026-11-20' },
  { path: '/cookies', changeFrequency: 'monthly', priority: '0.4', lastModified: '2026-11-20' },
  { path: '/privacy', changeFrequency: 'yearly', priority: '0.3', lastModified: '2026-11-20' },
  { path: '/terms', changeFrequency: 'yearly', priority: '0.3', lastModified: '2026-11-20' },
  { path: '/dmca', changeFrequency: 'yearly', priority: '0.3', lastModified: '2026-11-20' },
];

const SITEMAP_TOP_MANGA = 150;

const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T> =>
  Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error('timeout')), ms)
    ),
  ]);

export async function GET(request: NextRequest) {
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host') || 'mangareader.pro';
  let domain = 'mangareader.pro';
  if (host.includes('mangaread.pro')) {
    domain = 'mangaread.pro';
  } else if (host.includes('manireader.online') || host.includes('manireader.pro')) {
    domain = 'manireader.online';
  } else if (host.includes('mangafire.pro')) {
    domain = 'mangafire.pro';
  }

  const siteUrl = `https://${domain}`;

  let xml = `<?xml version="1.0" encoding="UTF-8"?>\n`;
  xml += `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n`;

  // 1. Static routes
  for (const r of STATIC_ROUTES) {
    xml += `  <url>\n`;
    xml += `    <loc>${siteUrl}${r.path}</loc>\n`;
    xml += `    <lastmod>${new Date(r.lastModified).toISOString()}</lastmod>\n`;
    xml += `    <changefreq>${r.changeFrequency}</changefreq>\n`;
    xml += `    <priority>${r.priority}</priority>\n`;
    xml += `  </url>\n`;
  }

  // 2. Published blog articles (with 1.5s timeout)
  try {
    const articles = await withTimeout(
      prisma.article.findMany({
        where: { status: { in: ['PUBLISHED', 'PUBLISHED_FIXED'] } },
        select: { slug: true, updatedAt: true },
        orderBy: { updatedAt: 'desc' },
      }),
      4000
    );
    for (const a of articles) {
      if (!isBlogOwnedByDomain(a.slug, domain)) continue;
      xml += `  <url>\n`;
      xml += `    <loc>${siteUrl}/blog/${a.slug}</loc>\n`;
      xml += `    <lastmod>${a.updatedAt.toISOString()}</lastmod>\n`;
      xml += `    <changefreq>weekly</changefreq>\n`;
      xml += `    <priority>0.7</priority>\n`;
      xml += `  </url>\n`;
    }
  } catch { }

  // 2.5 Priority curated series from meta data.json
  for (const slug of Object.keys(seriesMeta)) {
    if (isBlockedManga(slug)) continue;
    xml += `  <url>\n`;
    xml += `    <loc>${siteUrl}/manga/${encodeURIComponent(slug)}</loc>\n`;
    xml += `    <lastmod>2026-12-19T00:00:00.000Z</lastmod>\n`;
    xml += `    <changefreq>daily</changefreq>\n`;
    xml += `    <priority>0.9</priority>\n`;
    xml += `  </url>\n`;
  }

  // 3. Domain-focused manga sitemap so sister domains don't duplicate mangareader.pro
  try {
    let sitemapQuery = `
        WITH sitemap_pool AS (
          -- 1. All Chinese Cultivation / Martial Arts / Wuxia / Xianxia (Safe & High Search Intent)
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
          -- 2. Korean Manhwa (Dungeon, Reincarnation, System, Webtoons, Fantasy)
          (
            SELECT title, country, popularity
            FROM manga 
            WHERE country = 'KR' AND title IS NOT NULL
            ORDER BY popularity DESC NULLS LAST
            LIMIT 350
          )
          UNION ALL
          -- 3. Niche & Mid-Tier Hidden Gems (Isekai, Romance, Fantasy, Comedy: Popularity 20 to 600)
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
          -- 4. Clean Top Mainstream Manga (Non-struck high popularity)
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
      `;

    if (domain === 'manireader.online') {
      sitemapQuery = `
        WITH kr_pool AS (
          (SELECT title, country, popularity FROM manga WHERE country = 'KR' AND title IS NOT NULL ORDER BY popularity DESC NULLS LAST LIMIT 600)
          UNION ALL
          (SELECT title, NULL::text AS country, 0::int AS popularity FROM discovered_manga
           WHERE (slug ILIKE '%manhwa%' OR slug ILIKE '%dungeon%' OR slug ILIKE '%system%' OR slug ILIKE '%hunter%' OR slug ILIKE '%tower%' OR slug ILIKE '%regress%' OR slug ILIKE '%necromancer%' OR slug ILIKE '%academy%' OR slug ILIKE '%player%' OR slug ILIKE '%leveling%' OR slug ILIKE '%returner%' OR slug ILIKE '%sss-%')
             AND title IS NOT NULL
           ORDER BY view_count DESC NULLS LAST
           LIMIT 700)
        )
        SELECT DISTINCT ON (title) title, country, popularity FROM kr_pool ORDER BY title ASC
      `;
    } else if (domain === 'mangafire.pro') {
      sitemapQuery = `
        SELECT DISTINCT ON (title) title, country, popularity FROM manga
        WHERE country = 'JP' AND title IS NOT NULL
        ORDER BY title ASC
        LIMIT 1200
      `;
    } else if (domain === 'mangaread.pro') {
      sitemapQuery = `
        WITH cn_pool AS (
          (SELECT title, country, popularity FROM manga WHERE country = 'CN' AND title IS NOT NULL LIMIT 150)
          UNION ALL
          (SELECT title, NULL::text AS country, 0::int AS popularity FROM discovered_manga
           WHERE (slug ILIKE '%martial%' OR slug ILIKE '%cultivat%' OR slug ILIKE '%wuxia%' OR slug ILIKE '%xianxia%' OR slug ILIKE '%immortal%' OR slug ILIKE '%sect%' OR slug ILIKE '%emperor%' OR slug ILIKE '%heaven%' OR slug ILIKE '%god%' OR slug ILIKE '%dragon%' OR slug ILIKE '%spirit%' OR slug ILIKE '%sword%')
             AND title IS NOT NULL
           ORDER BY view_count DESC NULLS LAST
           LIMIT 600)
          UNION ALL
          (SELECT title, country, popularity FROM manga
           WHERE title IS NOT NULL AND country NOT IN ('KR', 'JP')
           ORDER BY popularity DESC NULLS LAST
           LIMIT 200)
          UNION ALL
          (SELECT title, country, popularity FROM manga
           WHERE title IS NOT NULL AND country = 'JP' AND popularity BETWEEN 50 AND 350
           ORDER BY popularity DESC NULLS LAST
           LIMIT 450)
        )
        SELECT DISTINCT ON (title) title, country, popularity FROM cn_pool ORDER BY title ASC
      `;
    }

    const topManga = await withTimeout(
      prisma.$queryRawUnsafe<Array<{ title: string; country?: string | null; popularity?: number | null }>>(sitemapQuery),
      8000
    );

    const NSFW_SLUG_RE = /(?:^|-)(cum|sex|hentai|porn|milf|incest|ntr|rape|ecchi|erotic|blowjob|creampie|gangbang|boobs|tits|dick|pussy|fuck|slut|whore|bitch|femdom|bondage|yuri-h|yaoi-h)(?:-|$)/i;

    if (topManga && Array.isArray(topManga)) {
      for (const m of topManga) {
        if (!m.title) continue;
        const slug = m.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
        if (!slug || isBlockedManga(slug) || NSFW_SLUG_RE.test(slug)) continue;
        if (!isMangaOwnedByDomain(slug, domain, { country: m.country, popularity: m.popularity })) continue;

        xml += `  <url>\n`;
        xml += `    <loc>${siteUrl}/manga/${slug}</loc>\n`;
        xml += `    <lastmod>${new Date().toISOString()}</lastmod>\n`;
        xml += `    <changefreq>daily</changefreq>\n`;
        xml += `    <priority>0.8</priority>\n`;
        xml += `  </url>\n`;
      }
    }
  } catch (err) {
    console.error('Error adding top manga to sitemap:', err);
  }

  xml += `</urlset>`;

  return new Response(xml, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400',
    },
  });
}
