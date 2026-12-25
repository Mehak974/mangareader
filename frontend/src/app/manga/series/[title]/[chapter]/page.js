"use client";

import ReaderClient from "@/app/reader/[id]/ReaderClient";

export default function MangaSeriesChapterPage({ params }) {
  return <ReaderClient params={params} isSeriesRoute />;
}
