import { validateEnv } from './env.validation';

const secureProductionConfig = {
  NODE_ENV: 'production',
  JWT_ACCESS_SECRET: 'access-secret-with-at-least-32-characters',
  JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
  DATABASE_URL: 'postgresql://user:pass@db:5432/lor_mentor',
  SMTP_HOST: 'smtp.example.com',
  SMTP_USER: 'mailer',
  SMTP_PASS: 'mailer-secret',
  SMTP_FROM: 'no-reply@example.com',
  API_PUBLIC_URL: 'https://api.example.com',
  WEB_PUBLIC_URL: 'https://app.example.com',
  CORS_ORIGIN: 'https://app.example.com',
  // The web and API hosts differ, so the split-host cookie domain is required.
  COOKIE_DOMAIN: '.example.com',
};

describe('validateEnv', () => {
  it('accepts a complete production configuration', () => {
    expect(validateEnv({ ...secureProductionConfig })).toEqual(
      secureProductionConfig,
    );
  });

  it('requires core secrets and the database URL in every environment', () => {
    expect(() => validateEnv({ NODE_ENV: 'test' })).toThrow(
      /JWT_ACCESS_SECRET is required[\s\S]*JWT_REFRESH_SECRET is required[\s\S]*DATABASE_URL is required/,
    );
  });

  it('rejects weak, reused, and localhost production configuration', () => {
    expect(() =>
      validateEnv({
        ...secureProductionConfig,
        JWT_ACCESS_SECRET: 'aaaaaaaa',
        JWT_REFRESH_SECRET: 'aaaaaaaa',
        API_PUBLIC_URL: 'http://localhost:4000',
      }),
    ).toThrow(
      /at least 32 characters[\s\S]*low-entropy[\s\S]*must differ[\s\S]*must not point at localhost/,
    );
  });

  it('enforces all-or-nothing Chapa configuration in production', () => {
    expect(() =>
      validateEnv({
        ...secureProductionConfig,
        CHAPA_SECRET_KEY: 'chapa-secret',
      }),
    ).toThrow(/CHAPA_WEBHOOK_SECRET is required once Chapa is enabled/);
  });

  it('refuses a Chapa test key at production boot', () => {
    expect(() =>
      validateEnv({
        ...secureProductionConfig,
        CHAPA_SECRET_KEY: 'CHASECK_TEST-xxxxxxxxxxxxxxxx',
        CHAPA_WEBHOOK_SECRET: 'webhook-secret',
      }),
    ).toThrow(/CHAPA_SECRET_KEY looks like a Chapa test key/);
  });

  it('accepts live Chapa keys in production and test keys elsewhere', () => {
    const production = {
      ...secureProductionConfig,
      CHAPA_SECRET_KEY: 'CHASECK-abcdef0123456789',
      CHAPA_WEBHOOK_SECRET: 'webhook-secret',
    };
    expect(validateEnv({ ...production })).toEqual(production);

    const staging = {
      NODE_ENV: 'test',
      JWT_ACCESS_SECRET: 'test-access',
      JWT_REFRESH_SECRET: 'test-refresh',
      DATABASE_URL: 'postgresql://localhost/test',
      CHAPA_SECRET_KEY: 'CHASECK_TEST-xxxxxxxxxxxxxxxx',
      CHAPA_WEBHOOK_SECRET: 'webhook-secret',
    };
    expect(validateEnv({ ...staging })).toEqual(staging);
  });

  it('validates CHAPA_RETRY_WINDOW_MINUTES when set', () => {
    for (const value of ['0', '-1', '1.5', 'abc', '1441']) {
      expect(() =>
        validateEnv({
          ...secureProductionConfig,
          CHAPA_RETRY_WINDOW_MINUTES: value,
        }),
      ).toThrow(
        /CHAPA_RETRY_WINDOW_MINUTES must be an integer between 1 and 1440/,
      );
    }
    expect(
      validateEnv({
        ...secureProductionConfig,
        CHAPA_RETRY_WINDOW_MINUTES: '60',
      }).CHAPA_RETRY_WINDOW_MINUTES,
    ).toBe('60');
  });

  it('allows receipt verification without legacy env accounts because DB accounts are primary', () => {
    const config = {
      NODE_ENV: 'test',
      JWT_ACCESS_SECRET: 'test-access',
      JWT_REFRESH_SECRET: 'test-refresh',
      DATABASE_URL: 'postgresql://localhost/test',
      RECEIPT_VERIFIER_URL: 'http://localhost:8000',
      RECEIPT_VERIFIER_TOKEN: 'local-test-token',
    };

    expect(validateEnv({ ...config })).toEqual(config);
  });

  it('requires a shared token when receipt verification is enabled', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'test',
        JWT_ACCESS_SECRET: 'test-access',
        JWT_REFRESH_SECRET: 'test-refresh',
        DATABASE_URL: 'postgresql://localhost/test',
        RECEIPT_VERIFIER_URL: 'http://localhost:8000',
        COMPANY_BANK_ACCOUNTS: '1000123456789',
      }),
    ).toThrow(
      /RECEIPT_VERIFIER_TOKEN is required when RECEIPT_VERIFIER_URL is set/,
    );
  });

  it('rejects malformed company account entries', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'test',
        JWT_ACCESS_SECRET: 'test-access',
        JWT_REFRESH_SECRET: 'test-refresh',
        DATABASE_URL: 'postgresql://localhost/test',
        RECEIPT_VERIFIER_URL: 'http://localhost:8000',
        RECEIPT_VERIFIER_TOKEN: 'local-test-token',
        COMPANY_BANK_ACCOUNTS: 'CHANGE_ME,1234',
      }),
    ).toThrow(
      /Each COMPANY_BANK_ACCOUNTS entry must contain at least 8 digits/,
    );
  });

  it('rejects a weak verifier token in production', () => {
    expect(() =>
      validateEnv({
        ...secureProductionConfig,
        RECEIPT_VERIFIER_URL: 'http://verifier:8000',
        RECEIPT_VERIFIER_TOKEN: 'CHANGE_ME_shared_verifier_token',
        COMPANY_BANK_ACCOUNTS: '1000123456789',
      }),
    ).toThrow(
      /RECEIPT_VERIFIER_TOKEN must be a non-placeholder secret of at least 32 characters/,
    );
  });

  it('rejects placeholder database and SMTP values in production', () => {
    expect(() =>
      validateEnv({
        ...secureProductionConfig,
        DATABASE_URL:
          'postgresql://lor:CHANGE_ME_strong_db_password@db:5432/lor_mentor',
        SMTP_PASS: 'CHANGE_ME_smtp_api_key',
      }),
    ).toThrow(
      /DATABASE_URL must not use a placeholder[\s\S]*SMTP_PASS must not use a placeholder/,
    );
  });

  it('rejects a Resend-owned sender in production (F-8)', () => {
    expect(() =>
      validateEnv({
        ...secureProductionConfig,
        SMTP_FROM: 'Lor Mentor <onboarding@resend.dev>',
      }),
    ).toThrow(/SMTP_FROM must use a verified sending domain/);
  });

  it('rejects an invalid SMTP_FROM address in production', () => {
    expect(() =>
      validateEnv({
        ...secureProductionConfig,
        SMTP_FROM: 'not-an-email',
      }),
    ).toThrow(/SMTP_FROM must contain a valid email address/);
  });

  it('rejects an unknown Redis fail mode', () => {
    expect(() =>
      validateEnv({
        ...secureProductionConfig,
        REDIS_FAIL_MODE: 'sometimes',
      }),
    ).toThrow(/REDIS_FAIL_MODE must be either "closed" \(default\) or "open"/);
  });

  it('accepts an explicit closed Redis fail mode', () => {
    const config = {
      ...secureProductionConfig,
      REDIS_FAIL_MODE: 'closed',
    };

    expect(validateEnv({ ...config })).toEqual(config);
  });

  it('accepts complete local receipt-verifier configuration', () => {
    const config = {
      NODE_ENV: 'test',
      JWT_ACCESS_SECRET: 'test-access',
      JWT_REFRESH_SECRET: 'test-refresh',
      DATABASE_URL: 'postgresql://localhost/test',
      RECEIPT_VERIFIER_URL: 'http://127.0.0.1:8000',
      RECEIPT_VERIFIER_TOKEN: 'local-test-token',
      COMPANY_BANK_ACCOUNTS: '1000-1234-56789,0900 112 233',
    };

    expect(validateEnv({ ...config })).toEqual(config);
  });

  it.each([
    '*',
    'https://*.example.com',
    'https://app.example.com,*',
    'https://app.example.com, https://*.example.com',
  ])('rejects wildcard CORS origins (%s)', (corsOrigin) => {
    expect(() =>
      validateEnv({
        ...secureProductionConfig,
        CORS_ORIGIN: corsOrigin,
      }),
    ).toThrow(/CORS_ORIGIN must list exact origins; wildcards are not allowed/);
  });

  it('accepts an explicit comma-separated CORS allowlist', () => {
    const config = {
      ...secureProductionConfig,
      CORS_ORIGIN: 'https://app.example.com,https://admin.example.com',
    };

    expect(validateEnv({ ...config })).toEqual(config);
  });

  it('accepts an explicit trust-proxy hop count and shared cookie domain', () => {
    const config = {
      ...secureProductionConfig,
      TRUST_PROXY: '2',
      COOKIE_DOMAIN: '.example.com',
    };

    expect(validateEnv({ ...config })).toEqual(config);
  });

  it('accepts an Express-style list of trusted proxy addresses and subnets', () => {
    const config = {
      ...secureProductionConfig,
      TRUST_PROXY: 'loopback,172.18.0.0/16',
    };

    expect(validateEnv({ ...config })).toEqual(config);
  });

  it.each(['one', '-1', '1.5', 'true', '1,2'])(
    'rejects a non-integer TRUST_PROXY value (%s)',
    (trustProxy) => {
      expect(() =>
        validateEnv({
          ...secureProductionConfig,
          TRUST_PROXY: trustProxy,
        }),
      ).toThrow(/TRUST_PROXY must be a non-negative integer \(proxy hops\)/);
    },
  );

  it.each([
    'https://example.com',
    'example.com/path',
    'example.com:3000',
    '*.example.com',
    'example..com',
    'example.com.',
    'not a domain',
  ])('rejects a malformed COOKIE_DOMAIN value (%s)', (cookieDomain) => {
    expect(() =>
      validateEnv({
        ...secureProductionConfig,
        COOKIE_DOMAIN: cookieDomain,
      }),
    ).toThrow(/COOKIE_DOMAIN must be a bare hostname/);
  });

  it('requires a shared cookie domain for a split-host production deployment', () => {
    const { COOKIE_DOMAIN: _omitted, ...withoutCookieDomain } =
      secureProductionConfig;

    expect(() => validateEnv({ ...withoutCookieDomain })).toThrow(
      /COOKIE_DOMAIN is required in production when the web and API hosts differ/,
    );
  });

  it('accepts a single-host production deployment without a cookie domain', () => {
    const config = {
      ...secureProductionConfig,
      API_PUBLIC_URL: 'https://lormentor.com',
      WEB_PUBLIC_URL: 'https://lormentor.com',
      CORS_ORIGIN: 'https://lormentor.com',
      COOKIE_DOMAIN: '',
    };

    expect(validateEnv({ ...config })).toEqual(config);
  });

  it('accepts a shared cookie domain that covers both hosts', () => {
    const config = {
      ...secureProductionConfig,
      COOKIE_DOMAIN: 'example.com', // leading dot is optional
    };

    expect(validateEnv({ ...config })).toEqual(config);
  });

  it('rejects a cookie domain that does not cover the API host', () => {
    expect(() =>
      validateEnv({
        ...secureProductionConfig,
        COOKIE_DOMAIN: '.app.example.com',
      }),
    ).toThrow(
      /COOKIE_DOMAIN \(\.app\.example\.com\) must be a parent domain of API_PUBLIC_URL \(api\.example\.com\)/,
    );
  });

  it('rejects a cookie domain that does not cover the web host', () => {
    // `.api.lormentor.com` covers the API host but not the web host, so the
    // browser would never send the session cookie to the web origin.
    expect(() =>
      validateEnv({
        ...secureProductionConfig,
        API_PUBLIC_URL: 'https://api.lormentor.com',
        WEB_PUBLIC_URL: 'https://app.lormentor.com',
        CORS_ORIGIN: 'https://app.lormentor.com',
        COOKIE_DOMAIN: '.api.lormentor.com',
      }),
    ).toThrow(
      /COOKIE_DOMAIN \(\.api\.lormentor\.com\) must be a parent domain of WEB_PUBLIC_URL \(app\.lormentor\.com\)/,
    );
  });

  it('matches on label boundaries, not a bare suffix', () => {
    // "notexample.com" ends with "example.com" as a string but is an unrelated
    // site; a naive endsWith() check would have handed it the auth cookies.
    expect(() =>
      validateEnv({
        ...secureProductionConfig,
        API_PUBLIC_URL: 'https://api.notexample.com',
        WEB_PUBLIC_URL: 'https://app.notexample.com',
        CORS_ORIGIN: 'https://app.notexample.com',
        COOKIE_DOMAIN: 'example.com',
      }),
    ).toThrow(/must be a parent domain of/);
  });

  it.each(['com', 'localhost', 'internal'])(
    'rejects a single-label cookie domain in production (%s)',
    (cookieDomain) => {
      expect(() =>
        validateEnv({
          ...secureProductionConfig,
          API_PUBLIC_URL: 'https://api.internal',
          WEB_PUBLIC_URL: 'https://app.internal',
          CORS_ORIGIN: 'https://app.internal',
          COOKIE_DOMAIN: cookieDomain,
        }),
      ).toThrow(/at least two labels/);
    },
  );

  it('does not enforce the cookie domain outside production (staging keeps working)', () => {
    const config = {
      NODE_ENV: 'staging',
      JWT_ACCESS_SECRET: 'staging-access-secret',
      JWT_REFRESH_SECRET: 'staging-refresh-secret',
      DATABASE_URL: 'postgresql://user:pass@db:5432/lor_mentor',
      API_PUBLIC_URL: 'https://api.staging.example.com',
      WEB_PUBLIC_URL: 'https://staging.example.com',
      CORS_ORIGIN: 'https://staging.example.com',
    };

    expect(validateEnv({ ...config })).toEqual(config);
  });

  it('validates the optional receipt-verifier timeout range', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'test',
        JWT_ACCESS_SECRET: 'test-access',
        JWT_REFRESH_SECRET: 'test-refresh',
        DATABASE_URL: 'postgresql://localhost/test',
        RECEIPT_VERIFIER_URL: 'http://127.0.0.1:8000',
        RECEIPT_VERIFIER_TOKEN: 'local-test-token',
        RECEIPT_VERIFIER_TIMEOUT_MS: '2000',
        COMPANY_BANK_ACCOUNTS: '1000123456789',
      }),
    ).toThrow(
      /RECEIPT_VERIFIER_TIMEOUT_MS must be an integer between 5000 and 120000/,
    );
  });

  it('requires Google client credentials when Google sign-in is enabled', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'test',
        JWT_ACCESS_SECRET: 'test-access',
        JWT_REFRESH_SECRET: 'test-refresh',
        DATABASE_URL: 'postgresql://localhost/test',
        AUTH_GOOGLE_ENABLED: 'TRUE',
        AUTH_TRANSIENT_ENCRYPTION_KEY: 'k'.repeat(32),
      }),
    ).toThrow(/GOOGLE_CLIENT_ID is required when AUTH_GOOGLE_ENABLED is true/);
  });

  it('rejects a non-boolean SUPPORT_RETENTION_ENABLED', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'test',
        JWT_ACCESS_SECRET: 'test-access',
        JWT_REFRESH_SECRET: 'test-refresh',
        DATABASE_URL: 'postgresql://localhost/test',
        SUPPORT_RETENTION_ENABLED: 'yes',
      }),
    ).toThrow(/SUPPORT_RETENTION_ENABLED must be either "true" or "false"/);
  });

  it('accepts SUPPORT_RETENTION_ENABLED=false', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'test',
        JWT_ACCESS_SECRET: 'test-access',
        JWT_REFRESH_SECRET: 'test-refresh',
        DATABASE_URL: 'postgresql://localhost/test',
        SUPPORT_RETENTION_ENABLED: 'false',
      }),
    ).not.toThrow();
  });

  it('accepts the default renewal window and disabled scheduled jobs', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'test',
        JWT_ACCESS_SECRET: 'test-access',
        JWT_REFRESH_SECRET: 'test-refresh',
        DATABASE_URL: 'postgresql://localhost/test',
        RENEWAL_WINDOW_DAYS: '14',
        PAYMENTS_RECONCILIATION_ENABLED: 'false',
        SUBSCRIPTION_SWEEPER_ENABLED: 'false',
        SUBSCRIPTION_REMINDERS_ENABLED: 'false',
      }),
    ).not.toThrow();
  });

  it.each(['0', '91', '1.5', 'many'])(
    'rejects RENEWAL_WINDOW_DAYS=%s',
    (value) => {
      expect(() =>
        validateEnv({
          NODE_ENV: 'test',
          JWT_ACCESS_SECRET: 'test-access',
          JWT_REFRESH_SECRET: 'test-refresh',
          DATABASE_URL: 'postgresql://localhost/test',
          RENEWAL_WINDOW_DAYS: value,
        }),
      ).toThrow(/RENEWAL_WINDOW_DAYS must be an integer between 1 and 90/);
    },
  );

  it.each([
    'PAYMENTS_RECONCILIATION_ENABLED',
    'SUBSCRIPTION_SWEEPER_ENABLED',
    'SUBSCRIPTION_REMINDERS_ENABLED',
    'ACADEMIC_BATCHES_ENABLED',
  ])('rejects a non-boolean %s', (key) => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'test',
        JWT_ACCESS_SECRET: 'test-access',
        JWT_REFRESH_SECRET: 'test-refresh',
        DATABASE_URL: 'postgresql://localhost/test',
        [key]: 'yes',
      }),
    ).toThrow(new RegExp(`${key} must be either "true" or "false"`));
  });

  it('requires the transaction key when Google sign-in is enabled', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'test',
        JWT_ACCESS_SECRET: 'test-access',
        JWT_REFRESH_SECRET: 'test-refresh',
        DATABASE_URL: 'postgresql://localhost/test',
        AUTH_GOOGLE_ENABLED: 'true',
        GOOGLE_CLIENT_ID: 'client-id.apps.googleusercontent.com',
        GOOGLE_CLIENT_SECRET: 'client-secret',
      }),
    ).toThrow(
      /AUTH_TRANSIENT_ENCRYPTION_KEY must be at least 32 characters when AUTH_GOOGLE_ENABLED is true/,
    );
  });

  it('accepts a fully configured Google sign-in', () => {
    const config = {
      NODE_ENV: 'test',
      JWT_ACCESS_SECRET: 'test-access',
      JWT_REFRESH_SECRET: 'test-refresh',
      DATABASE_URL: 'postgresql://localhost/test',
      AUTH_GOOGLE_ENABLED: 'true',
      GOOGLE_CLIENT_ID: 'client-id.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'client-secret',
      GOOGLE_REDIRECT_URI: 'https://app.example.com/auth/google/callback',
      AUTH_TRANSIENT_ENCRYPTION_KEY: 'k'.repeat(32),
    };

    expect(validateEnv({ ...config })).toEqual(config);
  });

  it('rejects a non-absolute Google redirect URI', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'test',
        JWT_ACCESS_SECRET: 'test-access',
        JWT_REFRESH_SECRET: 'test-refresh',
        DATABASE_URL: 'postgresql://localhost/test',
        AUTH_GOOGLE_ENABLED: 'true',
        GOOGLE_CLIENT_ID: 'client-id.apps.googleusercontent.com',
        GOOGLE_CLIENT_SECRET: 'client-secret',
        GOOGLE_REDIRECT_URI: '/auth/google/callback',
        AUTH_TRANSIENT_ENCRYPTION_KEY: 'k'.repeat(32),
      }),
    ).toThrow(/GOOGLE_REDIRECT_URI must be an absolute URL/);
  });

  it('requires HTTPS for the Google redirect URI in production', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'production',
        JWT_ACCESS_SECRET: 'prod-access',
        JWT_REFRESH_SECRET: 'prod-refresh',
        DATABASE_URL: 'postgresql://localhost/prod',
        AUTH_GOOGLE_ENABLED: 'true',
        GOOGLE_CLIENT_ID: 'client-id.apps.googleusercontent.com',
        GOOGLE_CLIENT_SECRET: 'client-secret',
        GOOGLE_REDIRECT_URI: 'http://app.example.com/auth/google/callback',
        AUTH_TRANSIENT_ENCRYPTION_KEY: 'k'.repeat(32),
      }),
    ).toThrow(/GOOGLE_REDIRECT_URI must use https in production/);
  });

  it('requires the Google redirect URI to match WEB_PUBLIC_URL in production', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'production',
        JWT_ACCESS_SECRET: 'prod-access',
        JWT_REFRESH_SECRET: 'prod-refresh',
        DATABASE_URL: 'postgresql://localhost/prod',
        WEB_PUBLIC_URL: 'https://app.example.com',
        AUTH_GOOGLE_ENABLED: 'true',
        GOOGLE_CLIENT_ID: 'client-id.apps.googleusercontent.com',
        GOOGLE_CLIENT_SECRET: 'client-secret',
        GOOGLE_REDIRECT_URI: 'https://sso.example.com/auth/google/callback',
        AUTH_TRANSIENT_ENCRYPTION_KEY: 'k'.repeat(32),
      }),
    ).toThrow(
      /GOOGLE_REDIRECT_URI must equal https:\/\/app\.example\.com\/auth\/google\/callback in production/,
    );
  });

  it('accepts the production redirect URI derived from WEB_PUBLIC_URL', () => {
    const config = {
      ...secureProductionConfig,
      AUTH_GOOGLE_ENABLED: 'true',
      GOOGLE_CLIENT_ID: 'client-id.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'client-secret',
      GOOGLE_REDIRECT_URI: 'https://app.example.com/auth/google/callback',
      AUTH_TRANSIENT_ENCRYPTION_KEY: 'k'.repeat(32),
    };

    expect(validateEnv({ ...config })).toEqual(config);
  });

  it('accepts a bare Google allowed domain, with or without the @', () => {
    const config = {
      NODE_ENV: 'test',
      JWT_ACCESS_SECRET: 'test-access',
      JWT_REFRESH_SECRET: 'test-refresh',
      DATABASE_URL: 'postgresql://localhost/test',
      AUTH_GOOGLE_ENABLED: 'true',
      GOOGLE_CLIENT_ID: 'client-id.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'client-secret',
      AUTH_TRANSIENT_ENCRYPTION_KEY: 'k'.repeat(32),
      AUTH_GOOGLE_ALLOWED_DOMAIN: '@college.edu',
    };

    expect(validateEnv({ ...config })).toEqual(config);
  });

  it('rejects a malformed Google allowed domain', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'test',
        JWT_ACCESS_SECRET: 'test-access',
        JWT_REFRESH_SECRET: 'test-refresh',
        DATABASE_URL: 'postgresql://localhost/test',
        AUTH_GOOGLE_ENABLED: 'true',
        GOOGLE_CLIENT_ID: 'client-id.apps.googleusercontent.com',
        GOOGLE_CLIENT_SECRET: 'client-secret',
        AUTH_TRANSIENT_ENCRYPTION_KEY: 'k'.repeat(32),
        AUTH_GOOGLE_ALLOWED_DOMAIN: 'not a domain',
      }),
    ).toThrow(/AUTH_GOOGLE_ALLOWED_DOMAIN must be a bare domain/);
  });

  it('still accepts an explicit false Google flag', () => {
    const config = {
      NODE_ENV: 'test',
      JWT_ACCESS_SECRET: 'test-access',
      JWT_REFRESH_SECRET: 'test-refresh',
      DATABASE_URL: 'postgresql://localhost/test',
      AUTH_GOOGLE_ENABLED: 'false',
    };

    expect(validateEnv({ ...config })).toEqual(config);
  });

  it('requires the transient encryption key when email sign-in is enabled', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'test',
        JWT_ACCESS_SECRET: 'test-access',
        JWT_REFRESH_SECRET: 'test-refresh',
        DATABASE_URL: 'postgresql://localhost/test',
        AUTH_EMAIL_LINK_ENABLED: 'true',
        AUTH_CODE_PEPPER: 'p'.repeat(32),
        AUTH_RATE_KEY_SECRET: 'r'.repeat(32),
      }),
    ).toThrow(
      /AUTH_TRANSIENT_ENCRYPTION_KEY must be at least 32 characters when AUTH_EMAIL_LINK_ENABLED is true/,
    );
  });

  it('rejects reused passwordless secrets', () => {
    const shared = 's'.repeat(32);
    expect(() =>
      validateEnv({
        NODE_ENV: 'test',
        JWT_ACCESS_SECRET: 'test-access',
        JWT_REFRESH_SECRET: 'test-refresh',
        DATABASE_URL: 'postgresql://localhost/test',
        AUTH_EMAIL_LINK_ENABLED: 'true',
        AUTH_CODE_PEPPER: shared,
        AUTH_RATE_KEY_SECRET: shared,
        AUTH_TRANSIENT_ENCRYPTION_KEY: shared,
      }),
    ).toThrow(
      /AUTH_CODE_PEPPER, AUTH_RATE_KEY_SECRET and AUTH_TRANSIENT_ENCRYPTION_KEY must be independent secrets/,
    );
  });

  it('accepts a complete passwordless email configuration', () => {
    const config = {
      NODE_ENV: 'test',
      JWT_ACCESS_SECRET: 'test-access',
      JWT_REFRESH_SECRET: 'test-refresh',
      DATABASE_URL: 'postgresql://localhost/test',
      AUTH_EMAIL_LINK_ENABLED: 'true',
      AUTH_CODE_PEPPER: 'p'.repeat(32),
      AUTH_RATE_KEY_SECRET: 'r'.repeat(32),
      AUTH_TRANSIENT_ENCRYPTION_KEY: 'e'.repeat(32),
      SMTP_HOST: 'smtp.example.com',
      SMTP_PORT: '1025',
      SMTP_USER: 'mailer',
      SMTP_PASS: 'mailer-secret',
      SMTP_FROM: 'no-reply@example.com',
    };

    expect(validateEnv({ ...config })).toEqual(config);
  });

  it('requires a usable mail transport when email sign-in is enabled', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'test',
        JWT_ACCESS_SECRET: 'test-access',
        JWT_REFRESH_SECRET: 'test-refresh',
        DATABASE_URL: 'postgresql://localhost/test',
        AUTH_EMAIL_LINK_ENABLED: 'true',
        AUTH_CODE_PEPPER: 'p'.repeat(32),
        AUTH_RATE_KEY_SECRET: 'r'.repeat(32),
        AUTH_TRANSIENT_ENCRYPTION_KEY: 'e'.repeat(32),
      }),
    ).toThrow(
      /SMTP_HOST is required when AUTH_EMAIL_LINK_ENABLED is true[\s\S]*SMTP_USER is required[\s\S]*SMTP_PASS is required[\s\S]*SMTP_FROM is required/,
    );
  });

  it('rejects an invalid SMTP_PORT when email sign-in is enabled', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'test',
        JWT_ACCESS_SECRET: 'test-access',
        JWT_REFRESH_SECRET: 'test-refresh',
        DATABASE_URL: 'postgresql://localhost/test',
        AUTH_EMAIL_LINK_ENABLED: 'true',
        AUTH_CODE_PEPPER: 'p'.repeat(32),
        AUTH_RATE_KEY_SECRET: 'r'.repeat(32),
        AUTH_TRANSIENT_ENCRYPTION_KEY: 'e'.repeat(32),
        SMTP_HOST: 'smtp.example.com',
        SMTP_USER: 'mailer',
        SMTP_PASS: 'mailer-secret',
        SMTP_FROM: 'no-reply@example.com',
        SMTP_PORT: '70000',
      }),
    ).toThrow(/SMTP_PORT must be an integer between 1 and 65535/);
  });
});
