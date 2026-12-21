'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { AADS_FLOAT_ENABLED, AD_CONFIG } from '@/lib/site-config';
import { useAdMode } from '@/lib/useAdMode';

const { aadsFloatUnitId } = AD_CONFIG;

const UNIT_SRC = `//ad.a-ads.com/${aadsFloatUnitId}/?size=300x250&background_color=transparent`;
const MAMI_COUNTRIES = new Set(['ID', 'PH', 'MY']);

function getUserCountry() {
  if (typeof document === 'undefined') return '';
  const m = document.cookie.match(/(?:^|;\s*)user_country=([A-Za-z]{2})/);
  return m ? m[1].toUpperCase() : '';
}

export default function AAdsInline({ force = false }) {
  const pathname = usePathname();
  const adMode = useAdMode();
  const [hostname, setHostname] = useState('');
  const [useMami, setUseMami] = useState(false);

  useEffect(() => {
    setHostname(window.location.hostname.toLowerCase());
    setUseMami(MAMI_COUNTRIES.has(getUserCountry()));
  }, [pathname]);

  if (!hostname) return null;

  if (useMami) {
    return (
      <div className="aads-inline">
        <div className="clever-core-ads" />
      </div>
    );
  }

  let floatId = '2457490';
  if (hostname.includes('mangaread.pro')) {
    floatId = '2458319';
  } else if (hostname.includes('manireader.online') || hostname.includes('manireader.pro')) {
    floatId = '2459321';
  } else {
    floatId = aadsFloatUnitId || '2457490';
  }
  const unitSrc = `//ad.a-ads.com/${floatId}/?size=300x250&background_color=transparent`;

  if (!AADS_FLOAT_ENABLED || !floatId) return null;
  // Render 300x250 A-ADS on 100% of pages (unless Mami geo)

  return (
    <div className="aads-inline">
      <div className="aads-inline-frame">
        <iframe
          data-aa={floatId}
          src={unitSrc}
          title="Advertisement"
          loading="lazy"
          scrolling="no"
          allow="autoplay"
          style={{ border: 0, padding: 0, width: '300px', height: '250px', display: 'block' }}
        />
      </div>
    </div>
  );
}
