import api from './api';

/**
 * Client for the maintenance triage endpoints.
 *
 * The backend owns every classification and every vendor score. This module
 * only transports them and turns HTTP outcomes into a discriminated union, so a
 * page cannot accidentally render an error body as a triage.
 */

export type TriageSeverity = 'EMERGENCY' | 'URGENT' | 'ROUTINE' | 'LOW';
export type MaintenancePriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'EMERGENCY';

export interface TriageSignal {
  ruleId: string;
  label: string;
  severity: TriageSeverity;
  category: string;
  field: 'title' | 'description';
  excerpt: string;
}

export interface VendorCandidate {
  vendorId: string;
  name: string;
  score: number;
  specialty: string;
  serviceAreaMatch: boolean;
  averageRating: number | null;
  ratingCount: number;
  openWorkOrders: number;
  hourlyRate: number | null;
  reasons: string[];
}

export interface Triage {
  id: string;
  maintenanceRequestId: string;
  version: string;
  severity: TriageSeverity;
  recommendedPriority: MaintenancePriority;
  category: string;
  responseTargetHours: number;
  summary: string;
  signals: TriageSignal[];
  safetyFlags: string[];
  vendorCandidates: VendorCandidate[];
  recommendedVendorId: string | null;
  requestUpdatedAt: string;
  aiAssisted: boolean;
  stale: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MaintenanceSummary {
  id: string;
  title: string;
  description: string;
  status: string;
  priority: MaintenancePriority;
  createdAt: string;
  updatedAt: string;
  Rental?: { id: string; title: string; unitNumber?: string | null } | null;
}

export interface DispatchResult {
  workOrderId: string;
  assignmentId: string;
  vendorId: string;
  vendorName: string;
}

export type TriageFailure = {
  kind: 'forbidden' | 'notFound' | 'invalid' | 'conflict' | 'unavailable' | 'error';
  message: string;
  code?: string;
};

export type ListResult =
  | { kind: 'success'; requests: MaintenanceSummary[] }
  | TriageFailure;

export type TriageResult =
  | { kind: 'success'; triage: Triage }
  | { kind: 'notTriaged' }
  | TriageFailure;

export type RunTriageResult =
  | { kind: 'success'; triage: Triage }
  | TriageFailure;

export type DispatchOutcome =
  | { kind: 'success'; dispatch: DispatchResult }
  | TriageFailure;

function messageFrom(error: unknown, fallback: string): string {
  const response = (error as { response?: { data?: unknown } })?.response;
  const data = response?.data as
    | { error?: { message?: string; code?: string } | string; message?: string }
    | undefined;
  if (data && typeof data.error === 'object' && data.error?.message) return data.error.message;
  if (data && typeof data.error === 'string' && data.error) return data.error;
  if (data?.message) return data.message;
  return fallback;
}

function failureFrom(error: unknown, fallback: string): TriageFailure {
  const status = (error as { response?: { status?: number } })?.response?.status;
  const data = (error as { response?: { data?: unknown } })?.response?.data as
    | { error?: { code?: string } }
    | undefined;
  const code = data?.error?.code;
  if (status === 401 || status === 403) {
    return { kind: 'forbidden', message: messageFrom(error, 'You do not have access to this request.'), code };
  }
  if (status === 404) {
    return { kind: 'notFound', message: messageFrom(error, 'Maintenance request not found.'), code };
  }
  if (status === 409) {
    return { kind: 'conflict', message: messageFrom(error, 'That action is not available.'), code };
  }
  if (status === 400 || status === 422) {
    return { kind: 'invalid', message: messageFrom(error, 'The request could not be processed.'), code };
  }
  if (status === 502 || status === 503) {
    return { kind: 'unavailable', message: messageFrom(error, 'Maintenance triage is unavailable right now.'), code };
  }
  return { kind: 'error', message: messageFrom(error, fallback), code };
}

export async function listMaintenanceRequests(): Promise<ListResult> {
  try {
    const response = await api.get('/maintenance');
    const rows = (response.data?.data ?? []) as MaintenanceSummary[];
    return { kind: 'success', requests: Array.isArray(rows) ? rows : [] };
  } catch (error) {
    return failureFrom(error, 'Could not load maintenance requests.');
  }
}

export async function getTriage(maintenanceRequestId: string): Promise<TriageResult> {
  try {
    const response = await api.get('/maintenance/' + maintenanceRequestId + '/triage');
    return { kind: 'success', triage: response.data.data.triage as Triage };
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status;
    const code = (error as { response?: { data?: { error?: { code?: string } } } })?.response?.data?.error
      ?.code;
    if (status === 404 && code === 'TRIAGE_NOT_FOUND') return { kind: 'notTriaged' };
    return failureFrom(error, 'Could not load the triage.');
  }
}

export async function runTriage(maintenanceRequestId: string): Promise<RunTriageResult> {
  try {
    const response = await api.post('/maintenance/' + maintenanceRequestId + '/triage');
    return { kind: 'success', triage: response.data.data.triage as Triage };
  } catch (error) {
    return failureFrom(error, 'Maintenance triage failed.');
  }
}

export async function dispatchVendor(
  maintenanceRequestId: string,
  vendorId?: string
): Promise<DispatchOutcome> {
  try {
    const body = vendorId ? { vendorId } : {};
    const response = await api.post('/maintenance/' + maintenanceRequestId + '/dispatch', body);
    return { kind: 'success', dispatch: response.data.data as DispatchResult };
  } catch (error) {
    return failureFrom(error, 'Could not dispatch a vendor.');
  }
}
