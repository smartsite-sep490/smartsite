import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveBootstrapEnvironment } from '../src/config/bootstrap-environment.js';
import { validateEnvironment } from '../src/config/environment.js';
import { runtimeEnvironmentOptions } from '../src/config/runtime-environment.js';
import path from 'node:path';
import fs from 'node:fs';

test('physical recovery remains off unless explicitly configured with the paired host', () => {
  assert.equal(validateEnvironment({}).SMARTSITE_AI_PHYSICAL_RECOVERY_BACKGROUND, false);
  assert.equal(
    validateEnvironment({ SMARTSITE_AI_PHYSICAL_RECOVERY_BACKGROUND: 'true' })
      .SMARTSITE_AI_PHYSICAL_RECOVERY_BACKGROUND,
    true,
  );
  assert.throws(() => validateEnvironment({ SMARTSITE_AI_PHYSICAL_RECOVERY_BACKGROUND: 'yes' }));
  assert.equal(validateEnvironment({}).SMARTSITE_AI_PHYSICAL_RECOVERY_ENABLED, false);
  assert.equal(
    validateEnvironment({ SMARTSITE_AI_PHYSICAL_RECOVERY_ENABLED: 'true' })
      .SMARTSITE_AI_PHYSICAL_RECOVERY_ENABLED,
    true,
  );
  assert.throws(() => validateEnvironment({ SMARTSITE_AI_PHYSICAL_RECOVERY_ENABLED: 'yes' }));
});

test('browser session generation lifetime stays off until paired runtime is explicitly enabled', () => {
  assert.equal(validateEnvironment({}).SMARTSITE_AI_BROWSER_SESSION_GENERATIONS_ENABLED, false);
  assert.equal(
    validateEnvironment({ SMARTSITE_AI_BROWSER_SESSION_GENERATIONS_ENABLED: 'true' })
      .SMARTSITE_AI_BROWSER_SESSION_GENERATIONS_ENABLED,
    true,
  );
  assert.throws(() =>
    validateEnvironment({ SMARTSITE_AI_BROWSER_SESSION_GENERATIONS_ENABLED: 'yes' }),
  );
});

test('accepts an optional server OpenAI key and rejects whitespace inside it', () => {
  assert.partialDeepStrictEqual(validateEnvironment({ OPENAI_API_KEY: '  sk-synthetic-key  ' }), {
    OPENAI_API_KEY: 'sk-synthetic-key',
  });
  assert.throws(
    () => validateEnvironment({ OPENAI_API_KEY: 'sk-synthetic key' }),
    /OPENAI_API_KEY/,
  );
});

test('defaults the worker document OpenAI model and validates an override', () => {
  assert.partialDeepStrictEqual(validateEnvironment({}), {
    WORKER_DOCUMENT_OPENAI_MODEL: 'gpt-4.1-mini',
  });
  assert.partialDeepStrictEqual(
    validateEnvironment({ WORKER_DOCUMENT_OPENAI_MODEL: '  gpt-4.1  ' }),
    { WORKER_DOCUMENT_OPENAI_MODEL: 'gpt-4.1' },
  );
  for (const value of ['', 'gpt 4.1']) {
    assert.throws(
      () => validateEnvironment({ WORKER_DOCUMENT_OPENAI_MODEL: value }),
      /WORKER_DOCUMENT_OPENAI_MODEL/,
    );
  }
});

test('identification routes stay off unless their explicit isolated schema/profile is selected', () => {
  assert.equal(validateEnvironment({}).SAFETY_IDENTIFICATION_ENABLED, false);
  assert.throws(
    () => validateEnvironment({ SAFETY_IDENTIFICATION_ENABLED: 'true' }),
    /SMARTSITE_DB_MIGRATION_PROFILE/,
  );
  assert.throws(
    () =>
      validateEnvironment({
        SAFETY_IDENTIFICATION_ENABLED: 'true',
        SMARTSITE_DB_MIGRATION_PROFILE: 'tracked-v16',
        DATABASE_SCHEMA: 'synthetic_c02',
      }),
    /SMARTSITE_DB_MIGRATION_PROFILE/,
  );
  assert.throws(
    () =>
      validateEnvironment({
        SAFETY_IDENTIFICATION_ENABLED: 'true',
        SMARTSITE_DB_MIGRATION_PROFILE: 'tracked-v16-identification',
      }),
    /DATABASE_SCHEMA/,
  );
  const config = validateEnvironment({
    SAFETY_IDENTIFICATION_ENABLED: 'true',
    SMARTSITE_DB_MIGRATION_PROFILE: 'tracked-v16-identification',
    DATABASE_SCHEMA: 'synthetic_c02',
  });
  assert.equal(config.SAFETY_IDENTIFICATION_ENABLED, true);
  assert.equal(config.AI_TRACKED_FRAME_RUNTIME_ENABLED, false);
});

test('development starts with local PostgreSQL and a restrictive browser origin', () => {
  const config = validateEnvironment({});
  assert.equal(config.PORT, 3000);
  assert.equal(config.NODE_ENV, 'development');
  assert.equal(
    config.DATABASE_URL,
    'postgresql://smartsite:smartsite_local_only@localhost:5432/smartsite',
  );
  assert.deepEqual(config.CORS_ORIGINS, ['http://localhost:5173']);
  assert.equal(config.AUTH_JWT_SECRET, 'smartsite_local_dev_jwt_secret_only_32_bytes');
  assert.equal(config.EVIDENCE_LOCAL_ROOT, undefined);
});

test('combined identification/PPE profile is explicit and does not enable workflows', () => {
  const selection = {
    SMARTSITE_DB_MIGRATION_PROFILE: 'tracked-v16-identification-ppe',
    DATABASE_SCHEMA: 'synthetic_combined_profile',
  };
  const disabled = validateEnvironment(selection);
  assert.equal(disabled.SAFETY_IDENTIFICATION_ENABLED, false);
  assert.equal(disabled.AI_TRACKED_FRAME_RUNTIME_ENABLED, false);
  assert.equal(disabled.SAFETY_TRACKED_HISTORY_READ_ENABLED, false);
  assert.equal(
    validateEnvironment({ ...selection, SAFETY_IDENTIFICATION_ENABLED: 'true' })
      .SAFETY_IDENTIFICATION_ENABLED,
    true,
  );
  assert.throws(
    () => validateEnvironment({ ...selection, DATABASE_SCHEMA: undefined }),
    /DATABASE_SCHEMA/,
  );
  assert.throws(
    () =>
      validateEnvironment({
        ...selection,
        SMARTSITE_DB_MIGRATION_PROFILE: 'tracked-v16-identification-ppe-unreviewed',
      }),
    /SMARTSITE_DB_MIGRATION_PROFILE/,
  );
});

test('local evidence root is optional but must be a trimmed absolute path', () => {
  const absoluteRoot = path.resolve('local-evidence');
  assert.equal(
    validateEnvironment({ EVIDENCE_LOCAL_ROOT: absoluteRoot }).EVIDENCE_LOCAL_ROOT,
    absoluteRoot,
  );
  for (const EVIDENCE_LOCAL_ROOT of ['', ' ', 'relative/evidence', '.\\evidence']) {
    assert.throws(() => validateEnvironment({ EVIDENCE_LOCAL_ROOT }), /EVIDENCE_LOCAL_ROOT/);
  }
});

test('AI identity URL is optional and accepts only credential-free HTTP(S) origins', () => {
  assert.equal(validateEnvironment({}).SMARTSITE_AI_IDENTITY_URL, undefined);
  assert.equal(
    validateEnvironment({ SMARTSITE_AI_IDENTITY_URL: 'http://127.0.0.1:8000' })
      .SMARTSITE_AI_IDENTITY_URL,
    'http://127.0.0.1:8000',
  );
  for (const SMARTSITE_AI_IDENTITY_URL of [
    'not-a-url',
    'ftp://ai.internal:8000',
    'http://user:password@ai.internal:8000',
  ]) {
    assert.throws(
      () => validateEnvironment({ SMARTSITE_AI_IDENTITY_URL }),
      /SMARTSITE_AI_IDENTITY_URL/,
    );
  }
});

test('development accepts optional Admin bootstrap settings from environment', () => {
  const config = validateEnvironment({
    BOOTSTRAP_ADMIN_USERNAME: 'admin',
    BOOTSTRAP_ADMIN_DISPLAY_NAME: 'Initial Admin',
    BOOTSTRAP_ADMIN_PASSWORD: 'Admin123!',
  }) as unknown as Record<string, unknown>;
  assert.equal(config.BOOTSTRAP_ADMIN_USERNAME, 'admin');
  assert.equal(config.BOOTSTRAP_ADMIN_DISPLAY_NAME, 'Initial Admin');
  assert.equal(config.BOOTSTRAP_ADMIN_PASSWORD, 'Admin123!');
});

test('bootstrap settings merge process environment over the local env file', () => {
  const config = resolveBootstrapEnvironment({
    NODE_ENV: 'test',
    BOOTSTRAP_ADMIN_USERNAME: 'admin-from-process',
    BOOTSTRAP_ADMIN_DISPLAY_NAME: 'Initial Admin',
    BOOTSTRAP_ADMIN_PASSWORD: 'Admin123!',
  });

  assert.equal(config.BOOTSTRAP_ADMIN_USERNAME, 'admin-from-process');
  assert.equal(config.BOOTSTRAP_ADMIN_DISPLAY_NAME, 'Initial Admin');
  assert.equal(config.BOOTSTRAP_ADMIN_PASSWORD, 'Admin123!');
});

test('bootstrap password rejects missing complexity requirements', () => {
  assert.throws(
    () =>
      validateEnvironment({
        BOOTSTRAP_ADMIN_PASSWORD: 'admin123!',
      }),
    /BOOTSTRAP_ADMIN_PASSWORD/,
  );
});

test('JWT signing secret is mandatory and strong in production without leaking its value', () => {
  const production = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://app:example@db.example.com/app',
    CORS_ORIGINS: 'https://app.example.com',
    SMARTSITE_AI_SERVICE_TOKEN: 'prod-service-token-at-least-32-characters',
  };
  assert.throws(() => validateEnvironment(production), /AUTH_JWT_SECRET/);
  for (const AUTH_JWT_SECRET of [
    '',
    'short-secret',
    'smartsite_local_dev_jwt_secret_only_32_bytes',
    'secret with whitespace but definitely long enough',
  ]) {
    assert.throws(
      () => validateEnvironment({ ...production, AUTH_JWT_SECRET }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /AUTH_JWT_SECRET/);
        assert.doesNotMatch(error.message, new RegExp(AUTH_JWT_SECRET || 'unused-secret-value'));
        return true;
      },
    );
  }
  assert.equal(
    validateEnvironment({ ...production, AUTH_JWT_SECRET: 'a'.repeat(32) }).AUTH_JWT_SECRET,
    'a'.repeat(32),
  );
});

test('logging and throttling defaults are safe and explicit settings validate without coercion', () => {
  const defaults = validateEnvironment({}) as unknown as Record<string, unknown>;
  assert.equal(defaults.LOG_LEVEL, 'info');
  assert.equal(defaults.LOG_FORMAT, 'pretty');
  assert.equal(
    (validateEnvironment({ NODE_ENV: 'test' }) as unknown as Record<string, unknown>).LOG_FORMAT,
    'json',
  );
  for (const [field, fallback] of Object.entries({
    HTTP_RATE_LIMIT_TTL_MS: 60000,
    HTTP_RATE_LIMIT_LIMIT: 120,
    AI_RATE_LIMIT_TTL_MS: 60000,
    AI_RATE_LIMIT_LIMIT: 600,
  })) {
    assert.equal(defaults[field], fallback);
    for (const value of ['0', '-1', '+2', '1.5', '1e3', ' 2 ', '', '9007199254740992', 2, null]) {
      assert.throws(() => validateEnvironment({ [field]: value }), new RegExp(field));
    }
    const maximum = field.endsWith('_TTL_MS') ? 2_147_483_647 : Number.MAX_SAFE_INTEGER;
    assert.equal(
      (validateEnvironment({ [field]: String(maximum) }) as Record<string, unknown>)[field],
      maximum,
    );
    assert.throws(() => validateEnvironment({ [field]: String(maximum + 1) }), new RegExp(field));
  }
  for (const field of ['LOG_LEVEL', 'LOG_FORMAT']) {
    assert.throws(
      () => validateEnvironment({ [field]: 'secret-invalid-value' }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, new RegExp(field));
        assert.doesNotMatch(error.message, /secret-invalid-value/);
        return true;
      },
    );
  }
});

test('production rejects the local database credential even when explicitly provided', () => {
  for (const password of ['smartsite_local_only', '%73martsite_local_only']) {
    assert.throws(
      () =>
        validateEnvironment({
          NODE_ENV: 'production',
          DATABASE_URL: `postgresql://smartsite:${password}@db.example/smartsite`,
          CORS_ORIGINS: '',
          SMARTSITE_AI_SERVICE_TOKEN: 'production-test-token-at-least-32-characters',
        }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /DATABASE_URL/);
        assert.doesNotMatch(error.message, /smartsite_local_only|db.example/);
        return true;
      },
    );
  }
  assert.throws(
    () =>
      validateEnvironment({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://app:example@localhost/app?password=smartsite_local_only',
        CORS_ORIGINS: '',
        SMARTSITE_AI_SERVICE_TOKEN: 'production-test-token-at-least-32-characters',
      }),
    /DATABASE_URL/,
  );
});

test('unit test processes start in test mode with runtime credentials removed', () => {
  assert.equal(process.env.NODE_ENV, 'test');
  for (const key of [
    'DATABASE_URL',
    'DIRECT_URL',
    'DATABASE_URL_UNPOOLED',
    'SMARTSITE_AI_SERVICE_TOKEN',
    'TEST_DATABASE_URL',
  ]) {
    assert.equal(process.env[key], undefined, `${key} must not reach unit test imports`);
  }
});

test('runtime env loading is anchored to the backend package and disabled outside development', () => {
  const options = runtimeEnvironmentOptions({ NODE_ENV: 'development' });
  const packageFile = path.join(path.dirname(options.envFilePath), 'package.json');
  assert.equal(JSON.parse(fs.readFileSync(packageFile, 'utf8')).name, '@smartsite/backend');
  assert.equal(path.basename(options.envFilePath), '.env');
  assert.equal(options.ignoreEnvFile, false);
  assert.equal(runtimeEnvironmentOptions({}).ignoreEnvFile, false);
  for (const NODE_ENV of ['test', 'production', 'invalid']) {
    assert.equal(runtimeEnvironmentOptions({ NODE_ENV }).ignoreEnvFile, true);
  }
});

test('accepts explicit production configuration and exact origin list', () => {
  const config = validateEnvironment({
    NODE_ENV: 'production',
    PORT: '8080',
    DATABASE_URL: 'postgresql://app:example@db.example.com/app?sslmode=require',
    DATABASE_TIMEOUT_MS: '1500',
    CORS_ORIGINS: 'https://app.example.com, https://admin.example.com',
    AUTH_JWT_SECRET: 'a'.repeat(32),
    SMARTSITE_AI_SERVICE_TOKEN: 'prod-service-token-at-least-32-characters',
  });
  assert.equal(config.NODE_ENV, 'production');
  assert.equal(config.PORT, 8080);
  assert.equal(config.DATABASE_TIMEOUT_MS, 1500);
  assert.deepEqual(config.CORS_ORIGINS, ['https://app.example.com', 'https://admin.example.com']);
  assert.equal(config.SMARTSITE_AI_SERVICE_TOKEN, 'prod-service-token-at-least-32-characters');
});

test('rejects invalid ports, environment names and database timeout values', () => {
  for (const PORT of ['0', '65536', '3000suffix', '1.5', '']) {
    assert.throws(() => validateEnvironment({ PORT }), /PORT/);
  }
  assert.throws(() => validateEnvironment({ NODE_ENV: 'prod' }), /NODE_ENV/);
  for (const DATABASE_TIMEOUT_MS of ['0', '30001', 'no-timeout']) {
    assert.throws(() => validateEnvironment({ DATABASE_TIMEOUT_MS }), /DATABASE_TIMEOUT_MS/);
  }
});

test('rejects wildcard, opaque and non-origin CORS entries', () => {
  for (const CORS_ORIGINS of [
    '*',
    'null',
    'ftp://site.example',
    'https://site.example/path',
    'https://user:pass@site.example',
    'https://site.example?query=1',
    'https://site.example#fragment',
  ]) {
    assert.throws(() => validateEnvironment({ CORS_ORIGINS }), /CORS_ORIGINS/);
  }
  assert.deepEqual(validateEnvironment({ CORS_ORIGINS: '' }).CORS_ORIGINS, []);
});

test('production requires an explicit database URL and CORS configuration', () => {
  assert.throws(() => validateEnvironment({ NODE_ENV: 'production' }), /DATABASE_URL/);
  assert.throws(
    () =>
      validateEnvironment({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://app:example@db.example/app',
      }),
    /CORS_ORIGINS/,
  );
});

test('database validation rejects non-PostgreSQL URLs without revealing credentials', () => {
  for (const DATABASE_URL of [
    '',
    'mysql://app:private-password@db.example/app',
    'not-a-url-private-password',
    'postgresql:///app',
  ]) {
    assert.throws(
      () => validateEnvironment({ DATABASE_URL }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /DATABASE_URL/);
        assert.doesNotMatch(error.message, /private-password/);
        return true;
      },
    );
  }
});

test('development and test defaults include local-only service token and timing values', () => {
  const devConfig = validateEnvironment({});
  assert.equal(devConfig.SMARTSITE_AI_SERVICE_TOKEN, 'smartsite_local_dev_service_token_only');
  assert.equal(devConfig.ALERT_COOLDOWN_SECONDS, 60);
  assert.equal(devConfig.MAX_PAST_EVENT_AGE_SECONDS, 300);
  assert.equal(devConfig.MAX_FUTURE_CLOCK_SKEW_SECONDS, 30);

  const testConfig = validateEnvironment({ NODE_ENV: 'test' });
  assert.equal(testConfig.SMARTSITE_AI_SERVICE_TOKEN, 'smartsite_local_dev_service_token_only');
});

test('production requires an explicit non-empty SMARTSITE_AI_SERVICE_TOKEN and never leaks it', () => {
  const validBase = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://app:example@localhost:5432/app',
    CORS_ORIGINS: 'https://app.example.com',
    AUTH_JWT_SECRET: 'a'.repeat(32),
  };

  // Missing token throws
  assert.throws(
    () => validateEnvironment(validBase),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /SMARTSITE_AI_SERVICE_TOKEN/);
      return true;
    },
  );

  // Empty string token throws
  assert.throws(
    () => validateEnvironment({ ...validBase, SMARTSITE_AI_SERVICE_TOKEN: '' }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /SMARTSITE_AI_SERVICE_TOKEN/);
      return true;
    },
  );

  // Whitespace-only token throws
  assert.throws(
    () => validateEnvironment({ ...validBase, SMARTSITE_AI_SERVICE_TOKEN: '   ' }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /SMARTSITE_AI_SERVICE_TOKEN/);
      return true;
    },
  );

  // Local development fallback token explicitly passed in production throws and does not leak value
  assert.throws(
    () =>
      validateEnvironment({
        ...validBase,
        SMARTSITE_AI_SERVICE_TOKEN: 'smartsite_local_dev_service_token_only',
      }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /SMARTSITE_AI_SERVICE_TOKEN/);
      assert.doesNotMatch(error.message, /smartsite_local_dev_service_token_only/);
      return true;
    },
  );

  // Whitespace-bearing explicit token throws in production and does not leak value
  for (const whitespaceToken of [' prod-token ', 'prod token', 'prod-token\t', '\nprod-token']) {
    assert.throws(
      () =>
        validateEnvironment({
          ...validBase,
          SMARTSITE_AI_SERVICE_TOKEN: whitespaceToken,
        }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /SMARTSITE_AI_SERVICE_TOKEN/);
        assert.doesNotMatch(error.message, /prod-token/);
        return true;
      },
    );
  }

  // Whitespace-bearing explicit token throws in development as well
  assert.throws(
    () =>
      validateEnvironment({
        NODE_ENV: 'development',
        SMARTSITE_AI_SERVICE_TOKEN: ' dev-token ',
      }),
    /SMARTSITE_AI_SERVICE_TOKEN/,
  );

  // Non-string token throws
  assert.throws(
    () => validateEnvironment({ ...validBase, SMARTSITE_AI_SERVICE_TOKEN: 12345 }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /SMARTSITE_AI_SERVICE_TOKEN/);
      assert.doesNotMatch(error.message, /12345/);
      return true;
    },
  );

  for (const weakToken of ['x', 'a'.repeat(31)]) {
    assert.throws(
      () => validateEnvironment({ ...validBase, SMARTSITE_AI_SERVICE_TOKEN: weakToken }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /SMARTSITE_AI_SERVICE_TOKEN/);
        assert.doesNotMatch(error.message, new RegExp(weakToken));
        return true;
      },
    );
  }

  // Valid token accepted
  const productionToken = 'a'.repeat(32);
  const valid = validateEnvironment({
    ...validBase,
    SMARTSITE_AI_SERVICE_TOKEN: productionToken,
  });
  assert.equal(valid.SMARTSITE_AI_SERVICE_TOKEN, productionToken);
});

test('pretty logging is accepted only in development', () => {
  assert.equal(
    validateEnvironment({ NODE_ENV: 'development', LOG_FORMAT: 'pretty' }).LOG_FORMAT,
    'pretty',
  );
  assert.throws(
    () => validateEnvironment({ NODE_ENV: 'test', LOG_FORMAT: 'pretty' }),
    /LOG_FORMAT/,
  );
  assert.throws(
    () =>
      validateEnvironment({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://app:example@localhost:5432/app',
        CORS_ORIGINS: 'https://app.example.com',
        AUTH_JWT_SECRET: 'a'.repeat(32),
        SMARTSITE_AI_SERVICE_TOKEN: 'a'.repeat(32),
        LOG_FORMAT: 'pretty',
      }),
    /LOG_FORMAT/,
  );
});

test('timing variables reject non-positive, non-integer, or out-of-range values and accept values above 86400', () => {
  for (const invalid of ['0', '-1', '1.5', 'sixty', '']) {
    assert.throws(
      () => validateEnvironment({ ALERT_COOLDOWN_SECONDS: invalid }),
      /ALERT_COOLDOWN_SECONDS/,
    );
    assert.throws(
      () => validateEnvironment({ MAX_PAST_EVENT_AGE_SECONDS: invalid }),
      /MAX_PAST_EVENT_AGE_SECONDS/,
    );
    assert.throws(
      () => validateEnvironment({ MAX_FUTURE_CLOCK_SKEW_SECONDS: invalid }),
      /MAX_FUTURE_CLOCK_SKEW_SECONDS/,
    );
  }

  // Values above 86400 (one day) must be accepted when within safe integer/millisecond arithmetic
  const aboveDay = validateEnvironment({
    ALERT_COOLDOWN_SECONDS: '100000',
    MAX_PAST_EVENT_AGE_SECONDS: '259200',
    MAX_FUTURE_CLOCK_SKEW_SECONDS: '90000',
  });
  assert.equal(aboveDay.ALERT_COOLDOWN_SECONDS, 100000);
  assert.equal(aboveDay.MAX_PAST_EVENT_AGE_SECONDS, 259200);
  assert.equal(aboveDay.MAX_FUTURE_CLOCK_SKEW_SECONDS, 90000);

  const custom = validateEnvironment({
    ALERT_COOLDOWN_SECONDS: '120',
    MAX_PAST_EVENT_AGE_SECONDS: '600',
    MAX_FUTURE_CLOCK_SKEW_SECONDS: '45',
  });
  assert.equal(custom.ALERT_COOLDOWN_SECONDS, 120);
  assert.equal(custom.MAX_PAST_EVENT_AGE_SECONDS, 600);
  assert.equal(custom.MAX_FUTURE_CLOCK_SKEW_SECONDS, 45);
});

test('tracked history requires an explicit matching migration profile and schema', () => {
  assert.throws(
    () => validateEnvironment({ SAFETY_TRACKED_HISTORY_READ_ENABLED: 'true' }),
    /profile|schema/i,
  );
  assert.throws(
    () => validateEnvironment({ SMARTSITE_DB_MIGRATION_PROFILE: 'tracked-v16' }),
    /schema/i,
  );
  for (const schema of ['public;DROP TABLE camera', 'pg_catalog', 'information_schema'])
    assert.throws(() =>
      validateEnvironment({
        DATABASE_SCHEMA: schema,
        SMARTSITE_DB_MIGRATION_PROFILE: 'tracked-v16',
      }),
    );
  const config = validateEnvironment({
    SAFETY_TRACKED_HISTORY_READ_ENABLED: 'true',
    SMARTSITE_DB_MIGRATION_PROFILE: 'tracked-v16',
    DATABASE_SCHEMA: 'isolated_tracked_runtime',
  });
  assert.equal(config.DATABASE_SCHEMA, 'isolated_tracked_runtime');
});
