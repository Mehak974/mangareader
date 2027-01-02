'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { AD_CONFIG, siteConfig } from '@/lib/site-config';
import { useAdMode } from '@/lib/useAdMode';
import AAdsInline from './AAdsInline';

const { aadsUnitId, aadsBgColor, aadsTitleColor } = AD_CONFIG;

function AAdsBannerInner() {
  const pathname = usePathname();
  const [key, setKey] = useState(0);
  const [isHidden, setIsHidden] = useState(false);
  const [hostname, setHostname] = useState('');

  useEffect(() => {
    setHostname(window.location.hostname.toLowerCase());
  }, []);

  useEffect(() => { setKey(k => k + 1); }, [pathname]);

  if (!hostname || !aadsUnitId || isHidden || pathname === '/aads' || pathname?.startsWith('/aads/')) return null;
  const cm = typeof document !== 'undefined' ? document.cookie.match(/(?:^|;\s*)user_country=([A-Za-z]{2})/) : null;
  const ctry = cm ? cm[1].toUpperCase() : '';
  if (ctry === 'ID' || ctry === 'PH' || ctry === 'MY') return null;

  const isSisterDomain =
    hostname.includes('mangaread.pro') ||
    hostname.includes('manireader.online') ||
    hostname.includes('manireader.pro') ||
    hostname.includes('mangafire.pro');
  if (!isSisterDomain) return null;

  let unitId = aadsUnitId || '2454751';
  let isTransparent = false;

  if (hostname.includes('mangaread.pro')) {
    unitId = '2455860';
    isTransparent = true;
  } else if (hostname.includes('manireader.online') || hostname.includes('manireader.pro')) {
    unitId = '2455863';
    isTransparent = true;
  } else {
    unitId = '2454751';
  }

  let src = `//acceptable.a-ads.com/${unitId}/?size=Adaptive`;
  if (isTransparent) {
    src += '&background_color=transparent';
  } else {
    src += `&background_color=${aadsBgColor || '0A0612'}&title_color=${aadsTitleColor || 'A855F7'}&title_hover_color=${aadsTitleColor || 'A855F7'}`;
  }

  const closeId = `aadssticky-${unitId}`;

  return (
    <>
      <div
        className="aads-sticky-wrap"
        style={{
          position: 'fixed',
          bottom: 0,
          left: 0,
          right: 0,
          width: '100%',
          textAlign: 'center',
          fontSize: 0,
          zIndex: 100
        }}
      >
        <input autoComplete="off" type="checkbox" id={closeId} hidden />
        <div style={{ paddingTop: 0, paddingBottom: 'auto' }}>
          <div style={{ width: '100%', height: 'auto', position: 'fixed', textAlign: 'center', fontSize: 0, bottom: 0, left: 0, right: 0, margin: 'auto' }}>
            <label
              htmlFor={closeId}
              style={{
                top: '50%',
                transform: 'translateY(-50%)',
                right: '24px',
                position: 'absolute',
                borderRadius: '4px',
                background: 'rgba(248, 248, 249, 0.70)',
                padding: '4px',
                zIndex: 99999,
                cursor: 'pointer'
              }}
            >
              <svg fill="#000000" height="16px" width="16px" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 490 490">
                <polygon points="456.851,0 245,212.564 33.149,0 0.708,32.337 212.669,245.004 0.708,457.678 33.149,490 245,277.443 456.851,490 489.292,457.678 277.331,245.004 489.292,32.337 " />
              </svg>
            </label>
            <div id="frame" style={{ width: '100%', margin: 'auto', position: 'relative', zIndex: 99998 }}>
              <iframe
                key={key}
                data-aa={aadsUnitId}
                src={src}
                loading="lazy"
                style={{
                  border: 0,
                  padding: 0,
                  width: '100%',
                  maxWidth: '728px',
                  height: '90px',
                  minHeight: '90px',
                  overflow: 'hidden',
                  display: 'block',
                  margin: '0 auto'
                }}
                title="Advertisement"
                scrolling="no"
                allow="autoplay"
              />
            </div>
            <style jsx>{`
              #${closeId}:checked + div {
                display: none;
              }
            `}</style>
          </div>
        </div>
      </div>
      <div style={{ height: '90px', width: '100%', display: 'block' }} />
    </>
  );
}

export default function AAdsBanner({ hideOnReader = false, style }: { hideOnReader?: boolean; style?: React.CSSProperties }) {
  const pathname = usePathname();
  const adMode = useAdMode();
  const [hostname, setHostname] = useState('');

  useEffect(() => {
    setHostname(window.location.hostname.toLowerCase());
  }, []);

  if (!hostname) return null;

  const isExcludedRoute =
    pathname === '/aads' || pathname?.startsWith('/aads/') ||
    pathname === '/aads300' || pathname?.startsWith('/aads300/') ||
    pathname === '/mangaread-300' || pathname?.startsWith('/mangaread-300/') ||
    pathname === '/mangaread-sticky' || pathname?.startsWith('/mangaread-sticky/') ||
    pathname === '/admin' || pathname?.startsWith('/admin/');
  if (isExcludedRoute) return null;

  const isReaderPage = pathname?.startsWith('/reader/') || /^\/(?:manga\/series|manga|series)\/[^/]+\/[^/]+/.test(pathname || '');
  if (hideOnReader && isReaderPage) return null;

  const isSisterDomain =
    hostname.includes('mangaread.pro') ||
    hostname.includes('manireader.online') ||
    hostname.includes('manireader.pro') ||
    hostname.includes('mangafire.pro');

  // Main domain (mangareader.pro / localhost): always render in-page 300x250 A-ADS
  // (AAdsInline itself preserves PH/ID/MY CleverCore routing).
  if (!isSisterDomain) {
    return (
      <div style={{ width: '100%', margin: '20px 0', display: 'flex', justifyContent: 'center', ...style }}>
        <AAdsInline />
      </div>
    );
  }

  if (adMode === 'inline') {
    if (isReaderPage) return null;
    return (
      <div style={{ width: '100%', margin: '20px 0', display: 'flex', justifyContent: 'center', ...style }}>
        <AAdsInline />
      </div>
    );
  }

  return <AAdsBannerInner />;
}