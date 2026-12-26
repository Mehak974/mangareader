export const revalidate = 86400;

import { buildMetadata, absoluteUrl, SITE_URL, mangaSchema, breadcrumbSchema, SITE_NAME, isMangaOwnedByDomain } from "@/lib/seo";
import JsonLd from "@/components/JsonLd";
import { notFound } from "next/navigation";
import { isBlockedManga } from "@/lib/dmcaBlacklist";
import { getMangaServerData } from "@/lib/mangaServer";
import { isExplicitNSFW } from "@/utils/anilist";
import { headers } from "next/headers";

async function getRequestDomain() {
  try {
    const headersList = await headers();
    const host = headersList.get('x-forwarded-host') || headersList.get('host') || '';
    if (host.includes('mangafire.pro')) return 'mangafire.pro';
    if (host.includes('mangaread.pro')) return 'mangaread.pro';
    if (host.includes('manireader.online') || host.includes('manireader.pro')) return 'manireader.online';
  } catch { }
  return 'mangareader.pro';
}

function formatTitle(slug) {
  if (!slug) return "";
  return decodeURIComponent(slug)
    .replace(/-/g, " ")
    .replace(/\b[a-z]/g, (char) => char.toUpperCase());
}

const getMangaData = getMangaServerData;

function clampText(text, max) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  let cut = s.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(" ");
  if (lastSpace > max * 0.6) cut = cut.slice(0, lastSpace);
  return cut.replace(/[,;:\-–—\s]+$/, "") + "…";
}

function buildTitle(displayTitle, siteName, primaryTemplate) {
  const maxLen = Math.max(30, 68 - (siteName.length + 3));
  const candidates = [
    primaryTemplate,
    `Read ${displayTitle} Online`,
    `${displayTitle} Manga`,
  ];
  for (const c of candidates) {
    if (c.length <= maxLen) return c;
  }
  const fallback = `${clampText(displayTitle, maxLen - 14)} — Read Online`;
  return fallback.length <= maxLen ? fallback : clampText(displayTitle, maxLen);
}

export async function generateMetadata({ params }) {
  const { title: titleSlug } = await params;
  const m = await getMangaData(titleSlug);
  const isProtected = isBlockedManga(titleSlug);

  if (isProtected) {
    notFound();
  }

  const domain = await getRequestDomain();
  const siteName = domain.includes('mangafire') ? 'MangaFire' : domain.includes('mangaread.') ? 'MangaRead' : domain.includes('manireader') ? 'ManiReader' : SITE_NAME;
  const displayTitle = m?.title || formatTitle(titleSlug);
  const primaryTemplate = domain.includes('mangafire')
    ? `${displayTitle} — Read Free Online`
    : domain.includes('mangaread.')
      ? `Read ${displayTitle} English Online`
      : domain.includes('manireader')
        ? `${displayTitle} Webtoon — Read Online`
        : `Read ${displayTitle} Online Free`;
  const pageTitle = buildTitle(displayTitle, siteName, primaryTemplate);

  const cleanDesc = (m?.description || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  let metaDescription;
  if (cleanDesc.length >= 30) {
    let base = `Read ${displayTitle} on ${siteName}. ${cleanDesc}`;
    if (base.length < 110) {
      base += " Browse English chapters and latest updates online.";
    }
    metaDescription = clampText(base, 155);
  } else {
    metaDescription = clampText(
      `Read ${displayTitle} online free on ${siteName}. Browse the full English chapter list, synopsis, and latest updates.`,
      155
    );
  }

  const isNsfw = isExplicitNSFW(
    m?.genres || [],
    `${displayTitle} ${decodeURIComponent(titleSlug).replace(/-/g, " ")}`,
    { isAdult: Boolean(m?.is_adult) }
  );

  const isOwned = isMangaOwnedByDomain(titleSlug, domain, {
    country: m?.country,
    popularity: m?.popularity,
  });

  return buildMetadata({
    title: pageTitle,
    description: metaDescription,
    path: `/manga/${titleSlug}`,
    type: "article",
    image: m?.cover,
    noIndex: isProtected,
    noIndexFollow: !isProtected && !isOwned,
    domain,
  });
}

export default async function MangaDetailLayout({ children, params }) {
  const { title: titleSlug } = await params;
  const m = await getMangaData(titleSlug);
  const isProtected = isBlockedManga(titleSlug);
  console.log('[DEBUG LAYOUT COMPONENT]', titleSlug, 'isProtected:', isProtected, 'country:', m?.country);

  if (isProtected) {
    notFound();
  }
  const domain = await getRequestDomain();
  const name = m?.title || formatTitle(titleSlug);
  const chaptersCount = m?.total_chapters ? Number(m.total_chapters) : undefined;
  const ratingValue = m?.rating ? Number(m.rating) : 4.8;
  const popularityValue = m?.popularity ? Number(m.popularity) : undefined;

  const manga = mangaSchema({
    title: name,
    slug: titleSlug,
    coverImage: m?.cover,
    description: m?.description,
    status: m?.status || "Ongoing",
    chapters: chaptersCount,
    rating: ratingValue,
    popularity: popularityValue,
    genres: ["Manga"],
    domain,
  });

  const breadcrumbs = breadcrumbSchema([
    { name: "Home", url: "/" },
    { name: "Browse", url: "/browse" },
    { name: name, url: `/manga/${titleSlug}` },
  ], domain);

  return (
    <>
      <JsonLd data={manga} />
      <JsonLd data={breadcrumbs} />
      {children}
    </>
  );
}
