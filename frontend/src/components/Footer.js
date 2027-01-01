"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import NewsletterForm from "@/components/NewsletterForm";
import { getClientDomainBrand } from "@/lib/site-config";

export default function Footer() {
  const [brand, setBrand] = useState({ name: "MangaReader", prefix: "manga", accent: "reader" });

  useEffect(() => {
    setBrand(getClientDomainBrand());
  }, []);

  return (
    <footer className="footer">
      <div className="footer-grid">
        <div>
          <div className="logo" style={{ cursor: "default", margin: 0 }} suppressHydrationWarning>
            {`${brand.prefix} `}
            <span>{brand.accent}</span>
          </div>
          <p className="footer-tag">
            A cleaner corner of the internet for people who actually read manga.
          </p>
        </div>
        <div>
          <h2>Explore</h2>
          <Link href="/browse">Browse</Link>
          <Link href="/browse?sort=trending">Trending</Link>
          <Link href="/browse?sort=latest">New Releases</Link>
          <Link href="/browse?sort=completed">Completed Series</Link>
          <Link href="/blog">Guides &amp; Blog</Link>
        </div>
        <div>
          <h2>Account</h2>
          <Link href="/library">Library</Link>
          <Link href="/history">History</Link>
          <Link href="/settings">Settings</Link>
          <Link href="/messages">Support Messages</Link>
        </div>
        <div>
          <h2>Stay Updated</h2>
          <NewsletterForm />
        </div>
      </div>

      <div className="footer-bottom">
        <span>© 2026 {brand.name}.</span>
        <span className="footer-bottom-links">
          <Link href="/about">About</Link>
          <Link href="/contact">Contact</Link>
          <Link href="/faq">FAQ</Link>
          <Link href="/cookies">Cookies</Link>
          <Link href="/privacy">Privacy</Link>
          <Link href="/terms">Terms</Link>
          <Link href="/messages">Messages</Link>
          <button
            onClick={() => {
              if (typeof window !== "undefined") {
                window.dispatchEvent(new CustomEvent("open-feature-broadcast"));
              }
            }}
            style={{
              background: "none",
              border: "none",
              color: "var(--accent2, #c084fc)",
              cursor: "pointer",
              font: "inherit",
              padding: 0,
              fontWeight: 500,
            }}
          >
            What&apos;s New ✨
          </button>
          <Link href="/dmca">DMCA</Link>
        </span>
      </div>
    </footer>
  );
}
