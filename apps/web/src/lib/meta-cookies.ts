// _fbp format: fb.{version}.{timestamp}.{random}
const FBP_REGEX = /^fb\.\d+\.\d+\..+$/;
// _fbc format: fb.1.{timestamp}.{fbclid}
const FBC_REGEX = /^fb\.\d+\.\d+\..+$/;

const FBCLID_SESSION_KEY = 'receptionist_fbclid';
const GCLID_SESSION_KEY = 'receptionist_gclid';

/** Capture fbclid and gclid from URL and persist in sessionStorage for SPA navigation. */
export function captureAdClickIds(): void {
  const params = new URLSearchParams(window.location.search);
  const fbclid = params.get('fbclid');
  if (fbclid) {
    sessionStorage.setItem(FBCLID_SESSION_KEY, fbclid);
  }
  const gclid = params.get('gclid');
  if (gclid) {
    sessionStorage.setItem(GCLID_SESSION_KEY, gclid);
  }
}

/** @deprecated Use captureAdClickIds instead. */
export const captureFbclid = captureAdClickIds;

/** Read and validate Meta Pixel cookies (_fbp and _fbc) from the browser. */
export function getMetaCookies(): {
  fbp?: string;
  fbc?: string;
  gaClientId?: string;
  gaSessionId?: string;
  gclid?: string;
} {
  const cookies = document.cookie.split('; ');
  let fbp: string | undefined;
  let fbc: string | undefined;
  let gaClientId: string | undefined;
  let gaSessionId: string | undefined;

  for (const cookie of cookies) {
    if (cookie.startsWith('_fbp=')) {
      const val = cookie.slice(5);
      if (FBP_REGEX.test(val)) fbp = val;
    } else if (cookie.startsWith('_fbc=')) {
      const val = cookie.slice(5);
      if (FBC_REGEX.test(val)) fbc = val;
    } else if (cookie.startsWith('_ga=')) {
      // _ga format: GA1.1.123456789.987654321 — client_id is the last two segments
      const val = cookie.slice(4);
      const parts = val.split('.');
      if (parts.length >= 4) {
        gaClientId = parts.slice(2).join('.');
      }
    } else if (cookie.startsWith('_ga_')) {
      // _ga_<CONTAINER> cookie has two formats:
      // GS1 (old): GS1.1.<session_id>.<timestamp> — session_id is the 3rd dot-segment
      // GS2 (new): GS2.2.s<session_id>$o<n>$g<n>$t<ts>$j<n>$l<n>$h<n> — session_id after 's' prefix
      const val = cookie.split('=')[1] ?? '';
      const parts = val.split('.');
      if (parts.length >= 3) {
        const segment = parts[2];
        if (segment.startsWith('s') && segment.includes('$')) {
          // GS2 format: extract numeric session_id after 's' prefix, before first '$'
          gaSessionId = segment.slice(1).split('$')[0];
        } else {
          // GS1 format: segment is the numeric session_id directly
          gaSessionId = segment;
        }
      }
    }
  }

  // Fallback: construct _fbc from fbclid when ad blockers prevent Meta Pixel from setting the cookie
  if (!fbc) {
    const fbclid =
      new URLSearchParams(window.location.search).get('fbclid') ||
      sessionStorage.getItem(FBCLID_SESSION_KEY);
    if (fbclid) {
      fbc = `fb.1.${Date.now()}.${fbclid}`;
    }
  }

  // gclid from URL or sessionStorage
  const gclid =
    new URLSearchParams(window.location.search).get('gclid') ||
    sessionStorage.getItem(GCLID_SESSION_KEY) ||
    undefined;

  return { fbp, fbc, gaClientId, gaSessionId, gclid };
}
