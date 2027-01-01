"use client";
import { useState, useEffect } from "react";
import { track } from "@vercel/analytics";

const DISMISS_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days

export default function PWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState(null);
  const [show, setShow] = useState(false);
  const [isIOS, setIsIOS] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;

    // Don't show if already running as installed PWA
    const isStandalone =
      window.matchMedia?.("(display-mode: standalone)")?.matches ||
      window.navigator?.standalone === true;
    if (isStandalone || localStorage.getItem("pwa_installed") === "1") return;

    // Don't show if dismissed recently
    const dismissed = localStorage.getItem("pwa_dismissed");
    if (dismissed && Date.now() - parseInt(dismissed, 10) < DISMISS_TTL_MS) return;

    const ua = navigator.userAgent || "";
    setIsIOS(/iphone|ipad|ipod/i.test(ua));

    let promptSeen = false;
    let fallbackTimer = null;

    if (window.__deferredInstallPrompt) {
      promptSeen = true;
      setDeferredPrompt(window.__deferredInstallPrompt);
      setTimeout(() => setShow(true), 2000);
    }

    const handler = (e) => {
      e.preventDefault();
      promptSeen = true;
      if (fallbackTimer) clearTimeout(fallbackTimer);
      const promptEvent = e.detail || e;
      setDeferredPrompt(promptEvent);
      window.__deferredInstallPrompt = promptEvent;
      setTimeout(() => setShow(true), 3000);
    };

    const installedHandler = () => {
      track("App Installed");
      localStorage.setItem("pwa_installed", "1");
      setShow(false);
    };

    window.addEventListener("beforeinstallprompt", handler);
    window.addEventListener("pwa-prompt-available", handler);
    window.addEventListener("appinstalled", installedHandler);

    // Fallback for iOS Safari / Firefox / desktop browsers that don't emit beforeinstallprompt
    if (!promptSeen) {
      fallbackTimer = setTimeout(() => {
        if (!promptSeen) setShow(true);
      }, 4000);
    }

    return () => {
      if (fallbackTimer) clearTimeout(fallbackTimer);
      window.removeEventListener("beforeinstallprompt", handler);
      window.removeEventListener("pwa-prompt-available", handler);
      window.removeEventListener("appinstalled", installedHandler);
    };
  }, []);

  const install = async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    setDeferredPrompt(null);
    setShow(false);
    if (outcome === "accepted") localStorage.setItem("pwa_installed", "1");
  };

  const dismiss = () => {
    setShow(false);
    localStorage.setItem("pwa_dismissed", String(Date.now()));
  };

  if (!show) return null;

  const isInstallable = Boolean(deferredPrompt);
  const title = isInstallable ? "Add to Home Screen" : "Save MangaReader";
  const subtitle = isInstallable
    ? "Install MangaReader so you never lose your library if search results change."
    : isIOS
      ? "Tap Share → Add to Home Screen so you never lose your library."
      : "Bookmark this site (Ctrl+D / ⌘D) so you never lose your library if search changes.";

  return (
    <div
      role="dialog"
      aria-label={title}
      style={{
        position: "fixed",
        bottom: "76px",
        left: "50%",
        transform: "translateX(-50%)",
        background: "rgba(24, 20, 41, 0.96)",
        backdropFilter: "blur(12px)",
        border: "1px solid var(--border)",
        borderRadius: "16px",
        padding: "14px 18px",
        display: "flex",
        alignItems: "center",
        gap: "14px",
        boxShadow: "0 10px 40px rgba(0,0,0,0.5)",
        zIndex: 9999,
        width: "calc(100% - 24px)",
        maxWidth: "420px",
        animation: "fadeUp 0.5s ease-out forwards",
      }}
    >
      <div
        style={{
          background: "var(--accent, #a855f7)",
          padding: "10px 12px",
          borderRadius: "12px",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: "22px",
          flexShrink: 0,
        }}
      >
        {isInstallable ? "📱" : "🔖"}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <h4 style={{ margin: 0, fontSize: "0.98rem", color: "#fff", fontWeight: 700 }}>{title}</h4>
        <p style={{ margin: "3px 0 0", fontSize: "0.82rem", color: "var(--text2)", lineHeight: 1.35 }}>
          {subtitle}
        </p>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: "6px", flexShrink: 0 }}>
        {isInstallable ? (
          <>
            <button
              onClick={install}
              style={{
                background: "var(--accent, #a855f7)",
                color: "#fff",
                border: "none",
                padding: "7px 14px",
                borderRadius: "8px",
                cursor: "pointer",
                fontWeight: 700,
                fontSize: "0.85rem",
              }}
            >
              Install
            </button>
            <button
              onClick={dismiss}
              style={{
                background: "transparent",
                color: "var(--text2)",
                border: "none",
                padding: "3px",
                cursor: "pointer",
                fontSize: "0.8rem",
              }}
            >
              Dismiss
            </button>
          </>
        ) : (
          <button
            onClick={dismiss}
            style={{
              background: "var(--accent, #a855f7)",
              color: "#fff",
              border: "none",
              padding: "7px 14px",
              borderRadius: "8px",
              cursor: "pointer",
              fontWeight: 700,
              fontSize: "0.85rem",
            }}
          >
            Got it
          </button>
        )}
      </div>
    </div>
  );
}
