import { notFound } from "next/navigation";
import { getMangaServerData, getCatalogMeshLinks } from "@/lib/mangaServer";
import MangaDetailClient from "./MangaDetailClient";

export const revalidate = 86400;

export default async function MangaDetailPage({ params }) {
  const { title: titleSlug } = await params;
  const [serverData, meshLinks] = await Promise.all([
    getMangaServerData(titleSlug),
    getCatalogMeshLinks(titleSlug),
  ]);

  if (!serverData) {
    notFound();
  }

  const initialManga = serverData
    ? {
        id: serverData.id ? String(serverData.id) : "",
        title: serverData.title || "",
        englishTitle: serverData.englishTitle || "",
        romajiTitle: serverData.romajiTitle || "",
        synonyms: Array.isArray(serverData.synonyms) ? serverData.synonyms : [],
        cover: serverData.cover || "",
        description: serverData.description || "",
        status: serverData.status || "RELEASING",
        rating: serverData.rating ? Number(serverData.rating) : undefined,
        popularity: serverData.popularity ? Number(serverData.popularity) : undefined,
        total_chapters: serverData.total_chapters ? Number(serverData.total_chapters) : undefined,
        country: serverData.country || undefined,
        genres: Array.isArray(serverData.genres) ? serverData.genres : [],
      }
    : null;

  return (
    <MangaDetailClient
      params={params}
      initialManga={initialManga}
      initialChapters={serverData?.initialChapters || []}
      initialSourceId={serverData?.initialSourceId || ""}
      initialMeshLinks={meshLinks}
    />
  );
}
