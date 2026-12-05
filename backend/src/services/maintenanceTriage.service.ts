import { MaintenanceRequest, Prisma, Priority, TriageSeverity, WorkOrderStatus } from '@prisma/client';
import { prisma } from '../config/database';
import { auditService } from './audit.service';

/**
 * Maintenance triage, v1.
 *
 * The classification is deterministic on purpose. A tenant's description is
 * untrusted input, and a model that can be talked into downgrading "smell of
 * gas" is worse than no model at all. Every signal below is a rule with an id,
 * so a manager can see why a request was called an emergency instead of being
 * asked to trust a score.
 *
 * The model is not called here. Ranked vendors are computed from the operator's
 * own vendor roster; nothing is dispatched automatically. A human still presses
 * the button, and that action is audited separately.
 */
export const TRIAGE_RULES_VERSION = '1.0.0';

export const TRIAGE_CATEGORIES = [
  'Plumbing',
  'Electrical',
  'HVAC',
  'Appliance',
  'Carpentry',
  'Painting',
  'Pest control',
  'Other',
] as const;

export type TriageCategory = (typeof TRIAGE_CATEGORIES)[number];

type Severity = 'EMERGENCY' | 'URGENT' | 'ROUTINE' | 'LOW';

interface TriageRule {
  id: string;
  label: string;
  severity: Severity;
  category: TriageCategory;
  pattern: RegExp;
}

interface TriageSignal {
  ruleId: string;
  label: string;
  severity: Severity;
  category: TriageCategory;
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

export interface TriageResult {
  maintenanceRequestId: string;
  version: string;
  severity: TriageSeverity;
  recommendedPriority: Priority;
  category: TriageCategory;
  responseTargetHours: number;
  summary: string;
  signals: TriageSignal[];
  safetyFlags: string[];
  vendorCandidates: VendorCandidate[];
  recommendedVendorId: string | null;
  requestUpdatedAt: Date;
  aiAssisted: boolean;
  stale?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

export class MaintenanceTriageError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'MaintenanceTriageError';
  }
}

/**
 * Safety and urgency rules.
 *
 * Ordering does not matter: all rules run and the highest severity wins.
 * Patterns deliberately avoid \b around phrases that may be written with
 * hyphens or punctuation. They are case-insensitive and never global, so a
 * shared rule object cannot leak lastIndex state between requests.
 */
export const TRIAGE_RULES: TriageRule[] = [
  {
    id: 'GAS_LEAK',
    label: 'Gas leak or smell of gas',
    severity: 'EMERGENCY',
    category: 'Plumbing',
    pattern: /\b(?:gas\s*leak|smell(?:s|ing)?\s+(?:of\s+)?gas|gas\s+smell|natural\s+gas|propane\s+leak)\b/i,
  },
  {
    id: 'FIRE_SMOKE',
    label: 'Fire, smoke, or burning smell',
    severity: 'EMERGENCY',
    category: 'Electrical',
    pattern: /\b(?:fire|flames?|smoke|burning\s+smell|smell(?:s|ing)?\s+burning|scorch(?:ed|ing)?)\b/i,
  },
  {
    id: 'CARBON_MONOXIDE',
    label: 'Carbon monoxide alarm',
    severity: 'EMERGENCY',
    category: 'HVAC',
    pattern: /\b(?:carbon\s+monoxide|co\s+alarm|co\s+detector)\b/i,
  },
  {
    id: 'ACTIVE_FLOOD',
    label: 'Active flooding or sewage backup',
    severity: 'EMERGENCY',
    category: 'Plumbing',
    pattern: /\b(?:flood(?:ing|ed)?|burst\s+pipe|pipe\s+burst|water\s+pouring|standing\s+water|sewage\s+backup|raw\s+sewage|overflowing\s+toilet)\b/i,
  },
  {
    id: 'ELECTRICAL_HAZARD',
    label: 'Electrical sparking or exposed wiring',
    severity: 'EMERGENCY',
    category: 'Electrical',
    pattern: /\b(?:sparking|sparks?|exposed\s+wiring|bare\s+wires?|burning\s+outlet|outlet\s+(?:is\s+)?(?:hot|smoking)|smoke\s+from\s+outlet)\b/i,
  },
  {
    id: 'NO_HEAT',
    label: 'No heat or furnace failure',
    severity: 'URGENT',
    category: 'HVAC',
    pattern: /\b(?:no\s+heat|heat(?:ing)?\s+(?:is\s+)?(?:not\s+working|out)|furnace\s+(?:is\s+)?(?:dead|broken|not\s+working))\b/i,
  },
  {
    id: 'NO_HOT_WATER',
    label: 'No hot water or water-heater failure',
    severity: 'URGENT',
    category: 'Plumbing',
    pattern: /\b(?:no\s+hot\s+water|water\s+heater\s+(?:is\s+)?(?:broken|not\s+working|dead))\b/i,
  },
  {
    id: 'NO_POWER',
    label: 'Loss of power or repeatedly tripping breaker',
    severity: 'URGENT',
    category: 'Electrical',
    pattern: /\b(?:no\s+power|power\s+outage|electrical\s+outage|breaker\s+(?:keeps\s+)?tripping)\b/i,
  },
  {
    id: 'MOLD',
    label: 'Mold or mildew reported',
    severity: 'URGENT',
    category: 'Other',
    pattern: /\b(?:mold|mould|mildew)\b/i,
  },
  {
    id: 'LOCKOUT',
    label: 'Lockout or broken lock',
    severity: 'URGENT',
    category: 'Carpentry',
    pattern: /\b(?:locked\s+out|can'?t\s+(?:get\s+in|lock)|lock\s+(?:is\s+)?(?:broken|jammed)|broken\s+lock)\b/i,
  },
  {
    id: 'REFRIGERATOR_FAILURE',
    label: 'Refrigerator not cooling',
    severity: 'URGENT',
    category: 'Appliance',
    pattern: /\b(?:refrigerator|fridge)\s+(?:is\s+)?(?:not\s+working|broken|dead|warm|not\s+cooling)\b/i,
  },
  {
    id: 'ACTIVE_LEAK',
    label: 'Leak or drip reported',
    severity: 'ROUTINE',
    category: 'Plumbing',
    pattern: /\b(?:leak(?:ing|s)?|dripping|drip)\b/i,
  },
  {
    id: 'PEST_INFESTATION',
    label: 'Pest infestation reported',
    severity: 'ROUTINE',
    category: 'Pest control',
    pattern: /\b(?:roach(?:es)?|cockroach(?:es)?|bed\s?bugs?|mice|mouse|rats?|infestation)\b/i,
  },
  {
    id: 'COSMETIC',
    label: 'Cosmetic issue',
    severity: 'LOW',
    category: 'Painting',
    pattern: /\b(?:paint|scuff|cosmetic|touch[- ]?up)\b/i,
  },
];

const CATEGORY_KEYWORDS: Array<{ category: TriageCategory; pattern: RegExp; weight: number }> = [
  { category: 'Plumbing', pattern: /\b(?:water|leak|faucet|tap|toilet|drain|pipe|sewer|sewage|sink|shower|tub|water\s+heater|clog(?:ged)?)\b/i, weight: 1 },
  { category: 'Electrical', pattern: /\b(?:outlet|breaker|wiring|wire|electrical|power|light(?:ing)?|switch|circuit|spark|voltage)\b/i, weight: 1 },
  { category: 'HVAC', pattern: /\b(?:heat|heating|furnace|a\/?c|air\s+condition(?:ing|er)?|hvac|thermostat|vent|boiler)\b/i, weight: 1 },
  { category: 'Appliance', pattern: /\b(?:refrigerator|fridge|oven|stove|dishwasher|washer|dryer|microwave|appliance)\b/i, weight: 1 },
  { category: 'Carpentry', pattern: /\b(?:door|window|lock|cabinet|floor|drywall|ceiling|roof|shelf|stairs?)\b/i, weight: 1 },
  { category: 'Painting', pattern: /\b(?:paint|painting|scuff|touch[- ]?up)\b/i, weight: 1 },
  { category: 'Pest control', pattern: /\b(?:pest|roach|cockroach|bed\s?bug|mice|mouse|rat|ant|insect|exterminator)\b/i, weight: 1 },
];

const SEVERITY_ORDER: Record<Severity, number> = {
  LOW: 1,
  ROUTINE: 2,
  URGENT: 3,
  EMERGENCY: 4,
};

const PRIORITY_BY_SEVERITY: Record<Severity, Priority> = {
  EMERGENCY: Priority.EMERGENCY,
  URGENT: Priority.HIGH,
  ROUTINE: Priority.MEDIUM,
  LOW: Priority.LOW,
};

const RESPONSE_TARGET_HOURS: Record<Severity, number> = {
  EMERGENCY: 1,
  URGENT: 4,
  ROUTINE: 24,
  LOW: 72,
};

const SPECIALTY_TARGETS: Record<TriageCategory, string[]> = {
  Plumbing: ['PLUMBING'],
  Electrical: ['ELECTRICAL'],
  HVAC: ['HVAC'],
  Appliance: ['APPLIANCE', 'GENERAL_MAINTENANCE'],
  Carpentry: ['CARPENTRY', 'GENERAL_MAINTENANCE'],
  Painting: ['PAINTING'],
  'Pest control': ['PEST_CONTROL', 'PEST', 'GENERAL_MAINTENANCE'],
  Other: ['GENERAL_MAINTENANCE'],
};

const CATEGORY_ALIASES: Record<string, TriageCategory> = {
  plumbing: 'Plumbing',
  electrical: 'Electrical',
  hvac: 'HVAC',
  appliance: 'Appliance',
  appliances: 'Appliance',
  carpentry: 'Carpentry',
  painting: 'Painting',
  'pest control': 'Pest control',
  pest: 'Pest control',
  'general maintenance': 'Other',
  other: 'Other',
};

function normalizeSpecialty(value: string | null | undefined): string {
  return (value ?? '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_');
}

function canonicalCategory(value: string | null | undefined): TriageCategory | null {
  if (!value) return null;
  return CATEGORY_ALIASES[value.trim().toLowerCase()] ?? null;
}

function firstMatch(pattern: RegExp, text: string): string | null {
  const match = pattern.exec(text);
  return match ? match[0].trim() : null;
}

function collectSignals(title: string, description: string): TriageSignal[] {
  const signals: TriageSignal[] = [];
  for (const rule of TRIAGE_RULES) {
    const titleMatch = firstMatch(rule.pattern, title);
    if (titleMatch) {
      signals.push({
        ruleId: rule.id,
        label: rule.label,
        severity: rule.severity,
        category: rule.category,
        field: 'title',
        excerpt: titleMatch.slice(0, 120),
      });
      continue;
    }
    const descriptionMatch = firstMatch(rule.pattern, description);
    if (descriptionMatch) {
      signals.push({
        ruleId: rule.id,
        label: rule.label,
        severity: rule.severity,
        category: rule.category,
        field: 'description',
        excerpt: descriptionMatch.slice(0, 120),
      });
    }
  }
  return signals;
}

function highestSeverity(signals: TriageSignal[]): Severity {
  if (signals.length === 0) return 'ROUTINE';
  return signals.reduce<Severity>((highest, signal) =>
    SEVERITY_ORDER[signal.severity] > SEVERITY_ORDER[highest] ? signal.severity : highest,
    'LOW'
  );
}

function classifyCategory(
  title: string,
  description: string,
  existingCategory: string | null,
  signals: TriageSignal[]
): TriageCategory {
  const text = title + '\n' + description;
  const scores = new Map<TriageCategory, number>();
  const add = (category: TriageCategory, weight: number) => {
    scores.set(category, (scores.get(category) ?? 0) + weight);
  };

  for (const keyword of CATEGORY_KEYWORDS) {
    if (keyword.pattern.test(text)) add(keyword.category, keyword.weight);
  }

  for (const signal of signals) {
    add(signal.category, signal.severity === 'EMERGENCY' ? 4 : 2);
  }

  const existing = canonicalCategory(existingCategory);
  if (existing) add(existing, 2);

  let best: TriageCategory = 'Other';
  let bestScore = 0;
  for (const category of TRIAGE_CATEGORIES) {
    const score = scores.get(category) ?? 0;
    if (score > bestScore) {
      best = category;
      bestScore = score;
    }
  }
  return best;
}

function buildSummary(
  severity: Severity,
  category: TriageCategory,
  signals: TriageSignal[],
  vendors: VendorCandidate[]
): string {
  const signalText = signals.slice(0, 3).map((signal) => signal.label.toLowerCase()).join('; ');
  const opening =
    severity === 'EMERGENCY'
      ? 'Emergency'
      : severity === 'URGENT'
        ? 'Urgent'
        : severity === 'LOW'
          ? 'Low priority'
          : 'Routine';

  const basis = signalText
    ? 'Matched: ' + signalText + '.'
    : 'No safety keyword matched; the request is grouped from its free text.';

  const vendorText = vendors[0]
    ? ' Best vendor match: ' + vendors[0].name + ' (' + Math.round(vendors[0].score * 100) + '% fit).'
    : ' No available vendor covers this trade yet.';

  return (
    opening +
    ' ' +
    category +
    ' request. ' +
    basis +
    ' Suggested response target: ' +
    RESPONSE_TARGET_HOURS[severity] +
    ' hour(s).' +
    vendorText
  );
}

function serviceAreaMatches(
  serviceAreas: string[],
  rental: { zipCode: string | null; city: string | null; state: string | null }
): boolean {
  const normalized = serviceAreas.map((area) => area.trim().toLowerCase()).filter(Boolean);
  if (normalized.length === 0) return false;
  const targets = [rental.zipCode, rental.city, rental.state]
    .filter((value): value is string => Boolean(value && value.trim()))
    .map((value) => value.trim().toLowerCase());
  if (targets.length === 0) return false;
  return normalized.some(
    (area) =>
      area === '*' ||
      area === 'all' ||
      area === 'all areas' ||
      targets.includes(area)
  );
}

async function rankVendors(
  category: TriageCategory,
  rental: { zipCode: string | null; city: string | null; state: string | null }
): Promise<VendorCandidate[]> {
  const vendors = await prisma.vendor.findMany({
    where: { availability: 'AVAILABLE' },
    include: {
      VendorPerformanceRating: {
        select: { rating: true },
        orderBy: { createdAt: 'desc' },
        take: 10,
      },
    },
  });

  if (vendors.length === 0) return [];

  const workloadRows = await prisma.workOrderAssignment.groupBy({
    by: ['vendorId'],
    where: {
      vendorId: { in: vendors.map((vendor) => vendor.id) },
      WorkOrder: {
        status: {
          in: [WorkOrderStatus.OPEN, WorkOrderStatus.ASSIGNED, WorkOrderStatus.IN_PROGRESS],
        },
      },
    },
    _count: { _all: true },
  });
  const workload = new Map(workloadRows.map((row) => [row.vendorId, row._count._all]));

  const targets = SPECIALTY_TARGETS[category];
  const candidates = vendors.map<VendorCandidate>((vendor) => {
    const specialty = normalizeSpecialty(vendor.specialty);
    const exactSpecialty = targets.includes(specialty);
    const generalFallback =
      !exactSpecialty && targets.includes('GENERAL_MAINTENANCE') && specialty === 'GENERAL_MAINTENANCE';
    const specialtyScore = exactSpecialty ? 1 : generalFallback ? 0.5 : 0;

    const areaMatch = serviceAreaMatches(vendor.serviceAreas, rental);
    const areaScore = areaMatch ? 1 : 0;

    const ratings = vendor.VendorPerformanceRating.map((row) => row.rating);
    const averageRating =
      ratings.length > 0 ? ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length : null;
    const ratingScore = averageRating === null ? 0.5 : Math.max(0, Math.min(1, averageRating / 5));

    const openWorkOrders = workload.get(vendor.id) ?? 0;
    const workloadScore = 1 / (1 + openWorkOrders);

    const hourlyRate = vendor.standardRate ?? vendor.hourlyRate ?? null;
    const costScore = hourlyRate === null ? 0.5 : 1 - Math.min(hourlyRate / 200, 1);

    const score =
      0.35 * specialtyScore +
      0.2 * areaScore +
      0.2 * ratingScore +
      0.15 * workloadScore +
      0.1 * costScore;

    const reasons: string[] = [];
    if (exactSpecialty) reasons.push('Specialty matches ' + category);
    else if (generalFallback) reasons.push('General maintenance fallback for ' + category);
    else reasons.push('Specialty does not match ' + category);
    reasons.push(areaMatch ? 'Service area covers this property' : 'No service-area coverage on file');
    reasons.push(
      averageRating === null
        ? 'No performance ratings yet'
        : 'Average rating ' + averageRating.toFixed(1) + '/5 from ' + ratings.length + ' rating(s)'
    );
    reasons.push(openWorkOrders + ' open work order(s)');
    if (hourlyRate !== null) reasons.push('$' + hourlyRate.toFixed(0) + '/hour');

    return {
      vendorId: vendor.id,
      name: vendor.name,
      score: Math.round(score * 1000) / 1000,
      specialty: vendor.specialty,
      serviceAreaMatch: areaMatch,
      averageRating,
      ratingCount: ratings.length,
      openWorkOrders,
      hourlyRate,
      reasons,
    };
  });

  return candidates
    .sort((left, right) => right.score - left.score || left.name.localeCompare(right.name))
    .slice(0, 3);
}

type RequestForTriage = MaintenanceRequest & {
  Rental: { id: string; zipCode: string | null; city: string | null; state: string | null } | null;
  MaintenanceRequestCategory: { name: string } | null;
};

async function loadRequest(maintenanceRequestId: string): Promise<RequestForTriage | null> {
  return prisma.maintenanceRequest.findUnique({
    where: { id: maintenanceRequestId },
    include: {
      Rental: { select: { id: true, zipCode: true, city: true, state: true } },
      MaintenanceRequestCategory: { select: { name: true } },
    },
  });
}

function toJson(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

class MaintenanceTriageService {
  public async triage(
    maintenanceRequestId: string,
    actorId: string
  ): Promise<TriageResult> {
    const request = await loadRequest(maintenanceRequestId);
    if (!request) {
      throw new MaintenanceTriageError(404, 'MAINTENANCE_REQUEST_NOT_FOUND', 'Maintenance request not found');
    }

    const title = request.title ?? '';
    const description = request.description ?? '';
    const signals = collectSignals(title, description);
    const severity = highestSeverity(signals);
    const category = classifyCategory(
      title,
      description,
      request.MaintenanceRequestCategory?.name ?? null,
      signals
    );
    const vendors = await rankVendors(category, {
      zipCode: request.Rental?.zipCode ?? null,
      city: request.Rental?.city ?? null,
      state: request.Rental?.state ?? null,
    });
    const safetyFlags = signals
      .filter((signal) => signal.severity === 'EMERGENCY')
      .map((signal) => signal.ruleId);
    const summary = buildSummary(severity, category, signals, vendors);

    const saved = await prisma.maintenanceTriage.upsert({
      where: { maintenanceRequestId },
      create: {
        maintenanceRequestId,
        version: TRIAGE_RULES_VERSION,
        severity: severity as TriageSeverity,
        recommendedPriority: PRIORITY_BY_SEVERITY[severity],
        category,
        responseTargetHours: RESPONSE_TARGET_HOURS[severity],
        summary,
        signals: toJson(signals),
        safetyFlags: toJson(safetyFlags),
        vendorCandidates: toJson(vendors),
        recommendedVendorId: vendors[0]?.vendorId ?? null,
        requestUpdatedAt: request.updatedAt,
        aiAssisted: false,
      },
      update: {
        version: TRIAGE_RULES_VERSION,
        severity: severity as TriageSeverity,
        recommendedPriority: PRIORITY_BY_SEVERITY[severity],
        category,
        responseTargetHours: RESPONSE_TARGET_HOURS[severity],
        summary,
        signals: toJson(signals),
        safetyFlags: toJson(safetyFlags),
        vendorCandidates: toJson(vendors),
        recommendedVendorId: vendors[0]?.vendorId ?? null,
        requestUpdatedAt: request.updatedAt,
        aiAssisted: false,
      },
    });

    try {
      await auditService.logEvent({
        userId: actorId,
        action: 'MAINTENANCE_TRIAGED',
        resourceType: 'MaintenanceRequest',
        resourceId: maintenanceRequestId,
        details: {
          triageId: saved.id,
          version: TRIAGE_RULES_VERSION,
          severity,
          category,
          ruleIds: signals.map((signal) => signal.ruleId),
          recommendedVendorId: saved.recommendedVendorId,
        },
        riskLevel: severity === 'EMERGENCY' ? 'HIGH' : severity === 'URGENT' ? 'MEDIUM' : 'LOW',
      });
    } catch (error) {
      // The triage is still valid if the audit sink is down. Log-only, never
      // turn a successful classification into a 500 for the operator.
      console.error('Failed to audit maintenance triage:', error);
    }

    return {
      ...saved,
      category: saved.category as TriageCategory,
      signals: saved.signals as unknown as TriageSignal[],
      safetyFlags: saved.safetyFlags as unknown as string[],
      vendorCandidates: saved.vendorCandidates as unknown as VendorCandidate[],
      stale: false,
    };
  }

  public async getTriage(maintenanceRequestId: string): Promise<TriageResult | null> {
    const saved = await prisma.maintenanceTriage.findUnique({
      where: { maintenanceRequestId },
    });
    if (!saved) return null;

    const request = await prisma.maintenanceRequest.findUnique({
      where: { id: maintenanceRequestId },
      select: { updatedAt: true },
    });

    return {
      ...saved,
      category: saved.category as TriageCategory,
      signals: saved.signals as unknown as TriageSignal[],
      safetyFlags: saved.safetyFlags as unknown as string[],
      vendorCandidates: saved.vendorCandidates as unknown as VendorCandidate[],
      stale: Boolean(request && request.updatedAt.getTime() !== saved.requestUpdatedAt.getTime()),
    };
  }

  public async dispatch(
    maintenanceRequestId: string,
    actorId: string,
    requestedVendorId?: string
  ): Promise<{ workOrderId: string; assignmentId: string; vendorId: string; vendorName: string }> {
    const request = await prisma.maintenanceRequest.findUnique({
      where: { id: maintenanceRequestId },
      include: { WorkOrder: true, Triage: true },
    });
    if (!request) {
      throw new MaintenanceTriageError(404, 'MAINTENANCE_REQUEST_NOT_FOUND', 'Maintenance request not found');
    }
    if (request.status === 'COMPLETED' || request.status === 'CANCELLED') {
      throw new MaintenanceTriageError(
        409,
        'REQUEST_NOT_DISPATCHABLE',
        'This maintenance request is already closed.'
      );
    }
    if (request.WorkOrder) {
      throw new MaintenanceTriageError(409, 'WORK_ORDER_EXISTS', 'A work order already exists for this request.', {
        workOrderId: request.WorkOrder.id,
      });
    }

    const vendorId = requestedVendorId ?? request.Triage?.recommendedVendorId ?? null;
    if (!vendorId) {
      throw new MaintenanceTriageError(
        422,
        'NO_VENDOR_AVAILABLE',
        'No vendor was selected and the triage has no vendor recommendation.'
      );
    }

    const vendor = await prisma.vendor.findUnique({ where: { id: vendorId } });
    if (!vendor) {
      throw new MaintenanceTriageError(400, 'VENDOR_NOT_FOUND', 'Vendor not found.');
    }
    if (vendor.availability !== 'AVAILABLE') {
      throw new MaintenanceTriageError(409, 'VENDOR_UNAVAILABLE', 'That vendor is not currently available.');
    }

    const priority = request.Triage?.recommendedPriority ?? request.priority;
    let result: { workOrder: { id: string }; assignment: { id: string } };
    try {
      result = await prisma.$transaction(async (tx) => {
        const workOrder = await tx.workOrder.create({
          data: {
            title: request.title,
            description: request.description,
            priority,
            maintenanceRequestId: request.id,
          },
        });
        const assignment = await tx.workOrderAssignment.create({
          data: {
            workOrderId: workOrder.id,
            vendorId: vendor.id,
            notes: 'Assigned from maintenance triage',
          },
        });
        return { workOrder, assignment };
      });
    } catch (error) {
      // WorkOrder.maintenanceRequestId is unique. Two operators pressing
      // dispatch at the same time both pass the read check above; the loser
      // must see the same 409 as the sequential case, not a 500.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new MaintenanceTriageError(
          409,
          'WORK_ORDER_EXISTS',
          'A work order already exists for this request.'
        );
      }
      throw error;
    }

    try {
      await auditService.logEvent({
        userId: actorId,
        action: 'MAINTENANCE_DISPATCHED',
        resourceType: 'WorkOrder',
        resourceId: result.workOrder.id,
        details: {
          maintenanceRequestId,
          vendorId: vendor.id,
          assignmentId: result.assignment.id,
          priority,
          triageId: request.Triage?.id ?? null,
        },
        riskLevel: priority === 'EMERGENCY' ? 'HIGH' : 'MEDIUM',
      });
    } catch (error) {
      console.error('Failed to audit maintenance dispatch:', error);
    }

    return {
      workOrderId: result.workOrder.id,
      assignmentId: result.assignment.id,
      vendorId: vendor.id,
      vendorName: vendor.name,
    };
  }
}

export const maintenanceTriageService = new MaintenanceTriageService();
