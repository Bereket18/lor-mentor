/**
 * Live Cheki smoke test — pure runner.
 *
 * This is the testable half of `src/scripts/cheki-smoke.ts`. It never reads the
 * environment itself, never writes to the database, and never decides that a
 * payment is real. It sends one `verify` call per configured bank through the
 * production `ChekiService` adapter and returns outcomes for a redacted report.
 *
 * The script is deliberately **not** referenced by any CI file: it needs real
 * receipts from the operator's own transactions, and a failure here means "the
 * external contract or the network changed", not "the build is broken".
 */
import { assertDisposableDatabaseUrl } from '../../common/utils/disposable-database';
import { BANK_CATALOG } from './bank-catalog';
import type {
  ChekiFailureCode,
  ChekiOutcome,
  ChekiVerifyInput,
} from './cheki.service';

/** The slice of `ChekiService` the smoke test needs (easy to mock in tests). */
export interface ChekiSmokeClient {
  verify(input: ChekiVerifyInput): Promise<ChekiOutcome>;
}

export interface ChekiSmokeReference {
  bank: string;
  reference: string;
}

export interface ChekiSmokeResult {
  bank: string;
  /** Present only when a reference was configured for this bank. */
  reference: string | null;
  outcome: ChekiOutcome | null;
  skipped: boolean;
}

export const CHEKI_SMOKE_REFERENCE_PREFIX = 'CHEKI_SMOKE_REFERENCE_';

/**
 * Codes that mean the smoke test itself did not complete, as opposed to a
 * legitimate "the bank says this receipt is not mine" answer.
 *
 * `DECLINED` and `FALLBACK_REQUIRED` prove the wire contract still works; they
 * are reported but do not fail the run. `DECODED_ONLY` is likewise a valid
 * Cheki answer (a QR that was decoded but not confirmed).
 */
const HARD_FAILURE_CODES = new Set<ChekiFailureCode>([
  'NOT_CONFIGURED',
  'UNSUPPORTED_BANK',
  'BAD_INPUT',
  'RATE_LIMITED',
  'UNREACHABLE',
  'HTTP_ERROR',
  'MALFORMED',
]);

/** Banks the catalog can verify automatically, in catalog order. */
export function smokeBanks(): string[] {
  return BANK_CATALOG.filter((bank) => bank.auto).map((bank) => bank.code);
}

/** Environment variable that carries a bank's reference, e.g. ..._CBE. */
export function referenceEnvKey(bank: string): string {
  return `${CHEKI_SMOKE_REFERENCE_PREFIX}${bank.toUpperCase()}`;
}

/**
 * Read the configured references. Only the documented per-bank variables are
 * considered; a reference cannot be passed as an argument or read from a file.
 */
export function collectReferences(
  env: Record<string, string | undefined>,
): ChekiSmokeReference[] {
  const references: ChekiSmokeReference[] = [];
  for (const bank of smokeBanks()) {
    const value = env[referenceEnvKey(bank)]?.trim();
    if (value) references.push({ bank, reference: value });
  }
  return references;
}

export interface SmokeEnvironment {
  CHEKI_SMOKE?: string;
  NODE_ENV?: string;
  DATABASE_URL?: string;
  CHEKI_ENABLED?: string;
}

/**
 * Refuse to run unless the operator has explicitly opted in, is not on a
 * production host, and the database (which this script never writes to) is a
 * recognised disposable one. The database check is defence in depth: it makes
 * a mistaken copy/paste of a production shell harmless.
 */
export function assertSmokeEnvironment(env: SmokeEnvironment): void {
  if ((env.CHEKI_SMOKE ?? '').trim() !== '1') {
    throw new Error(
      'Refusing to run: set CHEKI_SMOKE=1 (this script calls the live Cheki API).',
    );
  }
  if ((env.NODE_ENV ?? '').trim().toLowerCase() === 'production') {
    throw new Error('Refusing to run with NODE_ENV=production.');
  }
  assertDisposableDatabaseUrl(env.DATABASE_URL);
  const enabled = (env.CHEKI_ENABLED ?? 'true').trim().toLowerCase();
  if (enabled === 'false' || enabled === '0') {
    throw new Error('Refusing to run: CHEKI_ENABLED is false.');
  }
}

/**
 * Redact a receipt reference for output.
 *
 * Keeps only the first and last two characters; everything between them is
 * replaced. Values of four characters or fewer are fully masked. The full
 * value never leaves the process.
 */
export function redactSmokeReference(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length <= 4) return '••••';
  const hidden = Math.min(trimmed.length - 4, 12);
  return `${trimmed.slice(0, 2)}${'•'.repeat(hidden)}${trimmed.slice(-2)}`;
}

export interface RunChekiSmokeOptions {
  references: ChekiSmokeReference[];
  /** Defaults to every auto-verifiable bank in the catalog. */
  banks?: string[];
}

export interface RunChekiSmokeResult {
  results: ChekiSmokeResult[];
  exitCode: 0 | 1;
}

/**
 * One call per bank, in catalog order. A bank with no reference is reported as
 * skipped and is not called. There are no retries: the smoke test measures the
 * wire contract, not the queue's retry policy.
 */
export async function runChekiSmoke(
  client: ChekiSmokeClient,
  options: RunChekiSmokeOptions,
): Promise<RunChekiSmokeResult> {
  const banks = options.banks ?? smokeBanks();
  const byBank = new Map(
    options.references.map((item) => [item.bank, item.reference]),
  );
  const results: ChekiSmokeResult[] = [];

  for (const bank of banks) {
    const reference = byBank.get(bank);
    if (!reference) {
      results.push({ bank, reference: null, outcome: null, skipped: true });
      continue;
    }
    const outcome = await client.verify({ bank, reference });
    results.push({ bank, reference, outcome, skipped: false });
  }

  const failed = results.some(
    (result) =>
      result.outcome?.kind === 'FAILED' &&
      HARD_FAILURE_CODES.has(result.outcome.code),
  );
  return { results, exitCode: failed ? 1 : 0 };
}

/**
 * One line per bank. Never includes the full reference, a free-text error, the
 * base URL, or any environment value.
 */
export function formatChekiSmokeLine(result: ChekiSmokeResult): string {
  if (result.skipped || !result.outcome || !result.reference) {
    return `${result.bank}: SKIPPED (set ${referenceEnvKey(result.bank)})`;
  }
  const ref = `ref=${redactSmokeReference(result.reference)}`;
  if (result.outcome.kind === 'VERIFIED') {
    return `${result.bank}: VERIFIED ${ref} cached=${
      result.outcome.cached ? 'yes' : 'no'
    }`;
  }
  if (result.outcome.kind === 'DECODED_ONLY') {
    return `${result.bank}: DECODED_ONLY ${ref}`;
  }
  return `${result.bank}: FAILED code=${result.outcome.code} ${ref}`;
}
