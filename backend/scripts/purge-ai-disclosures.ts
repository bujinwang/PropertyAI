#!/usr/bin/env ts-node

/**
 * Run AI disclosure retention.
 *
 *   npx ts-node scripts/purge-ai-disclosures.ts            # delete
 *   npx ts-node scripts/purge-ai-disclosures.ts --dry-run  # count only
 */

import { prisma } from '../src/config/database';
import { purgeExpiredDisclosures } from '../src/services/aiDisclosureRetention.service';

async function main(): Promise<void> {
  const dryRun = process.argv.slice(2).includes('--dry-run');

  try {
    const result = await purgeExpiredDisclosures({ dryRun });

    console.log(
      JSON.stringify(
        {
          cutoff: result.cutoff.toISOString(),
          interactionsDeleted: result.interactionsDeleted,
          disclosuresDeleted: result.disclosuresDeleted,
          skippedForOpenAcknowledgment: result.skippedForOpenAcknowledgment,
          dryRun,
        },
        null,
        2
      )
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error('[purge-ai-disclosures] Failed:', error);
  process.exitCode = 1;
});
