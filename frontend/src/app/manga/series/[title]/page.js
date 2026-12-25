"use client";

import MangaDetailClient from "@/app/manga/[title]/MangaDetailClient";

export default function MangaSeriesPage({ params }) {
  return <MangaDetailClient params={params} />;
}
