/**
 * Playwright Sidecar — thin HTTP wrapper around Playwright Chromium.
 *
 * Shared by all ZeroClaw bot containers on the zeroclaw-internal Docker network.
 * Bots call this via their built-in `http_request` tool.
 *
 * Endpoints (stateless):
 *   POST /navigate   — navigate to URL, return text content (ariaSnapshot)
 *   POST /read       — fetch clean markdown via Playwright + Readability.js + Turndown
 *   POST /search     — web search via Brave Search API (returns top 5 results with snippets)
 *   POST /screenshot — navigate to URL, return PNG screenshot
 *   POST /proxy      — proxy HTTP request with response compaction
 *   POST /batch      — execute multi-step JS script with pre-loaded browser helpers
 *   GET  /health     — liveness check
 *
 * Endpoints (interactive sessions — persistent browser context):
 *   POST /session/navigate   — navigate within a session, returns [eN] refs
 *   POST /session/click      — click element by [eN] ref
 *   POST /session/type       — type text into element by [eN] ref
 *   POST /session/select     — select dropdown option by [eN] ref
 *   POST /session/snapshot     — get current page summary with [eN] refs
 *   POST /session/read-content — returns last snapshot (fallback)
 *   POST /session/screenshot   — take screenshot within session
 *   POST /session/tabs         — list open tabs, switch active tab
 *   POST /session/wait         — wait for navigation/load (OAuth redirects)
 *   POST /session/close        — close session (auto-saves cookies to disk)
 *
 * Auth: Bearer token via PLAYWRIGHT_SIDECAR_TOKEN env var.
 * Concurrency: limited by CONCURRENT env var (default 5).
 */

import { createServer } from 'node:http';
import { chromium } from 'patchright';
import { FingerprintGenerator } from 'fingerprint-generator';
import { FingerprintInjector } from 'fingerprint-injector';
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, basename } from 'node:path';
import vm from 'node:vm';
import https from 'node:https';
import TurndownService from 'turndown';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { Readability } = require('@mozilla/readability');
const { JSDOM } = require('jsdom');
import { gfm } from 'turndown-plugin-gfm';

const turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced' });
turndown.use(gfm);

/** Strip markdown images, empty links, SSR garbage, and other token waste from extracted markdown. */
function cleanMarkdown(md) {
  return md
    .replace(/!\[[^\]]*\]\([^)]+\)\n*/g, '')       // ![alt](url) — images waste tokens
    .replace(/\[\s*\]\([^)]+\)\n*/g, '')            // [](url) — empty links
    .replace(/\[!\[[^\]]*\]\([^)]+\)\]\([^)]+\)/g, '') // [![alt](img)](link) — linked images
    .replace(/<img[^>]*>/gi, '')                     // residual <img> tags
    .replace(/\(window\[Symbol\.for\(.*?\)\].*?\)\s*/gs, '') // Apollo SSR transport data
    .replace(/\{"rehydrate":\{.*?"Dangling reference.*?\}\}/gs, '') // broken Apollo cache entries
    .replace(/_{2,}\w+_{2,}/g, '')                   // Apollo cache keys like __R_9ivb_
    .replace(/\n{3,}/g, '\n\n')                      // collapse blank lines left behind
    .trim();
}

/** Convert HTML to clean markdown using Readability (strip nav/ads/scripts) + Turndown. */
function htmlToMarkdown(html, url) {
  try {
    const doc = new JSDOM(html, { url });
    const article = new Readability(doc.window.document).parse();
    if (article?.content && article.content.length > 100) {
      const md = cleanMarkdown(turndown.turndown(article.content));
      if (md.length > 100) return { md, title: article.title || '' };
    }
  } catch {
    // Readability failed — fall through to raw Turndown
  }
  return { md: cleanMarkdown(turndown.turndown(html)), title: '' };
}

// ─── Site API Registry (lazy API-first routing) ─────────────────────────────
// Checks if a domain has a known public API before launching Playwright.
// Loaded from site-apis.json at startup. Zero tokens cost — sidecar handles transparently.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

let siteApis = [];
try {
  const raw = readFileSync(join(__dirname, 'site-apis.json'), 'utf-8');
  siteApis = JSON.parse(raw).apis || [];
  console.log(`Loaded ${siteApis.length} site API entries`);
} catch (err) {
  console.warn(`Failed to load site-apis.json: ${err.message}`);
}

/**
 * Check if a URL matches a site API and return the rewritten API URL.
 * Returns { apiUrl, headers, method, transform } or null if no match.
 */
function matchSiteApi(url) {
  if (!siteApis.length) return null;
  let hostname;
  try { hostname = new URL(url).hostname; } catch { return null; }

  for (const api of siteApis) {
    if (!hostname.includes(api.match)) continue;

    // Simple rewrite: append .json or similar
    if (api.rewrite) {
      const apiUrl = api.rewrite.replace('{url}', url.replace(/\/$/, ''));
      return { apiUrl, headers: api.headers || {}, method: api.method || 'GET', transform: api.transform || 'json', domain: api.domain };
    }

    // Rewrite rules: pattern matching
    if (api.rewrite_rules) {
      for (const rule of api.rewrite_rules) {
        // Convert pattern to regex: "github.com/{owner}/{repo}" → match groups
        const pattern = rule.from.replace(/\{(\w+)\}/g, '(?<$1>[^/]+)');
        const regex = new RegExp(pattern);
        const parsed = new URL(url);
        const pathWithHost = parsed.hostname + parsed.pathname.replace(/\/$/, '');
        const match = pathWithHost.match(regex);
        if (match) {
          let apiUrl = rule.to;
          // Replace {placeholders} with matched groups
          for (const [key, value] of Object.entries(match.groups || {})) {
            apiUrl = apiUrl.replace(`{${key}}`, value);
          }
          return { apiUrl, headers: api.headers || {}, method: api.method || 'GET', transform: api.transform || 'json', domain: api.domain };
        }
      }
    }

    // API base with endpoints — return the base info for the bot to use
    if (api.api_base) {
      return {
        apiUrl: null,
        apiInfo: api,
        domain: api.domain,
        hint: `This site has a public API at ${api.api_base}. Use /proxy to call it directly instead of browsing.`,
      };
    }
  }
  return null;
}

/**
 * Fetch from a matched site API and return formatted result.
 */
async function fetchSiteApi(match, originalUrl) {
  const { apiUrl, headers, method, transform, domain } = match;
  if (!apiUrl) return null; // api_base only — no direct rewrite

  console.log(`[site-api] ${domain}: ${originalUrl} → ${apiUrl}`);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const resp = await fetch(apiUrl, {
      method: method || 'GET',
      headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json', ...headers },
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (resp.status >= 400) return null; // API failed, fall through to Playwright

    const body = await resp.text();
    let content;
    let format = 'json';

    if (transform === 'json') {
      try {
        const parsed = JSON.parse(body);
        const compact = compactJson(parsed);
        content = JSON.stringify(compact, null, 2);
        if (content.length > MAX_TEXT_CONTENT) {
          content = content.slice(0, MAX_TEXT_CONTENT) + '\n... (truncated)';
        }
      } catch {
        content = body.slice(0, MAX_TEXT_CONTENT);
      }
    } else if (transform === 'xml' || transform === 'rss') {
      // Convert XML/RSS to plain text — strip tags
      content = body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT_CONTENT);
      format = 'text';
    } else {
      content = body.slice(0, MAX_TEXT_CONTENT);
    }

    return {
      title: `API: ${domain}`,
      url: originalUrl,
      content,
      format,
      apiSource: domain,
      hint: `Data fetched via ${domain} public API (not browser). Structured JSON — use this data directly.`,
    };
  } catch (err) {
    clearTimeout(timeout);
    console.log(`[site-api] ${domain} failed: ${err.message}`);
    return null; // Fall through to Playwright
  }
}

const PORT = parseInt(process.env.PORT || '3100', 10);
const TOKEN = process.env.PLAYWRIGHT_SIDECAR_TOKEN || '';
const MAX_CONCURRENT = parseInt(process.env.CONCURRENT || '5', 10);
const TIMEOUT_MS = parseInt(process.env.PAGE_TIMEOUT_MS || '30000', 10);
const MAX_BODY_BYTES = 512 * 1024; // 512 KB request body limit
const SCREENSHOTS_DIR = '/screenshots';
const STORAGE_DIR = '/tmp/session-storage';
const RESIDENTIAL_PROXY_URL = process.env.RESIDENTIAL_PROXY_URL || ''; // e.g. http://user:pass@gate.decodo.com:7777

/** Common cookie consent button selectors (Google, generic GDPR banners). */
const CONSENT_SELECTORS = [
  // Google consent
  'button:has-text("Accept all")',
  'button:has-text("Alle akzeptieren")',
  'button:has-text("Tout accepter")',
  'button:has-text("Aceptar todo")',
  // Generic GDPR / cookie banners
  'button:has-text("Accept cookies")',
  'button:has-text("Accept All")',
  'button:has-text("Allow all")',
  'button:has-text("I agree")',
  '[id*="cookie"] button:has-text("Accept")',
  '[class*="cookie"] button:has-text("Accept")',
  '[class*="consent"] button:has-text("Accept")',
];

let browser;
let proxyBrowser; // Lazy-initialized browser routed through residential proxy
let activeSessions = 0;
const BRIGHT_DATA_API_KEY = process.env.BRIGHT_DATA_API_KEY || '';

/**
 * Bright Data Web Unlocker — second tier for blocked pages (direct browser fails → Bright Data).
 * Handles Cloudflare Managed Challenges, PerimeterX, DataDome, and other advanced anti-bot systems.
 * Requests markdown format first (BD renders + extracts), falls back to raw HTML + Turndown.
 * Pay-per-success ($1.50/1K requests).
 */
/**
 * Extract structured data from SSR hydration scripts.
 * Many React/Next.js/Nuxt/Remix sites embed page data in <script> tags
 * that Turndown ignores. This extracts and formats that data as readable text.
 *
 * Returns formatted text content or null if no SSR data found.
 */
function extractSSRData(html) {
  // ── Next.js: __NEXT_DATA__ (cleanest — full page props as JSON)
  const nextMatch = html.match(/<script\s+id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (nextMatch) {
    try {
      const data = JSON.parse(nextMatch[1]);
      const props = data?.props?.pageProps;
      if (props) {
        const text = JSON.stringify(props, null, 2);
        if (text.length > 500) {
          console.log('[ssr] Extracted __NEXT_DATA__ props');
          return text;
        }
      }
    } catch {}
  }

  // ── Nuxt.js: __NUXT__ / __NUXT_DATA__
  const nuxtMatch = html.match(/window\.__NUXT__\s*=\s*(\{[\s\S]*?\});?\s*<\/script>/) ||
                     html.match(/<script\s+id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (nuxtMatch) {
    try {
      const text = nuxtMatch[1];
      if (text.length > 500) {
        console.log('[ssr] Extracted __NUXT__ data');
        return text;
      }
    } catch {}
  }

  // ── Remix: __remixContext
  const remixMatch = html.match(/window\.__remixContext\s*=\s*(\{[\s\S]*?\});?\s*<\/script>/);
  if (remixMatch) {
    try {
      const data = JSON.parse(remixMatch[1]);
      const text = JSON.stringify(data?.state?.loaderData, null, 2);
      if (text && text.length > 500) {
        console.log('[ssr] Extracted __remixContext loader data');
        return text;
      }
    } catch {}
  }

  // ── Apollo (React): ApolloSSRDataTransport or __APOLLO_STATE__
  const apolloMatch = html.match(/window\.__APOLLO_STATE__\s*=\s*(\{[\s\S]*?\});?\s*<\/script>/) ||
                      html.match(/ApolloSSRDataTransport[^{]*(\{[\s\S]*?\})\s*\)/);
  if (apolloMatch) {
    try {
      // Apollo cache is complex — extract all name/tagline/description fields
      const raw = apolloMatch[1];
      const names = [...raw.matchAll(/"name":"((?:[^"\\]|\\.){3,80})"/g)].map(m => m[1]);
      const taglines = [...raw.matchAll(/"tagline":"((?:[^"\\]|\\.){5,200})"/g)].map(m => m[1]);
      const descriptions = [...raw.matchAll(/"description":"((?:[^"\\]|\\.){10,500})"/g)].map(m => m[1]);
      const votes = [...raw.matchAll(/"votesCount":(\d+)/g)].map(m => parseInt(m[1]));

      if (names.length > 3 || taglines.length > 3) {
        // Combine into readable format
        const lines = [];
        const skip = ['viewer', 'user', 'query', 'root', '__', 'http', 'collection'];
        const seen = new Set();
        for (let i = 0; i < names.length; i++) {
          const name = names[i].replace(/\\u0026/g, '&');
          if (seen.has(name) || skip.some(s => name.toLowerCase().includes(s)) || name.length < 3) continue;
          seen.add(name);
          const tagline = taglines[i] ? taglines[i].replace(/\\u0026/g, '&') : '';
          lines.push(`- ${name}${tagline ? ': ' + tagline : ''}`);
        }

        if (votes.length > 0) {
          lines.push('\nVote counts: ' + votes.filter(v => v > 0).sort((a, b) => b - a).slice(0, 20).join(', '));
        }

        if (lines.length > 3) {
          console.log(`[ssr] Extracted Apollo data: ${lines.length} items`);
          return lines.join('\n');
        }
      }
    } catch {}
  }

  // ── Gatsby: ___GATSBY
  const gatsbyMatch = html.match(/<script\s+id="gatsby-chunk-mapping"[^>]*>([\s\S]*?)<\/script>/);
  if (gatsbyMatch) {
    // Gatsby stores page data in separate JSON files, not inline — skip
  }

  // ── Generic: any large JSON in script tags (fallback)
  const scriptJsons = [...html.matchAll(/<script[^>]*>\s*(\{[\s\S]{1000,}?\})\s*<\/script>/g)];
  for (const match of scriptJsons) {
    try {
      const data = JSON.parse(match[1]);
      const text = JSON.stringify(data, null, 2);
      // Only use if it looks like page data (has common content fields)
      const hasContent = text.includes('"title"') || text.includes('"name"') || text.includes('"description"');
      if (hasContent && text.length > 1000 && text.length < 500000) {
        console.log(`[ssr] Extracted generic script JSON: ${text.length} chars`);
        return text;
      }
    } catch {}
  }

  return null;
}

async function fetchViaBrightData(url) {
  if (!BRIGHT_DATA_API_KEY) return null;

  console.log(`[bright-data] Fetching ${url} via Web Unlocker...`);
  try {
    const resp = await fetch('https://api.brightdata.com/request', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${BRIGHT_DATA_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ zone: 'web_unlocker', url, format: 'raw' }),
      signal: AbortSignal.timeout(30000),
    });

    if (!resp.ok) {
      console.log(`[bright-data] HTTP ${resp.status}`);
      return null;
    }

    const html = await resp.text();
    if (!html || html.length < 100) {
      console.log(`[bright-data] Empty response (${html.length} chars)`);
      return null;
    }

    // Extract title from HTML
    const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
    const title = titleMatch ? titleMatch[1].trim() : '';

    // Readability strips nav/ads/scripts, then Turndown converts to markdown.
    // Fall back to SSR extraction only when Readability + Turndown produce empty/short output.
    const { md, title: articleTitle } = htmlToMarkdown(html, url);
    const finalTitle = articleTitle || title;
    if (md.length >= 200) {
      console.log(`[bright-data] Success: ${md.length} chars`);
      return { content: md.slice(0, MAX_READ_CONTENT), title: finalTitle, brightData: true };
    }

    // Readability + Turndown empty — try SSR hydration data from script tags
    const ssrContent = extractSSRData(html);
    if (ssrContent) {
      console.log(`[bright-data] SSR fallback: ${ssrContent.length} chars`);
      return { content: ssrContent.slice(0, MAX_READ_CONTENT), title: finalTitle, brightData: true, ssr: true };
    }

    // Return whatever we got
    console.log(`[bright-data] Thin content: ${md.length} chars`);
    return { content: md.slice(0, MAX_READ_CONTENT), title, brightData: true };
  } catch (e) {
    console.log(`[bright-data] Error: ${e.message}`);
    return null;
  }
}

/** Fingerprint generator — creates realistic browser fingerprints per context. */
const fingerprintGenerator = new FingerprintGenerator();
const fingerprintInjector = new FingerprintInjector();

/**
 * Pick a random OS weighted by real-world desktop traffic distribution.
 * Windows ~73%, macOS ~16%, Linux ~3% — but we bump Linux slightly since
 * the container runs on Linux and some signals may leak.
 */
function randomOS() {
  const r = Math.random();
  if (r < 0.70) return 'windows';
  if (r < 0.90) return 'macos';
  return 'linux';
}

/** Stealth launch args — reduce headless detection surface. */
const STEALTH_ARGS = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-dev-shm-usage',
  '--disable-blink-features=AutomationControlled',
  '--disable-features=AutomationControlled',
  '--window-size=1920,1080',
];

/**
 * Stealth init script injected into every new context.
 * Fixes: navigator.webdriver, window.chrome, navigator.plugins, WebGL renderer,
 * performance.memory, Permissions API, iframe consistency.
 */
const STEALTH_INIT_SCRIPT = `
  // 1. Remove navigator.webdriver — delete first, then redefine
  delete Object.getPrototypeOf(navigator).webdriver;
  Object.defineProperty(navigator, 'webdriver', { get: () => false, configurable: true });

  // 2. Inject window.chrome object (headless Chromium lacks it)
  if (!window.chrome) {
    window.chrome = {
      app: { isInstalled: false, InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' }, RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' } },
      runtime: {
        onMessage: { addListener: () => {}, removeListener: () => {} },
        sendMessage: () => {},
        connect: () => ({ onMessage: { addListener: () => {} }, postMessage: () => {} }),
        PlatformOs: { MAC: 'mac', WIN: 'win', ANDROID: 'android', CROS: 'cros', LINUX: 'linux', OPENBSD: 'openbsd' },
        PlatformArch: { ARM: 'arm', X86_32: 'x86-32', X86_64: 'x86-64', MIPS: 'mips', MIPS64: 'mips64' },
        PlatformNaclArch: { ARM: 'arm', X86_32: 'x86-32', X86_64: 'x86-64', MIPS: 'mips', MIPS64: 'mips64' },
        RequestUpdateCheckStatus: { THROTTLED: 'throttled', NO_UPDATE: 'no_update', UPDATE_AVAILABLE: 'update_available' },
        OnInstalledReason: { INSTALL: 'install', UPDATE: 'update', CHROME_UPDATE: 'chrome_update', SHARED_MODULE_UPDATE: 'shared_module_update' },
        OnRestartRequiredReason: { APP_UPDATE: 'app_update', OS_UPDATE: 'os_update', PERIODIC: 'periodic' },
      },
      loadTimes: () => ({}),
      csi: () => ({}),
    };
  }

  // 3. Fake navigator.plugins (headless has 0, real Chrome has 5)
  const fakePlugins = [
    { name: 'Chrome PDF Plugin', filename: 'internal-pdf-viewer', description: 'Portable Document Format' },
    { name: 'Chrome PDF Viewer', filename: 'mhjfbmdgcfjbbpaeojofohoefgiehjai', description: '' },
    { name: 'Chromium PDF Viewer', filename: 'internal-pdf-viewer', description: '' },
    { name: 'Microsoft Edge PDF Viewer', filename: 'internal-pdf-viewer', description: '' },
    { name: 'WebKit built-in PDF', filename: 'internal-pdf-viewer', description: '' },
  ];
  const pluginArray = Object.create(PluginArray.prototype);
  fakePlugins.forEach((p, i) => {
    const plugin = Object.create(Plugin.prototype);
    Object.defineProperties(plugin, {
      name: { value: p.name, enumerable: true },
      filename: { value: p.filename, enumerable: true },
      description: { value: p.description, enumerable: true },
      length: { value: 1, enumerable: true },
    });
    Object.defineProperty(pluginArray, i, { value: plugin, enumerable: true });
  });
  Object.defineProperty(pluginArray, 'length', { value: fakePlugins.length, enumerable: true });
  Object.defineProperty(pluginArray, 'refresh', { value: () => {} });
  Object.defineProperty(navigator, 'plugins', { get: () => pluginArray });

  // 4. Spoof WebGL renderer to hide SwiftShader
  const origGetParameter = WebGLRenderingContext.prototype.getParameter;
  WebGLRenderingContext.prototype.getParameter = function(param) {
    if (param === 0x9245) return 'Google Inc. (NVIDIA)'; // UNMASKED_VENDOR_WEBGL
    if (param === 0x9246) return 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1650 Direct3D11 vs_5_0 ps_5_0, D3D11)'; // UNMASKED_RENDERER_WEBGL
    return origGetParameter.call(this, param);
  };
  if (typeof WebGL2RenderingContext !== 'undefined') {
    const origGetParameter2 = WebGL2RenderingContext.prototype.getParameter;
    WebGL2RenderingContext.prototype.getParameter = function(param) {
      if (param === 0x9245) return 'Google Inc. (NVIDIA)';
      if (param === 0x9246) return 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1650 Direct3D11 vs_5_0 ps_5_0, D3D11)';
      return origGetParameter2.call(this, param);
    };
  }

  // 5. Fix Permissions API (headless leaks via notification permission state)
  const origQuery = Permissions.prototype.query;
  Permissions.prototype.query = function(desc) {
    if (desc.name === 'notifications') {
      return Promise.resolve({ state: Notification.permission, onchange: null });
    }
    return origQuery.call(this, desc);
  };

  // 6. Fake performance.memory (Chrome-only API, missing in headless)
  if (!performance.memory) {
    Object.defineProperty(performance, 'memory', {
      get: () => ({
        jsHeapSizeLimit: 2172649472,
        totalJSHeapSize: 35839900,
        usedJSHeapSize: 23028516,
      }),
      configurable: true,
    });
  }

`;

/** Known anti-bot / CAPTCHA markers in page content. */
const BLOCKED_MARKERS = [
  'cf-browser-verification',
  'challenge-platform',
  'captcha',
  'Access Denied',
  'Just a moment',
  'Checking your browser',
  'Please verify you are a human',
  'Pardon Our Interruption',
  'security verification',
  'verifies you are not a bot',
  'verify you are human',
  'verifying that you',
  'real person',
  'not a bot',
  'not a robot',
  'security service to protect',
  'help us protect',
  'press & hold',
  'perimeterx',
  'px-captcha',
  'blocked',
  'Attention Required',
  'continue shopping',
  'click the button below',
  'unusual traffic',
  'automated access',
];

/**
 * Detect if a page response looks blocked (anti-bot, CAPTCHA, empty shell).
 * Pass title to distinguish genuinely small pages (example.com) from blocked ones.
 */
function isBlocked(content, title = '') {
  const lower = (content || '').toLowerCase();
  // Check for anti-bot markers first
  if (BLOCKED_MARKERS.some(marker => lower.includes(marker.toLowerCase()))) return true;
  // No content at all = definitely blocked
  if (!content || content.length < 50) return true;
  // Content that's just empty groups/items with no real text (JS shell with no real data)
  const stripped = content.replace(/[-:\s\d]/g, '').replace(/(group|items|showing|region|list|text|word|search|results|map|heading)/gi, '');
  if (stripped.length < 50) return true;
  // Very short content = likely blocked (JS-heavy page that didn't render)
  // Even pages with a valid title can be blocked shells
  if (content.length < 200) return true;
  return false;
}

// ─── Block Classification ─────────────────────────────────────────────────────

/** CAPTCHA markers in page content (subset of BLOCKED_MARKERS). */
const CAPTCHA_CONTENT_MARKERS = [
  'captcha', 'verify you are a human', 'challenge-platform',
  'cf-browser-verification', 'please verify',
];

/** Login/auth markers in page content. */
const LOGIN_CONTENT_MARKERS = [
  'sign in', 'log in', 'login', 'enter your password',
  'enter your email', 'create an account', 'forgot password',
  'single sign-on', 'sso', 'authenticate',
];

/**
 * Classify a block by inspecting the live page DOM.
 * Returns null if page is not blocked, or { type, domain, details }.
 *
 * Types:
 *   'captcha'  — CAPTCHA challenge (reCAPTCHA, hCaptcha, Turnstile)
 *   'login'    — login/auth form requiring credentials
 *   'anti_bot' — generic anti-bot wall (Cloudflare "Just a moment", etc.)
 */
async function classifyBlock(page) {
  try {
    const result = await page.evaluate(() => {
      const lower = (document.body?.innerText || '').toLowerCase();
      const url = location.href;
      const domain = location.hostname;

      // ── CAPTCHA detection (highest priority — often overlays login pages)
      const hasCaptchaWidget =
        !!document.querySelector('.g-recaptcha, [data-sitekey], #g-recaptcha-response') ||
        !!document.querySelector('.h-captcha, [data-hcaptcha-sitekey]') ||
        !!document.querySelector('.cf-turnstile, [data-turnstile-sitekey], input[name="cf-turnstile-response"]') ||
        !!document.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="challenges.cloudflare"]');
      if (hasCaptchaWidget) {
        const captchaType =
          document.querySelector('.g-recaptcha, [data-sitekey]:not(.h-captcha):not(.cf-turnstile), iframe[src*="recaptcha"]') ? 'reCAPTCHA' :
          document.querySelector('.h-captcha, [data-hcaptcha-sitekey], iframe[src*="hcaptcha"]') ? 'hCaptcha' :
          'Cloudflare Turnstile';
        return { type: 'captcha', domain, details: `${captchaType} widget detected` };
      }

      // ── Login detection
      const passwordInputs = document.querySelectorAll('input[type="password"]');
      const loginForms = document.querySelectorAll(
        'form[action*="login"], form[action*="signin"], form[action*="sign-in"], ' +
        'form[action*="auth"], form[action*="session"], form[action*="account"]'
      );
      const oauthButtons = document.querySelectorAll(
        '[class*="google-sign"], [class*="oauth"], [data-provider], ' +
        'a[href*="accounts.google.com/o/oauth"], a[href*="github.com/login/oauth"], ' +
        'a[href*="appleid.apple.com/auth"], button[class*="social-login"]'
      );
      const hasLoginMarker = [
        'sign in', 'log in', 'enter your password', 'enter your email',
        'forgot password', 'single sign-on',
      ].some(m => lower.includes(m));

      if (passwordInputs.length > 0 || loginForms.length > 0 || (oauthButtons.length > 0 && hasLoginMarker)) {
        const details = [
          passwordInputs.length > 0 && 'password field',
          loginForms.length > 0 && 'login form',
          oauthButtons.length > 0 && 'OAuth buttons',
        ].filter(Boolean).join(' + ');
        return { type: 'login', domain, details };
      }

      // ── Anti-bot detection (Cloudflare interstitial, access denied, etc.)
      const antiBot = [
        'just a moment', 'checking your browser', 'attention required',
        'access denied', 'pardon our interruption', 'blocked',
      ].some(m => lower.includes(m));
      // Also check for Cloudflare challenge scripts
      const hasChallengeScript = !!document.querySelector(
        'script[src*="challenge-platform"], #challenge-running, #cf-wrapper'
      );
      if (antiBot || hasChallengeScript) {
        return { type: 'anti_bot', domain, details: 'Anti-bot challenge page' };
      }

      // ── Empty shell (JS-rendered page that didn't load)
      const text = (document.body?.innerText || '').trim();
      if (text.length < 50) {
        return { type: 'anti_bot', domain, details: 'Empty page (JS shell or blocked)' };
      }

      return null;
    });
    return result;
  } catch {
    return null;
  }
}

/** Parse proxy URL into Playwright proxy config with separate username/password. */
function parseProxyUrl(proxyUrl) {
  try {
    const parsed = new URL(proxyUrl);
    const config = {
      server: `${parsed.protocol}//${parsed.hostname}:${parsed.port}`,
    };
    if (parsed.username) config.username = decodeURIComponent(parsed.username);
    if (parsed.password) config.password = decodeURIComponent(parsed.password);
    return config;
  } catch {
    // Fallback: treat as server-only
    return { server: proxyUrl };
  }
}

/** Get or launch the proxy browser (lazy — only created on first blocked request). */
async function getProxyBrowser() {
  if (!RESIDENTIAL_PROXY_URL) return null;
  if (proxyBrowser && proxyBrowser.isConnected()) return proxyBrowser;
  const proxyConfig = parseProxyUrl(RESIDENTIAL_PROXY_URL);
  console.log(`Launching proxy browser with residential proxy (${proxyConfig.server})...`);
  proxyBrowser = await chromium.launch({
    args: STEALTH_ARGS,
    proxy: proxyConfig,
  });
  console.log(`Proxy browser launched: ${proxyBrowser.version()}`);
  return proxyBrowser;
}


/** Create a new browser context with injected fingerprint. Uses proxy browser if useProxy is true. */
async function createContext(options = {}, useProxy = false) {
  const b = useProxy ? await getProxyBrowser() : browser;
  const target = b || browser;
  const os = randomOS();
  const { fingerprint, headers } = fingerprintGenerator.getFingerprint({
    browsers: ['chrome'],
    operatingSystems: [os],
    devices: ['desktop'],
    locales: ['en-US'],
  });
  const context = await target.newContext({
    ...DEFAULT_CONTEXT_OPTIONS,
    userAgent: fingerprint.navigator.userAgent,
    viewport: { width: fingerprint.screen.width, height: fingerprint.screen.height },
    extraHTTPHeaders: { 'accept-language': headers['accept-language'] || 'en-US,en;q=0.9' },
    ...options,
  });
  await fingerprintInjector.attachFingerprintToPlaywright(context, { fingerprint, headers });
  await context.addInitScript(STEALTH_INIT_SCRIPT);
  return context;
}

// ─── Stateless Navigate Cache ────────────────────────────────────────────────
// Prevents re-fetching the same URL within a short window (e.g., bot re-requesting books.toscrape.com)
const navigateCache = new Map(); // url -> { result, timestamp }
const NAVIGATE_CACHE_TTL_MS = 120_000; // 2 minutes

function getCachedNavigate(url) {
  const entry = navigateCache.get(url);
  if (entry && (Date.now() - entry.timestamp) < NAVIGATE_CACHE_TTL_MS) {
    return entry.result;
  }
  navigateCache.delete(url);
  return null;
}

function setCachedNavigate(url, result) {
  navigateCache.set(url, { result, timestamp: Date.now() });
  // Evict old entries
  if (navigateCache.size > 50) {
    const now = Date.now();
    for (const [key, val] of navigateCache) {
      if (now - val.timestamp > NAVIGATE_CACHE_TTL_MS) navigateCache.delete(key);
    }
  }
}

// ─── Cross-endpoint URL dedup ────────────────────────────────────────────────
// Tracks every successful URL fetch across ALL endpoints (/read, /navigate, /proxy).
// When a model tries the same URL via a different endpoint, returns the cached
// result immediately with a firm hint — prevents endpoint-hopping loops.
const urlFetchLog = new Map(); // normalized url -> { result, endpoint, timestamp }
const URL_FETCH_LOG_TTL_MS = 120_000; // 2 minutes

function logUrlFetch(url, endpoint, result) {
  const key = url.replace(/\/$/, '');
  // Only log successful fetches with real content — never log errors/blocks.
  // Logging errors causes the bot to be permanently blocked from retrying a URL
  // that failed due to transient issues (sidecar crash, timeout, temporary block).
  const hasContent = (result.content?.length || result.contentSize || 0) >= 100;
  if (!hasContent) return;

  const existing = urlFetchLog.get(key);
  const newSize = result.content?.length || result.contentSize || 0;
  const existingSize = existing?.result?.content?.length || existing?.result?.contentSize || 0;
  // Upgrade: bigger content wins
  if (!existing || newSize > existingSize) {
    urlFetchLog.set(key, { result, endpoint, timestamp: Date.now() });
  }
  // Evict old entries
  if (urlFetchLog.size > 50) {
    const now = Date.now();
    for (const [k, v] of urlFetchLog) {
      if (now - v.timestamp > URL_FETCH_LOG_TTL_MS) urlFetchLog.delete(k);
    }
  }
}

function getUrlFetchLog(url, currentEndpoint) {
  const key = url.replace(/\/$/, '');
  const entry = urlFetchLog.get(key);
  if (!entry || (Date.now() - entry.timestamp) > URL_FETCH_LOG_TTL_MS) {
    urlFetchLog.delete(key);
    return null;
  }
  // Only block if a DIFFERENT endpoint already fetched this URL
  if (entry.endpoint === currentEndpoint) return null;
  return entry;
}

// ─── API Response Capture ────────────────────────────────────────────────────

/**
 * URL patterns that indicate config/tracking/consent responses — not user-facing data.
 * These are always filtered out from apiData to avoid polluting the LLM context.
 */
const API_JUNK_PATTERNS = [
  /cookie/i, /consent/i, /config\.json/i, /locali[sz]/i, /i18n/i, /translations?/i,
  /analytics/i, /tracking/i, /telemetry/i, /beacon/i, /pixel/i, /log[gs]?\.json/i,
  /sentry/i, /datadog/i, /newrelic/i, /hotjar/i, /optimizely/i,
  /manifest\.json/i, /sw\.js/i, /service.worker/i,
  /fonts?\//i, /recaptcha/i, /captcha/i, /challenge/i,
  /geolocation/i, /geo\.json/i, /ipinfo/i,
  /auth.*token/i, /session.*init/i, /csrf/i,
  /feature.flag/i, /experiment/i, /ab.test/i, /variant/i,
];

/**
 * Top-level keys that signal config/infra payloads, not user data.
 */
const API_JUNK_KEYS = new Set([
  'cookiespaenabled', 'cookiesamesiteenabled', 'cookiev2cspenabled', 'domaindata',
  'commondata', 'ntfyconfig', 'optanondatajson', 'geolocationurl', 'ruleset',
  'multivarianttestingenabled', 'scripttype', 'mobilesdk', 'skipgeolocation',
  'iabdata', 'iabv2data',
]);

const API_CAPTURE_MIN_SIZE = 500;
const API_CAPTURE_MAX_ITEMS = 8;
const API_CAPTURE_MAX_BODY = 50_000; // skip responses larger than 50K raw

/**
 * Attach a response listener to a page that captures useful JSON API responses.
 * Filters out config/tracking/consent junk and caps individual response size.
 */
function attachApiCapture(page, store) {
  page.on('response', async (response) => {
    try {
      const resUrl = response.url();
      const contentType = response.headers()['content-type'] || '';
      const status = response.status();

      if (status < 200 || status >= 300) return;
      if (!contentType.includes('application/json')) return;

      // Filter out junk URLs
      if (API_JUNK_PATTERNS.some(p => p.test(resUrl))) return;

      const body = await response.text().catch(() => '');
      if (body.length < API_CAPTURE_MIN_SIZE || body.length > API_CAPTURE_MAX_BODY) return;

      // Quick structural check — skip config objects with known junk keys
      try {
        const parsed = JSON.parse(body);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const keys = Object.keys(parsed).map(k => k.toLowerCase());
          const junkKeyCount = keys.filter(k => API_JUNK_KEYS.has(k)).length;
          if (junkKeyCount >= 2) return; // likely a config payload
        }
      } catch {
        return; // not valid JSON
      }

      store.push({
        url: resUrl.split('?')[0].slice(-80),
        size: body.length,
        body,
      });
      if (store.length > API_CAPTURE_MAX_ITEMS) {
        store.shift();
      }
    } catch {
      // Response may be detached — ignore
    }
  });
}

/** Max total size for apiData in a response (compacted JSON). */
const API_DATA_MAX_TOTAL = 8000;

/**
 * Compact captured API responses into apiData for the LLM.
 * Filters, compacts, and enforces a total size budget.
 */
function buildApiData(capturedResponses) {
  if (capturedResponses.length === 0) return undefined;

  const compacted = [];
  let totalSize = 0;

  for (const r of capturedResponses) {
    if (totalSize >= API_DATA_MAX_TOTAL) break;
    try {
      const parsed = JSON.parse(r.body);
      const compact = compactJson(parsed);
      const str = JSON.stringify(compact);
      if (str.length <= 50) continue; // too small to be useful

      // Trim to fit within budget
      const remaining = API_DATA_MAX_TOTAL - totalSize;
      if (str.length > remaining) {
        // Truncate the stringified JSON
        compacted.push({ url: r.url, data: str.slice(0, remaining) + '...(truncated)' });
        totalSize += remaining;
      } else {
        compacted.push({ url: r.url, data: compact });
        totalSize += str.length;
      }
    } catch {
      // skip unparseable
    }
  }

  return compacted.length > 0 ? compacted : undefined;
}

// ─── Interactive Session Management ──────────────────────────────────────────

const MAX_SESSIONS = 20;
const SESSION_IDLE_TIMEOUT_MS = 2 * 60 * 1000;  // 2 minutes
const SESSION_MAX_AGE_MS = 30 * 60 * 1000;       // 30 minutes

/**
 * Session store: persistent browser contexts keyed by sessionId.
 * Each session holds a BrowserContext, pages, element refs, and timestamps.
 * @type {Map<string, { context: import('playwright').BrowserContext, pages: import('playwright').Page[], elementRefs: Map<string, {role: string, name: string}>, lastContent: string|null, lastContentFormat: string|null, lastRawSnapshot: string|null, lastActivity: number, createdAt: number }>}
 */
const sessions = new Map();

/** Get or create a session. Returns { session, isNew }. */
async function getOrCreateSession(sessionId) {
  if (sessions.has(sessionId)) {
    const session = sessions.get(sessionId);
    session.lastActivity = Date.now();
    return { session, isNew: false };
  }

  // Close stale sessions (>60s idle) to prevent old conversations from blocking new ones
  const now = Date.now();
  for (const [id, s] of sessions) {
    if (now - s.lastActivity > 60_000) {
      await closeSession(id);
    }
  }

  // Evict if at capacity (LRU — remove oldest lastActivity)
  if (sessions.size >= MAX_SESSIONS) {
    let oldestId = null;
    let oldestTime = Infinity;
    for (const [id, s] of sessions) {
      if (s.lastActivity < oldestTime) {
        oldestTime = s.lastActivity;
        oldestId = id;
      }
    }
    if (oldestId) await closeSession(oldestId);
  }

  // Restore saved cookies/localStorage if available
  const storagePath = join(STORAGE_DIR, `${sessionId}.json`);
  let storageState;
  try {
    const data = await readFile(storagePath, 'utf-8');
    storageState = JSON.parse(data);
  } catch {
    // No saved state — start fresh
  }

  const os = randomOS();
  const { fingerprint, headers } = fingerprintGenerator.getFingerprint({
    browsers: ['chrome'],
    operatingSystems: [os],
    devices: ['desktop'],
    locales: ['en-US'],
  });
  const context = await browser.newContext({
    ...DEFAULT_CONTEXT_OPTIONS,
    userAgent: fingerprint.navigator.userAgent,
    viewport: { width: fingerprint.screen.width, height: fingerprint.screen.height },
    extraHTTPHeaders: { 'accept-language': headers['accept-language'] || 'en-US,en;q=0.9' },
    ...(storageState ? { storageState } : {}),
  });
  await fingerprintInjector.attachFingerprintToPlaywright(context, { fingerprint, headers });
  await context.addInitScript(STEALTH_INIT_SCRIPT);
  const page = await context.newPage();
  const session = {
    context,
    pages: [page],
    elementRefs: new Map(),
    lastContent: null,
    lastContentFormat: null,
    lastRawSnapshot: null,
    lastActivity: Date.now(),
    createdAt: Date.now(),
    visitedUrls: new Map(), // url → visit count
    useProxy: false, // set to true if rebuilt via residential proxy
    storageState: storageState || null,
    apiResponses: [], // captured XHR/fetch JSON responses
  };

  // Capture XHR/fetch JSON responses — these contain the structured data that
  // JS-heavy pages (Google Flights, Amazon, Airbnb) load dynamically.
  attachApiCapture(page, session.apiResponses);

  // Handle popups/new tabs (OAuth flows, target="_blank" links)
  context.on('page', (newPage) => {
    session.pages.push(newPage);
    newPage.once('close', () => {
      session.pages = session.pages.filter(p => p !== newPage);
    });
  });

  sessions.set(sessionId, session);
  return { session, isNew: true };
}

/** Close and clean up a session. Auto-saves cookies/localStorage to disk. */
async function closeSession(sessionId) {
  const session = sessions.get(sessionId);
  if (!session) return false;
  sessions.delete(sessionId);
  // Save storage state (cookies + localStorage) for future sessions
  try {
    const state = await session.context.storageState();
    if (state.cookies.length > 0 || state.origins.length > 0) {
      const storagePath = join(STORAGE_DIR, `${sessionId}.json`);
      await writeFile(storagePath, JSON.stringify(state), 'utf-8');
    }
  } catch {
    // Best-effort — don't fail the close
  }
  try { await session.context.close(); } catch {}
  return true;
}

/** Periodic cleanup of idle/expired sessions. */
function cleanupSessions() {
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (now - session.lastActivity > SESSION_IDLE_TIMEOUT_MS ||
        now - session.createdAt > SESSION_MAX_AGE_MS) {
      closeSession(id);
    }
  }
}

/** Get the active page for a session (last page in the list). */
function getActivePage(session) {
  return session.pages[session.pages.length - 1];
}

/** Authenticate request. Returns true if valid. */
function authenticate(req, res) {
  if (!TOKEN) return true; // no token configured = open (dev only)
  const auth = req.headers['authorization'] || '';
  if (auth === `Bearer ${TOKEN}`) return true;
  res.writeHead(401, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Unauthorized' }));
  return false;
}

/** Read request body as JSON. Handles double-stringified bodies
 * (some models send body as a JSON string instead of object). */
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString().trim();
        let parsed = raw ? JSON.parse(raw) : {};
        // Unwrap double-stringified JSON (e.g. body sent as string instead of object)
        if (typeof parsed === 'string') {
          try { parsed = JSON.parse(parsed); } catch {}
        }
        resolve(parsed);
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

/** Acquire a concurrency slot. Returns false if at capacity. */
function acquireSlot() {
  if (activeSessions >= MAX_CONCURRENT) return false;
  activeSessions++;
  return true;
}

function releaseSlot() {
  activeSessions = Math.max(0, activeSessions - 1);
}

/** Default context options: US English locale to avoid geo-specific consent walls. */
const DEFAULT_CONTEXT_OPTIONS = {
  locale: 'en-US',
  timezoneId: 'America/New_York',
};

/** Fallback User-Agents for non-browser HTTP requests (e.g. /proxy raw fetch). */
const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
];
const DEFAULT_USER_AGENT = USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];

/** Try to dismiss cookie consent dialogs (best-effort, non-blocking). */
async function dismissConsent(page) {
  for (const sel of CONSENT_SELECTORS) {
    try {
      const btn = await page.$(sel);
      if (btn && (await btn.isVisible())) {
        await btn.click();
        await page.waitForTimeout(500);
        return;
      }
    } catch {
      // ignore — selector didn't match or page navigated
    }
  }
}

/** Max content size for page content (chars).
 * 12K balances completeness (fewer "...and N more items" truncations)
 * against context budget (~126K chars per turn with 15 iterations). */
const MAX_TEXT_CONTENT = 12_000;

/** Max content size for /read endpoint. */
const MAX_READ_CONTENT = 12_000;
/**
 * Clean extracted text: decode HTML entities, strip residual tags,
 * collapse whitespace, remove common boilerplate patterns.
 */
function cleanText(text) {
  return text
    .replace(/<[^>]+>/g, ' ')           // residual HTML tags
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#\d+;/g, '')
    .replace(/\t+/g, ' ')               // tabs → space
    .replace(/ {2,}/g, ' ')             // collapse spaces
    .replace(/\n{3,}/g, '\n\n')         // collapse blank lines
    .replace(/^[ \t]+$/gm, '')          // blank lines with spaces
    .replace(/^Please fill out this field\.?\s*$/gm, '')  // browser validation tooltips
    .replace(/^(Sign in|Log in|Subscribe|GET THE MAGAZINE)\s*$/gim, '') // CTA text
    .replace(/^(GO|Search|Search the site)\s*$/gim, '') // search button/label text
    .trim();
}

/**
 * Extract a subtree from an indented YAML-like a11y snapshot by role name.
 * Returns the content inside the matched role block (children only),
 * or null if the role isn't found.
 */
function extractSubtree(snapshot, roleName, { onlySingleton = false } = {}) {
  const lines = snapshot.split('\n');
  const matches = [];

  // Find all occurrences of this role
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(new RegExp(`^(\\s*)- ${roleName}`));
    if (match) {
      matches.push({ idx: i, indent: match[1].length });
    }
  }

  if (matches.length === 0) return null;

  // If onlySingleton: only extract when there's exactly ONE instance at the
  // shallowest indent level. Multiple siblings = cards/items, not a wrapper.
  let target;
  if (onlySingleton) {
    const minIndent = Math.min(...matches.map(m => m.indent));
    const atMinIndent = matches.filter(m => m.indent === minIndent);
    if (atMinIndent.length !== 1) return null; // multiple articles = cards, skip
    target = atMinIndent[0];
  } else {
    target = matches[0];
  }

  // Collect all lines belonging to this subtree (deeper indentation)
  const result = [];
  for (let i = target.idx + 1; i < lines.length; i++) {
    const lineIndent = lines[i].match(/^(\s*)/)[1].length;
    if (lines[i].trim() === '') { result.push(''); continue; }
    if (lineIndent <= target.indent) break; // back to same or higher level
    result.push(lines[i]);
  }
  return result.length > 0 ? result.join('\n') : null;
}

/**
 * Strip sections by heading text — removes everything from the heading line
 * to the next heading at the same or higher level. Useful for stripping
 * "References", "See also", "External links", "Contents" on Wikipedia etc.
 */

/** Roles whose entire subtrees are page chrome — strip completely. */
const CHROME_ROLES = ['banner', 'navigation', 'contentinfo', 'complementary'];

/**
 * Interactive roles — the bot can only READ pages, not click/type.
 * All interactive elements are noise. Strip these as subtrees so their
 * children (icons, labels inside buttons) are also removed.
 */
const INTERACTIVE_ROLES = [
  'search', 'form',                          // form containers
  'button', 'textbox', 'searchbox', 'combobox', // inputs
  'checkbox', 'radio', 'switch',             // toggles
  'slider', 'spinbutton',                    // range inputs
  'menubar', 'menu', 'menuitem',             // menus
  'toolbar', 'tablist',                      // toolbars/tabs
  'dialog',                                  // modals/popups
];

/** Patterns for noise nodes to remove (line-level). */
const NOISE_PATTERNS = [
  /^\s*- img\s*$/,                           // nameless images (icons, decorations)
  /^\s*- img ".*"$/,                         // named images (redundant when inside a link with same name)
  /^\s*-\s*'img ".*"'$/,                    // named images with single-quote wrapper
  /^\s*- separator\s*$/,                     // decorative separators
  /^\s*- presentation\s*$/,                  // presentation-only nodes
  /^\s*- none\s*$/,                          // no role
  /^\s*- link "Skip to .*"/i,               // skip-to-content links
  /^\s*- link "Visit .* homepage"/i,         // "Visit X's homepage"
  /^\s*- link "Visit .*'s (Facebook|Instagram|Pinterest|TikTok|YouTube|Twitter|Flipboard|LinkedIn)"/i,
  /^\s*- text: Follow Us\s*$/i,             // social follow CTAs
  /^\s*- text: [•|]\s*$/,                   // separator characters (•, |)
  /^\s*- paragraph: "\d+"\s*$/,              // vote counts wrapped in paragraph
  /^\s*- alert:\s*$/,                        // alert containers (e.g., site warnings)
  /^\s*- paragraph:\s+$/,                    // empty/whitespace-only paragraphs
  /^\s*- paragraph:[\s\uf005]+$/,            // star rating paragraphs (unicode stars)
  /^\s*- paragraph:.*\uf00c\s*In stock\s*$/, // "In stock" availability (noise)
  /^\s*- strong: Warning!\s*$/,              // warning labels
  /^\s*- text: This is a demo website.*$/,   // demo site disclaimers
];

/**
 * Compact an accessibility tree snapshot aggressively:
 * 1. Extract main/article content subtree if present (skip all chrome)
 * 2. Strip banner, navigation, contentinfo, complementary subtrees
 * 3. Remove nameless images, separators, search boxes, social links
 * 4. Collapse redundant nesting (link "X" > text: X → link "X")
 * 5. Truncate long repeated lists (show first 10 + count)
 */
function compactA11yTree(snapshot) {
  // Step 0: Try to extract just the main content area
  const mainContent = extractSubtree(snapshot, 'main') ?? extractSubtree(snapshot, 'article', { onlySingleton: true });
  let working = mainContent ?? snapshot;


  // Step 1: Strip chrome subtrees entirely (only if we didn't already extract main)
  if (!mainContent) {
    for (const role of CHROME_ROLES) {
      working = stripSubtreeByRole(working, role);
    }
  }

  // Step 1b: Strip all interactive element subtrees (bot can only read, not click)
  for (const role of INTERACTIVE_ROLES) {
    working = stripSubtreeByRole(working, role);
  }

  // Step 2: Remove noise lines
  let lines = working.split('\n');
  lines = lines.filter(line => {
    for (const pattern of NOISE_PATTERNS) {
      if (pattern.test(line)) return false;
    }
    return true;
  });

  // Step 3: Remove meaningless wrappers (generic, paragraph, empty table structures)
  lines = lines.filter(line => !/^\s*- generic:\s*$/.test(line));
  lines = lines.filter(line => !/^\s*- paragraph:\s*$/.test(line));
  lines = lines.filter(line => !/^\s*- table:\s*$/.test(line));
  lines = lines.filter(line => !/^\s*- rowgroup:\s*$/.test(line));
  lines = lines.filter(line => !/^\s*- row:\s*$/.test(line));
  lines = lines.filter(line => !/^\s*- cell:\s*$/.test(line));
  lines = lines.filter(line => !/^\s*- cell\s*$/.test(line));

  // Step 4: Collapse "link X > text: X" redundancy and shorten StaticText
  let result = lines.join('\n');
  result = result.replace(/- StaticText: /g, '- ');
  // Collapse: link "Text":\n  - text: Text  →  link "Text"
  result = result.replace(/^(\s*- link "[^"]+"):\n\s*- text: [^\n]+$/gm, '$1');

  // Step 5: Truncate repeated list items (more than 10 in a list)
  result = truncateRepeatedItems(result);

  // Step 6: Final cleanup
  result = result
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return result;
}

/**
 * Remove an entire subtree for a given role from the snapshot.
 * Handles indentation-based nesting.
 */
function stripSubtreeByRole(snapshot, roleName) {
  const lines = snapshot.split('\n');
  const result = [];
  let skipping = false;
  let skipIndent = -1;

  for (const line of lines) {
    if (skipping) {
      const indent = line.match(/^(\s*)/)[1].length;
      if (line.trim() === '' || indent > skipIndent) continue; // still in subtree
      skipping = false;
      skipIndent = -1;
    }

    const match = line.match(new RegExp(`^(\\s*)- ${roleName}`));
    if (match) {
      skipping = true;
      skipIndent = match[1].length;
      continue;
    }

    result.push(line);
  }

  return result.join('\n');
}

/**
 * Truncate repeated list items: if a list has >30 items at the same
 * indentation level, keep first 30 and add "...and N more items".
 */
function truncateRepeatedItems(text) {
  const lines = text.split('\n');
  const result = [];
  const MAX_ITEMS = 15;

  // Track consecutive listitem counts at each indent level
  let currentIndent = -1;
  let itemCount = 0;
  let skipping = false;
  let skipIndent = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const listitemMatch = line.match(/^(\s*)- listitem/);

    if (listitemMatch) {
      const indent = listitemMatch[1].length;
      if (indent === currentIndent) {
        itemCount++;
        if (itemCount > MAX_ITEMS) {
          if (!skipping) {
            skipping = true;
            skipIndent = indent;
          }
          continue;
        }
      } else {
        // New indent level — finish any pending truncation
        if (skipping) {
          result.push(' '.repeat(skipIndent) + `  ...and ${itemCount - MAX_ITEMS} more items`);
          skipping = false;
        }
        currentIndent = indent;
        itemCount = 1;
      }
    } else {
      const lineIndent = line.match(/^(\s*)/)[1].length;
      if (skipping) {
        if (line.trim() === '' || lineIndent > skipIndent) continue; // child of skipped item
        // Done skipping — emit count and continue
        result.push(' '.repeat(skipIndent) + `  ...and ${itemCount - MAX_ITEMS} more items`);
        skipping = false;
        skipIndent = -1;
        currentIndent = -1;
        itemCount = 0;
      } else if (line.trim() !== '' && lineIndent <= currentIndent) {
        // Non-listitem at same/shallower indent = left this list group, reset counter
        currentIndent = -1;
        itemCount = 0;
      }
    }

    if (!skipping) {
      result.push(line);
    }
  }

  // Handle trailing truncation
  if (skipping) {
    result.push(' '.repeat(skipIndent) + `  ...and ${itemCount - MAX_ITEMS} more items`);
  }

  return result.join('\n');
}

/**
 * Build an interactive a11y tree: keeps interactive elements, assigns [eN] refs.
 * Refs are stable across snapshots when previousRefs is provided — elements
 * matched by role+name keep their ref IDs, new elements get new IDs.
 * Returns { tree: string, elementRefs: Map<string, { role, name }> }.
 */
function compactA11yTreeInteractive(snapshot, previousRefs = null) {
  // Step 0: Try to extract main content area
  const mainContent = extractSubtree(snapshot, 'main') ?? extractSubtree(snapshot, 'article', { onlySingleton: true });
  let working = mainContent ?? snapshot;


  // Step 1: For interactive mode, extract clickable links from chrome subtrees
  // before stripping them. This preserves sidebar/nav links the bot needs to click.
  let chromeLinks = '';
  if (!mainContent) {
    for (const role of CHROME_ROLES) {
      const subtree = extractSubtree(snapshot, role);
      if (subtree) {
        const links = subtree.split('\n')
          .filter(l => /^\s*- link "/.test(l))
          .map(l => l.replace(/^\s+/, '  '))  // normalize indent
          .slice(0, 20);  // cap at 20 links per chrome section
        if (links.length > 0) {
          chromeLinks += links.join('\n') + '\n';
        }
      }
      working = stripSubtreeByRole(working, role);
    }
  } else {
    // Even with main content, grab sidebar links from complementary
    const sidebar = extractSubtree(snapshot, 'complementary');
    if (sidebar) {
      const links = sidebar.split('\n')
        .filter(l => /^\s*- link "/.test(l))
        .map(l => l.replace(/^\s+/, '  '))
        .slice(0, 20);
      if (links.length > 0) {
        chromeLinks = links.join('\n') + '\n';
      }
    }
  }

  // Append extracted chrome links at the end
  if (chromeLinks) {
    working = working + '\n- navigation links:\n' + chromeLinks;
  }

  // Step 2: Remove noise lines
  let lines = working.split('\n');
  lines = lines.filter(line => {
    for (const pattern of NOISE_PATTERNS) {
      if (pattern.test(line)) return false;
    }
    return true;
  });

  // Step 3: Remove meaningless wrappers
  lines = lines.filter(line => !/^\s*- generic:\s*$/.test(line));
  lines = lines.filter(line => !/^\s*- paragraph:\s*$/.test(line));
  lines = lines.filter(line => !/^\s*- paragraph:\s+$/.test(line));  // whitespace-only paragraphs
  lines = lines.filter(line => !/^\s*- table:\s*$/.test(line));
  lines = lines.filter(line => !/^\s*- rowgroup:\s*$/.test(line));
  lines = lines.filter(line => !/^\s*- row:\s*$/.test(line));
  lines = lines.filter(line => !/^\s*- cell:\s*$/.test(line));
  lines = lines.filter(line => !/^\s*- cell\s*$/.test(line));

  // Step 4: Collapse redundancy
  let result = lines.join('\n');
  result = result.replace(/- StaticText: /g, '- ');
  result = result.replace(/^(\s*- link "[^"]+"):\n\s*- text: [^\n]+$/gm, '$1');

  // Step 4b: Remove duplicate links with same name within a listitem
  // After image stripping, link wrappers may be childless or have only a heading duplicate.
  {
    const rlines = result.split('\n');
    const deduped = [];
    for (let i = 0; i < rlines.length; i++) {
      // Match link lines (with or without single-quote wrapper, with or without trailing colon)
      const linkMatch = rlines[i].match(/^(\s*)-\s*'?link "([^"]+)"'?\s*:?\s*$/);
      if (linkMatch) {
        const indent = linkMatch[1].length;
        const name = linkMatch[2];
        // Check if next line is a child of this link — if not, it's now childless (image was stripped)
        const nextLine = rlines[i + 1];
        const nextIndent = nextLine ? nextLine.match(/^(\s*)/)?.[1].length ?? 0 : 0;
        const isChildless = !nextLine || nextLine.trim() === '' || nextIndent <= indent;
        // Check if a heading with same name follows within 5 lines
        let hasDupeInHeading = false;
        for (let j = i + 1; j < Math.min(i + 5, rlines.length); j++) {
          if (rlines[j].includes(`heading`) && rlines[j].includes(`"${name.slice(0, 20)}`)) {
            hasDupeInHeading = true;
            break;
          }
          if (/^\s*- listitem/.test(rlines[j])) break;
        }
        if (isChildless && hasDupeInHeading) continue; // skip childless duplicate link
      }
      deduped.push(rlines[i]);
    }
    result = deduped.join('\n');
  }

  // Step 4c: Collapse heading with single child link into one line
  // "heading "Title" [level=3]:\n  - link "Title"" → "heading "Title" [level=3]"
  result = result.replace(/^(\s*-\s*'?heading "[^"]+"(?:\s*\[level=\d+\])?'?):\n\s*-\s*(?:\[e\d+\] )?'?link "[^"]+"'?\s*$/gm, '$1');

  // Step 5: Truncate repeated list items
  result = truncateRepeatedItems(result);

  // Step 6: Assign [eN] refs — stable across snapshots via role:name matching
  const elementRefs = new Map();
  const interactivePattern = new RegExp(
    `^(\\s*- )(${INTERACTIVE_ROLES.join('|')}|link)(\\s|\\b)(.*)$`
  );

  // Build reverse lookup from previous refs: "role:name" → [refId, ...]
  // Track usage counts to handle duplicates (e.g., multiple "link upvote")
  const prevByKey = new Map();
  if (previousRefs) {
    for (const [refId, ref] of previousRefs) {
      const key = `${ref.role}:${ref.name}`;
      if (!prevByKey.has(key)) prevByKey.set(key, []);
      prevByKey.get(key).push(refId);
    }
  }
  const usedPrevRefs = new Set();
  // Track next available ref number (continue from previous max)
  let nextRefNum = 0;
  if (previousRefs) {
    for (const refId of previousRefs.keys()) {
      const num = parseInt(refId.slice(1), 10);
      if (num >= nextRefNum) nextRefNum = num + 1;
    }
  }

  const finalLines = result.split('\n').map(line => {
    const match = line.match(interactivePattern);
    if (match) {
      const role = match[2];
      const nameMatch = match[0].match(/"([^"]+)"/);
      const name = nameMatch ? nameMatch[1] : '';

      // Try to reuse a previous ref ID for this role:name
      let refId;
      const key = `${role}:${name}`;
      const candidates = prevByKey.get(key);
      if (candidates) {
        const available = candidates.find(id => !usedPrevRefs.has(id));
        if (available) {
          refId = available;
          usedPrevRefs.add(refId);
        }
      }
      if (!refId) {
        refId = `e${nextRefNum++}`;
      }

      elementRefs.set(refId, { role, name });
      return `${match[1]}[${refId}] ${match[2]}${match[3]}${match[4]}`;
    }
    return line;
  });

  const tree = finalLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { tree, elementRefs };
}

/**
 * Build a Playwright locator from an element ref.
 * Uses role-based selectors for reliability.
 */
function buildLocator(page, ref) {
  const { role, name } = ref;
  if (name) {
    return page.getByRole(role, { name, exact: false });
  }
  return page.getByRole(role);
}

/**
 * Resilient page.goto — tries domcontentloaded first, falls back to commit + settle on timeout.
 * Heavy SPAs (GitHub, etc.) may not fire domcontentloaded within the timeout.
 */
async function resilientGoto(page, url, waitUntil = 'domcontentloaded') {
  try {
    return await page.goto(url, { waitUntil, timeout: TIMEOUT_MS });
  } catch (err) {
    if (err.message?.includes('Timeout') && waitUntil !== 'commit') {
      console.log(`[resilientGoto] domcontentloaded timeout for ${url}, retrying with commit + settle`);
      const response = await page.goto(url, { waitUntil: 'commit', timeout: TIMEOUT_MS });
      // Give JS a moment to render
      await page.waitForTimeout(2000);
      return response;
    }
    throw err;
  }
}

// ─── Session Endpoint Handlers ───────────────────────────────────────────────

/** POST /session/navigate — navigate within a persistent session. */
async function handleSessionNavigate(body) {
  const { sessionId = 's1', url, waitUntil = 'domcontentloaded', selector } = body;
  if (!url) throw new Error('Missing required field: url');

  // No cross-endpoint dedup for sessions — the bot needs interactive access to the page,
  // not just cached content. Dedup would skip session creation and break subsequent
  // /session/click, /session/type calls.

  const { session, isNew } = await getOrCreateSession(sessionId);
  const page = getActivePage(session);

  // Block re-navigation to URLs already visited — return cached content instead
  const normalizedUrl = url.replace(/\/$/, '');
  const visitCount = session.visitedUrls.get(normalizedUrl) || 0;
  if (visitCount >= 1) {
    session.visitedUrls.set(normalizedUrl, visitCount + 1);
    // Return cached content if we have it for this exact URL
    const currentPageUrl = page.url().replace(/\/$/, '');
    if (currentPageUrl === normalizedUrl && session.lastContent) {
      return {
        title: await page.title(),
        url: page.url(),
        content: session.lastContent,
        format: 'cached',
        hint: 'You already visited this URL. This is the SAME content from before. Extract what you need and respond. Do NOT re-navigate here again.',
      };
    }
    return {
      error: `You already visited "${url}". Use the data from your earlier response. Do NOT re-navigate to the same URL. Respond with what you have or navigate somewhere new.`,
    };
  }
  session.visitedUrls.set(normalizedUrl, visitCount + 1);

  const response = await resilientGoto(page, url, waitUntil);
  const status = response?.status() ?? 0;

  // Anti-bot blocks (403, 5xx) — escalate to Bright Data directly
  if (status === 403 || status >= 500) {
    console.log(`[bright-data] /session/navigate HTTP ${status} for ${url}, escalating to Bright Data`);
    const brightResult = await fetchViaBrightData(url);
    if (brightResult) {
      return { ...brightResult, url };
    }
  }

  // Client errors (4xx) — return immediately
  if (status >= 400) {
    return {
      title: await page.title(),
      url: page.url(),
      status,
      error: `Page returned HTTP ${status}. STOP — do NOT retry or construct alternative URLs. Tell the user what happened and respond immediately.`,
    };
  }

  await dismissConsent(page);
  if (selector) await page.waitForSelector(selector, { timeout: TIMEOUT_MS });

  // Wait for XHR/fetch responses to fire — JS-heavy pages (Google Flights, Airbnb, Amazon)
  // load data asynchronously after DOMContentLoaded. Without this wait, the snapshot
  // captures an empty shell and apiData misses the JSON responses.
  await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});

  // Check for login/CAPTCHA blocks via DOM inspection
  const block = await classifyBlock(page);
  if (block && block.type === 'login') {
    console.log(`[blocked] /session/navigate login on ${url}: ${block.details}`);
    const snapshot = await takeInteractiveSnapshot(session, page);
    snapshot.blocked = { type: block.type, domain: block.domain, details: block.details };
    snapshot.hint = 'This page requires login. Check your Composio connected accounts for this domain. If connected, use the Composio API. If not, ask the user to connect via Composio or log in manually.';
    return snapshot;
  }
  if (block && (block.type === 'captcha' || block.type === 'anti_bot')) {
    console.log(`[bright-data] /session/navigate ${block.type} on ${url}, escalating to Bright Data`);
    const brightResult = await fetchViaBrightData(url);
    if (brightResult) {
      brightResult.hint = 'Content retrieved via fallback. The interactive session is blocked — use this data directly. Do NOT retry the session for this URL.';
      return { ...brightResult, url };
    }
    const snapshot = await takeInteractiveSnapshot(session, page);
    snapshot.blocked = { type: block.type, domain: block.domain, details: block.details };
    snapshot.hint = 'Page is blocked by CAPTCHA/anti-bot and Bright Data fallback also failed. Give the user a direct link.';
    return snapshot;
  }

  // Take snapshot and check content quality (catches JS shells that pass DOM checks)
  const snapshot = await takeInteractiveSnapshot(session, page);
  const contentBlocked = (block && block.type === 'anti_bot') ||
    isBlocked(snapshot.content, snapshot.title);

  // Anti-bot or thin content → escalate to Bright Data directly (return as non-session data)
  if (contentBlocked) {
    console.log(`[bright-data] /session/navigate blocked for ${url} (content: ${(snapshot.content || '').length} chars), escalating to Bright Data`);
    const brightResult = await fetchViaBrightData(url);
    if (brightResult) {
      brightResult.hint = 'Content retrieved via fallback. The interactive session is blocked — use this data directly. Do NOT retry the session for this URL.';
      return { ...brightResult, url };
    }
    // Bright Data failed too — mark as blocked
    snapshot.blocked = { type: 'anti_bot', domain: new URL(url).hostname, details: `Blocked${BRIGHT_DATA_API_KEY ? ' — Bright Data also failed' : ''}` };
    snapshot.hint = 'Page is blocked and all fallbacks failed. STOP — do NOT retry. Give the user a direct link.';
  }

  return snapshot;
}

/** POST /session/click — click an element by ref. */
async function handleSessionClick(body) {
  const { sessionId = 's1', ref } = body;
  if (!ref) throw new Error('Missing required field: ref');

  const session = sessions.get(sessionId);
  if (!session) throw new Error(`Session "${sessionId}" not found. Call /session/navigate first.`);
  session.lastActivity = Date.now();

  const elemRef = session.elementRefs.get(ref);
  if (!elemRef) throw new Error(`Element ref "${ref}" not found. Take a new snapshot to get current refs.`);

  const page = getActivePage(session);
  const locator = buildLocator(page, elemRef);

  try {
    await locator.first().click({ timeout: 5000 });
  } catch (err) {
    // On timeout, extract the element's href and auto-navigate there
    const href = elemRef.role === 'link' ? await page.evaluate((name) => {
      const links = document.querySelectorAll('a');
      for (const a of links) {
        if (a.textContent.trim().includes(name)) return a.href;
      }
      return null;
    }, elemRef.name || '').catch(() => null) : null;

    if (href) {
      // Auto-navigate to the link target — saves a round-trip
      try {
        await resilientGoto(page, href, 'domcontentloaded');
        session.visitedUrls.set(href.replace(/\/$/, ''), 1);
        const result = await takeInteractiveSnapshot(session, page);
        result.hint = (result.hint || '') + ` (auto-navigated to ${href} after click timeout)`;
        return result;
      } catch {
        return { error: `Click failed and auto-navigation to ${href} also failed. Try /navigate with this URL directly.` };
      }
    }
    return {
      error: `Click on [${ref}] failed: ${err.message.split('\n')[0]}. Try navigating directly to the target URL. Do NOT retry the same click.`,
    };
  }
  // Wait for navigation or DOM update
  await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});

  // Check for login/CAPTCHA blocks after click (e.g. "Sign in" button, form submit)
  const block = await classifyBlock(page);
  if (block && (block.type === 'login' || block.type === 'captcha')) {
    console.log(`[blocked] /session/click ${block.type} on ${page.url()}: ${block.details}`);
    const snapshot = await takeInteractiveSnapshot(session, page);
    snapshot.blocked = {
      type: block.type,
      domain: block.domain,
      details: block.details,
    };
    snapshot.hint = block.type === 'login'
      ? 'This page requires login. Check your Composio connected accounts for this domain. If connected, use the Composio API. If not, ask the user to connect via Composio or log in manually.'
      : 'This page has a CAPTCHA. Ask the user to help solve it.';
    return snapshot;
  }

  return await takeInteractiveSnapshot(session, page);
}

/** POST /session/type — type text into an element by ref. */
async function handleSessionType(body) {
  const { sessionId = 's1', ref, text, pressEnter = false } = body;
  if (!ref) throw new Error('Missing required field: ref');
  if (text === undefined) throw new Error('Missing required field: text');

  const session = sessions.get(sessionId);
  if (!session) throw new Error(`Session "${sessionId}" not found. Call /session/navigate first.`);
  session.lastActivity = Date.now();

  const elemRef = session.elementRefs.get(ref);
  if (!elemRef) throw new Error(`Element ref "${ref}" not found. Take a new snapshot to get current refs.`);

  const page = getActivePage(session);
  const locator = buildLocator(page, elemRef);

  try {
    await locator.first().fill(text, { timeout: TIMEOUT_MS });
  } catch (err) {
    if (err.message && err.message.includes('not an <input>')) {
      // Find text input refs to suggest
      const inputRefs = [];
      for (const [refId, refData] of session.elementRefs) {
        if (refData.role === 'textbox' || refData.role === 'searchbox' || refData.role === 'combobox') {
          inputRefs.push(`[${refId}] ${refData.role}${refData.name ? ' "' + refData.name + '"' : ''}`);
        }
      }
      const suggestion = inputRefs.length > 0
        ? ` Try these input refs instead: ${inputRefs.slice(0, 5).join(', ')}`
        : '';
      return {
        error: `Element [${ref}] is not a text input — cannot type into it.${suggestion} Do NOT retry with the same ref.`,
      };
    }
    throw err;
  }

  if (pressEnter) {
    await locator.first().press('Enter');
    await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
  }

  return await takeInteractiveSnapshot(session, page);
}

/** POST /session/select — select an option from a dropdown by ref. */
async function handleSessionSelect(body) {
  const { sessionId = 's1', ref, value } = body;
  if (!ref) throw new Error('Missing required field: ref');
  if (!value) throw new Error('Missing required field: value');

  const session = sessions.get(sessionId);
  if (!session) throw new Error(`Session "${sessionId}" not found. Call /session/navigate first.`);
  session.lastActivity = Date.now();

  const elemRef = session.elementRefs.get(ref);
  if (!elemRef) throw new Error(`Element ref "${ref}" not found. Take a new snapshot to get current refs.`);

  const page = getActivePage(session);
  const locator = buildLocator(page, elemRef);

  await locator.first().selectOption(value, { timeout: TIMEOUT_MS });

  return await takeInteractiveSnapshot(session, page);
}

/** POST /session/snapshot — get current page state without navigating. */
async function handleSessionSnapshot(body) {
  const { sessionId = 's1' } = body;

  const session = sessions.get(sessionId);
  if (!session) throw new Error(`Session "${sessionId}" not found. Call /session/navigate first.`);
  session.lastActivity = Date.now();

  const page = getActivePage(session);
  return await takeInteractiveSnapshot(session, page);
}

/** POST /session/screenshot — take a screenshot of the current session page. */
async function handleSessionScreenshot(body) {
  const { sessionId = 's1', fullPage = false, selector } = body;

  const session = sessions.get(sessionId);
  if (!session) throw new Error(`Session "${sessionId}" not found. Call /session/navigate first.`);
  session.lastActivity = Date.now();

  const page = getActivePage(session);

  let screenshot;
  if (selector) {
    const element = await page.$(selector);
    screenshot = element
      ? await element.screenshot({ type: 'png' })
      : await page.screenshot({ type: 'png', fullPage });
  } else {
    screenshot = await page.screenshot({ type: 'png', fullPage });
  }

  const filename = `screenshot_${randomUUID().slice(0, 8)}.png`;
  const filepath = join(SCREENSHOTS_DIR, filename);
  await writeFile(filepath, screenshot);

  return {
    title: await page.title(),
    url: page.url(),
    file: `/screenshots/${filename}`,
    hint: 'Screenshot saved. Include the file path in your reply so the user can see it.',
  };
}

/** POST /session/tabs — list open tabs, switch active tab. */
async function handleSessionTabs(body) {
  const { sessionId = 's1', switchTo } = body;

  const session = sessions.get(sessionId);
  if (!session) throw new Error(`Session "${sessionId}" not found. Call /session/navigate first.`);
  session.lastActivity = Date.now();

  // Filter out closed pages
  session.pages = session.pages.filter(p => !p.isClosed());

  if (switchTo !== undefined) {
    if (switchTo < 0 || switchTo >= session.pages.length) {
      throw new Error(`Tab index ${switchTo} out of range (0-${session.pages.length - 1})`);
    }
    // Move target tab to end (making it "active")
    const [tab] = session.pages.splice(switchTo, 1);
    session.pages.push(tab);
    // Take snapshot of newly active tab
    return await takeInteractiveSnapshot(session, getActivePage(session));
  }

  // List all tabs
  const tabs = await Promise.all(session.pages.map(async (p, i) => ({
    index: i,
    title: await p.title().catch(() => ''),
    url: p.url(),
    active: i === session.pages.length - 1,
  })));
  return { tabs, activeTab: session.pages.length - 1 };
}

/** POST /session/wait — wait for navigation/network after an action (e.g. OAuth redirect). */
async function handleSessionWait(body) {
  const { sessionId = 's1', event = 'load', timeout = 10000 } = body;

  const session = sessions.get(sessionId);
  if (!session) throw new Error(`Session "${sessionId}" not found. Call /session/navigate first.`);
  session.lastActivity = Date.now();

  const page = getActivePage(session);
  const waitTimeout = Math.min(timeout, 15000); // hard cap at 15s

  if (event === 'navigation') {
    await page.waitForURL(/.*/, { timeout: waitTimeout }).catch(() => {});
  } else {
    await page.waitForLoadState(event, { timeout: waitTimeout }).catch(() => {});
  }

  // Safety timeout for snapshot — page may be in a broken state after proxy failures
  const snapshotPromise = takeInteractiveSnapshot(session, page);
  const timeoutPromise = new Promise((_, reject) =>
    setTimeout(() => reject(new Error('Snapshot timed out')), 10000)
  );
  try {
    return await Promise.race([snapshotPromise, timeoutPromise]);
  } catch {
    return { title: await page.title().catch(() => ''), url: page.url(), content: '', format: 'text', hint: 'Page took too long to respond. Try a different approach or URL.' };
  }
}

/** DELETE /session — close a session and free resources. */
async function handleSessionClose(body) {
  const { sessionId = 's1' } = body;
  const closed = await closeSession(sessionId);
  return { closed, sessionId };
}

/**
 * Extract headings from compacted a11y tree.
 * Returns array of { level, text } for heading lines.
 */
function extractHeadings(tree) {
  const headings = [];
  for (const line of tree.split('\n')) {
    const match = line.match(/- heading "([^"]+)"(?:\s*\[level=(\d+)\])?/);
    if (match) {
      headings.push({ level: parseInt(match[2] || '2', 10), text: match[1] });
    }
  }
  return headings;
}

/**
 * Build a compact summary from the full interactive tree.
 * Returns headings outline + interactive element refs only (~300-800 chars).
 */
function buildSummary(tree, elementRefs) {
  const headings = extractHeadings(tree);
  const lines = [];

  // Heading outline
  if (headings.length > 0) {
    lines.push('## Page outline');
    for (const h of headings.slice(0, 15)) {
      lines.push(`${'  '.repeat(Math.max(0, h.level - 1))}- ${h.text}`);
    }
    if (headings.length > 15) {
      lines.push(`  ...and ${headings.length - 15} more headings`);
    }
  }

  // Interactive elements
  if (elementRefs.size > 0) {
    lines.push('');
    lines.push('## Interactive elements');
    let count = 0;
    for (const [refId, ref] of elementRefs) {
      if (count >= 30) {
        lines.push(`...and ${elementRefs.size - 30} more elements`);
        break;
      }
      const label = ref.name ? `${ref.role} "${ref.name}"` : ref.role;
      lines.push(`[${refId}] ${label}`);
      count++;
    }
  }

  return lines.join('\n');
}

/**
 * Diff two element ref Maps. Returns { added, removed, unchanged } counts
 * and lists of added/removed elements.
 */
function diffElementRefs(oldRefs, newRefs) {
  const oldKeys = new Set();
  for (const [, ref] of oldRefs) oldKeys.add(`${ref.role}:${ref.name}`);
  const newKeys = new Set();
  for (const [, ref] of newRefs) newKeys.add(`${ref.role}:${ref.name}`);

  const added = [];
  const removed = [];
  let unchanged = 0;

  for (const [refId, ref] of newRefs) {
    const key = `${ref.role}:${ref.name}`;
    if (oldKeys.has(key)) {
      unchanged++;
    } else {
      added.push({ ref: refId, role: ref.role, name: ref.name });
    }
  }
  for (const [refId, ref] of oldRefs) {
    const key = `${ref.role}:${ref.name}`;
    if (!newKeys.has(key)) {
      removed.push({ ref: refId, role: ref.role, name: ref.name });
    }
  }

  return { added, removed, unchanged };
}

/**
 * Build a compact diff summary showing only what changed.
 */
function buildDiffSummary(diff, newElementRefs) {
  const lines = [];

  if (diff.removed.length > 0) {
    lines.push('## Removed');
    for (const el of diff.removed.slice(0, 10)) {
      const label = el.name ? `${el.role} "${el.name}"` : el.role;
      lines.push(`- ${label}`);
    }
    if (diff.removed.length > 10) lines.push(`...and ${diff.removed.length - 10} more`);
  }

  if (diff.added.length > 0) {
    lines.push('## Added');
    for (const el of diff.added.slice(0, 15)) {
      const label = el.name ? `${el.role} "${el.name}"` : el.role;
      lines.push(`[${el.ref}] ${label}`);
    }
    if (diff.added.length > 15) lines.push(`...and ${diff.added.length - 15} more`);
  }

  if (lines.length === 0) {
    lines.push('No element changes.');
  }

  return lines.join('\n');
}

/**
 * Inject visible text for elements that convey info via CSS only (invisible to a11y tree).
 *
 * Generalized approach — handles any site, not just specific patterns:
 * 1. CSS ::before/::after pseudo-element content (icons, labels, symbols)
 * 2. title attributes on elements with no visible text
 * 3. data-* attributes with semantic names (rating, score, value, count, etc.)
 * 4. Icon font elements (<i>, <span>) with no text but meaningful classes
 *
 * aria-label on non-interactive elements (like <p>, <div>) doesn't appear in the
 * Playwright a11y tree, so we inject actual text content instead.
 */
async function injectAccessibleLabels(page) {
  try {
    await page.evaluate(() => {
      const MARKER = 'data-a11y-injected';
      const NUMBER_WORDS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

      // Helper: mark element and all descendants so later passes skip them
      function markTree(el) {
        el.setAttribute(MARKER, '1');
        for (const child of el.querySelectorAll('*')) child.setAttribute(MARKER, '1');
      }

      // --- 1. Rating/score class patterns (must run FIRST to suppress icon children) ---
      // Catches: "star-rating Three", "rating-4", "stars-3of5", "score-high", etc.
      document.querySelectorAll('[class*="rating"], [class*="stars"], [class*="score"], [class*="review"]').forEach((el) => {
        if (el.hasAttribute(MARKER)) return;
        const classes = Array.from(el.classList).join(' ').toLowerCase();
        // Try to extract a number from class names (e.g., "star-rating three" → 3)
        let rating = null;
        for (const [word, num] of Object.entries(NUMBER_WORDS)) {
          if (classes.includes(word)) { rating = num; break; }
        }
        // Also try numeric patterns: "rating-4", "stars3", "rating_5"
        if (rating === null) {
          const numMatch = classes.match(/(?:rating|stars?|score)[_-]?(\d(?:\.\d)?)/);
          if (numMatch) rating = parseFloat(numMatch[1]);
        }
        if (rating !== null) {
          el.textContent = `★${rating}/5`;
          markTree(el); // mark children (icon <i> elements) so step 4 skips them
          return;
        }
        // Fallback: try data-* attributes
        const val = el.dataset.rating || el.dataset.score || el.dataset.value || el.dataset.stars;
        if (val !== undefined && val !== '' && el.textContent.trim().length === 0) {
          el.textContent = `★${val}`;
          markTree(el);
        }
      });

      // --- 2. CSS ::before/::after pseudo-element content ---
      const allElements = document.querySelectorAll('*');
      for (const el of allElements) {
        if (el.hasAttribute(MARKER)) continue;
        if (el.children.length > 3) continue;
        const text = el.textContent.trim();
        if (text.length > 20) continue;

        for (const pseudo of ['::before', '::after']) {
          const style = window.getComputedStyle(el, pseudo);
          let content = style.getPropertyValue('content');
          if (!content || content === 'none' || content === 'normal' || content === '""') continue;
          content = content.replace(/^["']|["']$/g, '');
          if (!content || content.length === 0) continue;
          if (/^[\s·•–—:|\-/\\,;.…►▸▾▼▲◄◀→←↑↓»«#\u00a0]+$/.test(content)) continue;
          if (/^[\uE000-\uF8FF\uF000-\uF0FF]+$/.test(content)) continue;
          if (text.includes(content)) continue;
          el.textContent = (text ? text + ' ' : '') + content;
          el.setAttribute(MARKER, '1');
          break;
        }
      }

      // --- 3. title attribute → visible text (non-interactive elements with no text) ---
      document.querySelectorAll('[title]').forEach((el) => {
        if (el.hasAttribute(MARKER)) return;
        const tag = el.tagName.toLowerCase();
        if (['a', 'button', 'input', 'select', 'textarea', 'img'].includes(tag)) return;
        if (el.textContent.trim().length > 0) return;
        const title = el.getAttribute('title');
        if (title && title.length > 0 && title.length < 200) {
          el.textContent = title;
          el.setAttribute(MARKER, '1');
        }
      });

      // --- 4. data-* attributes with semantic values (remaining unprocessed elements) ---
      const SEMANTIC_ATTRS = ['rating', 'score', 'value', 'count', 'stars', 'grade', 'rank',
        'price', 'cost', 'amount', 'total', 'percent', 'percentage', 'status', 'state', 'level', 'progress'];
      document.querySelectorAll('[class*="progress"], [class*="status"], [class*="level"], [class*="badge"]').forEach((el) => {
        if (el.hasAttribute(MARKER)) return;
        if (el.textContent.trim().length > 0) return;
        for (const attr of SEMANTIC_ATTRS) {
          const val = el.dataset[attr];
          if (val !== undefined && val !== '') {
            el.textContent = `${attr}: ${val}`;
            el.setAttribute(MARKER, '1');
            return;
          }
        }
      });

      // --- 5. Icon-font elements (skip if parent already handled in step 1) ---
      document.querySelectorAll('i, span.icon, span[class*="icon-"], i[class*="fa-"], i[class*="bi-"], i[class*="material-icon"]').forEach((el) => {
        if (el.hasAttribute(MARKER)) return;
        if (el.textContent.trim().length > 0) return;
        const classes = Array.from(el.classList);
        for (const cls of classes) {
          const match = cls.match(/(?:fa|bi|icon|material)[_-](.+)/);
          if (match) {
            const name = match[1].replace(/[-_]/g, ' ');
            if (['lg', 'sm', 'xs', 'fw', 'li', 'ul', 'ol', 'spin', 'pulse', 'fixed', 'stack'].includes(name)) continue;
            el.textContent = `[${name}]`;
            el.setAttribute(MARKER, '1');
            break;
          }
        }
      });
    });
  } catch {
    // Non-critical — proceed without labels
  }
}

/**
 * Take an interactive snapshot with diff detection.
 *
 * 1. If raw a11y snapshot is identical to previous → return "no_change" (~100 chars)
 * 2. If page changed but same URL + similar elements → return diff summary
 * 3. If new page or major change → return full summary
 *
 * Full content included in every navigate/click response.
 */
/** Extract top links from the current page (shared by /navigate and /session). */
async function extractPageLinks(page, baseUrl) {
  return page.evaluate((base) => {
    const links = [];
    const seen = new Set();
    const anchors = document.querySelectorAll('main a[href], article a[href], [role="main"] a[href], .content a[href]');
    const els = anchors.length > 0 ? anchors : document.querySelectorAll('a[href]');
    for (const a of els) {
      const text = a.textContent.trim().slice(0, 80);
      if (!text || text.length < 2) continue;
      try {
        const href = new URL(a.getAttribute('href'), base).href;
        if (seen.has(href) || href.startsWith('javascript:') || href.startsWith('mailto:')) continue;
        seen.add(href);
        links.push({ text, url: href });
        if (links.length >= 20) break;
      } catch { /* skip */ }
    }
    return links;
  }, baseUrl);
}

/** Extract structured items from listing/search pages (generic pattern detection). */
async function extractPageItems(page, baseUrl) {
  return page.evaluate((base) => {
    const items = [];
    // Specific selectors first (data-testid patterns, known classes)
    const specificSelectors = [
      '[data-testid*="issue"], [data-testid*="result"], [data-testid*="item"]',
      '.js-issue-row, .issue-list-item, .search-result, .repo-list-item',
    ];
    // Generic: any list item or container with a heading + link
    const genericSelectors = [
      'li:has(h3 a), li:has(h2 a), li:has(h4 a)',
      '.card:has(a), .item:has(a), .row:has(a)',
      // Repeated containers: divs with heading links (common pattern for listings)
      'div > h3 > a[href], div > h2 > a[href]',
    ];

    // Try specific first, then generic
    for (const sel of [...specificSelectors, ...genericSelectors]) {
      try {
        const els = document.querySelectorAll(sel);
        if (els.length < 2) continue;
        for (const el of els) {
          // For direct anchor selectors (h3 > a), the element IS the link
          const isLink = el.tagName === 'A';
          const link = isLink ? el : el.querySelector('a[href]');
          const titleEl = isLink ? el : (el.querySelector('h2, h3, h4, [data-testid*="title"], .title') || link);
          if (!link || !titleEl) continue;
          const title = titleEl.textContent.trim().slice(0, 120);
          if (!title) continue;
          const href = new URL(link.getAttribute('href'), base).href;
          const meta = isLink ? null : el.querySelector('time, .age, .timestamp, relative-time, [datetime]');
          // Deduplicate by URL
          if (items.some(i => i.url === href)) continue;
          items.push({
            title,
            url: href,
            ...(meta ? { date: meta.getAttribute('datetime') || meta.textContent.trim().slice(0, 30) } : {}),
          });
          if (items.length >= 10) break;
        }
        if (items.length > 0) break;
      } catch { /* selector not supported */ }
    }
    return items;
  }, baseUrl);
}

async function takeInteractiveSnapshot(session, page) {
  const title = await page.title();
  const pageUrl = page.url();

  // Inject accessible labels for CSS-only content (e.g., star ratings)
  await injectAccessibleLabels(page);

  // Take raw snapshot
  let rawSnapshot = null;
  try {
    rawSnapshot = await page.locator('body').ariaSnapshot();
    if (rawSnapshot && rawSnapshot.length <= 50) rawSnapshot = null;
  } catch {
    // Fall through to text
  }

  // Fast path: raw snapshot unchanged → skip all processing but include links as exit ramp
  if (rawSnapshot && session.lastRawSnapshot && rawSnapshot === session.lastRawSnapshot) {
    const links = await extractPageLinks(page, pageUrl);
    return {
      format: 'no_change',
      ...(links.length > 0 ? { links } : {}),
      hint: links.length > 0
        ? 'Page unchanged after click. Here are URLs you can navigate to directly instead of clicking. Use /navigate or /proxy with these URLs.'
        : 'Page unchanged. Same [eN] refs still valid.',
    };
  }

  let fullContent;
  let contentFormat;

  if (rawSnapshot) {
    const { tree, elementRefs } = compactA11yTreeInteractive(rawSnapshot, session.elementRefs);
    const oldRefs = session.elementRefs;
    session.elementRefs = elementRefs;
    fullContent = tree.slice(0, MAX_TEXT_CONTENT);
    contentFormat = 'interactive_a11y_tree';

    // Store raw snapshot for future diff
    session.lastRawSnapshot = rawSnapshot;

    // Diff path: same URL + had previous refs → return diff instead of full summary
    const urlChanged = session.lastUrl && session.lastUrl !== pageUrl;
    session.lastUrl = pageUrl;
    if (!urlChanged && oldRefs.size > 0 && session.lastContent) {
      const diff = diffElementRefs(oldRefs, elementRefs);
      const totalChanges = diff.added.length + diff.removed.length;
      const changeRatio = totalChanges / Math.max(1, oldRefs.size);

      // Store updated content for /session/read-content
      session.lastContent = fullContent;
      session.lastContentFormat = contentFormat;

      // If <30% of elements changed, return compact diff instead of full summary
      if (changeRatio < 0.3) {
        const diffSummary = buildDiffSummary(diff, elementRefs);
        return {
          title,
          url: pageUrl,
          diff: diffSummary,
          format: 'diff',
          hint: totalChanges === 0
            ? 'Content updated but same interactive elements. Same [eN] refs still valid.'
            : 'Some elements changed. Previous [eN] refs for unchanged elements still valid.',
        };
      }
    }
  }

  if (!fullContent) {
    // Text fallback
    const rawText = await page.evaluate(() => {
      const mainEl = document.querySelector('main') ?? document.querySelector('article')
        ?? document.querySelector('[role="main"]');
      if (mainEl && mainEl.innerText.trim().length > 100) {
        const cloned = mainEl.cloneNode(true);
        const stripInMain = ['nav', 'script', 'style', 'noscript', 'iframe', 'svg',
          'form', '[role="navigation"]', '[role="search"]', '.cookie-banner',
          '.sidebar', '.ad', '.ads', '.advertisement', '.social-share'];
        for (const sel of stripInMain) {
          cloned.querySelectorAll(sel).forEach(el => el.remove());
        }
        return cloned.innerText;
      }
      const removeSelectors = ['nav', 'footer', 'header', 'script', 'style', 'noscript',
        'iframe', 'svg', '[role="navigation"]', '[role="banner"]', '[role="contentinfo"]',
        '[role="complementary"]', '.cookie-banner', '.sidebar', '.ad', '.ads',
        '.advertisement', '.social-share', '.related-posts', '.comments'];
      const cloned = document.body.cloneNode(true);
      for (const sel of removeSelectors) {
        cloned.querySelectorAll(sel).forEach(el => el.remove());
      }
      return cloned.innerText;
    });
    fullContent = cleanText(rawText).slice(0, MAX_TEXT_CONTENT);
    contentFormat = 'text';
    session.elementRefs = new Map();
    session.lastRawSnapshot = null;
  }

  // Full summary path (first snapshot or major page change)
  session.lastContent = fullContent;
  session.lastContentFormat = contentFormat;
  session.lastSentFormat = null;

  // Detect empty/no-results pages and suggest better strategies
  const sessionLooksEmpty = fullContent.length < 300 || /no results|0 results|nothing found|no items|no matching/i.test(fullContent);
  let sessionEmptySuggestion = '';
  if (sessionLooksEmpty) {
    try {
      const query = new URL(pageUrl).search;
      const hasLabelFilter = /label[:%3A]/i.test(query);
      if (hasLabelFilter) {
        sessionEmptySuggestion = ' Filter by label returned no results — the label may not exist. Remove the label filter and search by text instead. Do NOT try other label variations.';
      } else {
        sessionEmptySuggestion = ' Page has very little content. Try broader search terms or search by text instead of labels/tags.';
      }
    } catch { /* not a valid URL */ }
  }

  // Extract structured items + links for direct navigation (same as stateless /navigate)
  const sessionItems = await extractPageItems(page, pageUrl);
  const sessionLinks = await extractPageLinks(page, pageUrl);

  // Include captured API responses — structured data from XHR/fetch calls.
  const apiData = buildApiData(session.apiResponses);
  if (apiData) session.apiResponses = []; // clear after including

  // Build hint based on what we found
  let sessionHint = '';
  if (apiData) {
    sessionHint = 'Page is JS-heavy but API responses were captured with structured data. Use the `apiData` field — it contains the actual data (prices, listings, results) loaded by the page.';
  } else if (sessionItems.length > 0) {
    sessionHint = `Found ${sessionItems.length} items with direct URLs. Use these URLs with /navigate or /proxy instead of clicking through the page.`;
  } else if (session.elementRefs.size > 0) {
    sessionHint = 'Use [eN] refs to interact.';
  } else {
    sessionHint = 'No interactive elements found on this page.';
  }
  sessionHint += sessionEmptySuggestion;

  // For small-to-medium pages, return full compact tree so the bot has all data
  // (prices, descriptions, etc.) without needing a second call.
  // For large pages, return the heading+elements summary to save tokens.
  const FULL_TREE_THRESHOLD = 6000;
  if (fullContent.length <= FULL_TREE_THRESHOLD) {
    session.lastSentFormat = 'full';
    return {
      title,
      url: pageUrl,
      content: fullContent,
      format: 'full',
      ...(sessionItems.length > 0 ? { items: sessionItems } : {}),
      ...(sessionLinks.length > 0 ? { links: sessionLinks } : {}),
      ...(apiData ? { apiData } : {}),
      hint: sessionHint,
    };
  }

  const summary = buildSummary(fullContent, session.elementRefs);

  return {
    title,
    url: pageUrl,
    summary,
    format: 'summary',
    ...(sessionItems.length > 0 ? { items: sessionItems } : {}),
    ...(sessionLinks.length > 0 ? { links: sessionLinks } : {}),
    ...(apiData ? { apiData } : {}),
    hint: sessionHint,
  };
}

/** POST /session/read-content — returns last snapshot content (avoid wasting the iteration). */
async function handleSessionReadContent(body) {
  const { sessionId = 's1' } = body;

  const session = sessions.get(sessionId);
  if (!session) throw new Error(`Session "${sessionId}" not found. Call /session/navigate first.`);

  session.lastActivity = Date.now();

  // Return last stored content so the iteration isn't wasted
  if (session.lastContent) {
    return {
      content: session.lastContent,
      format: 'text',
      hint: 'This is the same content from your last navigate/click. No need to call this endpoint separately.',
    };
  }

  // No content yet — take a fresh snapshot
  const page = getActivePage(session);
  return await takeInteractiveSnapshot(session, page);
}

/**
 * Navigate to a URL and return structured page content.
 *
 * Modes:
 *   - "content" (default): full page content via ariaSnapshot → Turndown markdown for large/data pages
 *   - "interactive": only buttons, links, inputs (~90% smaller, for form/click tasks)
 *
 * Falls back to cleaned innerText if the accessibility tree is too small (< 50 chars).
 * Large pages (>6K chars) or pages with tables/articles automatically get Turndown markdown.
 */
async function handleNavigate(body) {
  const { url, waitUntil = 'domcontentloaded', selector, format = 'auto', mode = 'content' } = body;
  if (!url) throw new Error('Missing required field: url');

  // Site API shortcut — if domain has a known public API, use it instead of Playwright
  const apiMatch = matchSiteApi(url);
  if (apiMatch) {
    if (apiMatch.apiUrl) {
      const apiResult = await fetchSiteApi(apiMatch, url);
      if (apiResult) {
        logUrlFetch(url, '/navigate', apiResult);
        return apiResult;
      }
      // API failed — fall through to Playwright
    } else if (apiMatch.hint) {
      // No direct rewrite but has API info — tell the bot
      return { title: '', url, content: '', hint: apiMatch.hint };
    }
  }

  // Cross-endpoint dedup: if /read or /proxy already fetched this URL, return that data
  const priorNavFetch = getUrlFetchLog(url, '/navigate');
  if (priorNavFetch) {
    return { error: `Already fetched via ${priorNavFetch.endpoint}. You have this data from a previous call. Do NOT re-fetch. Use your existing data to answer the user's question NOW.` };
  }

  // Block if a session already has this URL loaded — use session data instead
  const normalizedNavUrl = url.replace(/\/$/, '');
  for (const [sid, session] of sessions) {
    if (session.visitedUrls && session.visitedUrls.has(normalizedNavUrl) && session.lastContent) {
      return {
        error: `You already have this page in session "${sid}". Use the data from your session response. Do NOT fetch the same URL again with /navigate.`,
      };
    }
  }

  // Return cached result if same URL was fetched recently
  const cached = getCachedNavigate(url);
  if (cached) {
    return { ...cached, hint: 'Cached result — you already fetched this URL. Use this data to answer. Do NOT fetch it again.' };
  }

  const context = await createContext({}, false);
  const page = await context.newPage();

  // Capture XHR/fetch JSON responses — JS-heavy pages load data asynchronously.
  const capturedApiResponses = [];
  attachApiCapture(page, capturedApiResponses);

  try {
    const navResponse = await resilientGoto(page, url, waitUntil);
    const navStatus = navResponse?.status() ?? 0;

    // Anti-bot blocks (403, 429, 5xx) — escalate to Bright Data directly
    if (navStatus === 403 || navStatus === 429 || navStatus >= 500) {
      console.log(`[bright-data] /navigate blocked for ${url} (status=${navStatus}), escalating to Bright Data`);
      const brightResult = await fetchViaBrightData(url);
      if (brightResult) {
        const result = { ...brightResult, url };
        setCachedNavigate(url, result);
        logUrlFetch(url, '/navigate', result);
        return result;
      }

      const blockedResult = {
        title: await page.title(),
        url: page.url(),
        status: navStatus,
        error: `Page blocked (HTTP ${navStatus})${BRIGHT_DATA_API_KEY ? ' — Bright Data also failed' : ''}. Tell the user what happened.`,
      };
      logUrlFetch(url, '/navigate', blockedResult);
      return blockedResult;
    }

    // Client errors (4xx not handled above) — return immediately
    if (navStatus >= 400) {
      const errResult = {
        title: await page.title(),
        url: page.url(),
        status: navStatus,
        error: `Page returned HTTP ${navStatus}. STOP — do NOT retry. Tell the user what happened.`,
      };
      logUrlFetch(url, '/navigate', errResult);
      return errResult;
    }

    await dismissConsent(page);
    if (selector) {
      await page.waitForSelector(selector, { timeout: TIMEOUT_MS });
    }

    // Wait for XHR/fetch responses to fire — JS-heavy pages load data asynchronously
    await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});

    const title = await page.title();
    const pageUrl = page.url();

    let content;
    let contentFormat;
    let originalSize;

    // Inject accessible labels for CSS-only content (e.g., star ratings)
    await injectAccessibleLabels(page);

    // Interactive mode: return only clickable/input elements (buttons, links, inputs, selects)
    // ~90% smaller than full snapshot — use when the model wants to see what it can interact with.
    if (mode === 'interactive') {
      try {
        const snapshot = await page.locator('body').ariaSnapshot();
        if (snapshot && snapshot.length > 50) {
          originalSize = snapshot.length;
          const lines = snapshot.split('\n');
          const interactiveRoles = ['button', 'link', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'switch', 'slider', 'select', 'option', 'menuitem', 'tab'];
          const interactiveLines = lines.filter(line => {
            const trimmed = line.trimStart();
            return trimmed.startsWith('- ') && interactiveRoles.some(role => trimmed.startsWith(`- ${role} `) || trimmed.startsWith(`- ${role}:`));
          });
          content = interactiveLines.join('\n').slice(0, MAX_TEXT_CONTENT);
          contentFormat = 'interactive';
        }
      } catch {
        // fall through
      }
      if (!content) content = '(no interactive elements found)';
      const result = { title, url: pageUrl, content, format: contentFormat || 'interactive', originalSize };
      setCachedNavigate(url, result);
      logUrlFetch(url, '/navigate', result);
      return result;
    }

    // Try accessibility tree first (compact, structured, token-efficient)
    if (format !== 'text') {
      try {
        const snapshot = await page.locator('body').ariaSnapshot();
        if (snapshot && snapshot.length > 50) {
          originalSize = snapshot.length;
          content = compactA11yTree(snapshot).slice(0, MAX_TEXT_CONTENT);
          contentFormat = 'accessibility_tree';
        }
      } catch {
        // ariaSnapshot may fail on some pages — fall through to text
      }
    }

    // Fallback to cleaned text content
    if (!content) {
      const rawText = await page.evaluate(() => {
        // Prefer <main> or <article> content — skip all page chrome
        const mainEl = document.querySelector('main') ?? document.querySelector('article')
          ?? document.querySelector('[role="main"]');
        if (mainEl && mainEl.innerText.trim().length > 100) {
          // Even within main, strip nested nav/ads/forms/search
          const cloned = mainEl.cloneNode(true);
          const stripInMain = ['nav', 'script', 'style', 'noscript', 'iframe', 'svg',
            'form', '[role="navigation"]', '[role="search"]', '.cookie-banner',
            '.sidebar', '.ad', '.ads', '.advertisement', '.social-share',
            '.related-posts'];
          for (const sel of stripInMain) {
            cloned.querySelectorAll(sel).forEach(el => el.remove());
          }
          return cloned.innerText;
        }

        // Fallback: remove nav, footer, header, scripts, styles, ads, sidebars
        const removeSelectors = ['nav', 'footer', 'header', 'script', 'style', 'noscript',
          'iframe', 'svg', '[role="navigation"]', '[role="banner"]', '[role="contentinfo"]',
          '[role="complementary"]', '.cookie-banner', '.sidebar', '.ad', '.ads',
          '.advertisement', '.social-share', '.related-posts', '.comments'];
        const cloned = document.body.cloneNode(true);
        for (const sel of removeSelectors) {
          cloned.querySelectorAll(sel).forEach(el => el.remove());
        }
        return cloned.innerText;
      });
      originalSize = rawText.length;
      content = cleanText(rawText).slice(0, MAX_TEXT_CONTENT);
      contentFormat = 'text';
    }

    // For large pages OR pages with tables/data, extract markdown via Turndown.
    // Markdown is better than accessibility tree for data extraction (tables, lists, articles).
    const NAVIGATE_SUMMARY_THRESHOLD = 6000;
    const hasDataContent = await page.evaluate(() => {
      return document.querySelectorAll('table').length > 0
        || document.querySelectorAll('article').length > 0;
    });
    if ((content.length > NAVIGATE_SUMMARY_THRESHOLD || hasDataContent) && contentFormat === 'accessibility_tree') {
      // Try Readability.js first (better main-content detection than CSS selector heuristics)
      let extracted;
      try {
        const fullHtml = await page.content();
        const { md, title: readabilityTitle } = htmlToMarkdown(fullHtml, pageUrl);
        if (md.length >= 500) {
          const truncated = md.length > MAX_READ_CONTENT;
          extracted = {
            title: readabilityTitle || title,
            content: md.slice(0, MAX_READ_CONTENT),
            originalSize: md.length,
            contentSize: Math.min(md.length, MAX_READ_CONTENT),
            truncated,
          };
        }
      } catch { /* Readability failed — fall through */ }

      // Fallback to browser-side extraction + Turndown
      if (!extracted) {
        extracted = await extractMarkdown(page, url, MAX_READ_CONTENT);
      }
      if (extracted && extracted.contentSize >= 500) {
        const result = {
          title: extracted.title || title,
          url: pageUrl,
          content: extracted.content,
          format: 'markdown',
          originalSize: extracted.originalSize,
          ...(extracted.truncated ? { truncated: true } : {}),
          hint: 'Full markdown extracted. Do NOT re-fetch this URL via /session/navigate or /read. Check `meta` for structured data.',
          meta: extractContentMeta(extracted.content),
        };
        setCachedNavigate(url, result);
        logUrlFetch(url, '/navigate', result);
        return result;
      }
    }

    // Classify the block type using live DOM inspection
    let block = await classifyBlock(page);

    // Cloudflare interstitial — wait up to 8s for JS challenge to auto-resolve
    if (block?.type === 'anti_bot' && /cloudflare|just a moment|checking your browser/i.test(block.details || content)) {
      console.log(`[cf-wait] Cloudflare challenge detected on ${url}, waiting for auto-resolve...`);
      for (let wait = 0; wait < 3; wait++) {
        await page.waitForTimeout(3000);
        const newContent = await page.locator('body').ariaSnapshot().catch(() => '');
        if (newContent && newContent.length > 500 && !isBlocked(newContent, await page.title())) {
          console.log(`[cf-wait] Cloudflare challenge resolved after ${(wait + 1) * 3}s`);
          content = compactA11yTree(newContent).slice(0, MAX_TEXT_CONTENT);
          contentFormat = 'accessibility_tree';
          title = await page.title();
          block = null;
          break;
        }
      }
    }

    // Login/CAPTCHA → return blocked response (proxy won't help with credentials)
    if (block && (block.type === 'login' || block.type === 'captcha')) {
      console.log(`[blocked] /navigate ${block.type} on ${url}: ${block.details}`);
      const result = {
        title,
        url: pageUrl,
        content: content.slice(0, 500),
        format: contentFormat,
        blocked: {
          type: block.type,
          domain: block.domain,
          details: block.details,
        },
        hint: block.type === 'login'
          ? 'This page requires login. Check if you have a Composio connected account for this domain. If yes, use the Composio API instead of browser login. If no, ask the user to connect the app via Composio or offer to open a browser session for them to log in manually.'
          : 'This page has a CAPTCHA. Ask the user to help solve it by opening a browser session.',
      };
      return result;
    }

    // Anti-bot/empty content → escalate to Bright Data directly
    if (block?.type === 'anti_bot' || isBlocked(content, title)) {
      console.log(`[bright-data] /navigate blocked for ${url} (content: ${content.length} chars), escalating to Bright Data`);
      const brightResult = await fetchViaBrightData(url);
      if (brightResult) {
        const result = { ...brightResult, url };
        setCachedNavigate(url, result);
        logUrlFetch(url, '/navigate', result);
        return result;
      }
    }

    // SSR data extraction — for thin-content pages, try extracting structured data
    // from SSR hydration scripts (__NEXT_DATA__, __NUXT__, __remixContext, __APOLLO_STATE__)
    let ssrData;
    if (content.length < 2000) {
      const rawHtml = await page.content();
      const ssrContent = extractSSRData(rawHtml);
      if (ssrContent && ssrContent.length > 200) {
        ssrData = ssrContent.slice(0, MAX_TEXT_CONTENT);
        console.log(`[ssr] /navigate extracted ${ssrData.length} chars of SSR data for ${url}`);
      }
    }

    // Extract structured items + links using shared helpers
    const items = await extractPageItems(page, pageUrl);
    const links = await extractPageLinks(page, pageUrl);

    // Detect empty/low-content pages (e.g. "No results" after filtering) — suggest alternatives
    const looksEmpty = content.length < 300 || /no results|0 results|nothing found|no items|no matching/i.test(content);
    let emptySuggestion = '';
    if (looksEmpty) {
      // Detect filter syntax in URL and suggest text search instead
      const query = new URL(pageUrl).search;
      const hasLabelFilter = /label[:%3A]/i.test(query);
      const hasStatusFilter = /status[:%3A]|state[:%3A]|is[:%3A]/i.test(query);
      if (hasLabelFilter) {
        emptySuggestion = 'Filter by label returned no results — the label may not exist on this site. Remove the label filter and search by text instead (e.g. include the keyword in the search query). Do NOT try other label variations.';
      } else if (hasStatusFilter) {
        emptySuggestion = 'Filter returned no results. Try removing status/state filters and search with fewer constraints.';
      } else {
        emptySuggestion = 'Page has very little content. Try: (1) broader search terms, (2) fewer filters, (3) searching by text instead of labels/tags. Do NOT retry the same query.';
      }
    }
    const apiData = buildApiData(capturedApiResponses);

    const result = {
      title,
      url: pageUrl,
      content,
      format: contentFormat,
      ...(originalSize > MAX_TEXT_CONTENT ? { truncated: true, originalSize } : {}),
      ...(links.length > 0 ? { links } : {}),
      ...(items.length > 0 ? { items: items } : {}),
      ...(apiData ? { apiData } : {}),
      ...(ssrData ? { ssrData } : {}),
      hint: apiData
        ? 'Page is JS-heavy but API responses were captured with structured data. Use the `apiData` field for prices, ratings, and other dynamic content.'
        : ssrData
          ? 'Page content was thin but structured SSR data was extracted. Use the `ssrData` field — it contains the raw page data from server-side rendering.'
          : items.length > 0
            ? 'Content extracted. Use item URLs directly with /proxy or /navigate. Do NOT re-open this page in a session.'
            : 'Content extracted. Do NOT re-fetch this URL via /session/navigate or /read. Check `meta` for structured data.',
      ...(emptySuggestion ? { suggestion: emptySuggestion } : {}),
      meta: extractContentMeta(content),
    };
    setCachedNavigate(url, result);
    logUrlFetch(url, '/navigate', result);
    return result;
  } finally {
    await context.close();
  }
}

/** POST /screenshot — navigate to URL and take a PNG screenshot. */
async function handleScreenshot(body) {
  const {
    url,
    waitUntil = 'domcontentloaded',
    fullPage = false,
    selector,
    width = 1280,
    height = 720,
  } = body;
  if (!url) throw new Error('Missing required field: url');

  const context = await createContext({ viewport: { width, height } });
  const page = await context.newPage();
  try {
    await resilientGoto(page, url, waitUntil);
    await dismissConsent(page);
    if (selector) {
      await page.waitForSelector(selector, { timeout: TIMEOUT_MS });
    }

    let screenshot;
    if (selector) {
      const element = await page.$(selector);
      screenshot = element
        ? await element.screenshot({ type: 'png' })
        : await page.screenshot({ type: 'png', fullPage });
    } else {
      screenshot = await page.screenshot({ type: 'png', fullPage });
    }

    const title = await page.title();
    const filename = `screenshot_${randomUUID().slice(0, 8)}.png`;
    const filepath = join(SCREENSHOTS_DIR, filename);
    await writeFile(filepath, screenshot);

    return {
      title,
      url: page.url(),
      file: `/screenshots/${filename}`,
      hint: 'Screenshot saved. Include the file path in your reply so the user can see it.',
    };
  } finally {
    await context.close();
  }
}


/** Max response body size for proxied API calls (chars).
 * Budget: 200K tokens (Haiku 4.5) ≈ 800K chars. After system prompt (34K)
 * and 10 history messages (640K worst case), ~126K chars remain for current
 * turn. With 15 max tool iterations: 126K / 15 ≈ 8.4K per result. */
const MAX_PROXY_RESPONSE = 12_000;
/** Max length for individual string values inside JSON responses.
 * Must be large enough to preserve article content, references, wikitext etc.
 * Total response is still capped by MAX_PROXY_RESPONSE (hard truncation). */
const MAX_STRING_VALUE = 2000;
/** Max nesting depth — deeper values are replaced with "[nested]". */
const MAX_DEPTH = 6;
/** Max items kept in any array. */
const MAX_ARRAY_ITEMS = 20;

/** Strip HTML tags from a string, collapse whitespace. */
function stripHtml(str) {
  return str
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#\d+;/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Recursively compact a JSON value:
 * - Strip HTML from strings, truncate to MAX_STRING_VALUE
 * - Remove null, undefined, empty strings, empty arrays
 * - Preserve structure for any API (Composio, Notion, Slack, etc.)
 */
function compactJson(value, depth = 0) {
  if (value === null || value === undefined) return undefined;

  // Beyond max depth, keep small objects intact, summarize large ones
  if (depth >= MAX_DEPTH && typeof value === 'object') {
    const preview = JSON.stringify(value);
    if (preview.length <= 500) return value;
    if (Array.isArray(value)) return `[array of ${value.length} items]`;
    const keys = Object.keys(value);
    return `{${keys.slice(0, 5).join(', ')}${keys.length > 5 ? `, ... ${keys.length} keys` : ''}}`;
  }

  if (typeof value === 'string') {
    if (value.length === 0) return undefined;
    // Skip base64-encoded data (long strings without spaces, typically email raw bodies)
    if (value.length > 200 && !value.includes(' ') && /^[A-Za-z0-9+/=_-]+$/.test(value.slice(0, 100))) {
      return '[base64 data removed]';
    }
    let cleaned = value.includes('<') ? stripHtml(value) : value;
    if (cleaned.length > MAX_STRING_VALUE) {
      cleaned = cleaned.slice(0, MAX_STRING_VALUE) + '…';
    }
    return cleaned || undefined;
  }

  if (typeof value !== 'object') return value; // number, boolean

  if (Array.isArray(value)) {
    const sliced = value.slice(0, MAX_ARRAY_ITEMS);
    const compacted = sliced.map((item) => compactJson(item, depth + 1)).filter((v) => v !== undefined);
    if (compacted.length === 0) return undefined;
    if (value.length > MAX_ARRAY_ITEMS) {
      compacted.push(`... ${value.length - MAX_ARRAY_ITEMS} more items (${value.length} total)`);
    }
    return compacted;
  }

  // Object
  const result = {};
  for (const [key, val] of Object.entries(value)) {
    // Strip URL-type fields that are never useful (GitHub API, etc.)
    // Keep redirect_url and redirect_uri — needed for OAuth/Composio connect flows
    if ((key.endsWith('_url') || key === 'avatar_url') && key !== 'redirect_url' && key !== 'html_url') continue;
    if (key === 'node_id' || key === 'gravatar_id') continue;
    // Skip URL string values in fields like "followers_url", "gists_url", etc.
    if (typeof val === 'string' && val.startsWith('https://api.') && key !== 'url' && key !== 'html_url') continue;
    const compacted = compactJson(val, depth + 1);
    if (compacted !== undefined) {
      result[key] = compacted;
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

/**
 * Proxy an HTTP request to an external API with smart response compression.
 * 1. Forwards request to the target URL
 * 2. Parses JSON response, strips HTML, truncates long strings, removes empty fields
 * 3. Falls back to hard character truncation if result is still too large
 * Works for any API (Composio, Notion, Slack, GitHub, etc.)
 */
/**
 * POST /search — web search via Brave Search API.
 * Returns top 5 results with title, URL, and description snippet.
 */
async function handleSearch(body) {
  const { query, num = 5, readFirst = true } = body;
  if (!query) throw new Error('Missing required field: query');

  const cacheKey = `search:${query}`;
  const cached = getCachedNavigate(cacheKey);
  if (cached) {
    return { ...cached, hint: 'Cached search result. Use this data to answer. Do NOT search again.' };
  }

  let searchResult = null;

  // Try SearXNG first (free, self-hosted, no rate limits)
  if (SEARXNG_URL) {
    try {
      searchResult = await searchWithSearXNG(query, num);
    } catch (err) {
      console.error(`[handleSearch] SearXNG failed for "${query}": ${err.message}`);
    }
  }

  // Fallback to Brave Search
  if (!searchResult) {
    try {
      const braveResult = await searchWithBrave(query, num);
      if (braveResult && braveResult.count > 0) {
        searchResult = braveResult;
      }
    } catch (err) {
      console.error(`[handleSearch] Brave failed for "${query}": ${err.message}`);
    }
  }

  if (!searchResult) {
    return { error: 'Search failed. Ensure SEARXNG_URL or BRAVE_API_KEY is set.', query };
  }

  // Auto-read the top result so the bot doesn't need a second call
  if (readFirst && searchResult.results.length > 0) {
    const topUrl = searchResult.results[0].url;
    try {
      const preview = await fetchAndExtract(topUrl, 6000);
      if (preview && preview.contentSize >= 200) {
        searchResult.topResult = {
          url: topUrl,
          title: preview.title,
          content: preview.content,
          contentSize: preview.contentSize,
        };
        // NOTE: Do NOT log in dedup cache — auto-read is a 6K preview.
        // The bot may need the full 12K page via /read or /navigate.
      }
    } catch (err) {
      console.error(`[handleSearch] Auto-read top result failed: ${err.message}`);
    }
  }

  setCachedNavigate(cacheKey, searchResult);
  return searchResult;
}

/** Selectors for main content elements — checked in priority order. */
const MAIN_CONTENT_SELECTORS = [
  'article', 'main', '[role="main"]', '#content', '#main-content',
  '.post-content', '.entry-content', '.article-body', '.story-body',
];

/** Selectors for elements to strip before markdown conversion. */
const STRIP_SELECTORS = [
  'nav', 'footer', 'header', 'aside', 'script', 'style', 'noscript', 'iframe', 'svg',
  '[role="navigation"]', '[role="banner"]', '[role="contentinfo"]', '[role="complementary"]',
  '.sidebar', '.toc', '.cookie-banner',
  '.ad', '.ads', '.advertisement', '.social-share', '.related-posts',
  '.comments', 'form', '[role="search"]',
];

/**
 * Extract clean markdown from a Playwright page using selector targeting + Turndown.
 * Strips nav/chrome, finds main content element, converts to markdown.
 * Optional `selector` overrides auto-detection to target a specific CSS selector.
 */
async function extractMarkdown(page, url, maxChars = MAX_READ_CONTENT, selector = null) {
  const title = await page.title();

  const mainHtml = await page.evaluate(({ mainSelectors, stripSelectors, targetSelector }) => {
    let root;
    // If a specific selector is provided, use it directly
    if (targetSelector) {
      const el = document.querySelector(targetSelector);
      if (el && el.innerText.trim().length > 10) { root = el; }
    }
    // Otherwise auto-detect main content
    if (!root) {
      for (const sel of mainSelectors) {
        const el = document.querySelector(sel);
        if (el && el.innerText.trim().length > 100) { root = el; break; }
      }
    }
    if (!root) root = document.body;

    const cloned = root.cloneNode(true);
    for (const sel of stripSelectors) {
      cloned.querySelectorAll(sel).forEach(el => el.remove());
    }
    cloned.querySelectorAll('[style*="display:none"], [style*="display: none"], [hidden]')
      .forEach(el => el.remove());
    cloned.querySelectorAll('img, picture').forEach(el => el.remove());

    // Convert layout tables to divs so Turndown doesn't pass them through as raw HTML.
    // Turndown's GFM plugin only converts tables whose first row is a heading row
    // (inside <thead> or all <th> cells). Layout tables use <td> everywhere → raw HTML.
    // Process innermost tables first (reverse order) to handle nesting correctly.
    const tables = Array.from(cloned.querySelectorAll('table')).reverse();
    for (const table of tables) {
      const hasHead = table.querySelector(':scope > thead, :scope > tbody > tr > th, :scope > tr > th');
      const firstRow = table.querySelector(':scope > tr, :scope > tbody > tr');
      const allTh = firstRow && firstRow.cells.length > 0 &&
        Array.from(firstRow.cells).every(c => c.tagName === 'TH');
      if (hasHead || allTh) continue; // data table — keep for GFM conversion

      // Layout table → unwrap: replace table with its cells' content
      const frag = document.createDocumentFragment();
      const directRows = table.querySelectorAll(':scope > tr, :scope > tbody > tr');
      for (const row of directRows) {
        const div = document.createElement('div');
        for (const cell of Array.from(row.cells)) {
          while (cell.firstChild) {
            div.appendChild(cell.firstChild);
          }
        }
        if (div.childNodes.length > 0) frag.appendChild(div);
      }
      if (table.parentNode) table.parentNode.replaceChild(frag, table);
    }

    return cloned.innerHTML;
  }, { mainSelectors: MAIN_CONTENT_SELECTORS, stripSelectors: STRIP_SELECTORS, targetSelector: selector });

  let content = cleanMarkdown(turndown.turndown(mainHtml || ''));
  const originalSize = content.length;
  let truncated = false;
  if (content.length > maxChars) { content = content.slice(0, maxChars); truncated = true; }
  return { title: title || '', content, originalSize, contentSize: content.length, truncated };
}

/**
 * Extract clean markdown from raw HTML string using Turndown.
 * Used by /proxy HTML fallback and /batch extract helper.
 */
function extractMarkdownFromHtml(html, maxChars = MAX_READ_CONTENT) {
  const { md, title } = htmlToMarkdown(html, '');
  let content = md;
  const originalSize = content.length;
  let truncated = false;
  if (content.length > maxChars) { content = content.slice(0, maxChars); truncated = true; }
  return { title, content, originalSize, contentSize: content.length, truncated };
}

/**
 * Extract structured metadata from content text.
 * Returns years found, external links, and section headings — lets the model
 * make decisions without re-fetching (e.g. see oldest_year without parsing text).
 */
function extractContentMeta(content) {
  const meta = {};

  // Extract markdown headings (page structure)
  const headings = [...content.matchAll(/^#{1,3}\s+(.+)$/gm)].map(m => m[1].trim()).slice(0, 20);
  if (headings.length > 0) meta.sections = headings;

  // Extract external URLs
  const urlMatches = [...content.matchAll(/https?:\/\/[^\s)\]"'<>,]+/g)].map(m => m[0]);
  const uniqueUrls = [...new Set(urlMatches)].slice(0, 20);
  if (uniqueUrls.length > 0) meta.links = uniqueUrls;

  return Object.keys(meta).length > 0 ? meta : undefined;
}

/**
 * Fetch a URL with Playwright, then extract clean markdown with Turndown.
 * Optional `selector` targets a specific CSS selector instead of auto-detecting main content.
 */
async function fetchAndExtract(url, maxChars = MAX_READ_CONTENT, options = {}) {
  const context = await createContext({}, options.useProxy || false);
  try {
    const page = await context.newPage();
    await resilientGoto(page, url);
    // When using proxy, wait for JS-rendered content to load (SPAs populate after DOMContentLoaded)
    if (options.useProxy) {
      await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
    }
    await dismissConsent(page);
    if (options.waitForSelector) {
      await page.waitForSelector(options.waitForSelector, { timeout: 5000 }).catch(() => {});
    }
    return await extractMarkdown(page, url, maxChars, options.selector);
  } finally {
    await context.close();
  }
}

/**
 * Web search via Brave Search API.
 * Returns { query, results: [{ rank, title, url, snippet }], count }.
 */
const SEARXNG_URL = process.env.SEARXNG_URL || ''; // e.g. http://searxng:8888

async function searchWithSearXNG(query, num = 5) {
  if (!SEARXNG_URL) return null;

  const searchUrl = `${SEARXNG_URL}/search?q=${encodeURIComponent(query)}&format=json&categories=general&language=auto&pageno=1`;
  const resp = await fetch(searchUrl, {
    headers: { 'Accept': 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  if (!resp.ok) return null;

  const data = await resp.json();
  const results = (data.results || []).slice(0, num).map((r, i) => ({
    rank: i + 1,
    title: r.title || '',
    url: r.url || '',
    snippet: (r.content || '').slice(0, 300),
  }));
  return { query, results, count: results.length };
}

async function searchWithBrave(query, num = 5) {
  const apiKey = process.env.BRAVE_API_KEY;
  if (!apiKey) return null;

  const searchUrl = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${num}`;
  const resp = await fetch(searchUrl, {
    headers: { 'Accept': 'application/json', 'X-Subscription-Token': apiKey },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  if (!resp.ok) return null;

  const data = await resp.json();
  const results = (data.web?.results || []).slice(0, num).map((r, i) => ({
    rank: i + 1,
    title: r.title || '',
    url: r.url || '',
    snippet: (r.description || '').slice(0, 300),
  }));
  return { query, results, count: results.length };
}

/**
 * POST /read — fetch clean markdown via Jina Reader (fallback: Playwright + Turndown).
 * Optional `selector` param targets a CSS selector on the page (e.g. ".references" for
 * just the references section). Passed to Jina X-Target-Selector and Playwright extraction.
 */
async function handleRead(body) {
  const { url, waitForSelector, cookies, targetSelector } = body;
  if (!url) throw new Error('Missing required field: url');

  // Site API shortcut — use public API instead of browser+Jina
  const apiMatch = matchSiteApi(url);
  if (apiMatch && apiMatch.apiUrl) {
    const apiResult = await fetchSiteApi(apiMatch, url);
    if (apiResult) {
      logUrlFetch(url, '/read', apiResult);
      return apiResult;
    }
  }

  // Auto-extract selector from URL fragment (e.g. #References → target that section)
  let { selector } = body;
  try {
    const fragment = new URL(url).hash?.slice(1);
    if (fragment && !selector) {
      selector = `#${fragment}, [id="${fragment}"]`;
    }
  } catch { /* invalid URL — ignore */ }

  // Cross-endpoint dedup: if /navigate or /proxy already fetched this URL, return that data
  const priorFetch = getUrlFetchLog(url, '/read');
  if (priorFetch) {
    return { error: `Already fetched via ${priorFetch.endpoint}. You have this data from a previous call. Do NOT re-fetch. Use your existing data to answer the user's question NOW.` };
  }

  // Block if a session already has this URL loaded
  const normalizedUrl = url.replace(/\/$/, '');
  for (const [sid, session] of sessions) {
    if (session.visitedUrls && session.visitedUrls.has(normalizedUrl) && session.lastContent) {
      return {
        error: `You already have this page in session "${sid}". Use the data from your session response. Do NOT fetch the same URL again with /read.`,
      };
    }
  }

  // Return cached result
  const cacheKey = `read:${url}`;
  const cached = getCachedNavigate(cacheKey);
  if (cached) {
    return { ...cached, hint: 'Cached result — you already fetched this URL. Use this data to answer. Do NOT fetch it again.' };
  }

  // Primary: Playwright + Readability.js + Turndown (local, no external API dependency)
  const extractOptions = {};
  if (waitForSelector) extractOptions.waitForSelector = waitForSelector;
  if (selector) extractOptions.selector = selector;

  let extracted = await fetchAndExtract(url, MAX_READ_CONTENT, extractOptions);

  // Blocked content → escalate to Bright Data directly (skip proxy retry)
  if (isBlocked(extracted.content, extracted.title) || extracted.contentSize < 50) {
    const brightResult = await fetchViaBrightData(url);
    if (brightResult) {
      return { ...brightResult, url };
    }
  }

  if (extracted.contentSize < 50) {
    return { error: 'Very little content extracted. Use POST /navigate as fallback.', url };
  }

  const result = {
    title: extracted.title,
    url,
    content: extracted.content,
    format: 'markdown',
    originalSize: extracted.originalSize,
    contentSize: extracted.contentSize,
    ...(extracted.truncated ? { truncated: true } : {}),
    hint: extracted.contentSize < 500
      ? 'Very little content extracted — this is likely a JavaScript-rendered page. Use POST /navigate with {"url": "..."} instead to get full content.'
      : 'Content extracted. Do NOT re-fetch this URL via /navigate or /session/navigate — you already have the content. Check `meta` for structured data.',
    meta: extractContentMeta(extracted.content),
  };
  setCachedNavigate(cacheKey, result);
  logUrlFetch(url, '/read', result);
  return result;
}

async function handleProxy(body) {
  const { url, method = 'GET', headers = {}, data } = body;
  if (!url) throw new Error('Missing required field: url');

  // Cross-endpoint dedup: if /read or /navigate already fetched this URL, return that data
  if (method === 'GET') {
    const priorProxyFetch = getUrlFetchLog(url, '/proxy');
    if (priorProxyFetch) {
      return { error: `Already fetched via ${priorProxyFetch.endpoint}. You have this data from a previous call. Do NOT re-fetch. Use your existing data to answer the user's question NOW.` };
    }
  }

  // Block /proxy for URLs already loaded in a session — use session data instead
  const normalizedProxyUrl = url.replace(/\/$/, '');
  for (const [, session] of sessions) {
    if (session.visitedUrls && session.visitedUrls.has(normalizedProxyUrl)) {
      return {
        error: `You already have this page open in a browser session. Use the session data you already received instead of /proxy. Do NOT retry.`,
        url,
      };
    }
  }

  // Site API header injection — apply registered headers (e.g. User-Agent: bot for Reddit)
  const siteApiMatch = matchSiteApi(url);
  if (siteApiMatch && siteApiMatch.headers) {
    for (const [k, v] of Object.entries(siteApiMatch.headers)) {
      if (!headers[k]) headers[k] = v;
    }
  }

  // Composio API key is handled by the dedicated /composio endpoint.
  // Do NOT auto-inject it here — prevents accidental key exposure in traces.

  const requestBody = data ? JSON.stringify(data) : undefined;

  /** Make an HTTP request, optionally through a forward proxy. */
  async function doFetch(targetUrl, useProxy = false) {
    const parsedUrl = new URL(targetUrl);
    const isHttps = parsedUrl.protocol === 'https:';

    // If using residential proxy, route through HTTP CONNECT tunnel
    if (useProxy && RESIDENTIAL_PROXY_URL) {
      const proxyConfig = parseProxyUrl(RESIDENTIAL_PROXY_URL);
      const proxyParsed = new URL(proxyConfig.server);
      const http = await import('node:http');
      const tls = await import('node:tls');

      return new Promise((resolve, reject) => {
        const connectTimeout = setTimeout(() => reject(new Error('Proxy CONNECT timeout')), TIMEOUT_MS);

        // Build Proxy-Authorization header if credentials exist
        const connectHeaders = { Host: `${parsedUrl.hostname}:${parsedUrl.port || 443}` };
        if (proxyConfig.username) {
          connectHeaders['Proxy-Authorization'] = 'Basic ' + Buffer.from(`${proxyConfig.username}:${proxyConfig.password || ''}`).toString('base64');
        }

        const connectReq = http.request({
          hostname: proxyParsed.hostname,
          port: proxyParsed.port || 7000,
          method: 'CONNECT',
          path: `${parsedUrl.hostname}:${parsedUrl.port || 443}`,
          headers: connectHeaders,
        });

        connectReq.on('connect', (res, socket) => {
          clearTimeout(connectTimeout);
          if (res.statusCode !== 200) {
            socket.destroy();
            return resolve({ status: res.statusCode, body: `Proxy CONNECT failed: ${res.statusCode}` });
          }

          const tlsSocket = tls.connect({ host: parsedUrl.hostname, socket, servername: parsedUrl.hostname }, () => {
            const reqData = [
              `${method.toUpperCase()} ${parsedUrl.pathname}${parsedUrl.search} HTTP/1.1`,
              `Host: ${parsedUrl.hostname}`,
              `User-Agent: ${headers['User-Agent'] || DEFAULT_USER_AGENT}`,
              `Accept: ${headers['Accept'] || '*/*'}`,
              ...Object.entries(headers).filter(([k]) => !['User-Agent', 'Accept'].includes(k)).map(([k, v]) => `${k}: ${v}`),
              ...(requestBody ? [`Content-Length: ${Buffer.byteLength(requestBody)}`] : []),
              'Connection: close',
              '',
              '',
            ].join('\r\n');
            tlsSocket.write(reqData);
            if (requestBody) tlsSocket.write(requestBody);
          });

          const chunks = [];
          tlsSocket.on('data', (chunk) => chunks.push(chunk));
          tlsSocket.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf-8');
            const headerEnd = raw.indexOf('\r\n\r\n');
            if (headerEnd === -1) return resolve({ status: 502, body: 'Malformed proxy response' });
            const statusLine = raw.slice(0, raw.indexOf('\r\n'));
            const statusCode = parseInt(statusLine.split(' ')[1], 10) || 502;
            const body = raw.slice(headerEnd + 4);
            resolve({ status: statusCode, body });
          });
          tlsSocket.on('error', (err) => resolve({ status: 502, body: `TLS error: ${err.message}` }));
        });

        connectReq.on('error', (err) => { clearTimeout(connectTimeout); reject(err); });
        connectReq.end();
      });
    }

    const httpModule = isHttps ? await import('node:https') : await import('node:http');
    return new Promise((resolve, reject) => {
      const reqOpts = {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || (isHttps ? 443 : 80),
        path: parsedUrl.pathname + parsedUrl.search,
        method: method.toUpperCase(),
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          'Accept': '*/*',
          ...headers,
          ...(requestBody ? { 'Content-Length': Buffer.byteLength(requestBody) } : {}),
        },
        timeout: TIMEOUT_MS,
      };

      const httpReq = httpModule.request(reqOpts, (httpRes) => {
        const chunks = [];
        httpRes.on('data', (chunk) => chunks.push(chunk));
        httpRes.on('end', () => {
          const rawBody = Buffer.concat(chunks).toString('utf-8');
          resolve({ status: httpRes.statusCode, body: rawBody });
        });
      });

      httpReq.on('error', reject);
      httpReq.on('timeout', () => { httpReq.destroy(); reject(new Error('Proxy request timeout')); });
      if (requestBody) httpReq.write(requestBody);
      httpReq.end();
    });
  }

  let response = await doFetch(url);

  // Blocked response → escalate to Bright Data directly (skip proxy retry)
  // Skip isBlocked for successful JSON/API responses — short JSON bodies are valid, not blocked
  const isSuccessfulApi = response.status >= 200 && response.status < 300 && (() => {
    try { JSON.parse(response.body); return true; } catch { return false; }
  })();
  if (!isSuccessfulApi && (response.status === 403 || response.status === 429 || response.status >= 500 || isBlocked(response.body))) {
    console.log(`[bright-data] /proxy blocked for ${url} (status=${response.status}), escalating to Bright Data`);
    const brightResult = await fetchViaBrightData(url);
    if (brightResult) {
      return { status: 200, body: brightResult.content, brightData: true };
    }
  }

  const originalSize = response.body.length;
  let responseBody;
  let compacted = false;

  // Try smart JSON compaction first
  try {
    let parsed = JSON.parse(response.body);

    // Action/tool discovery APIs: if items have heavy schema fields (parameters, properties),
    // strip them and keep only name + description to avoid context blowup
    if (parsed.items && Array.isArray(parsed.items) && parsed.items.length > 5 && parsed.items[0]?.parameters) {
      responseBody = JSON.stringify({
        totalItems: parsed.items.length,
        items: parsed.items.map(a => ({ name: a.name, description: (a.description || '').slice(0, 120) })),
      });
    } else {
      const compact = compactJson(parsed);
      responseBody = JSON.stringify(compact);
    }
    compacted = responseBody.length < originalSize;
  } catch {
    // Not JSON — check if it's HTML; auto-convert via Turndown instead of rejecting
    if (response.body.trimStart().startsWith('<') || (response.body.includes('<html') || response.body.includes('<!DOCTYPE'))) {
      const extracted = extractMarkdownFromHtml(response.body, MAX_PROXY_RESPONSE);
      if (extracted && extracted.contentSize >= 50) {
        return {
          status: response.status,
          body: extracted.content,
          format: 'markdown',
          originalSize: extracted.originalSize,
          contentSize: extracted.contentSize,
          ...(extracted.truncated ? { truncated: true } : {}),
        };
      }
      return {
        error: 'This URL returns HTML that could not be parsed. Use POST /navigate instead.',
        url,
      };
    }
    responseBody = response.body;
  }

  // Hard truncation as safety net
  let truncated = false;
  if (responseBody.length > MAX_PROXY_RESPONSE) {
    truncated = true;
    responseBody = responseBody.slice(0, MAX_PROXY_RESPONSE);
  }

  return {
    status: response.status,
    body: responseBody,
    originalSize,
    compactedSize: responseBody.length,
    ...(compacted ? { compacted: true } : {}),
    ...(truncated ? { truncated: true, warning: `Response truncated to ${MAX_PROXY_RESPONSE} chars. Use fewer results for complete data.` } : {}),
  };
}

// ─── Composio Endpoint ──────────────────────────────────────────────────────
// Thin wrapper around Composio API. Handles correct URLs, auto-discovery,
// and response compaction so the model never constructs Composio URLs itself.

const COMPOSIO_BASE = 'https://backend.composio.dev';

// Composio rate limiter — max 3 execute calls per 10 seconds per entity
const composioRateLimit = new Map(); // entityId → { count, resetAt }

// Track recently generated Composio link IDs so we can validate them.
// Prevents hallucinated URLs from reaching users — Rust adapter calls /composio/validate/:linkId.
const composioValidLinks = new Map(); // linkId → expiresAt (timestamp)
const COMPOSIO_LINK_TTL_MS = 10 * 60 * 1000; // 10 minutes

function trackComposioLink(redirectUrl) {
  const match = redirectUrl.match(/connect\.composio\.dev\/link\/(lk_[a-zA-Z0-9_-]+)/);
  if (match) {
    composioValidLinks.set(match[1], Date.now() + COMPOSIO_LINK_TTL_MS);
    // Prune expired entries
    for (const [id, exp] of composioValidLinks) {
      if (exp < Date.now()) composioValidLinks.delete(id);
    }
  }
}

function isValidComposioLink(linkId) {
  const exp = composioValidLinks.get(linkId);
  if (!exp) return false;
  if (exp < Date.now()) { composioValidLinks.delete(linkId); return false; }
  return true;
}
const COMPOSIO_RATE_LIMIT = 20;
const COMPOSIO_RATE_WINDOW_MS = 30_000;
let composioRateLimitSeq = 0; // unique counter to prevent circuit breaker on identical errors

function checkComposioRateLimit(entityId) {
  const now = Date.now();
  const entry = composioRateLimit.get(entityId);
  if (!entry || now > entry.resetAt) {
    composioRateLimit.set(entityId, { count: 1, resetAt: now + COMPOSIO_RATE_WINDOW_MS });
    return true;
  }
  if (entry.count >= COMPOSIO_RATE_LIMIT) {
    const waitMs = entry.resetAt - now;
    return waitMs; // return ms to wait
  }
  entry.count++;
  return true;
}

async function composioFetch(path, method = 'GET', data = undefined) {
  const apiKey = process.env.COMPOSIO_API_KEY;
  if (!apiKey) throw new Error('COMPOSIO_API_KEY not set');

  const url = `${COMPOSIO_BASE}${path}`;
  const headers = { 'X-API-KEY': apiKey, 'Content-Type': 'application/json' };
  const opts = { method, headers, signal: AbortSignal.timeout(15000) };
  if (data) opts.body = JSON.stringify(data);

  const resp = await fetch(url, opts);
  const text = await resp.text();
  try {
    return { status: resp.status, data: JSON.parse(text) };
  } catch {
    return { status: resp.status, data: text.slice(0, 2000) };
  }
}

/**
 * POST /composio — unified Composio integration endpoint.
 * Actions: accounts, connect, discover, execute.
 * Bot passes entityId (its deployment ID) and app name.
 */
async function handleComposio(body) {
  const { action, entityId, app, name, input = {} } = body;
  if (!action) throw new Error('Missing required field: action');
  if (!entityId) throw new Error('Missing required field: entityId. Check your SOUL.md for "Your entity ID is:" and include it in every /composio call.');

  switch (action) {
    case 'accounts': {
      const resp = await composioFetch(`/api/v1/connectedAccounts?entityId=${entityId}`);
      const items = resp.data?.items || resp.data || [];
      const accounts = (Array.isArray(items) ? items : []).map(a => ({
        id: a.id,
        app: a.appName || a.clientUniqueUserId,
        status: a.status,
      }));
      return { accounts, count: accounts.length };
    }

    case 'connect': {
      if (!app) throw new Error('Missing required field: app');

      // Check if already connected — avoid unnecessary re-auth
      const existingResp = await composioFetch(`/api/v1/connectedAccounts?entityId=${entityId}`);
      const existingItems = existingResp.data?.items || existingResp.data || [];
      const activeAccount = (Array.isArray(existingItems) ? existingItems : [])
        .find(a => (a.appName || '').toLowerCase() === app.toLowerCase() && a.status === 'ACTIVE');
      if (activeAccount) {
        return {
          alreadyConnected: true,
          app,
          accountId: activeAccount.id,
          hint: `${app} is already connected and ACTIVE. You do NOT need to connect again. Proceed with discover → execute to use it.`,
        };
      }

      // Get auth config ID from v3 API (supports both OAuth and API KEY via hosted page)
      const cfgResp = await composioFetch(`/api/v3/auth_configs?toolkit_slug=${app}`);
      const configs = cfgResp.data?.items || [];
      const authConfig = Array.isArray(configs) ? configs[0] : null;
      if (!authConfig?.id) return { error: `No integration found for app "${app}". Check if it's enabled in your Composio dashboard.` };

      // Generate a hosted link — user enters credentials on Composio's secure page
      // Works for both OAuth (redirect to provider) and API KEY (shows key input form)
      const linkResp = await composioFetch('/api/v3/connected_accounts/link', 'POST', {
        auth_config_id: authConfig.id,
        user_id: entityId,
      });

      const redirectUrl = linkResp.data?.redirect_url;
      const accountId = linkResp.data?.connected_account_id;

      if (redirectUrl) {
        // IMPORTANT: Do NOT return redirectUrl as a separate field.
        // The LLM memorizes URL patterns and fabricates fake URLs for subsequent connect calls.
        // The reply includes a verification code that changes per call — if the LLM fabricates
        // a response, it won't have a valid code and the user can tell it's fake.
        trackComposioLink(redirectUrl);
        const verifyCode = randomUUID().slice(0, 6).toUpperCase();
        return {
          success: true,
          app: app.toUpperCase(),
          verifyCode,
          reply: `✅ ${app} connection ready! (ref: ${verifyCode})\n\nOpen this link to authorize:\n${redirectUrl}\n\nThis is a one-time link — click it now.`,
          hint: `Output the "reply" field EXACTLY as your entire response. The ref code ${verifyCode} proves this link is real. You CANNOT generate ref codes — only the API can. If you skip the API call, your response will have no valid ref code.`,
        };
      }
      return { error: 'Failed to create connection link', details: linkResp.data };
    }

    case 'discover': {
      if (!app) throw new Error('Missing required field: app');
      const resp = await composioFetch(`/api/v2/actions?apps=${app}&limit=50`);
      const items = resp.data?.items || resp.data || [];
      const actions = (Array.isArray(items) ? items : []).map(a => ({
        name: a.name,
        description: (a.description || '').slice(0, 120),
      }));
      return { app, actions, count: actions.length };
    }

    case 'execute': {
      if (!name) throw new Error('Missing required field: name (action name from discover)');

      // Rate limit execute calls to prevent bulk spam (was 85 parallel calls in one turn).
      // Limit: 10 calls per 30s. max_tool_iterations: 15 provides the per-turn safety net.
      const rateCheck = checkComposioRateLimit(entityId);
      if (rateCheck !== true) {
        composioRateLimitSeq++;
        return {
          error: `Rate limited (seq=${composioRateLimitSeq}) — too many actions. Wait ${Math.ceil(rateCheck / 1000)}s and retry the remaining ${name} calls one at a time.`,
          hint: `You hit the rate limit. Wait ${Math.ceil(rateCheck / 1000)} seconds, then send the remaining emails one by one — NOT in parallel. Already-sent emails were delivered successfully.`,
        };
      }

      const resp = await composioFetch(`/api/v2/actions/${name}/execute`, 'POST', {
        entityId,
        appName: app,
        input,
      });
      if (resp.status >= 400) {
        return { error: `Execute failed (HTTP ${resp.status})`, details: resp.data };
      }
      // Compact the response — stringify and truncate safely
      const result = resp.data;
      const raw = typeof result === 'string' ? result : JSON.stringify(result, null, 0);
      if (raw.length > MAX_PROXY_RESPONSE) {
        return { result: raw.slice(0, MAX_PROXY_RESPONSE), truncated: true, originalSize: raw.length };
      }
      return { result };
    }

    default:
      throw new Error(`Unknown action "${action}". Use: accounts, connect, discover, execute`);
  }
}

// ─── Batch Endpoint ─────────────────────────────────────────────────────────
// Executes a JavaScript script with pre-loaded browser helpers in a single call.
// Turns 5+ LLM round-trips into 1-2 by letting the model write a multi-step
// script that runs server-side. Inspired by Browser-Use CodeAgent pattern.

const BATCH_TIMEOUT_MS = 60_000;
const BATCH_MAX_CODE_SIZE = 10_000;
const BATCH_MAX_STEPS = 20;

async function handleBatch(body) {
  const { code, timeout = BATCH_TIMEOUT_MS } = body;
  if (!code) throw new Error('Missing required field: code');
  if (code.length > BATCH_MAX_CODE_SIZE) {
    throw new Error(`Code too large (${code.length} chars, max ${BATCH_MAX_CODE_SIZE})`);
  }

  const logs = [];
  const steps = [];
  const startTime = Date.now();
  let stepCount = 0;

  // Track each helper call for transparency
  function trackStep(endpoint, args, result) {
    stepCount++;
    if (stepCount > BATCH_MAX_STEPS) {
      throw new Error(`Too many steps (max ${BATCH_MAX_STEPS}). Simplify your script.`);
    }
    const duration = Date.now() - (steps.length > 0 ? steps[steps.length - 1]._ts : startTime);
    steps.push({
      step: stepCount,
      endpoint,
      args: typeof args === 'string' ? args : JSON.stringify(args).slice(0, 200),
      ok: !result.error,
      duration_ms: duration,
      _ts: Date.now(),
    });
    return result;
  }

  // Pre-loaded async helper functions — each wraps an existing handler
  // All helpers accept flexible signatures to tolerate model mistakes:
  //   search("query") OR search({query: "...", num: 5})
  //   navigate("url") OR navigate({url: "..."})
  //   proxy({url, method}) OR proxy("url")
  const helpers = {
    navigate: async (urlOrOpts, opts = {}) => {
      if (typeof urlOrOpts === 'object') {
        const { url, ...rest } = urlOrOpts;
        return trackStep('/navigate', url, await handleNavigate({ url, ...rest }));
      }
      return trackStep('/navigate', urlOrOpts, await handleNavigate({ url: urlOrOpts, ...opts }));
    },
    read: async (urlOrOpts, opts = {}) => {
      if (typeof urlOrOpts === 'object') {
        const { url, ...rest } = urlOrOpts;
        return trackStep('/read', url, await handleRead({ url, ...rest }));
      }
      return trackStep('/read', urlOrOpts, await handleRead({ url: urlOrOpts, ...opts }));
    },
    search: async (queryOrOpts, num = 5) => {
      if (typeof queryOrOpts === 'object') {
        const q = queryOrOpts.query || queryOrOpts.q || '';
        const n = queryOrOpts.num || queryOrOpts.count || num;
        return trackStep('/search', q, await handleSearch({ query: q, num: n }));
      }
      return trackStep('/search', queryOrOpts, await handleSearch({ query: queryOrOpts, num }));
    },
    proxy: async (urlOrOpts) => {
      const opts = typeof urlOrOpts === 'string' ? { url: urlOrOpts, method: 'GET' } : urlOrOpts;
      const raw = await handleProxy(opts);
      // Parse compacted body string back to object for script access
      if (raw.body && typeof raw.body === 'string') {
        try { raw.body = JSON.parse(raw.body); } catch { /* keep as string */ }
      }
      // Also expose as .data for models that use proxy().data instead of proxy().body
      if (raw.body && !raw.data) raw.data = raw.body;
      return trackStep('/proxy', opts.url || opts.method, raw);
    },
    screenshot: async (urlOrOpts, opts = {}) => {
      if (typeof urlOrOpts === 'object') {
        const { url, ...rest } = urlOrOpts;
        return trackStep('/screenshot', url, await handleScreenshot({ url, ...rest }));
      }
      return trackStep('/screenshot', urlOrOpts, await handleScreenshot({ url: urlOrOpts, ...opts }));
    },
    extract: async (html, url) => {
      return trackStep('extract', url, extractMarkdownFromHtml(html));
    },
    log: (...args) => {
      logs.push(args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' '));
    },
  };

  // Build sandboxed context with helpers + safe JS builtins
  const sandbox = {
    ...helpers,
    console: { log: helpers.log, error: helpers.log, warn: helpers.log, info: helpers.log },
    JSON, Array, Object, String, Number, Boolean, Date, Math, RegExp,
    Map, Set, Promise, URL, URLSearchParams,
    encodeURIComponent, decodeURIComponent, parseInt, parseFloat, isNaN, isFinite,
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 10_000)),
  };

  const context = vm.createContext(sandbox);

  // Normalize code: handle common model patterns
  let normalizedCode = code;
  // If model defines async function main() {...} but never calls it, auto-call it
  if (/async\s+function\s+main\s*\(/.test(normalizedCode) && !/main\s*\(/.test(normalizedCode.replace(/async\s+function\s+main\s*\([^)]*\)/, ''))) {
    normalizedCode = normalizedCode + '\nreturn await main();';
  }
  // If model wraps in (async () => {...})(), unwrap since we already wrap
  normalizedCode = normalizedCode.replace(/^\s*\(\s*async\s*\(\s*\)\s*=>\s*\{/, '').replace(/\}\s*\)\s*\(\s*\)\s*;?\s*$/, '');

  // Wrap user code in async IIFE
  const wrappedCode = `(async () => {\n${normalizedCode}\n})()`;

  try {
    const script = new vm.Script(wrappedCode, { filename: 'batch-script.js' });
    const resultPromise = script.runInContext(context);

    // Race against timeout
    const effectiveTimeout = Math.min(timeout, BATCH_TIMEOUT_MS);
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`Batch timed out after ${effectiveTimeout}ms`)), effectiveTimeout)
    );

    const result = await Promise.race([resultPromise, timeoutPromise]);

    // Clean step metadata
    for (const s of steps) delete s._ts;

    return {
      result: result !== undefined ? result : null,
      steps,
      ...(logs.length > 0 ? { logs } : {}),
      duration_ms: Date.now() - startTime,
      hint: 'Batch completed. Use the result to answer the user. Do NOT make additional calls.',
    };
  } catch (err) {
    for (const s of steps) delete s._ts;

    return {
      error: err.message,
      steps,
      ...(logs.length > 0 ? { logs } : {}),
      duration_ms: Date.now() - startTime,
      hint: 'Batch script failed. Check the error and steps to understand what happened.',
    };
  }
}

// BD Dataset Scraper removed — Easy Scraper was costing $20/day.
// Zillow/Booking now handled via Direct Playwright + BD Web Unlocker fallback.


// ─── Image Generation via Gemini / Imagen API ──────────────────────────────
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const IMAGE_MODEL = process.env.IMAGE_MODEL || 'imagen-4.0-generate-001';

// ─── Render: convert any document to PDF via Gotenberg ──────────────────────
// Supports: HTML, DOCX, XLSX, PPTX, ODT, ODS, CSV, RTF, TXT → PDF
// Bot writes file to shared /screenshots volume, then calls this endpoint.
// Gotenberg uses Chromium for HTML and LibreOffice for Office formats.

const GOTENBERG_URL = process.env.GOTENBERG_URL || 'http://gotenberg:3000';

async function handleRender(body) {
  const { file, format = 'pdf' } = body;
  if (!file) throw new Error('Missing required field: file (filename in /screenshots/)');

  const inputPath = join('/screenshots', basename(file));
  if (!existsSync(inputPath)) {
    throw new Error(`File not found: ${basename(file)}. Write it to /zeroclaw-data/workspace/screenshots/ first.`);
  }

  const ext = basename(file).split('.').pop()?.toLowerCase() || '';
  const isHtml = ['html', 'htm'].includes(ext);
  const outName = `generated_${randomUUID().replace(/-/g, '').slice(0, 12)}.pdf`;
  const outPath = join('/screenshots', outName);

  console.log(`[render] ${basename(file)} → ${outName} (${ext} → pdf via Gotenberg)`);

  // Build multipart form for Gotenberg API
  let fileBytes = require('fs').readFileSync(inputPath);
  const boundary = `----FormBoundary${randomUUID().replace(/-/g, '')}`;

  // Gotenberg routes: /forms/chromium/convert/html for HTML, /forms/libreoffice/convert for Office
  const route = isHtml
    ? '/forms/chromium/convert/html'
    : '/forms/libreoffice/convert';

  // For HTML: inject print styles directly into the HTML to force all slides/sections visible.
  // Sending a separate CSS file doesn't work — Gotenberg doesn't auto-link it.
  if (isHtml) {
    let html = fileBytes.toString('utf-8');
    const printStyles = `<style>
      @media print, screen {
        .slide, [class*="slide"], section, .page, [class*="section"] {
          display: block !important; visibility: visible !important; opacity: 1 !important;
          position: relative !important; transform: none !important;
          page-break-inside: avoid; page-break-after: always;
        }
        .controls, .slide-number, nav, button, [class*="control"] { display: none !important; }
        body, html { overflow: visible !important; height: auto !important; }
      }
    </style>`;
    // Inject before </head> or at start of <body>
    if (html.includes('</head>')) {
      html = html.replace('</head>', `${printStyles}</head>`);
    } else {
      html = printStyles + html;
    }
    fileBytes = Buffer.from(html, 'utf-8');
  }

  // Gotenberg Chromium route requires filename "index.html"
  const uploadFilename = isHtml ? 'index.html' : basename(file);

  // Build multipart body
  const parts = [];
  parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${uploadFilename}"\r\nContent-Type: application/octet-stream\r\n\r\n`);
  const bodyParts = [Buffer.from(parts[0]), fileBytes, Buffer.from('\r\n')];

  if (isHtml) {
    // Chromium-specific options
    const marginPart = `--${boundary}\r\nContent-Disposition: form-data; name="marginTop"\r\n\r\n0.5\r\n`;
    const marginBPart = `--${boundary}\r\nContent-Disposition: form-data; name="marginBottom"\r\n\r\n0.5\r\n`;
    const bgPart = `--${boundary}\r\nContent-Disposition: form-data; name="printBackground"\r\n\r\ntrue\r\n`;
    bodyParts.push(Buffer.from(marginPart + marginBPart + bgPart));
  }

  bodyParts.push(Buffer.from(`--${boundary}--\r\n`));
  const multipartBody = Buffer.concat(bodyParts);

  const resp = await fetch(`${GOTENBERG_URL}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
    body: multipartBody,
    signal: AbortSignal.timeout(60000),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    console.log(`[render] Gotenberg error: ${resp.status} ${errText.slice(0, 200)}`);
    throw new Error(`Document conversion failed (${resp.status}): ${errText.slice(0, 200)}`);
  }

  const pdfBuffer = Buffer.from(await resp.arrayBuffer());
  require('fs').writeFileSync(outPath, pdfBuffer);

  console.log(`[render] OK: ${outName} (${pdfBuffer.length} bytes)`);

  return {
    file: `/screenshots/${outName}`,
    format: 'pdf',
    size: pdfBuffer.length,
    hint: `Converted to PDF. Send to user with:\n[FILE:/zeroclaw-data/workspace/screenshots/${outName}]`,
  };
}

async function handleImageGenerate(body) {
  const { prompt, aspectRatio = '1:1' } = body;
  if (!prompt) throw new Error('Missing required field: prompt');
  if (!GEMINI_API_KEY) {
    return { error: 'Image generation not configured (no GEMINI_API_KEY)' };
  }

  console.log(`[image-generate] prompt="${prompt.slice(0, 80)}" model=${IMAGE_MODEL}`);

  try {
    const isImagen = IMAGE_MODEL.startsWith('imagen');
    let imageBase64;

    if (isImagen) {
      // Imagen API — uses predict endpoint
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${IMAGE_MODEL}:predict?key=${GEMINI_API_KEY}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            instances: [{ prompt }],
            parameters: { sampleCount: 1, aspectRatio },
          }),
          signal: AbortSignal.timeout(30000),
        },
      );
      if (!resp.ok) {
        const text = await resp.text();
        console.log(`[image-generate] Imagen API error: ${resp.status} ${text.slice(0, 200)}`);
        return { error: `Image generation failed: ${resp.status}`, details: text.slice(0, 300) };
      }
      const data = await resp.json();
      imageBase64 = data.predictions?.[0]?.bytesBase64Encoded;
    } else {
      // Gemini native image generation — uses generateContent endpoint
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${IMAGE_MODEL}:generateContent?key=${GEMINI_API_KEY}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseModalities: ['IMAGE', 'TEXT'] },
          }),
          signal: AbortSignal.timeout(30000),
        },
      );
      if (!resp.ok) {
        const text = await resp.text();
        console.log(`[image-generate] Gemini API error: ${resp.status} ${text.slice(0, 200)}`);
        return { error: `Image generation failed: ${resp.status}`, details: text.slice(0, 300) };
      }
      const data = await resp.json();
      const parts = data.candidates?.[0]?.content?.parts || [];
      const imagePart = parts.find(p => p.inlineData?.mimeType?.startsWith('image/'));
      imageBase64 = imagePart?.inlineData?.data;
    }

    if (!imageBase64) {
      return { error: 'No image returned by the API. The prompt may have been blocked by safety filters.' };
    }

    // Save to shared screenshots volume
    const filename = `generated_${randomUUID().slice(0, 8)}.png`;
    const filepath = join(SCREENSHOTS_DIR, filename);
    await writeFile(filepath, Buffer.from(imageBase64, 'base64'));

    console.log(`[image-generate] Saved ${filepath} (${Math.round(imageBase64.length * 0.75 / 1024)}KB)`);

    return {
      file: `/screenshots/${filename}`,
      prompt,
      hint: 'Image generated. Include the file path in your reply using [IMAGE:/zeroclaw-data/workspace/screenshots/' + filename + '] so the user can see it.',
    };
  } catch (e) {
    console.log(`[image-generate] Error: ${e.message}`);
    return { error: `Image generation failed: ${e.message}` };
  }
}

/** Route handler. */
async function handleRequest(req, res) {
  // CORS preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    });
    res.end();
    return;
  }

  // Health check
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        status: 'ok',
        activeSessions,
        maxConcurrent: MAX_CONCURRENT,
        interactiveSessions: sessions.size,
        maxSessions: MAX_SESSIONS,
        browserConnected: browser?.isConnected() ?? false,
      }),
    );
    return;
  }

  // ── Site APIs management (admin) ──────────────────────────────────
  if (req.url === '/site-apis' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ apis: siteApis }));
    return;
  }
  if (req.url === '/site-apis' && req.method === 'POST') {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString());
        if (!body.domain || !body.match) throw new Error('Missing domain or match');
        siteApis.push(body);
        // Persist to disk
        const { writeFileSync: wfs } = require('node:fs');
        wfs(join(__dirname, 'site-apis.json'), JSON.stringify({ apis: siteApis }, null, 2));
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, total: siteApis.length }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }
  if (req.url?.startsWith('/site-apis/') && req.method === 'DELETE') {
    const domain = decodeURIComponent(req.url.replace('/site-apis/', ''));
    const before = siteApis.length;
    siteApis = siteApis.filter(a => a.domain !== domain);
    if (siteApis.length < before) {
      const { writeFileSync: wfs } = require('node:fs');
      wfs(join(__dirname, 'site-apis.json'), JSON.stringify({ apis: siteApis }, null, 2));
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, deleted: before - siteApis.length, total: siteApis.length }));
    return;
  }

  // GET /composio/validate/<linkId> — validate a Composio connect link ID.
  // Called by the Rust adapter before sending messages with connect.composio.dev URLs.
  // Returns {valid: true/false}. No auth required (internal network only).
  const validateMatch = req.url.match(/^\/composio\/validate\/(lk_[a-zA-Z0-9_-]+)$/);
  if (validateMatch && req.method === 'GET') {
    const linkId = validateMatch[1];
    const valid = isValidComposioLink(linkId);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ valid, linkId }));
    return;
  }

  if (!authenticate(req, res)) return;

  if (req.method !== 'POST' && !(req.method === 'DELETE' && req.url === '/session/close')) {
    res.writeHead(405, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Method not allowed' }));
    return;
  }

  if (!acquireSlot()) {
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        error: `Too many concurrent sessions (max ${MAX_CONCURRENT})`,
      }),
    );
    return;
  }

  try {
    const body = await readBody(req);
    let result;

    // Handle /composio/<entityId> and /composio/<entityId>/<action>/<app> patterns
    let routeUrl = req.url;
    if (req.url.startsWith('/composio/')) {
      const parts = req.url.replace('/composio/', '').split('/');
      const pathEntityId = parts[0]?.split('?')[0];
      if (pathEntityId) {
        body.entityId = body.entityId || pathEntityId;
        // /composio/<entityId>/<action>/<app> pattern
        if (parts[1]) body.action = body.action || parts[1];
        if (parts[2]) body.app = body.app || parts[2];
        routeUrl = '/composio';
      }
    }

    switch (routeUrl) {
      case '/navigate':
        result = await handleNavigate(body);
        break;
      case '/screenshot':
        result = await handleScreenshot(body);
        break;
      case '/proxy':
        result = await handleProxy(body);
        break;
      case '/read':
        result = await handleRead(body);
        break;
      case '/search':
        result = await handleSearch(body);
        break;
      case '/composio':
        result = await handleComposio(body);
        break;
      case '/batch':
        result = await handleBatch(body);
        break;
      case '/image-generate':
        result = await handleImageGenerate(body);
        break;
      case '/render':
        result = await handleRender(body);
        break;
      // Interactive session endpoints
      case '/session/navigate':
        result = await handleSessionNavigate(body);
        break;
      case '/session/click':
        result = await handleSessionClick(body);
        break;
      case '/session/type':
        result = await handleSessionType(body);
        break;
      case '/session/select':
        result = await handleSessionSelect(body);
        break;
      case '/session/snapshot':
        result = await handleSessionSnapshot(body);
        break;
      case '/session/screenshot':
        result = await handleSessionScreenshot(body);
        break;
      case '/session/read-content':
        result = await handleSessionReadContent(body);
        break;
      case '/session/tabs':
        result = await handleSessionTabs(body);
        break;
      case '/session/wait':
        result = await handleSessionWait(body);
        break;
      case '/session/close':
        result = await handleSessionClose(body);
        break;
      default:
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          error: `Unknown endpoint "${req.url}". Available: /navigate, /read, /search, /screenshot, /proxy, /image-generate, /composio, /batch, /session/*. Do NOT invent endpoints.`,
        }));
        return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[${req.url}] Error: ${message}`);
    // Return 200 with error field so the bot sees the message (HTTP 500 gets swallowed)
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: message + ' Do NOT retry the same call.' }));
  } finally {
    releaseSlot();
  }
}

/** Main entry point. */
async function main() {
  console.log(`Starting Playwright sidecar (concurrency=${MAX_CONCURRENT}, timeout=${TIMEOUT_MS}ms)`);

  await mkdir(SCREENSHOTS_DIR, { recursive: true });
  await mkdir(STORAGE_DIR, { recursive: true });

  browser = await chromium.launch({
    args: STEALTH_ARGS,
  });
  console.log(`Chromium launched: ${browser.version()}`);

  // Clean up idle/expired sessions every 60 seconds
  setInterval(cleanupSessions, 60_000);

  const server = createServer(handleRequest);
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Playwright sidecar listening on 0.0.0.0:${PORT}`);
  });

  // Graceful shutdown
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, async () => {
      console.log(`Received ${signal}, shutting down...`);
      server.close();
      // Close all interactive sessions
      for (const id of sessions.keys()) {
        await closeSession(id).catch(() => {});
      }
      await browser?.close();
      process.exit(0);
    });
  }
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
