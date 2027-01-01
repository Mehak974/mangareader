/**
 * Manga Reader — Backend API Server v2.0
 * Express server: manga scraping, blog CMS, admin, security, rate limiting
 */

const express = require('express');
const { doubleCsrf } = require('csrf-csrf');
const crypto = require('crypto');
const dns = require('dns');
const axios = require('axios');
const cheerio = require('cheerio');
const bcrypt = require('bcryptjs');
const NodeCache = require('node-cache');
let sharp = null;
try {
  sharp = require('sharp');
} catch (e) {
  console.warn('[SHARP] Native sharp unavailable, falling back to direct image streaming:', e.message);
}
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const { getConfig, getAllowedOrigins } = require('./config/domains');
const domainCfg = getConfig();

const { initAuth, requireAdmin } = require('./middleware/auth');
const { initRateLimit, rateLimit, getRedisClient } = require('./middleware/rateLimit');
const helpers = require('./utils/helpers');

if (process.env.DNS_SERVERS) { try { dns.setServers(process.env.DNS_SERVERS.split(',')); } catch (e) { console.warn('[DNS] setServers failed:', e.message); } }

// libvips defaults to one worker thread per CPU and keeps a 50MB decoded-image
// cache. Combined with the per-request Buffer copies in /api/proxy-image that
// blows up RSS on a small container, so both are pinned to a fixed budget.
if (sharp) sharp.concurrency(2);
if (sharp) sharp.cache({ memory: 32, files: 0, items: 16 });

const PROXY_URL = process.env.SCRAPER_PROXY_URL || null;
const PROXY_ROTATION = process.env.SCRAPER_PROXY_ROTATION === 'true';
const PROXY_LIST = process.env.SCRAPER_PROXY_LIST ? JSON.parse(process.env.SCRAPER_PROXY_LIST) : [];
let proxyIndex = 0;

function getProxy() {
  if (PROXY_ROTATION && PROXY_LIST.length > 0) {
    const proxy = PROXY_LIST[proxyIndex % PROXY_LIST.length];
    proxyIndex++;
    return proxy;
  }
  return PROXY_URL;
}

const proxy = getProxy();
const http = axios.create({
  timeout: 15000,
  maxRedirects: 5,
  proxy: proxy ? { host: proxy.host, port: proxy.port, protocol: proxy.protocol || 'http' } : undefined,
});

const Piscina = require('piscina');
const path = require('path');
const {
  SOURCE_SCRAPERS, fetchHTML,
  strategy1_embeddedJSON, strategy2_nextData, strategy3_domSelectors,
} = require('./extractors/universalExtractor');

const extractionWorker = new Piscina({
  filename: path.resolve(__dirname, 'extractors/worker.js'),
  // Piscina defaults maxQueue to Infinity, so a burst of chapter requests used
  // to enqueue unbounded fallback extractions. Cap the threads and the backlog,
  // and let workers retire so an idle server doesn't hold CPU forever.
  maxThreads: parseInt(process.env.WORKER_THREADS || '2', 10),
  minThreads: 1,
  maxQueue: 20,
  idleTimeout: 30000,
});

const db = require('./db');
const { initDB } = require('./db');
const { getOrFetchMangaMetadata } = require('./utils/metadataFetcher');
const cache = require('./utils/cache');
const anilistClient = require('./utils/anilistClient');
const indexnow = require('./utils/indexnow');

const app = express();
app.set('trust proxy', true);
const PORT = process.env.PORT || 8080;

// ── SECURITY HEADERS ──────────────────────────────────────────────────────────
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; form-action 'none';");
  next();
});

// ── CORS ──────────────────────────────────────────────────────────────────────
// ALLOWED_ORIGINS supports exact origins and wildcard subdomains:
//   ALLOWED_ORIGINS="https://app.example.com,https://*.example.com"
// The wildcard entry allows any subdomain of example.com (including apex).
const ALLOWED_ORIGINS = getAllowedOrigins();
const ALLOWED_ORIGIN_PATTERNS = ALLOWED_ORIGINS.map(o => {
  if (o.startsWith('https://*.') || o.startsWith('http://*.')) {
    const domain = o.split('*.')[1];
    const escapedDomain = domain.replace(/\./g, '\\.');
    return new RegExp(`^https?://([^.]+\\.)*${escapedDomain}$`);
  }
  return null;
}).filter(Boolean);

function isOriginAllowed(origin) {
  if (ALLOWED_ORIGINS.includes('*')) return true;
  if (ALLOWED_ORIGINS.includes(origin)) return true;
  return ALLOWED_ORIGIN_PATTERNS.some(re => re.test(origin));
}

// Manual CORS — more reliable than the cors package for error responses
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Vary', 'Origin');
    if (isOriginAllowed(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
    } else if (domainCfg.allowedOrigins.some(o => origin === o || origin.endsWith('.' + o.replace(/^https?:\/\//, '')))) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
    }
  }
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-CSRF-Token');
    res.setHeader('Access-Control-Max-Age', '86400');
    return res.status(204).end();
  }
  next();
});
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use(cookieParser());

// ── CSRF (double-submit cookie) ───────────────────────────────────────────────
// Replaces `csurf`, which is archived/unmaintained upstream. `csrf-csrf`
// implements the same double-submit-cookie pattern and is a drop-in
// replacement from the client's point of view: GET /api/csrf-token still
// returns { csrfToken }, and mutating requests still send it back via the
// X-CSRF-Token header — no frontend changes needed.
//
// This API has no server-side session store (auth here is stateless
// JWT/legacy-token, see requireAdmin below), so there's no natural "session
// id" to bind the CSRF token to. Rather than pass a constant (which loses a
// layer of protection the library offers), an anonymous per-browser cookie
// is set on first visit and used as the session identifier — this still
// binds a CSRF token to "this browser", just not to an authenticated user.
if (!process.env.CSRF_SECRET) {
  console.error('FATAL: CSRF_SECRET is not set. Refusing to start. Set it in your environment (see backend/.env.example).');
  process.exit(1);
}

app.use((req, res, next) => {
  if (!req.cookies.sid) {
    const sid = crypto.randomBytes(24).toString('hex');
    res.cookie('sid', sid, {
      httpOnly: true,
      sameSite: 'lax', // same-site across subdomains of one domain; use 'none' + secure if frontend/backend are on entirely different domains
      secure: process.env.NODE_ENV === 'production',
      maxAge: 1000 * 60 * 60 * 24 * 30,
    });
    req.cookies.sid = sid;
  }
  next();
});

// ── RATE LIMITING ─────────────────────────────────────────────────────────────
initRateLimit();

// ── CACHE ─────────────────────────────────────────────────────────────────────
const memCache = new NodeCache({ stdTTL: 600, checkperiod: 600, maxKeys: 10000 });

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Timeout after ${ms}ms: ${label}`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}
async function getCached(key) {
  const rc = getRedisClient();
  if (rc && rc.status === 'ready') {
    try {
      const data = await rc.get(key);
      return data ? JSON.parse(data) : null;
    } catch (err) {
      console.error('Redis get error', err);
    }
  }
  return memCache.get(key) || null;
}
async function setCached(key, data, ttlSeconds = 86400) {
  const ttlMs = ttlSeconds * 1000;
  const rc = getRedisClient();
  if (rc && rc.status === 'ready') {
    try {
       await rc.set(key, JSON.stringify(data), 'PX', ttlMs);
      return;
    } catch (err) {
      console.error('Redis set error', err);
    }
  }
  memCache.set(key, data, Math.floor(ttlMs / 1000));
}

// ── ANILIST PROXY (rate-limited + cached + deduplicated) ───────────────────────
// The limit here was 30/min, which was an abuse guard sized as if every request
// reached AniList. They do not: cache.getOrFetch serves repeats from Redis for
// 2h and coalesces concurrent misses into one upstream call. But the limiter
// runs BEFORE the cache lookup, so it counted cache hits too — and server-side
// rendering of /browse, /trending and /manga/[title] all issue this POST from a
// small pool of Vercel egress IPs, so the whole site shared one 30/min bucket.
// Roughly 15 SSR page views a minute returned 429 to every visitor, and the
// browser's retry ladder (1s, 3s) kept the window permanently drained.
//
// Actual upstream protection lives in anilistClient: an 85/min Bottleneck
// reservoir plus a circuit breaker, both well under AniList's 90/min ceiling.
// This limiter only needs to stop abuse, so it is set well above any real
// client's legitimate burst while still capping a single IP.
app.post('/api/anilist', rateLimit(60000, 600), async (req, res) => {
  try {
    const isTrending = JSON.stringify(req.body?.variables?.sort || '').includes('TRENDING');
    const ttl = isTrending ? 60 * 30 : cache.TTL.anilist_meta_search;
    const bucket = isTrending ? Math.floor(Date.now() / (ttl * 1000)) : 0;
    const cacheKey = crypto.createHash('md5').update(isTrending ? `${bucket}:${JSON.stringify(req.body)}` : JSON.stringify(req.body)).digest('hex');
    const result = await cache.getOrFetch(
      'anilist_proxy',
      cacheKey,
      ttl,
      async () => {
        const query = req.body.query;
        const variables = req.body.variables || {};

        // If the user is logged in with AniList, attach their access token so
        // user-scoped queries (Viewer, MediaListCollection, etc.) work.
        const anilistToken = req.cookies?.anilist_session;
        let anilistUserId = null;
        let accessToken = null;
        if (anilistToken) {
          try {
            const decoded = jwt.verify(anilistToken, JWT_SECRET);
            if (decoded.provider === 'anilist') {
              anilistUserId = decoded.sub;
              const row = (await db.query('SELECT access_token FROM anilist_users WHERE id = $1', [anilistUserId])).rows[0];
              if (row) accessToken = row.access_token;
            }
          } catch { /* ignore invalid cookie */ }
        }

        if (accessToken) {
          return anilistClient.callAniListUser(query, variables, accessToken);
        }

        return anilistClient.callAniList(query, variables);
      }
    );
    res.json(result.data);
  } catch (err) {
    if (err._anilistStatus) res.status(err._anilistStatus).json(err._anilistData || { error: err.message });
    else res.status(500).json({ error: err.message });
  }
});

const { generateCsrfToken, doubleCsrfProtection } = doubleCsrf({
  getSecret: () => process.env.CSRF_SECRET,
  getSessionIdentifier: (req) => req.cookies.sid,
  cookieName: process.env.NODE_ENV === 'production' ? '__Host-csrf-token' : 'csrf-token',
  cookieOptions: {
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
  },
  getCsrfTokenFromRequest: (req) => req.headers['x-csrf-token'],
});

app.use(doubleCsrfProtection);

// Graceful error handling for CSRF token validation failures
app.use((err, req, res, next) => {
  if (err && (err.code === 'EBADCSRFTOKEN' || err.message?.toLowerCase().includes('csrf'))) {
    return res.status(403).json({ error: 'Invalid or missing CSRF token' });
  }
  next(err);
});

app.get('/api/csrf-token', (req, res) => {
  res.json({ csrfToken: generateCsrfToken(req, res) });
});

app.get('/robots.txt', (req, res) => {
  res.setHeader('Content-Type', 'text/plain');
  res.send(`User-agent: *
Allow: /api/proxy-image
Disallow: /
`);
});


// ── ADMIN AUTH ────────────────────────────────────────────────────────────────
const authRoutes = require('./routes/auth.routes');

// Fail fast rather than silently falling back to a public, hardcoded secret.
// A missing secret here previously meant admin JWTs/tokens could be forged
// by anyone, since the fallback strings ship in this repo.
if (!process.env.JWT_SECRET) {
  console.error('FATAL: JWT_SECRET is not set. Refusing to start. Set it in your environment (see backend/.env.example).');
  process.exit(1);
}
if (!process.env.ADMIN_TOKEN) {
  console.error('FATAL: ADMIN_TOKEN is not set. Refusing to start. Set it in your environment (see backend/.env.example).');
  process.exit(1);
}
const JWT_SECRET = process.env.JWT_SECRET;
const ADMIN_TOKEN_BUF = Buffer.from(process.env.ADMIN_TOKEN);
initAuth();

// Rate-limited: this route gates access to everything behind requireAdmin,
// so it must not accept unlimited password guesses.
app.use('/api/auth', rateLimit(15 * 60_000, 5), authRoutes);
app.use('/api/auth', require('./routes/anilistAuth'));

// ── DMCA / Copyright Blacklist (Backend hard-delete only) ───────────────────
const BLOCKED_MANGA_TITLES = new Set([
  'hypnotist-security-guard',
  'sakamoto-holidays',
  'samurai-8-the-tale-of-hachimaru',
  'so-cute-it-hurts',
  'spell-of-desire',
  'takopis-original-sin',
  'the-exorcist-and-the-lovestruck-raven',
  'tsumiki-ogamis-not-so-ordinary-life',
  'akira-failing-in-love',
  'alice-in-borderland-retry',
  'black-torch',
  'bug-ego',
  'daydream-darling',
  'dick-fight-island',
  'drcl-midnight-children',
  'given-10th-mix',
  'goodbye-eri',
  'hirayasumi',
  'ikigami-the-ultimate-limit',
  'im-no-angel',
  'in-the-name-of-the-mermaid-princess',
  'insomniacs-after-school',
  'junji-ito-horror-comic-collection',
  'kirby-manga-mania',
  'koyoharu-gotouge-before-demon-slayer-kimetsu-no-yaiba',
  'library-wars-love-war',
  'look-back',
  'love-pistols',
  'madk',
  'mimis-tales-of-terror',
  'mobile-suit-gundam-thunderbolt',
  'moriarty-the-patriot',
  'nausica-of-the-valley-of-the-wind',
  'nausicaa-of-the-valley-of-the-wind',
  'nisekoi-false-love',
  'o-parts-hunter',
  'phantom-thief-jeanne',
  'rainbows-after-storms',
  'rasetsu',
  'remina',
  'crimson-hero',
  'the-little-princess-and-her-monster-prince',
  'codename-anastasia',
  'codename-3a-anastasia',
  'marriage-of-inconvenience',
  'demon-slayer-kimetsu-no-yaiba',
  'kimetsu-no-yaiba',
  'demon-slayer',
  'haikyuu',
  'juujika-no-rokunin',
  'the-fable-the-third-secret',
  'the-fable',
  'the-ramparts-of-ice',
  'i-can-buy-anything',
  'haimiya-is-scary-cute',
  'red-blue',
  'betrayal-of-dignity',
  'keeping-you-in-sight',
  'between-fate-and-fortune',
  'the-legend-of-zelda-twilight-princess',
  'my-passive-skills-hit-like-a-truck',
  'though-i-am-an-inept-villainess-tale-of-the-butterfly-rat-body-swap-in-the-maiden-court',
  'shutline',
  'synced-for-pleasure',
  'stay-alive',
  'codename-march',
  'hunks-harems-and-hardcore-habits',
  'melting-flirting-cookie',
  'ginger-honey',
  'kimi-ni-todoke-from-me-to-you',
  'seraph-of-the-end-vampire-reign',
  'cipher-academy',
  'hunter-x-hunter-official-colored',
  'monster-hunter-flash-hunter',
  'dragon-ball-super-digital-colored-comics',
  'naruto-sasuke-s-story-the-uchiha-and-the-heavenly-stardust-the-manga',
  'nine-dragons-ball-parade',
  'ral-grad',
  'the-water-dragon-s-bride',
  'fullmetal-alchemist-20th-anniversary-book',
  'is-it-wrong-to-try-to-pick-up-girls-in-a-dungeon',
  'assassin-cinderella',
  'my-favorite-vtuber-is-scary-irl',
  'god-of-blackfield',
]);
function isBlockedManga(str) {
  if (!str) return false;
  let raw = String(str);
  try { raw = decodeURIComponent(raw); } catch {}
  const n = raw.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return BLOCKED_MANGA_TITLES.has(n);
}

// Purge any reported DMCA manga on startup
setTimeout(async () => {
  try {
    await db.query("DELETE FROM discovered_manga WHERE slug = ANY($1)", [Array.from(BLOCKED_MANGA_TITLES)]);
    await db.query("DELETE FROM manga WHERE LOWER(title) LIKE '%hypnotist%security%guard%'");
    console.log('[DMCA] Purged blacklisted titles from database');
  } catch (err) {
    // Non-fatal if tables do not exist yet
  }
}, 5000);

// ── MANGA API (preserved + secured) ──────────────────────────────────────────
app.get('/api/manga/map', rateLimit(60000, 200), async (req, res) => {
  const title = helpers.san(req.query.title, 200);
  if (!title) return res.status(400).json({ error: 'title required' });
  try {
    const mangaId = await getOrFetchMangaMetadata(title);
    const mData = (await db.query('SELECT country, preferred_source_id, preferred_source_slug, last_source_check FROM manga WHERE id=$1', [mangaId])).rows[0] || {};

    // Helper to scrape and cache a single source
    async function scrapeAndCache(m) {
      try {
        const s = SOURCE_SCRAPERS[m.source_id]; if (!s) return null;
        const d = await s.getMangaDetail(m.source_slug);
        if (d?.chapters?.length) {
          const cacheKey = `chapcache:${mangaId}:${m.source_id}`;
          const ts = Date.now();
          const result = { source_id: m.source_id, source_slug: m.source_slug, chapters: d.chapters, fetched_at: ts, detail: d };
          await cache.set('chapter_list', cacheKey, result, cache.TTL.chapter_list);
          await db.query(`INSERT INTO chapters_cache(manga_id,source_id,chapters,fetched_at)VALUES($1,$2,$3,NOW())ON CONFLICT(manga_id,source_id)DO UPDATE SET chapters=EXCLUDED.chapters,fetched_at=NOW()`, [mangaId, m.source_id, JSON.stringify(d.chapters)]);
          const { detail, ...rest } = result;
          return { sourceId: rest.source_id, url: rest.source_slug, detail: d };
        }
      } catch (err) { console.warn(`Scrape failed ${m.source_id}:`, err.message); }
      return null;
    }

    const now = Date.now();
    const isPreferredValid = mData.preferred_source_id && mData.last_source_check && (now - new Date(mData.last_source_check).getTime()) < 30 * 24 * 60 * 60 * 1000;

    if (isPreferredValid) {
      const redisKey = `chapcache:${mangaId}:${mData.preferred_source_id}`;
      const redisCached = await cache.get('chapter_list', redisKey);
      let cached = redisCached;
      if (cached && (now - cached.fetched_at) < cache.TTL.chapter_list * 1000 && cached.chapters?.length) {
        return res.json({ data: { sourceId: cached.source_id, url: cached.source_slug, title: cached.detail?.title, cover: cached.detail?.cover, description: cached.detail?.description, status: cached.detail?.status, genres: cached.detail?.genres, chapters: cached.detail.chapters }, cached: true });
      }
      if (!cached) {
        cached = (await db.query('SELECT chapters, fetched_at FROM chapters_cache WHERE manga_id=$1 AND source_id=$2', [mangaId, mData.preferred_source_id])).rows[0];
      }
      let detail = null;
      if (cached && (now - new Date(cached.fetched_at).getTime()) < 6 * 3600000 && cached.chapters?.length) {
        // Just return from chapters_cache
        return res.json({ data: { sourceId: mData.preferred_source_id, url: mData.preferred_source_slug, chapters: cached.chapters } });
      } else {
        const result = await scrapeAndCache({ source_id: mData.preferred_source_id, source_slug: mData.preferred_source_slug });
        if (result) {
          return res.json({ data: { sourceId: result.sourceId, url: result.url, title: result.detail.title, cover: result.detail.cover, description: result.detail.description, status: result.detail.status, genres: result.detail.genres, chapters: result.detail.chapters } });
        }
        // If preferred source fails to scrape, fall through to full search
      }
    }

    const isManga = mData?.country === 'JP' || mData?.country === 'Japan';
    const sourceIds = ['manganato', 'mangaread', 'mangakatana'];
    const backupSourceIds = ['mangabuddy', 'asura'];

    let mappings = (await db.query('SELECT source_id,source_slug FROM source_mappings WHERE manga_id=$1', [mangaId])).rows;
    if (!mappings.length) {
      const resolvedMappings = [];
      const resolveSources = async (sourcesList) => {
        const promises = sourcesList.map(async sid => {
          const url = await searchSource(sid, title, mangaId);
          if (url) {
            await db.query(`INSERT INTO source_mappings(manga_id,source_id,source_slug)VALUES($1,$2,$3)ON CONFLICT(manga_id,source_id)DO UPDATE SET source_slug=EXCLUDED.source_slug`, [mangaId, sid, url]);
            const mapping = { source_id: sid, source_slug: url };
            resolvedMappings.push(mapping);
            return mapping;
          }
          throw new Error('Not found');
        });
        await Promise.allSettled(promises.map(p => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 5500))])));
      };

      await resolveSources(sourceIds);
      // If primary servers (manganato, mangaread, mangakatana) fail, cascade silently to backups
      if (!resolvedMappings.length) {
        console.log(`[manga/map] Primary sources yielded no results for "${title}". Cascading to backup sources...`);
        await resolveSources(backupSourceIds);
      }

      mappings = [...resolvedMappings];
    }
    if (!mappings.length) return res.status(404).json({ error: 'No source mappings found' });
    const TTL_MS = cache.TTL.chapter_list * 1000;
    
    // Build cache from Redis first, then DB for fallback
    const cached = {};
    for (const m of mappings) {
      const redisKey = `chapcache:${mangaId}:${m.source_id}`;
      const rc = await cache.get('chapter_list', redisKey);
      if (rc && rc.chapters?.length) {
        cached[m.source_id] = { chapters: rc.chapters, ts: rc.fetched_at, detail: rc.detail };
      } else {
        const dbRow = (await db.query('SELECT chapters, fetched_at FROM chapters_cache WHERE manga_id=$1 AND source_id=$2', [mangaId, m.source_id])).rows[0];
        if (dbRow) {
          cached[m.source_id] = { chapters: dbRow.chapters, ts: new Date(dbRow.fetched_at).getTime() };
          // Backfill Redis
          const ts = cached[m.source_id].ts;
          await cache.set('chapter_list', redisKey, { source_id: m.source_id, source_slug: m.source_slug, chapters: dbRow.chapters, fetched_at: ts, detail: null }, cache.TTL.chapter_list);
        }
      }
    }

    const fresh = [], stale = [];
    for (const m of mappings) {
      const c = cached[m.source_id];
      if (c && (now - c.ts) < TTL_MS && c.chapters?.length) fresh.push({ sourceId: m.source_id, url: m.source_slug, detail: { chapters: c.chapters, ...(c.detail || {}) } });
      else stale.push(m);
    }
    let active = [...fresh];
    if (stale.length) {
      if (!fresh.length) {
        let activeTemp = [];
        const promises = stale.map(r => scrapeAndCache(r).then(res => { if (res) activeTemp.push(res); else throw new Error(); return res; }));

        await Promise.allSettled(promises.map(p => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 5500))])));

        active = activeTemp;
        Promise.allSettled(promises).catch(() => { });
      }
      else setImmediate(async () => { for (const m of stale) await scrapeAndCache(m).catch(() => { }); });
    }
    if (!active.length) return res.status(404).json({ error: 'Could not fetch chapters' });
    active.sort((a, b) => { const d = b.detail.chapters.length - a.detail.chapters.length; return d || sourceIds.indexOf(a.sourceId) - sourceIds.indexOf(b.sourceId); });
    const sel = active[0];

    // Update the preferred source in the database (this is the optimization requested)
    await db.query('UPDATE manga SET preferred_source_id=$1, preferred_source_slug=$2, last_source_check=NOW() WHERE id=$3', [sel.sourceId, sel.url, mangaId]);

    res.json({ data: { sourceId: sel.sourceId, url: sel.url, title: sel.detail?.title, cover: sel.detail?.cover, description: sel.detail?.description, status: sel.detail?.status, genres: sel.detail?.genres, chapters: sel.detail.chapters } });
  } catch (err) { console.error('Mapping failed:', err.message); res.status(500).json({ error: err.message }); }
});

app.get('/api/manga/source-chapters', rateLimit(60000, 200), async (req, res) => {
  const { title, source: sid } = req.query;
  if (!title || !sid) return res.status(400).json({ error: 'title and source required' });
  try {
    const mangaId = await getOrFetchMangaMetadata(helpers.san(title, 200));
    const redisKey = `chapcache:${mangaId}:${sid}`;
    const redisCached = await cache.get('chapter_list', redisKey);
    let cached = redisCached;
    let cachedTs = redisCached ? redisCached.fetched_at : 0;
    if (!cached) {
      cached = (await db.query('SELECT chapters, fetched_at FROM chapters_cache WHERE manga_id=$1 AND source_id=$2', [mangaId, sid])).rows[0];
      if (cached) cachedTs = new Date(cached.fetched_at).getTime();
    }
    const mr = (await db.query('SELECT source_slug FROM source_mappings WHERE manga_id=$1 AND source_id=$2', [mangaId, helpers.san(sid, 50)])).rows;
    let url = mr.length ? mr[0].source_slug : null;

    if (url) {
      const candidateTitles = [title, ...(await helpers.getAlternativeTitles(mangaId))];
      if (!candidateTitles.some(t => helpers.isGoodMatch(t, url))) {
        console.warn(`[source-chapters] Purging poisoned mapping "${url}" for "${title}"`);
        await db.query('DELETE FROM source_mappings WHERE manga_id=$1 AND source_id=$2', [mangaId, sid]);
        await db.query('DELETE FROM chapters_cache WHERE manga_id=$1 AND source_id=$2', [mangaId, sid]);
        await cache.del('chapter_list', redisKey);
        url = null;
        cached = null;
      }
    }

    if (cached && (Date.now() - cachedTs) < cache.TTL.chapter_list * 1000 && cached.chapters?.length) {
      res.setHeader('Cache-Control', 'public, max-age=43200'); // 12 hours
      return res.json({ data: { sourceId: sid, url, title: cached.detail?.title || title, chapters: cached.chapters }, cached: true });
    }
    if (!url) {
      console.log(`[source-chapters] Searching for ${sid}: ${title}`);
      url = await searchSource(sid, title, mangaId);
      console.log(`[source-chapters] searchSource result:`, url);
      if (url) await db.query(`INSERT INTO source_mappings(manga_id,source_id,source_slug)VALUES($1,$2,$3)ON CONFLICT(manga_id,source_id)DO UPDATE SET source_slug=EXCLUDED.source_slug`, [mangaId, sid, url]);
    }
    if (!url) return res.status(404).json({ error: `Not found on source: ${sid}` });
    console.log(`[source-chapters] Fetching detail from:`, url);
    const s = SOURCE_SCRAPERS[sid]; if (!s) return res.status(400).json({ error: `Unknown source: ${sid}` });
    const d = await s.getMangaDetail(url);
    if (!d || !d.chapters) {
      return res.status(404).json({ error: `Not found on source: ${sid}` });
    }
    console.log(`[source-chapters] Detail result:`, d.title || title, d.chapters.length, 'chapters');
    if (d.chapters.length) {
      const ts = Date.now();
      await db.query(`INSERT INTO chapters_cache(manga_id,source_id,chapters,fetched_at)VALUES($1,$2,$3,NOW())ON CONFLICT(manga_id,source_id)DO UPDATE SET chapters=EXCLUDED.chapters,fetched_at=NOW()`, [mangaId, sid, JSON.stringify(d.chapters)]);
      await cache.set('chapter_list', redisKey, { source_id: sid, source_slug: url, chapters: d.chapters, fetched_at: ts, detail: { title: d.title || title } }, cache.TTL.chapter_list);
    }
    res.setHeader('Cache-Control', 'public, max-age=43200'); // 12 hours
    res.json({ data: { sourceId: sid, url, title: d.title || title, chapters: d.chapters || [] } });
  } catch (err) { console.error('[source-chapters] error:', err); res.status(500).json({ error: err.message }); }
});

app.get('/api/manga/track-view', rateLimit(60000, 60), async (req, res) => {
  const { slug, title, chapterCount } = req.query;
  if (!slug || !title) return res.status(400).json({ error: 'slug and title required' });
  try {
    await db.query(
      `INSERT INTO discovered_manga(slug, title, chapter_count, view_count, last_viewed_at)
       VALUES($1, $2, $3, 1, NOW())
       ON CONFLICT(slug) DO UPDATE SET
         title = EXCLUDED.title,
         chapter_count = COALESCE(EXCLUDED.chapter_count, discovered_manga.chapter_count),
         view_count = discovered_manga.view_count + 1,
         last_viewed_at = NOW()`,
      [helpers.san(slug, 200), helpers.san(title, 300), chapterCount ? parseInt(chapterCount) : null]
    );
    indexnow.queuePath(`/manga/${helpers.san(slug, 200)}`);
    res.json({ success: true });
  } catch (err) {
    // track-view is a non-critical analytics call — don't surface DB errors
    // to the frontend. This prevents console errors when the discovered_manga
    // table hasn't been created yet (e.g. DB was unavailable at startup).
    console.warn('[track-view] DB write failed:', err.message);
    res.json({ success: true });
  }
});

app.get('/api/manga/recent', async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit) || 10, 50);
  try {
    const r = await db.query(`SELECT * FROM ( SELECT DISTINCT ON (m.id) m.id,m.title,m.cover,m.status,m.created_at,lcc.latest_chapter_number,lcc.source_id AS latest_source FROM manga m LEFT JOIN latest_chapter_cache lcc ON m.id=lcc.manga_id ORDER BY m.id, lcc.latest_chapter_number DESC NULLS LAST ) sub ORDER BY created_at DESC LIMIT $1`, [limit]);
    res.json({ data: r.rows });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/manga/search', async (req, res) => {
  const { query: q, genre, status, year, rating, country, sort, limit = 36, offset = 0 } = req.query;
  try {
    let conds = [], vals = [], p = 1;
    let base = `SELECT DISTINCT m.id,m.title,m.cover,m.status,m.rating,m.popularity,m.country,m.format,m.start_date,lcc.latest_chapter_number AS "latestChapter",lcc.source_id AS "latestSource" FROM manga m LEFT JOIN latest_chapter_cache lcc ON m.id=lcc.manga_id LEFT JOIN source_mappings sm ON m.id=sm.manga_id`;
    let cnt = `SELECT COUNT(DISTINCT m.id)as total FROM manga m LEFT JOIN latest_chapter_cache lcc ON m.id=lcc.manga_id LEFT JOIN source_mappings sm ON m.id=sm.manga_id`;
    if (genre && genre !== 'All') { const j = ` LEFT JOIN manga_genres mg ON m.id=mg.manga_id LEFT JOIN genres g ON mg.genre_id=g.id`; base += j; cnt += j; conds.push(`g.name=$${p++}`); vals.push(genre); }
    if (q?.trim()) { conds.push(`(m.title ILIKE $${p} OR m.description ILIKE $${p})`); vals.push(`%${q.trim()}%`); p++; }
    if (status) { conds.push(`m.status=$${p++}`); vals.push(status); }
    if (year && year !== 'All') { conds.push(`m.start_date LIKE $${p++}`); vals.push(`${year}%`); }
    if (rating && rating !== 'All') { conds.push(`m.rating>=$${p++}`); vals.push(parseFloat(rating)); }
    if (country && country !== 'All') { conds.push(`m.country=$${p++}`); vals.push(country); }
    if (conds.length) { const w = ` WHERE ${conds.join(' AND ')}`; base += w; cnt += w; }
    const total = parseInt((await db.query(cnt, vals)).rows[0]?.total || '0');
    const order = sort === 'Top Rated' ? 'm.rating DESC,m.popularity DESC' : sort === 'New Releases' ? 'm.created_at DESC' : sort === 'A–Z' ? 'm.title ASC' : 'm.popularity DESC';
    base += ` ORDER BY ${order} LIMIT $${p++} OFFSET $${p++}`;
    const rows = (await db.query(base, [...vals, parseInt(limit), parseInt(offset)])).rows;
    const mangaIds = rows.map(r => r.id);
    const genreRows = mangaIds.length ? await db.query(
      'SELECT mg.manga_id, g.name FROM genres g JOIN manga_genres mg ON g.id=mg.genre_id WHERE mg.manga_id = ANY($1::text[])',
      [mangaIds]
    ) : [];
    const genreMap = genreRows.rows.reduce((m, r) => {
      (m[r.manga_id] ||= []).push(r.name);
      return m;
    }, {});
    const results = rows.map(row => ({ ...row, genres: genreMap[row.id] || [] }));
    res.json({ data: results, total });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/home', rateLimit(60000, 30), async (req, res) => {
  const c = await getCached('home');
  if (c) return res.json({ data: c, cached: true });
  const results = await Promise.allSettled(Object.values(SOURCE_SCRAPERS).map(async s => {
    try {
      const d = await Promise.race([s.getHome(), new Promise((_, rej) => setTimeout(() => rej(new Error('Home scraper timeout')), 8000))]);
      return { sourceId: s.id, ...d };
    } catch (err) { return { sourceId: s.id, items: [], error: err.message }; }
  }));
  const sections = results.map(r => r.status === 'fulfilled' ? r.value : { items: [], error: r.reason?.message });
  await setCached('home', sections, 600);
  await cache.set('scraper_search', 'home', sections, 600);
  res.json({ data: sections, cached: false });
});

app.get('/api/home/sections/:key', rateLimit(60000, 300), async (req, res) => {
  const { key } = req.params;
  try {
    const redisKey = `home_section:${key}`;
    
    // Use different TTL based on section type
    const isPermanentSection = key === 'readers_also_love' || key === 'popular_now';
    const namespace = isPermanentSection ? 'readers_also_love' : 'anilist_trending';
    
    const cached = await cache.get(namespace, redisKey);
    if (cached) {
      res.setHeader('Cache-Control', isPermanentSection 
        ? 'public, max-age=31536000, immutable' 
        : 'public, max-age=3600');
      return res.json({ data: cached, cached: true });
    }
    
    const result = await db.query('SELECT media, updated_at FROM home_sections WHERE section_key = $1', [key]);
    if (!result.rows.length) return res.status(404).json({ error: 'Section not found' });
    
    const ttl = isPermanentSection ? cache.TTL.readers_also_love : cache.TTL.anilist_trending;
    await cache.set(namespace, redisKey, result.rows[0].media, ttl);
    
    res.setHeader('Cache-Control', isPermanentSection 
      ? 'public, max-age=31536000, immutable' 
      : 'public, max-age=3600');
    res.json({ data: result.rows[0].media, updated_at: result.rows[0].updated_at });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/home/sections/:key', requireAdmin, async (req, res) => {
  const { key } = req.params;
  const { media } = req.body;
  if (!Array.isArray(media)) return res.status(400).json({ error: 'media must be an array' });
  try {
    await db.query(
      `INSERT INTO home_sections (section_key, media, updated_at) VALUES ($1, $2, CURRENT_TIMESTAMP)
       ON CONFLICT (section_key) DO UPDATE SET media = EXCLUDED.media, updated_at = EXCLUDED.updated_at`,
      [key, JSON.stringify(media)]
    );
    await setCached(`home_section:${key}`, media, 86400);
    res.json({ success: true, section_key: key, count: media.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

async function performSearch(sourceId, query, origTitle) {
  if (sourceId === 'mangaread') {
    const base = SOURCE_SCRAPERS[sourceId].baseUrl;
    const searchUrl = `${base}/?s=${encodeURIComponent(query)}&post_type=wp-manga`;
    console.log(`[performSearch] Searching ${sourceId}: ${searchUrl}`);
    const $ = cheerio.load(await fetchHTML(searchUrl));
    const redir = helpers.checkDirectRedirect($, base);
    if (redir) { const v = await helpers.verifyRedirectLink(redir, origTitle); if (v) return v; }
    let best = null, score = 0, cands = [];
    $('.post-title a,.c-tabs-item__content a,.tab-summary a,.manga-name a,.item-summary a,.manga-detail a,a[href*="/manga/"]').each((_, el) => {
      const text = ($(el).attr('title') || $(el).text()).trim().toLowerCase(), href = $(el).attr('href');
      if (!href || href.includes('?m_orderby') || href.endsWith('/manga') || href.endsWith('/manga/') || href.includes('-novel') || href.includes('/novel/')) return;
      const full = href.startsWith('http') ? href : `${base}${href.startsWith('/') ? '' : '/'}${href}`;
      if (!cands.some(c => c.url === full)) cands.push({ url: full, text });
      if (!helpers.isGoodMatch(origTitle, text)) return;
      let s = 0; origTitle.toLowerCase().split(/\s+/).forEach(w => { if (w.length > 2 && text.includes(w)) s++; });
      if (s > score) { score = s; best = full; }
    });
    console.log(`[performSearch] ${sourceId} found ${cands.length} candidates, best score: ${score}`);
    const mc = origTitle.toLowerCase().replace(/[^\w\s]/g, '').trim().split(/\s+/).filter(w => w.length > 2).length;
    if (score >= 2 || (mc <= 1 && score >= 1)) return best;
    for (let i = 0; i < Math.min(cands.length, 5); i++) {
      try {
        const $d = cheerio.load(await fetchHTML(cands[i].url));
        let alts = [];
        $d('.post-content_item,.manga-info-item,.manga-info-row').each((_, it) => {
          const h = $d(it).find('.summary-heading,.info-heading,.manga-info-label').text().toLowerCase();
          if (h.includes('alternative') || h.includes('alt title')) {
            $d(it).find('.summary-content,.info-content,.manga-info-value').text().split(/[,;\n]+/).forEach(v => { const c = v.trim(); if (c) alts.push(c); });
          }
        });
        if (alts.some(a => helpers.isGoodMatch(origTitle, a))) return cands[i].url;
      } catch { }
    }
    return null;
  }
  if (sourceId === 'mangakatana') {
    const base = 'https://mangakatana.com';
    const $ = cheerio.load(await fetchHTML(`${base}/?search=${encodeURIComponent(query)}`));
    const redir = helpers.checkDirectRedirect($, base); if (redir) { const v = await helpers.verifyRedirectLink(redir, origTitle); if (v) return v; }
    let best = null, score = 0;
    $('.title a,a[href*="/manga/"]').each((_, el) => {
      const text = ($(el).attr('title') || $(el).text()).trim().toLowerCase(), href = $(el).attr('href');
      if (!href || (!href.startsWith('https://mangakatana.com/manga/') && !href.startsWith('/manga/'))) return;
      if (!helpers.isGoodMatch(origTitle, text)) return;
      let s = 0; origTitle.toLowerCase().split(/\s+/).forEach(w => { if (w.length > 2 && text.includes(w)) s++; });
      if (s > score) { score = s; best = href; }
    });
    return score >= 1 ? best : null;
  }
   if (sourceId === 'manganato') {
    const bases = ['https://www.manganato.com', 'https://manganato.com', 'https://www.manganato.gg', 'https://manganato.gg'];
    let found = null;
    for (const base of bases) {
      try {
        const $ = cheerio.load(await fetchHTML(`${base}/search/story/${encodeURIComponent(query)}`));
        let best = null, score = 0;
        $('.search-story-item a, .list-story-item a, a[href*="/manga/"]').each((_, el) => {
          const text = ($(el).attr('title') || $(el).text()).trim().toLowerCase(), href = $(el).attr('href');
          if (!href || !href.includes('/manga/')) return;
          if (!helpers.isGoodMatch(origTitle, text)) return;
          const stopWords = ['the', 'and', 'of', 'to', 'in', 'a', 'is', 'for', 'on', 'with', 'at', 'by', 'from', 'my', 'are', 'you', 'do', 'what', 'that', 'shall', 'will', 'can', 'have', 'your'];
          let s = 0; origTitle.toLowerCase().split(/\s+/).forEach(w => { if (w.length > 2 && !stopWords.includes(w) && text.includes(w)) s++; });
          if (s > score) { score = s; best = href.startsWith('http') ? href : `${base}${href.startsWith('/') ? '' : '/'}${href}`; }
        });
        if (score >= 1) { found = best; break; }
      } catch (e) { console.warn(`[performSearch] manganato search failed for ${base}:`, e.message); }
    }
    return found;
  }
  if (sourceId === 'mangabuddy') {
    const s = SOURCE_SCRAPERS.mangabuddy;
    if (s && s.search) {
      try {
        const items = await s.search(query);
        for (const item of items) {
          if (helpers.isGoodMatch(origTitle, item.title)) return item.href;
        }
        return items[0]?.href || null;
      } catch (e) { console.warn('[performSearch] mangabuddy error:', e.message); }
    }
  }
  if (sourceId === 'asura') {
    const s = SOURCE_SCRAPERS.asura;
    if (s && s.search) {
      try {
        const items = await s.search(query);
        for (const item of items) {
          if (helpers.isGoodMatch(origTitle, item.title)) return item.href;
        }
        return items[0]?.href || null;
      } catch (e) { console.warn('[performSearch] asura error:', e.message); }
    }
  }
  return null;
}

async function searchSource(sourceId, title, mangaId = null) {
  const searchKey = `${sourceId}:${title.toLowerCase().trim()}`;
  const cachedSearch = await cache.get('scraper_search', searchKey);
  if (cachedSearch !== null) return cachedSearch;

  let result = null;
  try {
    let allTitles = [title];
    if (mangaId) {
      const alts = await helpers.getAlternativeTitles(mangaId);
      for (const alt of alts) {
        if (!allTitles.map(t => t.toLowerCase()).includes(alt.toLowerCase())) {
          allTitles.push(alt);
        }
      }
    }

    if (sourceId === 'mangaread') {
      const topTitlesForDirect = allTitles.slice(0, 3);
      const directAttempt = await Promise.race([
        (async () => {
          for (const t of topTitlesForDirect) {
            const slug = t.toLowerCase().replace(/['']/g, '').replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
            if (!slug || slug.length < 2) continue;

            const urlsToTry = [
              `https://www.mangaread.org/manga/${slug}/`,
              `https://www.mangaread.org/manga/${slug}-manga/`,
              `https://www.mangaread.org/manga/${slug}-manhua/`,
              `https://www.mangaread.org/manga/${slug}-manhwa/`,
              `https://mangaread.org/manga/${slug}/`,
              `https://mangaread.org/manga/${slug}-manga/`,
            ];

            const checks = urlsToTry.map(async directUrl => {
              try {
                const res = await Promise.race([
                  http.get(directUrl, { timeout: 3000, headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' } }),
                  new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3000)),
                ]);
                if (res.status === 200 && (res.data.includes('post-title') || res.data.includes('manga-title') || res.data.includes('wp-manga'))) {
                  result = directUrl;
                  console.log(`[searchSource] Direct URL match for mangaread: ${directUrl}`);
                }
              } catch (e) { }
            });
            await Promise.all(checks);
            if (result) return;
          }
        })(),
        new Promise(resolve => setTimeout(resolve, 12000)),
      ]);
    }

    if (!result && sourceId === 'manganato') {
      const topTitlesForDirect = allTitles.slice(0, 5);
      // manganato.gg search is Cloudflare-blocked; go through direct slug only.
      // Try the preferred domain first (200 on manga pages), skip manganato.com (dead).
      const directBases = ['https://www.manganato.gg', 'https://manganato.gg'];
      function toSlug(t) {
        return t.toLowerCase()
          .replace(/[''`´]/g, '')
          .replace(/[éèêë]/g, 'e').replace(/[àâä]/g, 'a').replace(/[ùûü]/g, 'u')
          .replace(/[îï]/g, 'i').replace(/[ôö]/g, 'o').replace(/[ñ]/g, 'n')
          .replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
      }
      await Promise.race([
        (async () => {
          for (const t of topTitlesForDirect) {
            const fullSlug = toSlug(t);
            if (!fullSlug || fullSlug.length < 2) continue;
            // Build slug candidates: full title, first 3 words, first 4 words
            const words = fullSlug.split('-').filter(Boolean);
            const slugCandidates = [
              fullSlug,
              words.slice(0, 4).join('-'),
              words.slice(0, 3).join('-'),
              words.slice(0, 5).join('-'),
            ].filter((s, i, arr) => s.length >= 2 && arr.indexOf(s) === i);
            for (const slug of slugCandidates) {
              for (const base of directBases) {
                const directUrl = `${base}/manga/${slug}`;
                try {
                  const html = await Promise.race([
                    fetchHTML(directUrl),
                    new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 4000)),
                  ]);
                  if (typeof html === 'string' && (html.includes('chapter-list-container') || html.includes('chapter-list') || html.includes('container-chapter-reader'))) {
                    result = directUrl;
                    console.log(`[searchSource] manganato direct-slug match: ${directUrl}`);
                    return;
                  }
                } catch (e) { }
              }
            }
          }
        })(),
        new Promise(resolve => setTimeout(resolve, 15000)),
      ]);
    }

    if (!result && sourceId !== 'manganato') {
      const topTitlesForSearch = allTitles.slice(0, 3);
      for (const t of topTitlesForSearch) {
        result = await performSearch(sourceId, t, t);
        if (result) break;
        const clean = t.replace(/[^\w\s]/g, '').trim();
        if (clean !== t) {
          result = await performSearch(sourceId, clean, t);
          if (result) break;
        }
      }
    }
  } catch (err) { console.warn(`Search failed for ${sourceId}:`, err.message); }

  if (result) {
    await cache.set('scraper_search', searchKey, result, cache.TTL.scraper_search);
  }
  return result;
}

function detectSource(url) {
  const h = new URL(url).hostname;
  if (h === 'www.mangaread.org' || h === 'mangaread.org') return 'mangaread';
  if (h === 'mangakatana.com') return 'mangakatana';
  if (h === 'www.manganato.gg' || h === 'manganato.gg') return 'manganato';
  if (h === 'www.mangakakalot.gg' || h === 'mangakakalot.gg') return 'manganato';
  if (h.includes('mangabuddy')) return 'mangabuddy';
  if (h.includes('asurascans') || h.includes('asura')) return 'asura';
  return null;
}

const ANILIST_MANGA_QUERY = `
  query ($page: Int, $perPage: Int, $genre: String, $search: String, $sort: [MediaSort], $status: MediaStatus, $countryOfOrigin: CountryCode, $startDate_greater: FuzzyDateInt, $startDate_lesser: FuzzyDateInt, $averageScore_greater: Int) {
    Page (page: $page, perPage: $perPage) {
      pageInfo { total currentPage lastPage hasNextPage perPage }
      media (type: MANGA, genre: $genre, search: $search, sort: $sort, status: $status, countryOfOrigin: $countryOfOrigin, startDate_greater: $startDate_greater, startDate_lesser: $startDate_lesser, averageScore_greater: $averageScore_greater) {
        id
        title { english romaji userPreferred }
        coverImage { large medium color }
        genres averageScore status chapters trending isAdult
        tags { name isAdult }
      }
    }
  }
`;

function mapAnilistMedia(media) {
  return {
    id: media.id,
    t: media.title.english || media.title.romaji || media.title.userPreferred,
    title: media.title.english || media.title.romaji || media.title.userPreferred,
    cover: media.coverImage.large || media.coverImage.medium,
    ch: media.chapters ? `Ch ${media.chapters}` : '',
    g: media.status || 'Ongoing',
    hot: media.trending ? Math.round(media.trending) : undefined,
    rating: media.averageScore ? (media.averageScore / 10).toFixed(1) : undefined,
    genres: media.genres || [],
    isAdult: media.isAdult,
    tags: media.tags || [],
  };
}

app.post('/api/admin/home/sections/:key/refresh', requireAdmin, async (req, res) => {
  const { key } = req.params;
  let query, variables;
  
  // Permanent sections (readers_also_love, popular_now) - cache forever
  // Trending and recently_added use 1 hour TTL
  const isPermanentSection = key === 'readers_also_love' || key === 'popular_now';
  const isTrendingSection = key === 'trending' || key === 'recently_added';
  const namespace = isPermanentSection ? 'readers_also_love' : 'anilist_trending';
  const sectionTTL = isPermanentSection ? cache.TTL.readers_also_love : cache.TTL.anilist_trending;
  
  switch (key) {
    case 'popular_now':
      query = ANILIST_MANGA_QUERY;
      variables = { perPage: 12, genre: 'Fantasy', countryOfOrigin: 'KR', sort: ['POPULARITY_DESC'] };
      break;
    case 'readers_also_love':
      query = ANILIST_MANGA_QUERY;
      variables = { perPage: 12, sort: ['POPULARITY_DESC'] };
      break;
    case 'trending':
      query = ANILIST_MANGA_QUERY;
      variables = { perPage: 16, sort: ['TRENDING_DESC', 'POPULARITY_DESC'] };
      break;
    case 'recently_added':
      query = ANILIST_MANGA_QUERY;
      variables = { perPage: 5, genre_in: ['Adventure', 'Fantasy'], countryOfOrigin: 'KR', sort: ['ID_DESC'] };
      break;
    default:
      return res.status(400).json({ error: 'Unknown section key' });
  }
  try {
    const cacheKey = `anilist_home:${key}:${JSON.stringify(variables)}`;
    const result = await cache.getOrFetch(
      namespace,
      cacheKey,
      sectionTTL,
      async () => {
        return anilistClient.callAniList(ANILIST_MANGA_QUERY, variables);
      }
    );
    const media = (result.data?.data?.Page?.media || []).map(mapAnilistMedia);
    await db.query(
      `INSERT INTO home_sections (section_key, media, updated_at) VALUES ($1, $2, CURRENT_TIMESTAMP)
       ON CONFLICT (section_key) DO UPDATE SET media = EXCLUDED.media, updated_at = EXCLUDED.updated_at`,
      [key, JSON.stringify(media)]
    );
    await cache.set(namespace, `home_section:${key}`, media, sectionTTL);
    await setCached(`home_section:${key}`, media, sectionTTL);
    await cache.del('home');
    await cache.del('scraper_search', `home`);
    res.json({ success: true, section_key: key, count: media.length, source: 'anilist', cached_for: isPermanentSection ? '10 years' : '1 hour' });
  } catch (err) {
    if (err._anilistStatus) res.status(err._anilistStatus).json(err._anilistData || { error: err.message });
    else res.status(500).json({ error: err.message });
  }
});

app.get('/api/manga', async (req, res) => {
  const { url, source: sid } = req.query;
  if (!url || !helpers.isValidUrl(url)) return res.status(400).json({ error: 'valid url required' });
  const src = SOURCE_SCRAPERS[sid || helpers.detectSource(url)];
  if (!src) return res.status(400).json({ error: 'Unknown source' });
  try { const d = await src.getMangaDetail(url); res.json({ data: { ...d, sourceId: src.id, url }, cached: false }); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/chapter/images', rateLimit(60000, 60), async (req, res) => {
  const { url, source: sid } = req.query;
  if (!url || !helpers.isValidUrl(url) || url === '#' || url.startsWith('#')) {
    return res.status(400).json({ error: 'valid url required', received: url });
  }

  // SSRF guard — mirror the allowlist and private-IP checks from /api/proxy-image.
  // Without this, any http/https URL was accepted and routed through fetchHTML
  // and Puppeteer, making internal hosts like *.railway.internal reachable.
  // Each new hostname also leaked a Bottleneck instance, circuit breaker, and
  // cookie jar into antiBlock.js Maps that never evicted, plus a 1-year cache
  // entry. Reject unknown hosts BEFORE any fetch or Puppeteer launch.
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') {
      return res.status(400).json({ error: 'Only HTTPS URLs allowed', received: url });
    }
    if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '::1') {
      return res.status(400).json({ error: 'URL not allowed', received: url });
    }
    if (parsed.hostname.endsWith('.internal') || parsed.hostname.endsWith('.local')) {
      return res.status(400).json({ error: 'URL not allowed', received: url });
    }
    if (helpers.isPrivateIP(parsed.hostname)) {
      return res.status(400).json({ error: 'URL not allowed', received: url });
    }
    // Hostname-aware allowlist. Substring matching (h.includes(p)) is
    // vulnerable: 'mangakatana' matches 'mangakatana.com.evil.com'.
    // Each pattern is matched as an exact hostname OR a subdomain of it.
    const ALLOWED_PATTERNS = [
      'anilist.co', 'myanimelist.net', 'pinimg.com', 'mangaread.org',
      'mangakatana.com', 'mkklcdnv',
      'manganato.com', 'manganato.gg', 'manganato.to', 'chapmanganato.to', 'chapmanganato.org', 'chapmanganato.com', 'mangakakalot.com', 'mangakakalot.gg',
      '2xstorage.com', 'media.mangaka.com', 'sags2mobile.com', 'iconify.design',
      'waitst.com', 'imgur.com', 'githubusercontent.com', 'consumet.org',
      'mangabuddy1.co.uk', 'mangabuddy.com', 'asurascans.com', 'asura.gg', 'asuracomic.net',
    ];
    if (!ALLOWED_PATTERNS.some(p => parsed.hostname === p || parsed.hostname.endsWith('.' + p))) {
      return res.status(403).json({ error: 'Forbidden: Domain not in allowlist', received: url });
    }
  } catch (err) {
    return res.status(400).json({ error: 'Invalid URL', received: url });
  }

  const ck = `ch:${url}`;
  const tokenized = sid === 'mangakatana' || url.includes('mangakatana');
  // MangaKatana image URLs embed an expiring token, so a 1-year immutable
  // browser cache would pin dead URLs indefinitely. Everything else keeps the
  // long cache since those image URLs are stable.
  const browserCache = tokenized
    ? 'public, max-age=600'
    : 'public, max-age=31536000, immutable';

  const c = await getCached(ck);
  if (c) {
    res.setHeader('Cache-Control', browserCache);
    return res.json({ data: c, cached: true });
  }

  // Stale-while-revalidate: return stale cache while refreshing in background.
  // Mangakatana's multi-step scraper (Consumet → DOM → FlareSolverr) routinely
  // takes 15-30s, so returning stale data immediately prevents 504s.
  // Skipped for tokenized sources: a stale list there serves 403s on every
  // image, which is worse than a brief wait for fresh tokens.
  const stale = tokenized ? null : await cache.get('chapter_images', ck);
  if (stale) {
    res.setHeader('Cache-Control', browserCache);
    setImmediate(async () => {
      try { await fetchAndCacheChapterImages(url, sid, ck); } catch (_) {}
    });
    return res.json({ data: stale, cached: true, stale: true });
  }

  try {
    const resp = await withTimeout(fetchAndCacheChapterImages(url, sid, ck), 30000, 'chapter-images');
    res.setHeader('Cache-Control', browserCache);
    res.json({ data: resp, cached: false });
  } catch (err) {
    console.warn('[chapter/images] Timeout or error:', err.message);
    res.status(504).json({ error: err.message.includes('Timeout') ? 'Chapter images fetch timed out. Try refreshing.' : `Failed to fetch chapter images: ${err.message}. The source may be blocking requests.`, url });
  }
});

async function fetchAndCacheChapterImages(url, sid, ck) {
  const src = SOURCE_SCRAPERS[sid || helpers.detectSource(url)];
  let result = null;
  let usedSrc = sid || 'fallback';

  // MangaKatana hands out tokenized image URLs that 403 once the token expires,
  // so its cached list is only valid briefly. Sources with stable image URLs
  // keep the long TTL.
  const isTokenized = usedSrc === 'mangakatana' || url.includes('mangakatana');
  const imgTtl = isTokenized ? cache.TTL.chapter_images_mangakatana : cache.TTL.chapter_images;

  // Source scraper first. Accept any non-empty result — Mangakatana's JS-array
  // extraction is reliable and the old MIN=3 threshold was rejecting valid
  // results. Results flagged as empty or errored are cached directly so we
  // don't fall through to a 25s Puppeteer attempt.
  if (src) {
    try {
      const d = await src.getChapterImages(url);
      if (d.images?.length > 0) {
        result = d;
        usedSrc = sid;
      } else if (d.empty || d.error) {
        // Genuinely no images — cache and return, don't retry with Puppeteer
        const resp = { ...d, url, usedSource: sid };
        await cache.set('chapter_images', ck, resp, imgTtl);
        await setCached(ck, resp, imgTtl);
        return resp;
      }
    } catch (err) {
      console.warn(`[${sid}] getChapterImages threw:`, err.message);
    }
  }

  // Fallback: Puppeteer-based extraction (only when the source scraper threw)
  if (!result) {
    // The 5s race used to abandon the Piscina task while it kept running, so
    // every timeout left a queued/running job behind. Abort it instead.
    const ac = new AbortController();
    const abortTimer = setTimeout(() => ac.abort(), 5000);
    try {
      const imgs = await extractionWorker.run({ url }, { signal: ac.signal });
      if (imgs && imgs.length > 0) { result = { images: imgs, source: 'fallback' }; usedSrc = 'fallback'; }
    } catch (err) {
      if (ac.signal.aborted) console.warn('[fallback] Worker timeout:', url);
      else console.warn('[fallback] Failed:', err.message);
    } finally {
      clearTimeout(abortTimer);
    }
  }

  if (!result?.images?.length) throw new Error('No images found');
  const resp = { ...result, url, usedSource: usedSrc };
  await cache.set('chapter_images', ck, resp, imgTtl);
  await setCached(ck, resp, imgTtl);
  return resp;
}

function isPrivateIP(hostname) {
  if (hostname === 'localhost' || hostname === '::1' || hostname === '0.0.0.0') return true;
  const parts = hostname.split('.');
  if (parts.length === 4) {
    const first = parseInt(parts[0], 10);
    const second = parseInt(parts[1], 10);
    if (first === 0 || first === 127 || first === 10) return true;
    if (first === 172 && second >= 16 && second <= 31) return true;
    if (first === 192 && second === 168) return true;
    if (first === 169 && second === 254) return true;
  }
  return false;
}

// Image Buffers are large and this cache lives in-process only, so it is
// bounded by total bytes rather than entry count: 500 entries of ~150KB-2MB
// each could retain close to 1GB against a 512MB heap cap.
//
// maxKeys is deliberately NOT set: NodeCache throws "Cache max keys amount
// exceeded" on the 301st key, and imageCacheSet had no try/catch, so every
// new image after 300 unique images returned 502 until restart.
//
// useClones is false: NodeCache defaults to deep-cloning values on get/set.
// For image Buffers (100KB-2MB) that doubles memory per cache hit and was
// verified to return a different Buffer instance on every read.
const IMAGE_CACHE_MAX_BYTES = parseInt(process.env.IMAGE_CACHE_MAX_BYTES || String(64 * 1024 * 1024), 10);
const imageCache = new NodeCache({ stdTTL: 3600, checkperiod: 600, useClones: false });
// Tracked separately from the cache because NodeCache silently drops entries
// on its own checkperiod eviction, which would leave a byte counter
// permanently over-stating usage and thrash the cache.
const imageCacheSizes = new Map();

function pruneImageCache() {
  for (const k of imageCache.keys()) {
    if (!imageCacheSizes.has(k)) continue;
    const entry = imageCache.get(k);
    if (!entry) { imageCacheSizes.delete(k); continue; }
    imageCacheSizes.set(k, entry.buf.length);
  }
  let total = 0;
  for (const size of imageCacheSizes.values()) total += size;
  if (total <= IMAGE_CACHE_MAX_BYTES) return total;
  for (const k of imageCache.keys()) {
    if (total <= IMAGE_CACHE_MAX_BYTES) break;
    const size = imageCacheSizes.get(k);
    imageCache.del(k);
    imageCacheSizes.delete(k);
    total -= size || 0;
  }
  return Math.max(0, total);
}

function imageCacheSet(key, entry) {
  // Prune BEFORE setting so we never exceed the byte budget. The previous
  // order (set then prune) briefly held total + newEntry in memory.
  pruneImageCache();
  try {
    imageCache.set(key, entry, cache.TTL.image_proxy);
    imageCacheSizes.set(key, entry.buf.length);
  } catch (err) {
    // NodeCache can throw on bad keys or if the event loop is shutting down.
    // Dropping the entry is safer than crashing the request.
    console.warn('[imageCacheSet] set failed, skipping:', err.message);
  }
}

// Concurrency gate. Each in-flight image costs 3-4 copies of the source Buffer
// (axios → sharp input → sharp output), so without this a chapter page firing
// ~20 parallel <img> requests was enough to exhaust the heap.
const IMAGE_CONCURRENCY = parseInt(process.env.IMAGE_CONCURRENCY || '8', 10);
const MAX_SOURCE_BYTES = parseInt(process.env.IMAGE_MAX_SOURCE_BYTES || String(15 * 1024 * 1024), 10);
let imageBusy = 0;
const imageQueue = [];

function acquireImageSlot() {
  if (imageBusy < IMAGE_CONCURRENCY) {
    imageBusy++;
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const waiter = { resolve, reject, timer: null };
    // Reject rather than let a queued request hold its response open forever.
    waiter.timer = setTimeout(() => {
      const idx = imageQueue.indexOf(waiter);
      if (idx !== -1) imageQueue.splice(idx, 1);
      reject(Object.assign(new Error('Image proxy busy'), { _busy: true }));
    }, 20000);
    imageQueue.push(waiter);
  });
}
function releaseImageSlot() {
  imageBusy--;
  if (imageBusy < 0) imageBusy = 0;
  const next = imageQueue.shift();
  if (next) {
    clearTimeout(next.timer);
    imageBusy++;
    next.resolve();
  }
}

// Coalesce concurrent misses for the same image so N parallel requests for one
// URL produce one upstream fetch and one sharp pipeline.
const imageInFlight = new Map();

app.get(['/api/proxy-image', '/api/proxy-image.webp', '/api/proxy-image.jpg'], rateLimit(60000, 1000), async (req, res) => {
  let { url, w, q } = req.query;
  if (!url) return res.status(400).send('Invalid url');

  // If a wrapped proxy URL was passed, unwrap to the target image URL
  if (typeof url === 'string' && (url.includes('img-proxy?url=') || url.includes('/api/proxy-image?url='))) {
    try {
      const u = new URL(url);
      const inner = u.searchParams.get('url');
      if (inner && helpers.isValidUrl(inner)) {
        url = inner;
      }
    } catch {}
  }

  if (!helpers.isValidUrl(url)) return res.status(400).send('Invalid url');
  const cacheKey = `${url}|${w || ''}|${q || ''}`;

  // Try Redis cache first (persistent, survives restarts, shared across instances)
  const redisKey = `img:${cacheKey}`;
  const redisCached = await cache.get('image_proxy', redisKey);
  if (redisCached && redisCached.buf) {
    res.setHeader('Content-Type', redisCached.ct);
    res.setHeader('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
    return res.send(Buffer.from(redisCached.buf));
  }

  // Fall back to in-memory cache
  const memCached = imageCache.get(cacheKey);
  if (memCached) {
    res.setHeader('Content-Type', memCached.ct);
    res.setHeader('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
    return res.send(memCached.buf);
  }

  const pending = imageInFlight.get(cacheKey);
  if (pending) {
    try {
      const { buf, ct, noStore } = await pending;
      res.setHeader('Content-Type', ct);
      res.setHeader('Cache-Control', noStore ? 'no-store' : 'public, max-age=31536000, immutable');
      return res.send(buf);
    } catch (err) {
      return sendImageError(res, err);
    }
  }

  const job = (async () => {
    try {
      await acquireImageSlot();
    } catch (err) {
      // Never acquired a slot, so only the in-flight entry needs clearing.
      imageInFlight.delete(cacheKey);
      throw err;
    }
    try {
      return await proxyImage(url, w, q, cacheKey);
    } finally {
      releaseImageSlot();
      imageInFlight.delete(cacheKey);
    }
  })();
  imageInFlight.set(cacheKey, job);

  try {
    const { buf, ct, noStore } = await job;
    if (res.headersSent) return;
    res.setHeader('Content-Type', ct);
    res.setHeader('Cache-Control', noStore ? 'no-store' : 'public, max-age=31536000, immutable');
    res.send(buf);
  } catch (err) {
    sendImageError(res, err);
  }
});

function sendImageError(res, err) {
  if (res.headersSent || res.writableEnded || res.destroyed) return;
  if (err._busy) {
    res.setHeader('Retry-After', '2');
    return res.status(503).send('Busy');
  }
  if (err._status) {
    if (err._noStore) res.setHeader('Cache-Control', 'no-store');
    return res.status(err._status).send(err.message);
  }
  res.status(502).send('Error proxying image');
}

// Fetches, transforms and caches a single image. Split out of the route so the
// concurrency slot and in-flight dedup wrap only the expensive work, not the
// cache lookups.
async function proxyImage(url, w, q, cacheKey) {
  function fail(code, message) {
    return Object.assign(new Error(message), { _status: code, _noStore: true });
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') throw fail(400, 'Only HTTPS URLs allowed');
    if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '::1') throw fail(400, 'URL not allowed');
    if (parsed.hostname.endsWith('.internal') || parsed.hostname.endsWith('.local')) throw fail(400, 'URL not allowed');
    if (helpers.isPrivateIP(parsed.hostname)) throw fail(400, 'URL not allowed');

    const h = parsed.hostname;

    // Hostname-aware SSRF allowlist. Substring matching (h.includes(p)) is
    // vulnerable: 'mangakatana' matches 'mangakatana.com.evil.com'.
    // Each pattern is matched as an exact hostname OR a subdomain of it.
    const ALLOWED_PATTERNS = [
      'anilist.co', 'myanimelist.net', 'pinimg.com', 'mangaread.org',
      'mangakatana.com', 'mkklcdnv',
      'manganato.com', 'manganato.gg', 'manganato.to', 'chapmanganato.to', 'chapmanganato.org', 'chapmanganato.com', 'mangakakalot.com', 'mangakakalot.gg',
      '2xstorage.com', 'media.mangaka.com', 'sags2mobile.com',
      'waitst.com', 'imgur.com', 'githubusercontent.com', 'consumet.org', 'mangareader.pro',
      'mangabuddy1.co.uk', 'mangabuddy.com', 'asurascans.com', 'asura.gg', 'asuracomic.net',
    ];
    if (!ALLOWED_PATTERNS.some(p => h === p || h.endsWith('.' + p))) {
      throw fail(403, 'Forbidden: Domain not in allowlist');
    }

    // ponytail: referer detection by substring — no map to maintain.
    const referer =
      h.includes('mangakatana') || h.includes('mkklcdnv') ? 'https://mangakatana.com/' :
      h.includes('asurascans') || h.includes('asura') ? 'https://asurascans.com/' :
      h.includes('mangabuddy') || h.includes('sags2mobile') ? 'https://mangabuddy1.co.uk/' :
      h.includes('manganato.gg') || h.includes('waitst') ? 'https://www.manganato.gg/' :
      h.includes('manganato') || h.includes('mangakakalot') || h.includes('2xstorage') ? 'https://mangakakalot.com/' :
      h.includes('mangaread')   ? 'https://mangaread.org/' :
      `${parsed.origin}/`;

    // ponytail: retry once with backoff — CDN transient errors are common
    // Retry once on transient CDN errors. A 403 is deliberately NOT retried:
    // on MangaKatana's tokenized URLs it means the token expired, and retrying
    // the same URL cannot help — the chapter image list has to be re-scraped
    // to get a fresh token.
    let r;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        r = await axios({
          method: 'get', url, responseType: 'arraybuffer', validateStatus: (s) => s < 500, headers: {
            Referer: referer,
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'
          }, timeout: 4000,
          // Without this axios buffers an arbitrarily large body into the heap;
          // a single oversized CDN response was enough to OOM the process.
          maxContentLength: MAX_SOURCE_BYTES,
          maxBodyLength: MAX_SOURCE_BYTES,
        });
        if (r.status !== 200) {
          const expired = r.status === 403 || r.status === 401;
          throw fail(expired ? 403 : 502, expired ? 'Image token expired' : 'Error proxying image');
        }
        break;
      } catch (fetchErr) {
        const status = fetchErr.response?.status;
        if (fetchErr._status) throw fetchErr;
        if (status === 403 || status === 401) {
          console.warn(`[proxy-image] token expired (${status}), not retrying:`, url);
          throw fail(403, 'Image token expired');
        }
        if (attempt === 0) { await new Promise(rs => setTimeout(rs, 500)); continue; }
        throw fetchErr;
      }
    }
    const quality = Math.max(1, Math.min(100, parseInt(q) || 35));
    const wi = parseInt(w);
    const resize = !isNaN(wi) && wi > 0 && wi <= 2000 ? { width: wi, withoutEnlargement: true } : null;

    // sharp pipelines are single-use, so build a fresh one per attempt instead
    // of reusing the instance after a failed encode.
    const encode = async (fmt) => {
      if (!sharp) throw new Error("sharp unavailable");
      let p = sharp(r.data);
      if (resize) p = p.resize(resize);
      return fmt === 'webp' ? p.webp({ quality }).toBuffer() : p.jpeg({ quality, progressive: true }).toBuffer();
    };

    let buf, ct = 'image/webp';
    try {
      buf = await encode('webp');
    } catch {
      try {
        buf = await encode('jpeg');
        ct = 'image/jpeg';
      } catch {
        // Serve the original bytes, but only with a short cache lifetime — the
        // previous code cached a failed transform for a year as immutable.
        buf = Buffer.from(r.data);
        ct = r.headers['content-type'] || 'image/jpeg';
        imageCacheSet(cacheKey, { buf, ct });
        return { buf, ct };
      }
    }

    // Cache processed image — in-memory only (images are large; Redis storage
    // of base64 buffers causes memory pressure). Bounded by total bytes.
    imageCacheSet(cacheKey, { buf, ct });
    return { buf, ct };
  } catch (err) {
    if (!err._status) console.warn('[proxy-image] Failed:', url, err.message);
    throw err;
  }
}

// ── BLOG API ──────────────────────────────────────────────────────────────────
app.get('/api/blog', async (req, res) => {
  const { category, tag, status = 'published', limit = 20, offset = 0, search, featured } = req.query;
  try {
    let conds = ['bp.status=$1'], vals = [status], p = 2;
    if (category) { conds.push(`bc.slug=$${p++}`); vals.push(helpers.san(category, 100)); }
    if (search) { conds.push(`(bp.title ILIKE $${p} OR bp.excerpt ILIKE $${p})`); vals.push(`%${helpers.san(search, 100)}%`); p++; }
    if (featured === 'true') { conds.push(`bp.is_featured=true`); }
    const where = `WHERE ${conds.join(' AND ')}`;
    const total = parseInt((await db.query(`SELECT COUNT(*)as total FROM blog_posts bp LEFT JOIN blog_categories bc ON bp.category_id=bc.id ${where}`, vals)).rows[0].total);
    const rows = (await db.query(`SELECT bp.id,bp.slug,bp.title,bp.excerpt,bp.featured_image,bp.reading_time,bp.views,bp.status,bp.is_featured,bp.published_at,bp.updated_at,bc.name as category_name,bc.slug as category_slug,ba.name as author_name,ba.slug as author_slug,ba.avatar as author_avatar FROM blog_posts bp LEFT JOIN blog_categories bc ON bp.category_id=bc.id LEFT JOIN blog_authors ba ON bp.author_id=ba.id ${where} ORDER BY bp.is_featured DESC,bp.published_at DESC NULLS LAST LIMIT $${p++} OFFSET $${p++}`, [...vals, parseInt(limit), parseInt(offset)])).rows;
    res.json({ data: rows, total });
  } catch (err) { console.error('[/api/blog]', err.message); res.status(500).json({ error: err.message }); }
});

app.get('/api/blog/:slug', async (req, res) => {
  const { slug } = req.params;
  if (!/^[a-z0-9-]+$/.test(slug)) return res.status(400).json({ error: 'Invalid slug' });
  try {
    const r = (await db.query(`SELECT bp.*,bc.name as category_name,bc.slug as category_slug,ba.name as author_name,ba.slug as author_slug,ba.bio as author_bio,ba.avatar as author_avatar,ba.twitter as author_twitter FROM blog_posts bp LEFT JOIN blog_categories bc ON bp.category_id=bc.id LEFT JOIN blog_authors ba ON bp.author_id=ba.id WHERE bp.slug=$1 AND bp.status='published'`, [slug])).rows;
    if (!r.length) return res.status(404).json({ error: 'Post not found' });
    db.query('UPDATE blog_posts SET views=views+1 WHERE slug=$1', [slug]).catch(() => { });
    const tags = (await db.query(`SELECT bt.name,bt.slug FROM blog_tags bt JOIN blog_post_tags bpt ON bt.id=bpt.tag_id WHERE bpt.post_id=$1`, [r[0].id])).rows;
    const related = (await db.query(`SELECT bp.slug,bp.title,bp.excerpt,bp.reading_time,bp.published_at,bp.featured_image,bc.name as category_name,ba.name as author_name FROM blog_posts bp LEFT JOIN blog_categories bc ON bp.category_id=bc.id LEFT JOIN blog_authors ba ON bp.author_id=ba.id WHERE bp.status='published' AND bp.category_id=$1 AND bp.slug!=$2 ORDER BY bp.published_at DESC LIMIT 4`, [r[0].category_id, slug])).rows;
    res.json({ data: { ...r[0], tags, related } });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/blog-categories', async (req, res) => {
  try {
    const r = await db.query(`SELECT bc.*,COUNT(bp.id)as post_count FROM blog_categories bc LEFT JOIN blog_posts bp ON bc.id=bp.category_id AND bp.status='published' GROUP BY bc.id ORDER BY bc.sort_order,bc.name`);
    res.json({ data: r.rows });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/blog-tags', async (req, res) => {
  try {
    const r = await db.query(`SELECT bt.*,COUNT(bpt.post_id)as post_count FROM blog_tags bt LEFT JOIN blog_post_tags bpt ON bt.id=bpt.tag_id GROUP BY bt.id ORDER BY post_count DESC LIMIT 50`);
    res.json({ data: r.rows });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── CONTACT / NEWSLETTER ──────────────────────────────────────────────────────
app.post('/api/contact', rateLimit(60000, 5), async (req, res) => {
  const { name, email, subject, message, type = 'general' } = req.body;
  const sn = helpers.san(name, 100), se = helpers.san(email, 200), ss = helpers.san(subject, 200), sm = helpers.san(message, 5000);
  const st = ['general', 'bug', 'feature', 'dmca', 'business', 'complaint'].includes(type) ? type : 'general';
  if (!sn || !se || !sm) return res.status(400).json({ error: 'Name, email and message required' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(se)) return res.status(400).json({ error: 'Invalid email' });
  try {
    await db.query('INSERT INTO contact_messages(name,email,subject,message,type,created_at)VALUES($1,$2,$3,$4,$5,NOW())', [sn, se, ss, sm, st]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: 'Failed to save' }); }
});

app.post('/api/newsletter', rateLimit(60000, 5), async (req, res) => {
  const se = helpers.san(req.body.email, 200);
  if (!se || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(se)) return res.status(400).json({ error: 'Valid email required' });
  try {
    await db.query('INSERT INTO newsletter_subscribers(email,created_at)VALUES($1,NOW())ON CONFLICT(email)DO NOTHING', [se]);
    res.json({ success: true, message: 'Subscribed!' });
  } catch (err) { res.status(500).json({ error: 'Failed' }); }
});

// ── ADMIN API ─────────────────────────────────────────────────────────────────
app.get('/api/admin/blog', requireAdmin, async (req, res) => {
  const { limit = 50, offset = 0, status } = req.query;
  try {
    const where = status ? `WHERE bp.status=$3` : '';
    const vals = status ? [parseInt(limit), parseInt(offset), status] : [parseInt(limit), parseInt(offset)];
    const rows = (await db.query(`SELECT bp.id,bp.slug,bp.title,bp.status,bp.reading_time,bp.views,bp.is_featured,bp.published_at,bp.created_at,bc.name as category_name,ba.name as author_name FROM blog_posts bp LEFT JOIN blog_categories bc ON bp.category_id=bc.id LEFT JOIN blog_authors ba ON bp.author_id=ba.id ${where} ORDER BY bp.created_at DESC LIMIT $1 OFFSET $2`, vals)).rows;
    const total = parseInt((await db.query(`SELECT COUNT(*)as total FROM blog_posts bp ${where}`, status ? [status] : [])).rows[0].total);
    res.json({ data: rows, total });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/admin/blog', requireAdmin, async (req, res) => {
  const { slug, title, excerpt, content, category_id, author_id, featured_image, meta_title, meta_description, tags = [], status = 'draft', scheduled_at, is_featured = false, faq = [], table_of_contents = '' } = req.body;
  if (!slug || !title || !content) return res.status(400).json({ error: 'slug, title, content required' });
  const sl = helpers.san(slug, 200).toLowerCase().replace(/[^a-z0-9-]/g, '-');
  const rt = Math.max(1, Math.round(content.split(/\s+/).length / 200));
  try {
    const r = (await db.query(`INSERT INTO blog_posts(slug,title,excerpt,content,category_id,author_id,featured_image,meta_title,meta_description,status,reading_time,scheduled_at,is_featured,faq,table_of_contents,published_at,created_at,updated_at)VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,CASE WHEN $10='published' THEN NOW() ELSE NULL END,NOW(),NOW())RETURNING id,slug`, [sl, helpers.san(title, 300), helpers.san(excerpt, 500), content, category_id || null, author_id || null, featured_image || null, helpers.san(meta_title || title, 300), helpers.san(meta_description || excerpt, 500), status, rt, scheduled_at || null, is_featured, JSON.stringify(faq), table_of_contents])).rows[0];
    if (tags.length) for (const t of tags) await db.query('INSERT INTO blog_post_tags(post_id,tag_id)VALUES($1,$2)ON CONFLICT DO NOTHING', [r.id, t]);
    res.json({ success: true, ...r });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Slug already exists' });
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/admin/blog/:id', requireAdmin, async (req, res) => {
  const { title, excerpt, content, category_id, author_id, featured_image, meta_title, meta_description, status, tags = [], is_featured, faq, table_of_contents } = req.body;
  const rt = content ? Math.max(1, Math.round(content.split(/\s+/).length / 200)) : null;
  try {
    await db.query(`UPDATE blog_posts SET title=COALESCE($2,title),excerpt=COALESCE($3,excerpt),content=COALESCE($4,content),category_id=COALESCE($5,category_id),author_id=COALESCE($6,author_id),featured_image=COALESCE($7,featured_image),meta_title=COALESCE($8,meta_title),meta_description=COALESCE($9,meta_description),status=COALESCE($10,status),reading_time=COALESCE($11,reading_time),is_featured=COALESCE($12,is_featured),faq=COALESCE($13,faq),table_of_contents=COALESCE($14,table_of_contents),published_at=CASE WHEN $10='published' AND published_at IS NULL THEN NOW() ELSE published_at END,updated_at=NOW() WHERE id=$1`, [req.params.id, title ? helpers.san(title, 300) : null, excerpt ? helpers.san(excerpt, 500) : null, content || null, category_id || null, author_id || null, featured_image || null, meta_title ? helpers.san(meta_title, 300) : null, meta_description ? helpers.san(meta_description, 500) : null, status || null, rt, is_featured ?? null, faq ? JSON.stringify(faq) : null, table_of_contents || null]);
    await db.query('DELETE FROM blog_post_tags WHERE post_id=$1', [req.params.id]);
    if (tags.length) for (const t of tags) await db.query('INSERT INTO blog_post_tags(post_id,tag_id)VALUES($1,$2)ON CONFLICT DO NOTHING', [req.params.id, t]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/admin/blog/:id', requireAdmin, async (req, res) => {
  try { await db.query('DELETE FROM blog_posts WHERE id=$1', [req.params.id]); res.json({ success: true }); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/admin/blog-categories', requireAdmin, async (req, res) => {
  const { name, slug, description = '', sort_order = 0 } = req.body;
  if (!name || !slug) return res.status(400).json({ error: 'name and slug required' });
  try { const r = (await db.query('INSERT INTO blog_categories(name,slug,description,sort_order)VALUES($1,$2,$3,$4)RETURNING id', [helpers.san(name, 100), helpers.san(slug, 100).toLowerCase(), helpers.san(description, 500), sort_order])).rows[0]; res.json({ success: true, ...r }); }
  catch (err) { if (err.code === '23505') return res.status(409).json({ error: 'Slug exists' }); res.status(500).json({ error: err.message }); }
});

app.post('/api/admin/blog-tags', requireAdmin, async (req, res) => {
  const { name, slug } = req.body;
  if (!name || !slug) return res.status(400).json({ error: 'name and slug required' });
  try { const r = (await db.query('INSERT INTO blog_tags(name,slug)VALUES($1,$2)RETURNING id', [helpers.san(name, 100), helpers.san(slug, 100).toLowerCase()])).rows[0]; res.json({ success: true, ...r }); }
  catch (err) { if (err.code === '23505') return res.status(409).json({ error: 'Slug exists' }); res.status(500).json({ error: err.message }); }
});

app.post('/api/admin/blog-authors', requireAdmin, async (req, res) => {
  const { name, slug, bio = '', avatar = '', twitter = '' } = req.body;
  if (!name || !slug) return res.status(400).json({ error: 'name and slug required' });
  try { const r = (await db.query('INSERT INTO blog_authors(name,slug,bio,avatar,twitter)VALUES($1,$2,$3,$4,$5)RETURNING id', [helpers.san(name, 100), helpers.san(slug, 100).toLowerCase(), helpers.san(bio, 1000), avatar, twitter])).rows[0]; res.json({ success: true, ...r }); }
  catch (err) { if (err.code === '23505') return res.status(409).json({ error: 'Slug exists' }); res.status(500).json({ error: err.message }); }
});

app.get('/api/admin/messages', requireAdmin, async (req, res) => {
  const { type, limit = 50, offset = 0 } = req.query;
  try {
    const where = type ? 'WHERE type=$3' : '';
    const vals = type ? [parseInt(limit), parseInt(offset), type] : [parseInt(limit), parseInt(offset)];
    const rows = (await db.query(`SELECT * FROM contact_messages ${where} ORDER BY created_at DESC LIMIT $1 OFFSET $2`, vals)).rows;
    const total = parseInt((await db.query(`SELECT COUNT(*)as total FROM contact_messages ${where}`, type ? [type] : [])).rows[0].total);
    res.json({ data: rows, total });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/admin/newsletter', requireAdmin, async (req, res) => {
  const { limit = 100, offset = 0 } = req.query;
  try {
    const rows = (await db.query('SELECT email,created_at FROM newsletter_subscribers ORDER BY created_at DESC LIMIT $1 OFFSET $2', [parseInt(limit), parseInt(offset)])).rows;
    const total = parseInt((await db.query('SELECT COUNT(*)as total FROM newsletter_subscribers')).rows[0].total);
    res.json({ data: rows, total });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/admin/stats', requireAdmin, async (req, res) => {
  try {
    const [mc, bc, cc, sc, tp, uc, u24, u7, u30, ur, newRegs] = await Promise.all([
      db.query('SELECT COUNT(*)as c FROM manga'),
      db.query("SELECT COUNT(*)as c FROM articles WHERE status='PUBLISHED'"),
      db.query('SELECT COUNT(*)as c FROM contact_messages'),
      db.query('SELECT COUNT(*)as c FROM newsletter_subscribers'),
      db.query("SELECT slug,title,view_count as views FROM articles WHERE status='PUBLISHED' ORDER BY view_count DESC LIMIT 10"),
      db.query('SELECT COUNT(*)as c FROM users'),
      db.query("SELECT COUNT(*)as c FROM users WHERE last_active_at >= NOW() - INTERVAL '24 hours'"),
      db.query("SELECT COUNT(*)as c FROM users WHERE last_active_at >= NOW() - INTERVAL '7 days'"),
      db.query("SELECT COUNT(*)as c FROM users WHERE last_active_at >= NOW() - INTERVAL '30 days'"),
      db.query("SELECT COUNT(*)as c FROM contact_messages WHERE type IN ('bug', 'complaint', 'dmca') AND read = false"),
      db.query("SELECT DATE(created_at) as date, COUNT(*) as count FROM users WHERE created_at >= NOW() - INTERVAL '30 days' GROUP BY DATE(created_at) ORDER BY DATE(created_at) ASC")
    ]);
    res.json({
      data: {
        manga: parseInt(mc.rows[0].c),
        blog_posts: parseInt(bc.rows[0].c),
        messages: parseInt(cc.rows[0].c),
        subscribers: parseInt(sc.rows[0].c),
        top_posts: tp.rows,
        total_users: parseInt(uc.rows[0].c),
        active_users_24h: parseInt(u24.rows[0].c),
        active_users_7d: parseInt(u7.rows[0].c),
        active_users_30d: parseInt(u30.rows[0].c),
        reported_issues: parseInt(ur.rows[0].c),
        new_registrations: newRegs.rows.map(r => ({ date: r.date ? r.date.toISOString().split('T')[0] : '', count: parseInt(r.count) }))
      }
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── AUTH ENDPOINTS ─────────────────────────────────────────────────────────────
app.post('/api/auth/signup', async (req, res) => {
  try {
    const { username, email, password } = req.body;
    if (!username || !email || !password) {
      return res.status(400).json({ error: 'Username, email and password are required' });
    }
    const password_hash = await bcrypt.hash(password, 10);
    const result = await db.query(
      'INSERT INTO users (username, email, password_hash) VALUES ($1, $2, $3) RETURNING id, username, email, is_vip',
      [username, email, password_hash]
    );
    res.status(201).json({ success: true, user: result.rows[0] });
  } catch (err) {
    if (err.message.includes('unique constraint') || err.message.includes('duplicate key')) {
      res.status(400).json({ error: 'Username or email already exists' });
    } else {
      res.status(500).json({ error: err.message });
    }
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }
    const result = await db.query(
      'SELECT id, username, email, is_vip, password_hash FROM users WHERE email = $1',
      [email]
    );
    if (result.rows.length === 0) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    const match = await bcrypt.compare(password, result.rows[0].password_hash);
    if (!match) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    await db.query('UPDATE users SET last_active_at = CURRENT_TIMESTAMP WHERE id = $1', [result.rows[0].id]);
    const user = {
      id: result.rows[0].id,
      username: result.rows[0].username,
      email: result.rows[0].email,
      is_vip: result.rows[0].is_vip
    };
    res.json({ success: true, user });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── SYSTEM SETTINGS & MAINTENANCE ────────────────────────────────────────────────
let cachedMaintenanceMode = false;
let lastMaintenanceCheck = 0;
const MAINTENANCE_CACHE_TTL = 30000; // 30 seconds

app.get('/api/settings/maintenance', async (req, res) => {
  const now = Date.now();
  if (now - lastMaintenanceCheck < MAINTENANCE_CACHE_TTL) {
    return res.json({ maintenanceMode: cachedMaintenanceMode });
  }

  try {
    const result = await db.query("SELECT value FROM site_settings WHERE key = 'maintenance_mode'");
    cachedMaintenanceMode = result.rows.length > 0 && result.rows[0].value === 'true';
    lastMaintenanceCheck = now;
    res.json({ maintenanceMode: cachedMaintenanceMode });
  } catch (err) {
    // If DB is busy or down, fallback to cached status instead of crashing with 500/timeout
    res.json({ maintenanceMode: cachedMaintenanceMode });
  }
});

app.post('/api/admin/settings/maintenance', requireAdmin, async (req, res) => {
  try {
    const { value } = req.body;
    if (value === undefined || (value !== 'true' && value !== 'false')) {
      return res.status(400).json({ error: "Value must be 'true' or 'false'" });
    }
    await db.query("UPDATE site_settings SET value = $1 WHERE key = 'maintenance_mode'", [value]);
    cachedMaintenanceMode = value === 'true';
    lastMaintenanceCheck = Date.now();
    res.json({ success: true, maintenanceMode: cachedMaintenanceMode });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── USER MANAGEMENT (ADMIN) ─────────────────────────────────────────────────────
app.get('/api/admin/users', requireAdmin, async (req, res) => {
  try {
    const result = await db.query('SELECT id, username, email, is_vip, created_at, last_active_at FROM users ORDER BY created_at DESC');
    res.json({ success: true, data: result.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/admin/users/:id/vip', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { is_vip } = req.body;
    if (is_vip === undefined) {
      return res.status(400).json({ error: 'is_vip field is required' });
    }
    await db.query('UPDATE users SET is_vip = $1 WHERE id = $2', [is_vip, id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/admin/users/:id', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    await db.query('DELETE FROM users WHERE id = $1', [id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── MESSAGES / ISSUES MANAGEMENT (ADMIN) ────────────────────────────────────────
app.put('/api/admin/messages/:id/resolve', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    await db.query('UPDATE contact_messages SET read = true WHERE id = $1', [id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── SITEMAP ────────────────────────────────────────────────────────────────────
app.get('/api/sitemap/blog', async (req, res) => {
  try {
    const posts = (await db.query("SELECT slug,updated_at,published_at FROM blog_posts WHERE status='published' ORDER BY published_at DESC")).rows;
    const base = process.env.SITE_URL || 'https://mangareader.app';
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${posts.map(p => `  <url>\n    <loc>${base}/blog/${p.slug}</loc>\n    <lastmod>${(p.updated_at || p.published_at || new Date()).toISOString().split('T')[0]}</lastmod>\n    <changefreq>monthly</changefreq>\n    <priority>0.7</priority>\n  </url>`).join('\n')}\n</urlset>`;
    res.setHeader('Content-Type', 'application/xml');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(xml);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/health', (req, res) => res.json({ status: 'ok', ts: new Date().toISOString() }));
app.get('/health', (req, res) => res.json({ status: 'ok' }));
app.get('/', (req, res) => res.json({ status: 'ok' }));

// Detailed health check with database status
app.get('/health/detailed', async (req, res) => {
  try {
    await db.query('SELECT 1');
    res.json({ status: 'ok', database: 'connected', ts: new Date().toISOString() });
  } catch (err) {
    res.status(503).json({ status: 'error', database: 'disconnected', error: err.message });
  }
});
app.use((req, res) => res.status(404).json({ error: 'Not found' }));
// Client aborts (browser navigating away, crawler walking off) surface here as
// ECONNABORTED/"request aborted". They are noise, not failures — and writing a
// response to the already-dead socket used to raise a second uncaught error.
app.use((err, req, res, next) => {
  const aborted = err.type === 'ECONNABORTED' || err.code === 'ECONNRESET' ||
    req.aborted || res.writableEnded || /aborted/i.test(err.message || '');
  if (!aborted) console.error('[Error]', err.stack || err.message);
  if (res.headersSent || res.writableEnded || res.destroyed) return;
  const origin = req.headers.origin;
  if (origin && isOriginAllowed(origin)) {
    res.header('Access-Control-Allow-Origin', origin);
    res.header('Access-Control-Allow-Credentials', 'true');
  }
  res.status(500).json({ error: 'Internal error' });
});

// Initialize database tables
(async () => {
  try {
    await initDB();
    console.log('[DB] Tables initialized');
  } catch (err) {
    console.error('[DB] initDB failed:', err.message);
  }
})();

// Hourly automated IndexNow crawl ping (runs once at startup after 2 mins, then every 60 mins)
setTimeout(() => {
  indexnow.runHourlySync(db).catch(() => {});
  setInterval(() => {
    indexnow.runHourlySync(db).catch(() => {});
  }, 60 * 60 * 1000).unref();
}, 2 * 60 * 1000).unref();

app.post('/api/admin/indexnow/sync', requireAdmin, async (req, res) => {
  try {
    await indexnow.runHourlySync(db);
    res.json({ success: true, message: 'IndexNow synchronization completed' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const server = app.listen(PORT, "0.0.0.0", () => {
  console.log(`\n🚀 Manga Reader API on http://localhost:${PORT}`);
  console.log(`📚 Sources: ${Object.keys(SOURCE_SCRAPERS).join(', ')}`);
});

// A bind failure must be loud and fatal. Without this the error surfaced as an
// uncaughtException that was merely logged: the process stayed alive, never
// listened, failed its health check, and got restarted in a loop with no clue
// why in the logs.
server.on('error', (err) => {
  console.error('[FATAL] HTTP server error:', err && (err.stack || err.message));
  process.exit(1);
});

// Log the stack, not just the message — the message-only handler made every
// crash cause indistinguishable in production logs.
process.on('unhandledRejection', (r) => {
  console.error('[UnhandledRejection]', (r && (r.stack || r.message)) || r);
});
process.on('uncaughtException', (e) => {
  console.error('[UncaughtException]', (e && (e.stack || e.message)) || e);
  // Staying alive after an uncaught exception leaves sockets and in-memory
  // state in an undefined condition; fail fast and let the platform restart.
  process.exit(1);
});

// ── GRACEFUL SHUTDOWN ──────────────────────────────────────────────────────────
// Without this, SIGTERM kills the process mid-request and leaves the Piscina
// threads and Chrome children orphaned.
let shuttingDown = false;
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[shutdown] ${signal} received, closing server...`);
    const force = setTimeout(() => { console.error('[shutdown] timed out, forcing exit'); process.exit(1); }, 10000);
    force.unref();
    server.close(async () => {
      try { await extractionWorker.destroy(); } catch (_) { }
      try { const rc = getRedisClient(); if (rc) rc.disconnect(); } catch (_) { }
      try { await db.close(); } catch (_) { }
      clearTimeout(force);
      process.exit(0);
    });
  });
}

module.exports = app;
module.exports.performSearch = performSearch;





