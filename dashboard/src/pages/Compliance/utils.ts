import type { JsonValue } from '../../types/compliance';

/** Severity values understood by the dashboard's snackbar pattern. */
export type ToastSeverity = 'success' | 'error' | 'warning' | 'info';

interface ErrorEnvelope {
  response?: {
    status?: number;
    data?: { message?: unknown } | null;
  };
  message?: unknown;
}

/**
 * Extract the message the backend sent instead of replacing 403/409 with a
 * generic failure. complianceService rethrows axios errors unchanged, so the
 * response body is still available here.
 */
export function getErrorMessage(error: unknown, fallback: string): string {
  const candidate = error as ErrorEnvelope | null;
  const backendMessage = candidate?.response?.data?.message;
  if (typeof backendMessage === 'string' && backendMessage.trim() !== '') {
    return backendMessage;
  }

  const status = candidate?.response?.status;
  if (status === 403) {
    return 'You do not have permission to perform this action.';
  }
  if (status === 404) {
    return 'The requested compliance record could not be found.';
  }
  if (status === 409) {
    return 'That change conflicts with the current compliance records.';
  }

  if (candidate && typeof candidate.message === 'string' && candidate.message.trim() !== '') {
    return candidate.message;
  }
  return fallback;
}

/** Format an ISO timestamp, returning an em dash for missing/invalid values. */
export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString();
}

/** Turn enum-ish wire values (TEXT_GENERATION) into readable labels. */
export function humanize(value: string | null | undefined): string {
  if (!value) return '—';
  return value
    .toLowerCase()
    .split('_')
    .map((part) => (part ? part.charAt(0).toUpperCase() + part.slice(1) : part))
    .join(' ');
}

export interface ParsedScanIssue {
  code?: string;
  severity?: string;
  field?: string;
  excerpt?: string;
  rationale?: string;
}

/**
 * ComplianceScan.issues is stored as an object with an "issues" array and a
 * rulesVersion. Older/partial rows may be null or malformed, so normalize
 * defensively.
 */
export function parseScanIssues(raw: JsonValue | null | undefined): ParsedScanIssue[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const issues = (raw as { [key: string]: JsonValue }).issues;
  if (!Array.isArray(issues)) return [];

  return issues.flatMap((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
    const record = entry as { [key: string]: JsonValue };
    const parsed: ParsedScanIssue = {};
    if (typeof record.code === 'string') parsed.code = record.code;
    if (typeof record.severity === 'string') parsed.severity = record.severity;
    if (typeof record.field === 'string') parsed.field = record.field;
    if (typeof record.excerpt === 'string') parsed.excerpt = record.excerpt;
    if (typeof record.rationale === 'string') parsed.rationale = record.rationale;
    return [parsed];
  });
}
