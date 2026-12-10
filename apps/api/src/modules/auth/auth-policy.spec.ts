import {
  ADDRESS_CODE_PER_HOUR,
  CODE_BROWSER_PER_TEN_MINUTES,
  CODE_IP_PER_TEN_MINUTES,
  CONFIRM_BROWSER_PER_TEN_MINUTES,
  CONFIRM_IP_PER_TEN_MINUTES,
  MAX_CHALLENGES_PER_DAY,
  MAX_CHALLENGES_PER_HOUR,
  START_IP_PER_HOUR,
  START_IP_PER_MINUTE,
  codeDigest,
  hashChallengeCode,
  isAdminRole,
  isPasswordOnlyAccount,
  isPlausibleEmail,
  isWellFormedAuthCode,
  PASSWORD_ONLY_SESSION_MESSAGE,
  returnPathForRole,
  sanitizeReturnPath,
  verifyChallengeCode,
} from './auth-policy';

const PEPPER = 'a'.repeat(48);

describe('challenge code hashing', () => {
  it('accepts the code it hashed and rejects any other', async () => {
    const id = 'challenge-1';
    const hash = await hashChallengeCode(id, '004217', PEPPER);

    await expect(verifyChallengeCode(id, '004217', PEPPER, hash)).resolves.toBe(
      true,
    );
    await expect(verifyChallengeCode(id, '004218', PEPPER, hash)).resolves.toBe(
      false,
    );
  });

  it('binds the hash to the challenge id', async () => {
    const hash = await hashChallengeCode('challenge-1', '004217', PEPPER);

    // The same code against a different challenge must not verify: this is what
    // stops a code from one email being replayed against another.
    await expect(
      verifyChallengeCode('challenge-2', '004217', PEPPER, hash),
    ).resolves.toBe(false);
  });

  it('binds the digest to the pepper', () => {
    expect(codeDigest('c', '123456', PEPPER)).not.toBe(
      codeDigest('c', '123456', 'b'.repeat(48)),
    );
  });

  it('treats a missing stored hash as a plain mismatch, not an error', async () => {
    await expect(
      verifyChallengeCode('challenge-1', '004217', PEPPER, ''),
    ).resolves.toBe(false);
  });
});

describe('sanitizeReturnPath', () => {
  it('keeps an allowlisted path exactly', () => {
    expect(sanitizeReturnPath('/support/tickets')).toBe('/support/tickets');
  });

  it('falls back for everything outside the allowlist', () => {
    for (const value of [
      '/dashboard-evil',
      'https://evil.example',
      '//evil.example',
      '/\\evil.example',
      '/admin',
      '/dashboard?next=/admin',
      '/dashboard#x',
      '/dashboard%2f..%2fadmin',
      '',
      null,
      42,
    ]) {
      expect(sanitizeReturnPath(value)).toBe('/dashboard');
    }
  });

  it('uses the caller fallback for an unknown role home', () => {
    expect(sanitizeReturnPath('/admin', '/teacher')).toBe('/teacher');
  });

  it('refuses a teacher-only destination for a student', () => {
    expect(returnPathForRole('/teacher', 'STUDENT')).toBe('/dashboard');
    expect(returnPathForRole('/teacher', 'ADMIN')).toBe('/dashboard');
    // A path every role may use is kept.
    expect(returnPathForRole('/support/tickets', 'STUDENT')).toBe(
      '/support/tickets',
    );
  });

  it('keeps an allowlisted destination for a teacher', () => {
    expect(returnPathForRole('/teacher', 'TEACHER')).toBe('/teacher');
    expect(returnPathForRole('/courses', 'TEACHER')).toBe('/courses');
    // A path outside the allowlist still falls back to the role home.
    expect(returnPathForRole('/admin', 'TEACHER')).toBe('/teacher');
  });
});

describe('request budgets', () => {
  it('keeps the IP ceilings generous enough for a shared campus address', () => {
    expect(START_IP_PER_MINUTE).toBe(60);
    expect(START_IP_PER_HOUR).toBe(600);
    expect(CODE_IP_PER_TEN_MINUTES).toBe(300);
    expect(CONFIRM_IP_PER_TEN_MINUTES).toBe(300);
  });

  it('keeps per-address and per-browser budgets as the primary controls', () => {
    // An address still receives at most a handful of mails even when a whole
    // lab shares one public IP.
    expect(MAX_CHALLENGES_PER_HOUR).toBeLessThan(START_IP_PER_HOUR);
    expect(MAX_CHALLENGES_PER_DAY).toBeLessThan(MAX_CHALLENGES_PER_HOUR * 24);

    // Browser and address counters trip long before the IP ceiling.
    expect(CODE_BROWSER_PER_TEN_MINUTES).toBeLessThan(CODE_IP_PER_TEN_MINUTES);
    expect(CONFIRM_BROWSER_PER_TEN_MINUTES).toBeLessThan(
      CONFIRM_IP_PER_TEN_MINUTES,
    );
    expect(ADDRESS_CODE_PER_HOUR).toBeLessThan(CODE_IP_PER_TEN_MINUTES * 6);
  });
});

describe('input shape', () => {
  it('accepts ordinary addresses and rejects header-injection shapes', () => {
    expect(isPlausibleEmail('abebe@example.com')).toBe(true);
    expect(isPlausibleEmail('Abebe.Bekele+med@example.co.uk')).toBe(true);
    expect(isPlausibleEmail('abebe@example.com\r\nBcc: x@y.z')).toBe(false);
    expect(isPlausibleEmail('no-at-sign')).toBe(false);
  });

  it('accepts exactly six digits, including leading zeroes', () => {
    expect(isWellFormedAuthCode('000042')).toBe(true);
    expect(isWellFormedAuthCode('12345')).toBe(false);
    expect(isWellFormedAuthCode('1234567')).toBe(false);
    expect(isWellFormedAuthCode('12a456')).toBe(false);
  });

  it('recognises the admin-class roles for password-only sign-in', () => {
    expect(isAdminRole('ADMIN')).toBe(true);
    expect(isAdminRole('SUPER_ADMIN')).toBe(true);
    // The registrar is admin-class for sign-in only: email-link and Google are
    // refused, while every admin route keeps its explicit role list.
    expect(isAdminRole('REGISTRAR')).toBe(true);
    expect(isAdminRole('TEACHER')).toBe(false);
    expect(isAdminRole('STUDENT')).toBe(false);
    expect(isAdminRole(null)).toBe(false);
  });

  it('treats administrators, the registrar and anatomy reviewers as password-only', () => {
    expect(
      isPasswordOnlyAccount({ role: 'ADMIN', isAnatomyReviewer: false }),
    ).toBe(true);
    expect(
      isPasswordOnlyAccount({ role: 'SUPER_ADMIN', isAnatomyReviewer: false }),
    ).toBe(true);
    expect(
      isPasswordOnlyAccount({ role: 'REGISTRAR', isAnatomyReviewer: false }),
    ).toBe(true);
    expect(
      isPasswordOnlyAccount({ role: 'TEACHER', isAnatomyReviewer: true }),
    ).toBe(true);
    expect(
      isPasswordOnlyAccount({ role: 'TEACHER', isAnatomyReviewer: false }),
    ).toBe(false);
    expect(
      isPasswordOnlyAccount({ role: 'STUDENT', isAnatomyReviewer: true }),
    ).toBe(true);
    expect(isPasswordOnlyAccount({ role: 'STUDENT' })).toBe(false);
    expect(PASSWORD_ONLY_SESSION_MESSAGE).toBe(
      'This account must sign in with a password.',
    );
  });
});
