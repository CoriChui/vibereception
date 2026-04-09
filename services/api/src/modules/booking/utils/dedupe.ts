/**
 * Build a fuzzy dedup key for customer matching across providers.
 * Key: lower(name trimmed) + last-4-phone-digits + email-domain [+ instagramId]
 *
 * This MUST stay byte-identical across all provider implementations —
 * customers created by one provider need to match when queried by another.
 */
export function buildDedupeKey(input: {
  name?: string;
  phone?: string;
  email?: string;
  instagramId?: string;
}): string | null {
  const name = input.name?.trim().toLowerCase().replace(/\s+/g, ' ') ?? '';
  const phoneDigits = (input.phone ?? '').replace(/\D/g, '');
  const lastFour = phoneDigits.slice(-4);
  const emailDomain = input.email?.split('@')[1]?.toLowerCase() ?? '';
  const ig = input.instagramId?.toLowerCase() ?? '';
  const parts = [name, lastFour, emailDomain, ig].filter(Boolean);
  return parts.length > 0 ? parts.join('|') : null;
}
