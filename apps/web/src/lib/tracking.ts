const analyticsEnabled = import.meta.env.VITE_ANALYTICS_ENABLED !== 'false';

// Replace these with your own IDs
export const GA4_ID = 'G-XXXXXXXXXX';
export const GOOGLE_ADS_ID = 'AW-XXXXXXXXXXX';
export const META_PIXEL_ID = 'PIXEL_ID';

export const CONVERSION_LABELS = {
  SIGNUP: `${GOOGLE_ADS_ID}/XXXXXXX`,
  PURCHASE: `${GOOGLE_ADS_ID}/XXXXXXX`,
  BEGIN_CHECKOUT: `${GOOGLE_ADS_ID}/XXXXXXX`,
} as const;

/** Fire GA4 page_view + Meta Pixel PageView on SPA route changes. */
export function trackPageView(url: string): void {
  if (!analyticsEnabled) return;
  if (typeof gtag === 'function') {
    gtag('config', GA4_ID, { page_path: url });
  }
  if (typeof fbq === 'function') {
    fbq('track', 'PageView');
  }
}

/**
 * Set user identity for Meta Pixel (Advanced Matching) and Google (Enhanced Conversions + GA4 user_id).
 * Call after successful login or signup.
 */
const USER_EMAIL_KEY = 'receptionist_user_email';

export function identifyUser(email: string, userId: string, name?: string | null): void {
  if (!analyticsEnabled) return;

  try {
    localStorage.setItem(USER_EMAIL_KEY, email);
  } catch {
    // localStorage unavailable
  }

  // Meta Pixel — Advanced Matching
  if (typeof fbq === 'function') {
    const nameParts = name?.trim().split(/\s+/) ?? [];
    const userData: Record<string, string> = {
      em: email,
      external_id: userId,
    };
    if (nameParts[0]) userData.fn = nameParts[0];
    if (nameParts.length > 1) userData.ln = nameParts.slice(1).join(' ');
    fbq('init', META_PIXEL_ID, userData);
  }

  // Google Ads — Enhanced Conversions
  if (typeof gtag === 'function') {
    gtag('set', 'user_data', { email });
  }

  // GA4 — cross-device attribution via user_id
  if (typeof gtag === 'function') {
    gtag('config', GA4_ID, { user_id: userId });
  }
}

/** Clear tracking identity on logout. */
export function clearUserData(): void {
  if (!analyticsEnabled) return;
  if (typeof gtag === 'function') {
    gtag('config', GA4_ID, { user_id: undefined });
  }
  try {
    localStorage.removeItem(USER_EMAIL_KEY);
  } catch {
    // localStorage unavailable
  }
}

/**
 * Fire purchase/subscribe conversion events from Stripe checkout return URL.
 * Must run before auth guard can redirect and discard query params.
 */
export function trackCheckoutReturn(): void {
  if (!analyticsEnabled) return;

  const params = new URLSearchParams(window.location.search);
  const checkout = params.get('checkout');
  if (!checkout) return;

  try {
    const email = localStorage.getItem(USER_EMAIL_KEY);
    if (email && typeof gtag === 'function') {
      gtag('set', 'user_data', { email });
    }
  } catch {
    // localStorage unavailable
  }

  const sessionId = params.get('session_id') ?? '';
  const amount = parseFloat(params.get('amount') ?? '0');

  if (checkout === 'success') {
    fbq('track', 'Subscribe', { currency: 'USD', value: amount }, { eventID: sessionId });
    gtag('event', 'conversion', {
      send_to: CONVERSION_LABELS.PURCHASE,
      value: amount,
      currency: 'USD',
      transaction_id: sessionId,
    });
  }
}
