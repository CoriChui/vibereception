/*
 * Paste-text normalizer — pass-through for raw text the user pasted into
 * the Smart Import field (e.g. a free-form list of upcoming appointments).
 *
 * No structural parsing happens here — the raw text is handed straight to
 * the Haiku extractor which is responsible for finding bookings inside it.
 */

export interface NormalizedText {
  rawText: string;
  /** Approximate token count for cost-tracking — 1 token ≈ 4 characters. */
  approxTokens: number;
}

export function normalizePasteText(input: string): NormalizedText {
  const trimmed = input.trim();
  return {
    rawText: trimmed,
    approxTokens: Math.ceil(trimmed.length / 4),
  };
}
