"use client";

import { useState } from "react";
import Link from "next/link";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import Image from "next/image";

/**
 * Rich editorial markdown renderer with custom components for a visually
 * engaging blog reading experience. Uses GFM for tables/strikethrough.
 * rehype-sanitize removed because content is staff-authored and the custom
 * component overrides need raw element access.
 */

/* ── heading icons by depth ────────────────────────────────── */
const H_ICONS = { 2: "📌", 3: "▸" };

function Heading({ node, children, ...props }) {
  const level = Number(node.tagName?.[1] || props.level || 2);
  const Tag = `h${level}`;
  const icon = H_ICONS[level] || "";
  // Build a slug id from text content for sidebar anchor links
  const text = typeof children === "string"
    ? children
    : Array.isArray(children)
      ? children.map((c) => (typeof c === "string" ? c : c?.props?.children ? String(c.props.children) : "")).join("")
      : String(children || "");
  const id = text
    .replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}]/gu, "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return (
    <Tag className={`prose-h${level}`} id={id} style={{ scrollMarginTop: "80px" }}>
      {icon && <span className="prose-h-icon">{icon} </span>}
      {children}
    </Tag>
  );
}


/* ── blockquote with auto-detected callout type ───────────── */
function Blockquote({ children }) {
  // Detect ⚡ Quick Answer callouts
  const text =
    typeof children === "string"
      ? children
      : children
          ?.map((c) =>
            typeof c === "string"
              ? c
              : c?.props?.children
                ? String(c.props.children)
                : ""
          )
          .join("") || "";

  const isQuick = text.includes("⚡") || text.includes("Quick Answer");
  return (
    <blockquote className={`prose-bq ${isQuick ? "prose-bq--quick" : ""}`}>
      {isQuick && <div className="prose-bq-badge">⚡ Quick Answer</div>}
      {children}
    </blockquote>
  );
}

/* ── styled table wrapper ─────────────────────────────────── */
function Table({ children }) {
  return (
    <div className="prose-table-wrap">
      <table className="prose-table">{children}</table>
    </div>
  );
}

/* ── list items with accent bullets ───────────────────────── */
function Li({ children, ordered, index }) {
  return <li className="prose-li">{children}</li>;
}

/* ── bold text with accent color ──────────────────────────── */
function Strong({ children }) {
  return <strong className="prose-strong">{children}</strong>;
}

/* ── emphasis / italic with subtle style ──────────────────── */
function Em({ children }) {
  return <em className="prose-em">{children}</em>;
}

/* ── links ────────────────────────────────────────────────── */
function A({ href, children }) {
  return (
    <a href={href} className="prose-link" target="_blank" rel="noopener noreferrer">
      {children} ↗
    </a>
  );
}

/* ── horizontal rule as a decorative divider ──────────────── */
function Hr() {
  return <div className="prose-divider"><span>✦</span></div>;
}

/* ── image with uniform sizing and aspect ratio ───────────── */
function Img({ src, alt }) {
  return (
    <span className="prose-img-wrapper" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', margin: '32px 0' }}>
      <img
        src={src}
        alt={alt || "Article image"}
        style={{ width: '100%', maxWidth: '860px', height: 'auto', borderRadius: 'var(--rl)', boxShadow: 'var(--shadow)' }}
      />
      {alt && (
        <span style={{ fontSize: '12px', color: 'var(--text3)', marginTop: '10px', fontStyle: 'italic', textAlign: 'center' }}>
          {alt}
        </span>
      )}
    </span>
  );
}

const components = {
  h1: Heading,
  h2: Heading,
  h3: Heading,
  h4: Heading,
  blockquote: Blockquote,
  table: Table,
  li: Li,
  strong: Strong,
  em: Em,
  a: A,
  hr: Hr,
  img: Img,
};

function extractMangaSlugs(node, out = []) {
  if (!node) return out;
  const href = node.properties?.href || node.url;
  if (typeof href === "string") {
    const m = href.match(/\/manga\/([a-z0-9-]+)/i);
    if (m) out.push(m[1].toLowerCase());
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) extractMangaSlugs(child, out);
  }
  return out;
}

function MangaRefCard({ manga }) {
  const [revealed, setRevealed] = useState(false);
  const hidden = manga.isAdult && !revealed;

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        width: "128px",
        background: "var(--bg2)",
        border: "1px solid var(--border)",
        borderRadius: "var(--rl)",
        overflow: "hidden",
        flexShrink: 0,
      }}
    >
      {manga.coverImage && (
        manga.isAdult ? (
          <button
            type="button"
            onClick={() => setRevealed((v) => !v)}
            title={hidden ? "Click to show cover" : "Click to hide cover"}
            style={{
              position: "relative",
              width: "100%",
              aspectRatio: "3 / 4",
              padding: 0,
              border: 0,
              background: "#181429",
              cursor: "pointer",
              overflow: "hidden",
            }}
          >
            <img
              src={manga.coverImage}
              alt={manga.title}
              loading="lazy"
              style={{
                width: "100%",
                height: "100%",
                objectFit: "cover",
                display: "block",
                filter: hidden ? "blur(18px) brightness(0.35)" : "none",
                transition: "filter 0.2s ease",
              }}
            />
            {hidden && (
              <span
                style={{
                  position: "absolute",
                  inset: 0,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  padding: "8px",
                  textAlign: "center",
                  fontSize: "11px",
                  fontWeight: 600,
                  lineHeight: 1.3,
                  color: "#f8fafc",
                }}
              >
                May contain explicit content
              </span>
            )}
          </button>
        ) : (
          <Link href={`/manga/${manga.slug}`} style={{ display: "block" }}>
            <img
              src={manga.coverImage}
              alt={manga.title}
              loading="lazy"
              style={{ width: "100%", aspectRatio: "3 / 4", objectFit: "cover", display: "block" }}
            />
          </Link>
        )
      )}
      <Link
        href={`/manga/${manga.slug}`}
        style={{
          padding: "8px",
          textDecoration: "none",
          color: "inherit",
        }}
      >
        <div
          style={{
            fontSize: "12px",
            fontWeight: 600,
            lineHeight: 1.3,
            display: "-webkit-box",
            WebkitLineClamp: 2,
            WebkitBoxOrient: "vertical",
            overflow: "hidden",
          }}
        >
          {manga.title}
        </div>
        {manga.chapterCount ? (
          <div style={{ fontSize: "11px", color: "var(--text3)", marginTop: "3px" }}>
            {manga.chapterCount} ch
          </div>
        ) : null}
      </Link>
    </div>
  );
}

export default function Markdown({ children, mangaMap = {} }) {
  const paragraphComponent = ({ node, children: pChildren }) => {
    const slugs = [...new Set(extractMangaSlugs(node))];
    const cards = slugs.map((s) => mangaMap[s]).filter((m) => m && m.coverImage);
    return (
      <>
        <p>{pChildren}</p>
        {cards.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: "12px", margin: "12px 0 24px" }}>
            {cards.map((m) => (
              <MangaRefCard key={m.slug} manga={m} />
            ))}
          </div>
        )}
      </>
    );
  };

  const tableComponent = ({ node, children: tChildren }) => {
    const slugs = [...new Set(extractMangaSlugs(node))];
    const cards = slugs.map((s) => mangaMap[s]).filter((m) => m && m.coverImage);
    return (
      <>
        <Table>{tChildren}</Table>
        {cards.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: "12px", margin: "12px 0 24px" }}>
            {cards.map((m) => (
              <MangaRefCard key={m.slug} manga={m} />
            ))}
          </div>
        )}
      </>
    );
  };

  return (
    <div className="article-prose">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{ ...components, p: paragraphComponent, table: tableComponent }}
      >
        {children || ""}
      </ReactMarkdown>
    </div>
  );
}
