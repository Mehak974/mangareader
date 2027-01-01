import { getMangaList } from "@/utils/anilist";
import BrowseContent from "@/app/browse/BrowseContent";
import { proxyImage } from "@/utils/api";
import { buildMetadata, SITE_URL } from "@/lib/seo";
import { headers } from "next/headers";

export const metadata = buildMetadata({
  title: "Browse Manga — Read Free Online",
  description: "Browse thousands of manga, manhwa, and manhua. Filter by genre, sort by popularity or latest updates. Free online manga reader.",
  path: "/browse",
});

function buildFetchVariables(params) {
  const sortParam = String(params?.sort || "").toLowerCase();
  let activeSort = ["TRENDING_DESC", "POPULARITY_DESC"];
  if (sortParam === "latest") activeSort = ["ID_DESC"];
  else if (sortParam === "completed" || sortParam === "top" || sortParam === "top-rated") activeSort = ["SCORE_DESC", "POPULARITY_DESC"];
  else if (sortParam === "az" || sortParam === "a-z") activeSort = ["TITLE_ROMAJI"];

  const statusParam = String(params?.status || "").toLowerCase();
  let activeStatus = undefined;
  if (statusParam === "ongoing" || statusParam === "releasing") activeStatus = "RELEASING";
  else if (statusParam === "completed" || statusParam === "finished") activeStatus = "FINISHED";

  const q = params?.q || "";
  const genreParam = params?.genre || "All";
  const parsedPage = Math.max(1, Math.min(500, parseInt(params?.page || "1", 10) || 1));

  const fetchVariables = {
    page: parsedPage,
    perPage: 36,
    status: activeStatus,
  };
  if (!q) {
    fetchVariables.sort = activeSort;
  } else {
    fetchVariables.search = q;
  }
  if (genreParam !== "All") fetchVariables.genre = genreParam;
  if (params?.country && params.country !== "All") fetchVariables.countryOfOrigin = params.country;
  return fetchVariables;
}

async function fetchInitialData(params) {
  const fetchVariables = buildFetchVariables(params);
  try {
    return await getMangaList(fetchVariables);
  } catch {
    return null;
  }
}

export default async function Browse({ searchParams }) {
  const params = await searchParams;
  let domainCountry = undefined;
  try {
    const headersList = await headers();
    const host = headersList.get('x-forwarded-host') || headersList.get('host') || '';
    if (host.includes('mangaread.pro')) domainCountry = 'KR';
    else if (host.includes('manireader.online') || host.includes('manireader.pro')) domainCountry = 'CN';
    else if (host.includes('mangafire.pro')) domainCountry = 'JP';
  } catch {}

  const mergedParams = {
    ...params,
    country: params?.country || domainCountry || "All",
  };
  const initialData = await fetchInitialData(mergedParams);
  console.log('[Browse page.js] initialData:', initialData ? { count: initialData.media?.length } : null);

  const priorityImages = (initialData?.media || [])
    .slice(0, 4)
    .map((m) => m.cover)
    .filter(Boolean);

  return (
    <div>
      {priorityImages.map((url) => (
        <link key={url} rel="preload" as="image" href={proxyImage(url, 400)} />
      ))}
      <BrowseContent initialData={initialData} initialParams={mergedParams} />
    </div>
  );
}
