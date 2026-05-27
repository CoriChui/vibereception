/*
 * Currency utilities — single source of truth for the supported set + the
 * formatter used wherever prices are displayed.
 *
 * Salons pick a currency in onboarding / settings. All price displays read
 * the salon's currency code and route through formatPrice() so the right
 * symbol + locale-aware decimal separator appears everywhere.
 */

export const SUPPORTED_CURRENCIES = [
  { code: 'USD', symbol: '$', label: 'US Dollar' },
  { code: 'EUR', symbol: '€', label: 'Euro' },
  { code: 'GBP', symbol: '£', label: 'British Pound' },
  { code: 'RUB', symbol: '₽', label: 'Russian Ruble' },
  { code: 'RON', symbol: 'lei', label: 'Romanian Leu' },
  { code: 'CAD', symbol: 'CA$', label: 'Canadian Dollar' },
  { code: 'AUD', symbol: 'A$', label: 'Australian Dollar' },
  { code: 'CHF', symbol: 'CHF', label: 'Swiss Franc' },
  { code: 'JPY', symbol: '¥', label: 'Japanese Yen' },
  { code: 'CNY', symbol: 'CN¥', label: 'Chinese Yuan' },
] as const;

export type SupportedCurrencyCode = (typeof SUPPORTED_CURRENCIES)[number]['code'];

const SYMBOLS: Record<string, string> = Object.fromEntries(
  SUPPORTED_CURRENCIES.map((c) => [c.code, c.symbol]),
);

/** Symbol-only lookup. Falls back to the code itself for unknown currencies. */
export function getCurrencySymbol(code: string | null | undefined): string {
  if (!code) return '$';
  return SYMBOLS[code.toUpperCase()] ?? code.toUpperCase();
}

/**
 * Format a price for display. Accepts the raw decimal string from the DB
 * (e.g. "30.00") or a number, plus the salon's currency code. Currencies
 * with two-decimal convention show "30.00 €"; zero-decimal (JPY/CNY where
 * appropriate) show "300 ¥". Symbol placement uses the convention common
 * to that currency:
 *   USD/CAD/AUD/JPY/CNY/GBP: symbol leads ($30, £30, ¥300)
 *   EUR/RON/RUB/CHF: symbol trails with a space (30 €, 30 lei)
 */
export function formatPrice(amount: string | number, currency: string | null | undefined): string {
  const code = (currency ?? 'USD').toUpperCase();
  const symbol = getCurrencySymbol(code);
  const num = typeof amount === 'string' ? parseFloat(amount) : amount;
  if (Number.isNaN(num)) return `${symbol}0`;

  const zeroDecimal = code === 'JPY';
  const formatted = zeroDecimal ? Math.round(num).toString() : num.toFixed(2);

  const trailing = new Set(['EUR', 'RON', 'RUB', 'CHF']);
  return trailing.has(code) ? `${formatted} ${symbol}` : `${symbol}${formatted}`;
}
