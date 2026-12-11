import { ensureAllDatabaseIndexes } from "./indexes";
import { applyAllDatabasePragmas } from "./pragmas";
import {
  seedCoreConfigurationAndTemplates,
  type BootstrapTimestamps,
} from "./seed-config";
import { seedDemoOperationalData } from "./seed-demo";
import { seedTeamsAssignmentsAndBackfillContacts } from "./seed-teams-contacts";
import {
  createConversationsAndContactsTables,
  createCoreAuthTables,
} from "./tables-core-conv";
import { createCrmMarketingBillingQueueTables } from "./tables-crm-mkt-bill";

interface GlobalBootstrapState {
  key: string;
  promise: Promise<void>;
}

const globalBootstrapHolder = globalThis as unknown as {
  __ccDatabaseBootstrapState?: GlobalBootstrapState | null;
};

function currentBootstrapKey(): string {
  return `${process.env.DATABASE_ENGINE || ""}::${process.env.DATABASE_URL || ""}::${process.env.DATABASE_DATA_DIR || ""}`;
}

export function resetBootstrapCache(): void {
  globalBootstrapHolder.__ccDatabaseBootstrapState = null;
}

export async function ensureDatabasesBootstrapped(): Promise<void> {
  const key = currentBootstrapKey();
  const existing = globalBootstrapHolder.__ccDatabaseBootstrapState;
  if (!existing || existing.key !== key) {
    const promise = runBootstrapInternal().catch((err) => {
      const cur = globalBootstrapHolder.__ccDatabaseBootstrapState;
      if (cur && cur.promise === promise) {
        globalBootstrapHolder.__ccDatabaseBootstrapState = null;
      }
      throw err;
    });
    globalBootstrapHolder.__ccDatabaseBootstrapState = { key, promise };
    return promise;
  }
  return existing.promise;
}

async function runBootstrapInternal(): Promise<void> {
  await applyAllDatabasePragmas();
  await createCoreAuthTables();
  await createConversationsAndContactsTables();
  await createCrmMarketingBillingQueueTables();
  await ensureAllDatabaseIndexes();

  const now = new Date();
  const ts: BootstrapTimestamps = {
    isoNow: now.toISOString(),
    oneHourAgo: new Date(now.getTime() - 60 * 60 * 1000).toISOString(),
    threeHoursAgo: new Date(now.getTime() - 3 * 60 * 60 * 1000).toISOString(),
    yesterday: new Date(now.getTime() - 22 * 60 * 60 * 1000).toISOString(),
    windowOpen: new Date(now.getTime() + 20 * 60 * 60 * 1000).toISOString(),
  };

  const shouldSeedDemoData = process.env.SEED_DEMO_DATA === "1";
  const hadZeroTemplates = await seedCoreConfigurationAndTemplates(
    ts,
    shouldSeedDemoData
  );
  if (shouldSeedDemoData) {
    await seedDemoOperationalData(ts, hadZeroTemplates);
  }
  await seedTeamsAssignmentsAndBackfillContacts(ts.isoNow, shouldSeedDemoData);
}
