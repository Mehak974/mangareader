"use client";

import MangaDetailClient from "@/app/manga/[title]/MangaDetailClient";

export default function SeriesPage({ params }) {
  return <MangaDetailClient params={params} />;
}
