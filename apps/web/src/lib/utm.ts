const UTM_SESSION_KEY = 'receptionist_utm';
const UTM_PARAMS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'] as const;

export interface UtmParams {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_term?: string;
  utm_content?: string;
}

/** Capture UTM params from URL on first visit and persist in sessionStorage. */
export function captureUtmParams(): void {
  if (sessionStorage.getItem(UTM_SESSION_KEY)) return;

  const search = new URLSearchParams(window.location.search);
  const utms: Record<string, string> = {};
  let hasAny = false;

  for (const key of UTM_PARAMS) {
    const val = search.get(key);
    if (val) {
      utms[key] = val;
      hasAny = true;
    }
  }

  if (hasAny) {
    sessionStorage.setItem(UTM_SESSION_KEY, JSON.stringify(utms));
  }
}

/** Return stored UTM params, or undefined if none were captured. */
export function getUtmParams(): UtmParams | undefined {
  const raw = sessionStorage.getItem(UTM_SESSION_KEY);
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as UtmParams;
  } catch {
    return undefined;
  }
}
