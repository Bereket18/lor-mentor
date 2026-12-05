import {
  assertSmokeEnvironment,
  collectReferences,
  formatChekiSmokeLine,
  redactSmokeReference,
  runChekiSmoke,
  smokeBanks,
} from './cheki-smoke';
import type {
  ChekiFailureCode,
  ChekiOutcome,
  ChekiVerifyInput,
} from './cheki.service';

function verified(cached = false): ChekiOutcome {
  return {
    kind: 'VERIFIED',
    cached,
    receipt: {},
  } as unknown as ChekiOutcome;
}

function failed(code: ChekiFailureCode): ChekiOutcome {
  return { kind: 'FAILED', code, message: 'not printed' };
}

const decodedOnly: ChekiOutcome = {
  kind: 'DECODED_ONLY',
  message: 'not printed',
};

describe('redactSmokeReference', () => {
  it('keeps only the first and last two characters', () => {
    const full = 'FT26ABCDEFGH01';
    const redacted = redactSmokeReference(full);

    expect(redacted.startsWith('FT')).toBe(true);
    expect(redacted.endsWith('01')).toBe(true);
    expect(redacted).not.toContain('26ABCDEFGH');
    expect(redacted).not.toBe(full);
  });

  it('fully masks short values', () => {
    expect(redactSmokeReference('FT12')).toBe('••••');
    expect(redactSmokeReference('')).toBe('••••');
  });
});

describe('collectReferences', () => {
  it('reads only the documented per-bank variables, trimmed, in catalog order', () => {
    const references = collectReferences({
      CHEKI_SMOKE_REFERENCE_CBE: '  FT1234567890  ',
      CHEKI_SMOKE_REFERENCE_TELE: '',
      CHEKI_SMOKE_REFERENCE_BOA: 'AB12345678',
      // Not a recognised bank variable: ignored.
      CHEKI_SMOKE_REFERENCE_NOT_A_BANK: 'nope',
    });

    expect(references).toEqual([
      { bank: 'cbe', reference: 'FT1234567890' },
      { bank: 'boa', reference: 'AB12345678' },
    ]);
  });
});

describe('smokeBanks', () => {
  it('covers the auto-verifiable catalog and excludes manual-review banks', () => {
    const banks = smokeBanks();

    expect(banks).toEqual(
      expect.arrayContaining(['cbe', 'tele', 'boa', 'mpesa']),
    );
    expect(banks).not.toContain('abay');
  });
});

describe('runChekiSmoke', () => {
  it('calls once per configured bank and skips banks with no reference', async () => {
    const calls: ChekiVerifyInput[] = [];
    const client = {
      verify: jest.fn((input: ChekiVerifyInput) => {
        calls.push(input);
        return Promise.resolve(verified());
      }),
    };

    const { results, exitCode } = await runChekiSmoke(client, {
      references: [
        { bank: 'cbe', reference: 'FT1234567890' },
        { bank: 'boa', reference: 'AB12345678' },
      ],
      banks: ['cbe', 'tele', 'boa'],
    });

    expect(calls).toEqual([
      { bank: 'cbe', reference: 'FT1234567890' },
      { bank: 'boa', reference: 'AB12345678' },
    ]);
    expect(results.map((result) => result.bank)).toEqual([
      'cbe',
      'tele',
      'boa',
    ]);
    expect(results[1]).toEqual({
      bank: 'tele',
      reference: null,
      outcome: null,
      skipped: true,
    });
    expect(exitCode).toBe(0);
  });

  it('does not call anything when no reference is configured', async () => {
    const client = { verify: jest.fn() };

    const { results } = await runChekiSmoke(client, {
      references: [],
      banks: ['cbe'],
    });

    expect(client.verify).not.toHaveBeenCalled();
    expect(results).toEqual([
      { bank: 'cbe', reference: null, outcome: null, skipped: true },
    ]);
  });

  it.each([
    'NOT_CONFIGURED',
    'UNSUPPORTED_BANK',
    'BAD_INPUT',
    'RATE_LIMITED',
    'UNREACHABLE',
    'HTTP_ERROR',
    'MALFORMED',
  ] as const)('exits non-zero for a hard failure (%s)', async (code) => {
    const client = { verify: jest.fn().mockResolvedValue(failed(code)) };

    const { exitCode } = await runChekiSmoke(client, {
      references: [{ bank: 'cbe', reference: 'FT1234567890' }],
      banks: ['cbe'],
    });

    expect(exitCode).toBe(1);
  });

  it.each([
    ['VERIFIED', verified()],
    ['DECODED_ONLY', decodedOnly],
    ['DECLINED', failed('DECLINED')],
    ['FALLBACK_REQUIRED', failed('FALLBACK_REQUIRED')],
  ] as const)(
    'exits zero when Cheki answered (%s)',
    async (_label, outcome) => {
      const client = { verify: jest.fn().mockResolvedValue(outcome) };

      const { exitCode } = await runChekiSmoke(client, {
        references: [{ bank: 'cbe', reference: 'FT1234567890' }],
        banks: ['cbe'],
      });

      expect(exitCode).toBe(0);
    },
  );
});

describe('formatChekiSmokeLine', () => {
  const full = 'FT26ABCDEFGH01';

  it('prints the outcome and a redacted reference, never the full value', () => {
    const line = formatChekiSmokeLine({
      bank: 'cbe',
      reference: full,
      outcome: verified(true),
      skipped: false,
    });

    expect(line).toContain('cbe: VERIFIED');
    expect(line).toContain('cached=yes');
    expect(line).toContain('ref=FT');
    expect(line).not.toContain(full);
    expect(line).not.toContain('26ABCDEFGH');
  });

  it('prints the failure code but not the free-text message', () => {
    const line = formatChekiSmokeLine({
      bank: 'cbe',
      reference: full,
      outcome: failed('UNREACHABLE'),
      skipped: false,
    });

    expect(line).toContain('cbe: FAILED code=UNREACHABLE');
    expect(line).not.toContain('not printed');
    expect(line).not.toContain(full);
  });

  it('names the missing environment variable for a skipped bank', () => {
    expect(
      formatChekiSmokeLine({
        bank: 'tele',
        reference: null,
        outcome: null,
        skipped: true,
      }),
    ).toBe('tele: SKIPPED (set CHEKI_SMOKE_REFERENCE_TELE)');
  });
});

describe('assertSmokeEnvironment', () => {
  const base = {
    CHEKI_SMOKE: '1',
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/lor_e2e_smoke',
    CHEKI_ENABLED: 'true',
  };

  it('accepts an explicit opt-in on a disposable database', () => {
    expect(() => assertSmokeEnvironment(base)).not.toThrow();
  });

  it('refuses without CHEKI_SMOKE=1', () => {
    expect(() => assertSmokeEnvironment({ ...base, CHEKI_SMOKE: '0' })).toThrow(
      /CHEKI_SMOKE=1/,
    );
  });

  it('refuses in production', () => {
    expect(() =>
      assertSmokeEnvironment({ ...base, NODE_ENV: 'production' }),
    ).toThrow(/production/);
  });

  it('refuses a non-disposable database', () => {
    expect(() =>
      assertSmokeEnvironment({
        ...base,
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/lor_mentor',
      }),
    ).toThrow(/Refusing to run against/);
  });

  it('refuses when Cheki is disabled', () => {
    expect(() =>
      assertSmokeEnvironment({ ...base, CHEKI_ENABLED: 'false' }),
    ).toThrow(/CHEKI_ENABLED/);
  });
});
