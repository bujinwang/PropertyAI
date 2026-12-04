import { Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import { resetDatabase } from './testDb';
import {
  AI_DISCLOSURE_RETENTION_ACTION,
  DEFAULT_AI_DISCLOSURE_RETENTION_DAYS,
  purgeExpiredDisclosures,
  resolveRetentionDays,
} from '../services/aiDisclosureRetention.service';

/**
 * AI disclosure ledger retention.
 *
 * These run against the scratch Postgres database named by DATABASE_URL and
 * pin the delete predicate, the 90-day open-acknowledgment exemption, the
 * dry-run, the audit row and the env-var fallback. Timestamps are explicit so
 * the assertions never race the database clock.
 */

const NOW = new Date('2026-12-04T12:00:00.000Z');
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number): Date => new Date(NOW.getTime() - days * MS_PER_DAY);

interface SeedDisclosureInput {
  ageDays: number;
  acknowledgmentRequired?: boolean;
  acknowledgedAt?: Date | null;
}

function seedDisclosure(input: SeedDisclosureInput) {
  const data: Prisma.AIDisclosureUncheckedCreateInput = {
    outputType: 'TEXT_GENERATION',
    provider: 'GOOGLE',
    modelName: 'gemini-pro',
    outputEntityType: 'GeneratedText',
    acknowledgmentRequired: input.acknowledgmentRequired ?? true,
    acknowledgedAt: input.acknowledgedAt ?? null,
    createdAt: daysAgo(input.ageDays),
  };

  return prisma.aIDisclosure.create({ data });
}

function seedInteraction(ageDays: number, disclosureId?: string) {
  return prisma.aIInteractionLog.create({
    data: {
      toolName: '/api/ai/generate',
      disclosureId,
      createdAt: daysAgo(ageDays),
    },
  });
}

beforeEach(async () => {
  await resetDatabase(prisma);
  process.env.AI_DISCLOSURE_RETENTION_DAYS = String(DEFAULT_AI_DISCLOSURE_RETENTION_DAYS);
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('purgeExpiredDisclosures', () => {
  it('deletes an old interaction and its old acknowledged disclosure', async () => {
    const disclosure = await seedDisclosure({
      ageDays: 800,
      acknowledgmentRequired: true,
      acknowledgedAt: daysAgo(100),
    });
    const interaction = await seedInteraction(800, disclosure.id);

    const result = await purgeExpiredDisclosures({ now: NOW });

    expect(result.cutoff).toEqual(new Date(NOW.getTime() - 760 * MS_PER_DAY));
    expect(result.interactionsDeleted).toBe(1);
    expect(result.disclosuresDeleted).toBe(1);
    expect(result.skippedForOpenAcknowledgment).toBe(0);

    expect(await prisma.aIInteractionLog.findUnique({ where: { id: interaction.id } })).toBeNull();
    expect(await prisma.aIDisclosure.findUnique({ where: { id: disclosure.id } })).toBeNull();
  });

  it('keeps an unacknowledged required disclosure younger than 90 days', async () => {
    process.env.AI_DISCLOSURE_RETENTION_DAYS = '30';

    const disclosure = await seedDisclosure({ ageDays: 60 });

    const result = await purgeExpiredDisclosures({ now: NOW });

    expect(result.disclosuresDeleted).toBe(0);
    expect(result.skippedForOpenAcknowledgment).toBe(1);
    expect(await prisma.aIDisclosure.findUnique({ where: { id: disclosure.id } })).not.toBeNull();
  });

  it('deletes an unacknowledged required disclosure once it is older than 90 days', async () => {
    process.env.AI_DISCLOSURE_RETENTION_DAYS = '30';

    const disclosure = await seedDisclosure({ ageDays: 120 });

    const result = await purgeExpiredDisclosures({ now: NOW });

    expect(result.disclosuresDeleted).toBe(1);
    expect(result.skippedForOpenAcknowledgment).toBe(0);
    expect(await prisma.aIDisclosure.findUnique({ where: { id: disclosure.id } })).toBeNull();
  });

  it('deletes an old disclosure when acknowledgment was never required', async () => {
    process.env.AI_DISCLOSURE_RETENTION_DAYS = '30';

    const disclosure = await seedDisclosure({
      ageDays: 60,
      acknowledgmentRequired: false,
      acknowledgedAt: null,
    });

    const result = await purgeExpiredDisclosures({ now: NOW });

    expect(result.disclosuresDeleted).toBe(1);
    expect(result.skippedForOpenAcknowledgment).toBe(0);
    expect(await prisma.aIDisclosure.findUnique({ where: { id: disclosure.id } })).toBeNull();
  });

  it('counts without deleting on a dry run', async () => {
    process.env.AI_DISCLOSURE_RETENTION_DAYS = '30';

    const disclosure = await seedDisclosure({
      ageDays: 60,
      acknowledgedAt: daysAgo(10),
    });
    const interaction = await seedInteraction(60, disclosure.id);

    const result = await purgeExpiredDisclosures({ now: NOW, dryRun: true });

    expect(result.interactionsDeleted).toBe(1);
    expect(result.disclosuresDeleted).toBe(1);
    expect(result.skippedForOpenAcknowledgment).toBe(0);

    expect(await prisma.aIInteractionLog.findUnique({ where: { id: interaction.id } })).not.toBeNull();
    expect(await prisma.aIDisclosure.findUnique({ where: { id: disclosure.id } })).not.toBeNull();
  });

  it('respects a custom retention window from the env var', async () => {
    process.env.AI_DISCLOSURE_RETENTION_DAYS = '45';

    const expired = await seedDisclosure({
      ageDays: 60,
      acknowledgedAt: daysAgo(10),
    });
    const retained = await seedDisclosure({
      ageDays: 30,
      acknowledgedAt: daysAgo(10),
    });
    const oldInteraction = await seedInteraction(60, expired.id);
    const youngInteraction = await seedInteraction(30, retained.id);

    const result = await purgeExpiredDisclosures({ now: NOW });

    expect(result.cutoff).toEqual(new Date(NOW.getTime() - 45 * MS_PER_DAY));
    expect(result.interactionsDeleted).toBe(1);
    expect(result.disclosuresDeleted).toBe(1);

    expect(await prisma.aIDisclosure.findUnique({ where: { id: expired.id } })).toBeNull();
    expect(await prisma.aIDisclosure.findUnique({ where: { id: retained.id } })).not.toBeNull();
    expect(await prisma.aIInteractionLog.findUnique({ where: { id: oldInteraction.id } })).toBeNull();
    expect(
      await prisma.aIInteractionLog.findUnique({ where: { id: youngInteraction.id } })
    ).not.toBeNull();
  });

  it('writes one queryable RETENTION audit entry per run', async () => {
    const disclosure = await seedDisclosure({
      ageDays: 800,
      acknowledgedAt: daysAgo(100),
    });
    await seedInteraction(800, disclosure.id);

    const result = await purgeExpiredDisclosures({ now: NOW });

    const entries = await prisma.auditEntry.findMany({
      where: { action: AI_DISCLOSURE_RETENTION_ACTION },
    });
    expect(entries).toHaveLength(1);

    const [entry] = entries;
    expect(entry.actionType).toBe('RETENTION');
    expect(entry.severity).toBe('INFO');
    expect(entry.entityType).toBe('AIDisclosure');
    expect(entry.complianceType).toBe('AI_DISCLOSURE');

    const details = entry.details as Record<string, unknown>;
    expect(details).toMatchObject({
      cutoff: result.cutoff.toISOString(),
      interactionsDeleted: 1,
      disclosuresDeleted: 1,
      skippedForOpenAcknowledgment: 0,
      dryRun: false,
      retentionDays: 760,
    });
  });

  it('falls back to 760 days for garbage or below-minimum values and warns once', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      process.env.AI_DISCLOSURE_RETENTION_DAYS = 'not-a-number';
      expect(resolveRetentionDays()).toBe(DEFAULT_AI_DISCLOSURE_RETENTION_DAYS);

      process.env.AI_DISCLOSURE_RETENTION_DAYS = '7';
      expect(resolveRetentionDays()).toBe(DEFAULT_AI_DISCLOSURE_RETENTION_DAYS);

      process.env.AI_DISCLOSURE_RETENTION_DAYS = '760.9';
      expect(resolveRetentionDays()).toBe(760);

      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('is idempotent: a second run deletes nothing', async () => {
    const disclosure = await seedDisclosure({
      ageDays: 800,
      acknowledgedAt: daysAgo(100),
    });
    await seedInteraction(800, disclosure.id);

    const first = await purgeExpiredDisclosures({ now: NOW });
    const second = await purgeExpiredDisclosures({ now: NOW });

    expect(first.interactionsDeleted).toBe(1);
    expect(first.disclosuresDeleted).toBe(1);
    expect(second.interactionsDeleted).toBe(0);
    expect(second.disclosuresDeleted).toBe(0);
    expect(second.skippedForOpenAcknowledgment).toBe(0);
  });

  it('uses the 760-day default window at the boundary', async () => {
    const expired = await seedDisclosure({
      ageDays: 761,
      acknowledgedAt: daysAgo(100),
    });
    const retained = await seedDisclosure({
      ageDays: 759,
      acknowledgedAt: daysAgo(100),
    });
    const expiredInteraction = await seedInteraction(761, expired.id);
    const retainedInteraction = await seedInteraction(759, retained.id);

    const result = await purgeExpiredDisclosures({ now: NOW });

    expect(result.interactionsDeleted).toBe(1);
    expect(result.disclosuresDeleted).toBe(1);
    expect(await prisma.aIDisclosure.findUnique({ where: { id: expired.id } })).toBeNull();
    expect(await prisma.aIDisclosure.findUnique({ where: { id: retained.id } })).not.toBeNull();
    expect(
      await prisma.aIInteractionLog.findUnique({ where: { id: expiredInteraction.id } })
    ).toBeNull();
    expect(
      await prisma.aIInteractionLog.findUnique({ where: { id: retainedInteraction.id } })
    ).not.toBeNull();
  });
});
