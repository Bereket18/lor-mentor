/**
 * Live Cheki smoke test — opt-in, never CI.
 *
 * One `POST /api/verify` per bank, using real references from the operator's
 * own transactions. It does not create payments, touch the database, or print
 * a full reference. See `docs/deployer/40-PAYMENTS.md` §"Cheki live smoke test"
 * for the runbook.
 *
 * Usage:
 *   1. Put `CHEKI_SMOKE=1` and one `CHEKI_SMOKE_REFERENCE_<BANK>` per bank in
 *      `.env.cheki-smoke` (gitignored).
 *   2. `npm run cheki:smoke --workspace=apps/api`
 *
 * The script refuses to run in production, without the explicit opt-in, or
 * with a database name that is not disposable (defence in depth — it never
 * writes to it).
 */
import { ConfigService } from '@nestjs/config';
import { config as loadEnv } from 'dotenv';
import {
  assertSmokeEnvironment,
  collectReferences,
  formatChekiSmokeLine,
  referenceEnvKey,
  runChekiSmoke,
  smokeBanks,
} from '../modules/payments/cheki-smoke';
import { ChekiService } from '../modules/payments/cheki.service';

const ENV_FILE = '.env.cheki-smoke';

async function main(): Promise<void> {
  loadEnv({ path: ENV_FILE, quiet: true });
  assertSmokeEnvironment(process.env);

  const references = collectReferences(process.env);
  if (references.length === 0) {
    throw new Error(
      `No references configured in ${ENV_FILE}. Set at least one of: ${smokeBanks()
        .map(referenceEnvKey)
        .join(', ')}`,
    );
  }

  // `verify()` uses only the ConfigService; the approval pipeline's
  // collaborators are never touched by this read-only probe.
  const client = new ChekiService(new ConfigService());

  const { results, exitCode } = await runChekiSmoke(client, { references });

  console.log(`Cheki smoke (${ENV_FILE}); one call per configured bank.`);
  for (const result of results) {
    console.log(formatChekiSmokeLine(result));
  }
  process.exitCode = exitCode;
}

void main().catch((error: unknown) => {
  // The error is a guard message or a configuration message; it contains no
  // receipt reference. Never echo the environment or a full reference.
  console.error(
    `Cheki smoke refused: ${
      error instanceof Error ? error.message : String(error)
    }`,
  );
  process.exitCode = 1;
});
