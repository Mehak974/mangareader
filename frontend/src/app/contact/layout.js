import { buildMetadata } from "@/lib/seo";

export const metadata = buildMetadata({
  title: "Contact Us",
  description:
    "Contact the MangaReader team with bug reports, missing chapters, manga requests, or DMCA inquiries.",
  path: "/contact",
});

export default function ContactLayout({ children }) {
  return children;
}
