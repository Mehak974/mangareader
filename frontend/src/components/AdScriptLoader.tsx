'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';

// Routes where ads must NEVER fire.
const EXCLUDED_PATHS = ['/aads', '/aads300', '/mangaread-sticky', '/mangaread-300', '/admin', '/login', '/signup'];

// ── Multi-Domain Network Configurations ─────────────────────────────
interface DomainAdConfig {
  hilltopPop: string;
  adsterraPop: string;
  adsterraSocialBar: string;
  adsterraSmartlink?: string;
}

const DOMAIN_ADS: Record<string, DomainAdConfig> = {
  'mangareader.pro': {
    hilltopPop: '//purple-text.com/cRDo9.6VbJ2T5ZljSpW-Q/9hNazTMvyGM/DvUUytO-SI0o3MMuzlIUwWNVTWMPzb',
    adsterraPop: 'https://abscloud.org/1/905d4791e244975132854b89993a6975',
    adsterraSocialBar: 'https://bauval.org/14/815491afa1ed9cdee8235b34c6f2cf6b',
  },
  'mangaread.pro': {
    hilltopPop: '//purple-text.com/cFD.9V6nb/2H5Ol/SGW_Qz9ANcziMty/NMTMUMz/M/y/0v3RMhzbI/1XNyT/Mi3v',
    adsterraPop: 'https://abscloud.org/1/7b7d010eb7fd655ac5200b25dff46189',
    adsterraSocialBar: 'https://bauval.org/14/bbbcaaedb9462b6e29aa7a475bc1cdfc',
  },
  'manireader.online': {
    hilltopPop: '//purple-text.com/cID.9/6fbJ2J5rlZSPWeQ_9FNez/Q/0TN/DUQu2oMNSb0E3uNSDaQa0/N/D/Yd1o',
    adsterraPop: 'https://abscloud.org/1/17fa2a0abb1619ea7086df42c7fa7d40',
    adsterraSocialBar: 'https://bauval.org/14/a4d5830ab740fb42a37d9777427ee81e',
  },
  'mangafire.pro': {
    hilltopPop: 'https://purple-text.com/bw3qVc0.PR3npavNbBmfVJJ/Z-Dq0Q3sNhzTEhyOOeTwAn1GLnTQcJ3/M/TcIH5EMKDdkB',
    adsterraPop: 'https://abscloud.org/1/bafe7c3bd680370551f84a83fd3adb9f',
    adsterraSocialBar: 'https://bauval.org/14/89764a70e45d0175b634e00125ea44ed',
    adsterraSmartlink: 'https://araplhn.org/4/d7c4f867eed5f4a397fc1cb0c9a2d232',
  },
};

function getActiveAdConfig(): DomainAdConfig {
  if (typeof window !== 'undefined') {
    const h = window.location.hostname.toLowerCase();
    for (const [domain, cfg] of Object.entries(DOMAIN_ADS)) {
      if (h.includes(domain)) return cfg;
    }
  }
  return DOMAIN_ADS['mangareader.pro'];
}

// ── Waterfall Schedule (Sequential 6-Stage Cycle) ───────────────────
// Pop 1: Hilltop  -->  Pop 2: Adsterra  -->  Pop 3: Hilltop  -->  Pop 4: Adsterra  -->  Pop 5: Smartlink 1  -->  Pop 6: Smartlink 2
const STAGE_INTERVAL_MS = 32 * 1000; // 32 seconds gap between stages
const CYCLE_RESET_MS = 90 * 60 * 1000; // 90-minute session reset (monetizes returning readers without session dilution)

const STORAGE_LAST_POP = 'manga_waterfall_last_pop';
const STORAGE_STAGE = 'manga_waterfall_stage';

interface AdNetworkConfig {
  name: string;
  type: 'script' | 'directLink';
  url?: string;
  inject?: () => HTMLScriptElement;
}

const ADSTERRA_DIRECT_LINK_1 = 'https://auctionr.org/4/d2652ea3fa6d44964e41913563f81ea2';
const ADSTERRA_DIRECT_LINK_2 = 'https://auctionr.org/4/3f3d0bb9f886602d77c8c6f218dd31d5';

const injectHilltop = (): HTMLScriptElement => {
  const s = document.createElement('script');
  (s as any).settings = {};
  s.src = getActiveAdConfig().hilltopPop || '';
  s.async = true;
  s.referrerPolicy = 'no-referrer-when-downgrade';
  s.setAttribute('data-pop-script', 'true');
  document.head.appendChild(s);
  return s;
};

const injectAdsterra = (): HTMLScriptElement => {
  const s = document.createElement('script');
  (s as any).settings = {};
  s.src = getActiveAdConfig().adsterraPop || '';
  s.async = true;
  s.setAttribute('data-cfasync', 'false');
  s.setAttribute('data-pop-script', 'true');
  s.referrerPolicy = 'no-referrer-when-downgrade';
  document.head.appendChild(s);
  return s;
};

const injectUnifiedPop = (src: string): HTMLScriptElement => {
  const s = document.createElement('script');
  s.type = 'text/javascript';
  s.src = src;
  s.async = true;
  s.setAttribute('data-cfasync', 'false');
  s.setAttribute('data-pop-script', 'true');
  document.head.appendChild(s);
  return s;
};

const DEFAULT_NETWORKS: AdNetworkConfig[] = [
  { name: 'Hilltop', type: 'script', inject: injectHilltop },
  { name: 'Adsterra', type: 'script', inject: injectAdsterra },
  { name: 'Hilltop', type: 'script', inject: injectHilltop },
  { name: 'Adsterra', type: 'script', inject: injectAdsterra },
  { name: 'Adsterra Direct 1', type: 'directLink', url: ADSTERRA_DIRECT_LINK_1 },
  { name: 'Adsterra Direct 2', type: 'directLink', url: ADSTERRA_DIRECT_LINK_2 },
];

function getActiveNetworks(): AdNetworkConfig[] {
  const smartlink = getActiveAdConfig().adsterraSmartlink;
  if (!smartlink) return DEFAULT_NETWORKS;
  return [
    { name: 'Hilltop', type: 'script', inject: injectHilltop },
    { name: 'Adsterra', type: 'script', inject: injectAdsterra },
    { name: 'Hilltop', type: 'script', inject: injectHilltop },
    { name: 'Adsterra', type: 'script', inject: injectAdsterra },
    { name: 'Adsterra Direct 1', type: 'directLink', url: smartlink },
    { name: 'Adsterra Direct 2', type: 'directLink', url: smartlink },
  ];
}

let activeNode: HTMLScriptElement | null = null;
let currentStageLocked = false;
let guardInstalled = false;
let directLinkActive = false;
let directLinkHandler: ((e: MouseEvent) => void) | null = null;
const failedStages = new Set<number>();
let lastSocialBarMountedAt = 0;
const SOCIAL_BAR_INTERVAL_MS = 90 * 1000; // 90s minimum gap between Social Bar impressions across chapter navigations

function detachDirectLinkListener() {
  if (directLinkHandler && typeof document !== 'undefined') {
    document.removeEventListener('click', directLinkHandler, true);
    directLinkHandler = null;
  }
  directLinkActive = false;
}

function activateDirectLink(targetStage: number, url: string) {
  detachDirectLinkListener();
  directLinkActive = true;

  directLinkHandler = (e: MouseEvent) => {
    if (!directLinkActive) return;

    // Ignore clicks on inputs/textareas to protect forms
    const target = e.target as HTMLElement;
    if (target?.closest?.('input, select, textarea')) return;

    detachDirectLinkListener();
    window.open(url, '_blank');
  };

  document.addEventListener('click', directLinkHandler, true);
}

// ── Listener Capturing & Purging ───────────────────────────────────
// Captures all event listeners attached by an ad network during its turn,
// then purges them completely once its pop fires so old 60s timers are killed.
type CapturedListener = { target: EventTarget; type: string; listener: any; options?: any };
let capturedListeners: CapturedListener[] = [];
let isCapturing = false;

function startCapturing() {
  if (typeof window === 'undefined' || isCapturing) return;
  isCapturing = true;
  capturedListeners = [];

  const winAdd = window.addEventListener;
  const docAdd = document.addEventListener;

  window.addEventListener = function (type: string, listener: any, options?: any) {
    if (isCapturing && ['click', 'mousedown', 'mouseup', 'pointerdown'].includes(type)) {
      capturedListeners.push({ target: window, type, listener, options });
    }
    return winAdd.call(this, type, listener, options);
  };

  document.addEventListener = function (type: string, listener: any, options?: any) {
    if (isCapturing && ['click', 'mousedown', 'mouseup', 'pointerdown'].includes(type)) {
      capturedListeners.push({ target: document, type, listener, options });
    }
    return docAdd.call(this, type, listener, options);
  };
}

function purgeCurrentNetworkArtifacts() {
  isCapturing = false;
  detachDirectLinkListener();

  // 1. Detach all in-memory event listeners registered during this stage
  for (const item of capturedListeners) {
    try {
      item.target.removeEventListener(item.type, item.listener, item.options);
    } catch { }
  }
  capturedListeners = [];

  // 2. Remove all ad network script tags from document head and body
  if (typeof document !== 'undefined') {
    const selectors = [
      'script[data-pop-script="true"]',
      'script[src*="recidemelian"]',
      'script[src*="epitaphzoner"]',
      'script[src*="purple-text"]',
      'script[src*="difficultattention"]',
      'script[src*="untimely-promotion"]',
      'script[src*="quizzical-topic"]',
      'script[src*="elderly-craft"]',
      'script[src*="pl30844032"]',
      'script[src*="abscloud.org"]',
    ];
    document.querySelectorAll(selectors.join(',')).forEach((el) => {
      try { el.remove(); } catch { }
    });
  }
}

// ── Network Caller Signature Verification ───────────────────────────
// Verifies that the script calling window.open actually belongs to the active stage
function isCallerMatchingStage(networks: AdNetworkConfig[], targetStage: number, url: string, stack: string): boolean {
  const target = networks[targetStage]?.name;
  if (!target) return false;

  const urlStr = (url || '').toLowerCase();
  const stackStr = (stack || '').toLowerCase();

  if (target === 'UnifiedPop') {
    return true;
  }

  if (target === 'Hilltop') {
    // If it clearly belongs to Adsterra popunder, reject it
    if (
      urlStr.includes('pl30844032') || stackStr.includes('pl30844032') ||
      urlStr.includes('abscloud.org') || stackStr.includes('abscloud.org')
    ) return false;
    return true;
  }

  if (target === 'Adsterra') {
    // Reject rogue Hilltop ghost timers trying to hijack Adsterra's slot
    if (
      urlStr.includes('purple-text') ||
      urlStr.includes('difficultattention') ||
      urlStr.includes('untimely-promotion') ||
      urlStr.includes('quizzical-topic') ||
      stackStr.includes('purple-text') ||
      stackStr.includes('difficultattention') ||
      stackStr.includes('untimely-promotion')
    ) {
      return false;
    }
    return true;
  }

  if (target?.startsWith('Adsterra Direct')) {
    return urlStr.includes('auctionr.org') || urlStr.includes('araplhn.org');
  }

  return true;
}

// ── Anti-Hijack Guard ──────────────────────────────────────────────
function installAntiHijackGuard(onPopFired: () => void) {
  if (guardInstalled || typeof window === 'undefined') return;
  guardInstalled = true;

  const originalOpen = window.open;

  window.open = function (...args: any[]) {
    const lastPop = Number(localStorage.getItem(STORAGE_LAST_POP) || 0);
    const now = Date.now();

    // 1. If 24 hours passed, reset cycle to 0
    if (lastPop && now - lastPop > CYCLE_RESET_MS) {
      localStorage.setItem(STORAGE_STAGE, '0');
      currentStageLocked = false;
    }

    const networks = getActiveNetworks();
    const currentStage = Number(localStorage.getItem(STORAGE_STAGE) || 0);

    // 2. HARD LOCK: If all networks have completed for this 24-hour cycle, BLOCK EVERYTHING!
    if (currentStage >= networks.length) {
      console.warn(`[AdGuard] Blocked popunder: All ${networks.length} networks already completed for this 24-hour cycle`);
      return null;
    }

    // 3. If cooldown is active or current stage has already fired, BLOCK IT!
    if (currentStageLocked || (lastPop && now - lastPop < STAGE_INTERVAL_MS)) {
      console.warn('[AdGuard] Blocked unauthorized popunder attempt during cooldown');
      return null;
    }

    const openedUrl = String(args[0] || '');
    const callStack = new Error().stack || '';

    // Whitelist Social Bar clicks: Direct clicks on Social Bar in-page elements should open without popunder restrictions
    if (
      callStack.includes('815491afa1ed9cdee8235b34c6f2cf6b') || callStack.includes('pl31917680') ||
      callStack.includes('bauval.org') || callStack.includes('bbbcaaedb9462b6e') || callStack.includes('a4d5830ab740fb42')
    ) {
      return originalOpen.apply(window, args as any);
    }

    // 4. Verify that this call actually belongs to the active network (blocks Hilltop 60s ghost timers)
    if (!isCallerMatchingStage(networks, currentStage, openedUrl, callStack)) {
      console.warn(`[AdGuard] Blocked rogue ghost popunder from a previous network. Expected: ${networks[currentStage]?.name}`);
      return null;
    }

    // Allowed pop: Let it open and lock the stage
    currentStageLocked = true;
    console.log(`[AdGuard] Authorized popunder opened for Stage ${currentStage + 1}/${networks.length} (${networks[currentStage]?.name}). Advancing waterfall.`);
    onPopFired();
    return originalOpen.apply(window, args as any);
  };
}

export default function AdScriptLoader() {
  const pathname = usePathname();
  const timeoutRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    const cfg = getActiveAdConfig();

    // 1. Block ads on excluded routes
    if (EXCLUDED_PATHS.some((p) => pathname.startsWith(p))) {
      if (activeNode) {
        try { activeNode.remove(); } catch { }
        activeNode = null;
      }
      detachDirectLinkListener();
      const sb = document.querySelector('script[data-socialbar="true"], script[src*="815491afa1ed9cdee8235b34c6f2cf6b"], script[src*="bauval.org"]');
      if (sb) {
        try { sb.remove(); } catch { }
      }
      return;
    }

    // 2. Mount / Refresh Social Bar (In-Page Push) with respectful navigation cooldown
    if (typeof document !== 'undefined') {
      const now = Date.now();
      if (now - lastSocialBarMountedAt >= SOCIAL_BAR_INTERVAL_MS) {
        // Clean up previous Social Bar script tag and any leftover iframe containers
        const oldSb = document.querySelector('script[data-socialbar="true"], script[src*="815491afa1ed9cdee8235b34c6f2cf6b"], script[src*="bauval.org"]');
        if (oldSb) {
          try { oldSb.remove(); } catch { }
        }
        document.querySelectorAll('iframe[src*="profitableratecpmnetwork"], iframe[src*="bauval.org"]').forEach((el) => {
          try { el.remove(); } catch { }
        });

        const sb = document.createElement('script');
        sb.src = cfg.adsterraSocialBar;
        sb.async = true;
        sb.setAttribute('data-cfasync', 'false');
        sb.setAttribute('data-socialbar', 'true');
        document.head.appendChild(sb);
        lastSocialBarMountedAt = now;
      }
    }


    const networks = getActiveNetworks();

    const scheduleInject = (delayMs: number, targetStage: number) => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);

      while (targetStage < networks.length && failedStages.has(targetStage)) {
        targetStage++;
      }
      if (targetStage >= networks.length) return;

      timeoutRef.current = setTimeout(() => {
        // Unlock guard for this specific network's turn
        currentStageLocked = false;

        while (targetStage < networks.length && failedStages.has(targetStage)) {
          targetStage++;
        }
        if (targetStage >= networks.length) return;

        const network = networks[targetStage];
        if (!network) return;

        if (network.type === 'script' && network.inject && !activeNode) {
          startCapturing();
          activeNode = network.inject();
          activeNode.onerror = () => {
            failedStages.add(targetStage);
            purgeCurrentNetworkArtifacts();
            activeNode = null;
            const nextStage = targetStage + 1;
            localStorage.setItem(STORAGE_STAGE, nextStage.toString());
            if (nextStage < networks.length) {
              scheduleInject(500, nextStage);
            }
          };
        } else if (network.type === 'directLink' && network.url) {
          activateDirectLink(targetStage, network.url);
        }
      }, Math.max(delayMs, 100));
    };

    // 2. Install Anti-Hijack Guard
    installAntiHijackGuard(() => {
      const now = Date.now();
      localStorage.setItem(STORAGE_LAST_POP, now.toString());

      const currentStage = Number(localStorage.getItem(STORAGE_STAGE) || 0);
      const nextStage = currentStage + 1;
      localStorage.setItem(STORAGE_STAGE, nextStage.toString());

      // Purge all listeners and scripts associated with this stage immediately
      purgeCurrentNetworkArtifacts();
      activeNode = null;

      // Automatically queue the next network after the 75s interval
      if (nextStage < networks.length) {
        scheduleInject(STAGE_INTERVAL_MS, nextStage);
      }
    });

    // 3. Determine Waterfall Stage
    const lastPop = Number(localStorage.getItem(STORAGE_LAST_POP) || 0);
    const now = Date.now();
    let stage = Number(localStorage.getItem(STORAGE_STAGE) || 0);

    // If whole cycle completed and reset time passed, reset to 0
    if (lastPop && now - lastPop > CYCLE_RESET_MS) {
      stage = 0;
      localStorage.setItem(STORAGE_STAGE, '0');
    }

    // Skip any stages that failed or were blocked by client/adblocker
    while (stage < networks.length && failedStages.has(stage)) {
      stage++;
    }

    // If we've completed or skipped all networks in the waterfall, stop!
    if (stage >= networks.length) {
      return;
    }

    // 4. Check Cooldown between stages (60-90s)
    const timeSinceLast = now - lastPop;
    const remainingCooldown = STAGE_INTERVAL_MS - timeSinceLast;

    if (lastPop === 0 || remainingCooldown <= 0) {
      // Ready for current stage pop on interaction/idle
      if ('requestIdleCallback' in window) {
        window.requestIdleCallback(() => scheduleInject(0, stage));
      } else {
        scheduleInject(200, stage);
      }
    } else {
      // Still in cooldown: Wait for cooldown before loading next network
      scheduleInject(remainingCooldown, stage);
    }

    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      detachDirectLinkListener();
    };
  }, [pathname]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (EXCLUDED_PATHS.some((p) => pathname?.startsWith(p))) return;
    const h = window.location.hostname.toLowerCase();
    const isMainDomain =
      !h.includes('mangaread.pro') &&
      !h.includes('manireader.online') &&
      !h.includes('manireader.pro') &&
      !h.includes('mangafire.pro');
    const PAUSE_CLEVERCORE = false;
    if (PAUSE_CLEVERCORE || !isMainDomain) return;
    const m = document.cookie.match(/(?:^|;\s*)user_country=([A-Za-z]{2})/);
    const country = m ? m[1].toUpperCase() : '';
    if (country === 'ID' || country === 'PH' || country === 'MY') {
      document.documentElement.dataset.mamiGeo = '1';
    } else {
      delete document.documentElement.dataset.mamiGeo;
    }
    if (document.getElementById('CleverCoreLoader109120')) return;

    const c = document.createElement('script');
    const f = window.frameElement;
    c.id = 'CleverCoreLoader109120';
    c.src = 'https://scripts.cleverwebserver.com/f66c1a87a8db2cb584b4e06e93a84ce3.js';
    c.async = true;
    c.type = 'text/javascript';
    c.setAttribute('data-cfasync', 'false');
    c.setAttribute('data-target', window.name || (f && f.getAttribute('id')) || '');
    c.setAttribute('data-callback', 'put-your-callback-function-here');
    c.setAttribute('data-callback-url-click', 'put-your-click-macro-here');
    c.setAttribute('data-callback-url-view', 'put-your-view-macro-here');
    const anchor = document.getElementsByTagName('script')[0];
    if (anchor && anchor.parentNode) {
      anchor.parentNode.insertBefore(c, anchor);
    } else {
      (document.head || document.body).appendChild(c);
    }
  }, [pathname]);

  return null;
}


