/**
 * Query parsing shared by the dashboard list endpoints (vacant units, payments,
 * documents).
 *
 * These endpoints take page/limit from the query string and echo dates that the
 * dashboard sends as either a full ISO timestamp or a bare `YYYY-MM-DD` from a
 * date input. A bare date is interpreted as UTC midnight; `dateTo` is promoted
 * to the last millisecond of the day so the range is genuinely inclusive (a
 * plain `new Date('2026-01-05')` would silently drop everything after 00:00).
 */

/** Matches a bare calendar date, the form an <input type="date"> submits. */
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** A query value as a trimmed string, or undefined when absent / not scalar. */
export function queryString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Parse an integer, clamped to [min, max]. Falls back on NaN/absent values. */
export function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

/** Parse a page number; any value below 1 (or garbage) becomes `fallback`. */
export function parsePage(value: unknown, fallback = 1): number {
  const parsed = parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return parsed;
}

/** Parse an optional integer filter; non-numeric values are ignored. */
export function optionalInt(value: unknown): number | undefined {
  const parsed = parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Parse a date bound from the query string.
 *
 * @param endOfDay when the value is a bare date, return 23:59:59.999 UTC instead
 *                 of 00:00:00.000 UTC, so `dateTo` includes the whole day.
 */
export function parseDateBound(value: unknown, endOfDay = false): Date | undefined {
  const raw = queryString(value);
  if (!raw) return undefined;

  if (DATE_ONLY.test(raw)) {
    const suffix = endOfDay ? 'T23:59:59.999Z' : 'T00:00:00.000Z';
    return new Date(raw + suffix);
  }

  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}
