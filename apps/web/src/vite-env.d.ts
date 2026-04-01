/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_URL: string;
  readonly VITE_GOOGLE_CLIENT_ID: string;
  readonly VITE_STRIPE_PRO_PRICE_ID: string;
  readonly VITE_CRISP_WEBSITE_ID: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

// Meta Pixel (loaded in index.html)
declare function fbq(
  action: 'track' | 'trackCustom',
  event: string,
  params?: Record<string, unknown>,
  options?: { eventID?: string },
): void;
declare function fbq(
  action: 'init',
  pixelId: string,
  advancedMatching?: { em?: string; fn?: string; ln?: string; ph?: string },
): void;

// Google Ads / GA4 (loaded in index.html)
declare function gtag(command: string, ...args: unknown[]): void;

// View Transitions API (Chromium 111+)
interface ViewTransition {
  finished: Promise<void>;
  ready: Promise<void>;
  updateCallbackDone: Promise<void>;
}
interface Document {
  startViewTransition?(callback: () => Promise<void> | void): ViewTransition;
}
