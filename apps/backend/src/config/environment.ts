import { z } from 'zod';
import {
  includesIdentificationProfile,
  TRACKED_MIGRATION_PROFILES,
} from '../database/migration-profile-names.js';
import { trackedRuntimePolicyEnvironment } from './tracked-runtime-environment.js';
import { isAbsolute } from 'node:path';
import { mf06EnvironmentFields, refineMf06Environment } from './mf06-worker-environment.js';
import {
  isValidPassword,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PASSWORD_POLICY_MESSAGE,
} from '../common/configuration/password-policy.js';

const LOCAL_DATABASE_URL = 'postgresql://smartsite:smartsite_local_only@localhost:5432/smartsite';
const LOCAL_SERVICE_TOKEN = 'smartsite_local_dev_service_token_only';
const LOCAL_JWT_SECRET = 'smartsite_local_dev_jwt_secret_only_32_bytes';
const MAX_SAFE_SECONDS = Math.floor(Number.MAX_SAFE_INTEGER / 1000);
// Throttler's in-memory expiry uses setTimeout; larger delays wrap to 1 ms in Node.
const MAX_TIMER_MS = 2_147_483_647;

function integer(fallback: number, minimum: number, maximum: number) {
  const error = `must be an integer between ${minimum} and ${maximum}`;
  return z
    .string({ error })
    .regex(/^\d+$/, error)
    .default(String(fallback))
    .transform(Number)
    .refine((value) => Number.isSafeInteger(value) && value >= minimum && value <= maximum, error);
}

export const postgresUrlSchema = z
  .string({ error: 'must be a PostgreSQL URL with a host and database name' })
  .refine((value) => {
    try {
      const parsed = new URL(value);
      return (
        ['postgres:', 'postgresql:'].includes(parsed.protocol) &&
        !!parsed.hostname &&
        parsed.pathname.length > 1
      );
    } catch {
      return false;
    }
  }, 'must be a PostgreSQL URL with a host and database name');

const databaseFields = {
  NODE_ENV: z
    .enum(['development', 'test', 'production'], {
      error: 'must be development, test, or production',
    })
    .default('development'),
  DATABASE_URL: postgresUrlSchema.optional(),
  DATABASE_TIMEOUT_MS: integer(2000, 100, 30000),
};

function productionDatabase(
  config: { NODE_ENV: string; DATABASE_URL?: string },
  context: z.RefinementCtx,
) {
  if (config.NODE_ENV !== 'production') return;
  if (config.DATABASE_URL === undefined) {
    context.addIssue({
      code: 'custom',
      path: ['DATABASE_URL'],
      message: 'must be set in production',
    });
    return;
  }
  try {
    const url = new URL(config.DATABASE_URL);
    if (
      [decodeURIComponent(url.password), ...url.searchParams.getAll('password')].includes(
        'smartsite_local_only',
      )
    ) {
      context.addIssue({
        code: 'custom',
        path: ['DATABASE_URL'],
        message: 'cannot use the local development credential in production',
      });
    }
  } catch {
    context.addIssue({
      code: 'custom',
      path: ['DATABASE_URL'],
      message: 'must be a valid PostgreSQL URL',
    });
  }
}

export const databaseEnvironmentSchema = z
  .object(databaseFields)
  .superRefine(productionDatabase)
  .transform((config) => ({ ...config, DATABASE_URL: config.DATABASE_URL ?? LOCAL_DATABASE_URL }));
export type DatabaseEnvironment = z.infer<typeof databaseEnvironmentSchema>;

const originsSchema = z
  .string({ error: 'must be a comma-separated origin list' })
  .transform((value) => [
    ...new Set(
      value
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean),
    ),
  ])
  .refine(
    (origins) =>
      origins.every((origin) => {
        try {
          const parsed = new URL(origin);
          return ['http:', 'https:'].includes(parsed.protocol) && parsed.origin === origin;
        } catch {
          return false;
        }
      }),
    'must contain exact HTTP(S) origins without paths, credentials, or wildcards',
  );

const cameraIdsSchema = z
  .string()
  .default('')
  .transform((value, context) => {
    if (!value.trim()) return [];
    const ids = value.split(',').map((id) => id.trim().toLowerCase());
    if (ids.some((id) => !z.uuid().safeParse(id).success)) {
      context.addIssue({ code: 'custom', message: 'must contain comma-separated camera UUIDs' });
      return z.NEVER;
    }
    return [...new Set(ids)];
  });

const previewSourcesSchema = z
  .string()
  .default('{}')
  .transform((value, context) => {
    try {
      const parsed: unknown = JSON.parse(value);
      const valid = z
        .record(
          z.string().min(1).max(128),
          z.string().refine((origin) => {
            try {
              const url = new URL(origin);
              return (
                ['http:', 'https:'].includes(url.protocol) &&
                url.origin === origin &&
                !url.username &&
                !url.password
              );
            } catch {
              return false;
            }
          }),
        )
        .safeParse(parsed);
      if (valid.success && Object.keys(valid.data).length <= 128) return valid.data;
    } catch {
      /* Input can contain private configuration; retain only a static error. */
    }
    context.addIssue({
      code: 'custom',
      message:
        'must map camera external IDs to exact HTTP(S) origins without paths, credentials, queries or fragments',
    });
    return z.NEVER;
  });

export const backendEnvironmentSchema = z
  .object({
    WORKER_DOCUMENT_OPENAI_TIMEOUT_MS: integer(30000, 1000, 120000),
    WORKER_DOCUMENT_NOTICE_DAYS: integer(30, 1, 365),
    WORKER_DOCUMENT_OPENAI_MODEL: z
      .string()
      .trim()
      .min(1)
      .max(256)
      .regex(/^[!-~]+$/, 'must contain printable ASCII without spaces')
      .default('gpt-4.1-mini'),
    OPENAI_API_KEY: z
      .string()
      .trim()
      .min(1)
      .max(512)
      .regex(/^[!-~]+$/, 'must contain printable ASCII without spaces')
      .optional(),
    ...databaseFields,
    PORT: integer(3000, 1, 65535),
    EXPO_PUSH_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    EXPO_ACCESS_TOKEN: z
      .string()
      .trim()
      .max(2048)
      .refine((value) => !/\s/.test(value), 'must not contain whitespace')
      .optional()
      .transform((value) => value || undefined),
    RESEND_API_KEY: z
      .string()
      .trim()
      .optional()
      .transform((v) => v || undefined)
      .pipe(
        z
          .string()
          .regex(/^re_[A-Za-z0-9_-]+$/, 'must be a Resend API key')
          .optional(),
      ),
    RESEND_FROM_EMAIL: z
      .string()
      .trim()
      .optional()
      .transform((v) => v || undefined)
      .pipe(z.email().optional()),
    CORS_ORIGINS: originsSchema.optional(),
    AUTH_JWT_SECRET: z
      .string({ error: 'must be a string' })
      .min(32, 'must contain at least 32 characters')
      .regex(/^\S+$/, 'must not contain whitespace')
      .optional(),
    BOOTSTRAP_ADMIN_USERNAME: z
      .string({ error: 'must be a string' })
      .min(1, 'must not be empty')
      .max(64, 'must contain at most 64 characters')
      .optional(),
    BOOTSTRAP_ADMIN_DISPLAY_NAME: z
      .string({ error: 'must be a string' })
      .min(1, 'must not be empty')
      .max(255, 'must contain at most 255 characters')
      .optional(),
    BOOTSTRAP_ADMIN_PASSWORD: z
      .string({ error: 'must be a string' })
      .min(PASSWORD_MIN_LENGTH, `must contain at least ${PASSWORD_MIN_LENGTH} characters`)
      .max(PASSWORD_MAX_LENGTH, `must contain at most ${PASSWORD_MAX_LENGTH} characters`)
      .refine(isValidPassword, PASSWORD_POLICY_MESSAGE)
      .optional(),
    SMARTSITE_AI_SERVICE_TOKEN: z
      .string({ error: 'must be a string' })
      .refine(
        (value) => value.trim().length === 0 || !/\s/.test(value),
        'must not contain whitespace',
      )
      .optional(),
    SMARTSITE_AI_IDENTITY_URL: z
      .string({ error: 'must be an absolute HTTP(S) URL without credentials' })
      .url('must be an absolute HTTP(S) URL without credentials')
      .refine((value) => {
        try {
          const parsed = new URL(value);
          return (
            ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password
          );
        } catch {
          return false;
        }
      }, 'must be an absolute HTTP(S) URL without credentials')
      .optional(),
    SMARTSITE_AI_IDENTITY_MODEL_VERSION: z
      .string()
      .min(1)
      .max(128)
      .refine((value) => value.trim() === value, 'must not have surrounding whitespace')
      .optional(),
    ...mf06EnvironmentFields,
    MF06_ENQUEUE_ENABLED: z
      .enum(['false', 'true'])
      .default('false')
      .transform((value) => value === 'true'),
    MF06_ENQUEUE_MAX_OUTSTANDING: z
      .string()
      .regex(/^\d+$/, 'must be an integer between 1 and 10000')
      .transform(Number)
      .refine(
        (value) => Number.isSafeInteger(value) && value >= 1 && value <= 10000,
        'must be an integer between 1 and 10000',
      )
      .optional(),
    AI_PARTITIONED_FRAME_ENABLED: z
      .enum(['false', 'true'])
      .default('false')
      .transform((value) => value === 'true'),
    AI_TRACKED_FRAME_RUNTIME_ENABLED: z
      .enum(['false', 'true'])
      .default('false')
      .transform((value) => value === 'true'),
    AI_TRACKED_FRAME_RUNTIME_POLICY: trackedRuntimePolicyEnvironment.optional(),
    AI_EVIDENCE_OBJECT_STORAGE_ENABLED: z
      .enum(['false', 'true'])
      .default('false')
      .transform((value) => value === 'true'),
    DATABASE_SCHEMA: z.string().optional(),
    SMARTSITE_DB_MIGRATION_PROFILE: z.enum(TRACKED_MIGRATION_PROFILES).optional(),
    SAFETY_IDENTIFICATION_ENABLED: z
      .enum(['false', 'true'])
      .default('false')
      .transform((value) => value === 'true'),
    SAFETY_TRACKED_HISTORY_READ_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    SAFETY_EPISODE_PROJECTION_ENABLED: z
      .enum(['false', 'true'])
      .default('false')
      .transform((value) => value === 'true'),
    SAFETY_EPISODE_ROUTE_EPOCH: z.uuid().optional(),
    ALERT_COOLDOWN_SECONDS: integer(60, 1, MAX_SAFE_SECONDS),
    MAX_PAST_EVENT_AGE_SECONDS: integer(300, 1, MAX_SAFE_SECONDS),
    MAX_FUTURE_CLOCK_SKEW_SECONDS: integer(30, 1, MAX_SAFE_SECONDS),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'], {
        error: 'must be fatal, error, warn, info, debug, trace, or silent',
      })
      .default('info'),
    LOG_FORMAT: z.enum(['json', 'pretty'], { error: 'must be json or pretty' }).optional(),
    HTTP_RATE_LIMIT_TTL_MS: integer(60000, 1, MAX_TIMER_MS),
    HTTP_RATE_LIMIT_LIMIT: integer(120, 1, Number.MAX_SAFE_INTEGER),
    AI_RATE_LIMIT_TTL_MS: integer(60000, 1, MAX_TIMER_MS),
    AI_RATE_LIMIT_LIMIT: integer(600, 1, Number.MAX_SAFE_INTEGER),
    AI_CONFIGURATION_CAMERA_IDS: cameraIdsSchema,
    SMARTSITE_AI_PREVIEW_SOURCES: previewSourcesSchema,
    SMARTSITE_AI_SOURCE_HOSTS: z.string().max(32768).optional(),
    SMARTSITE_AI_SOURCE_APPLY_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    SMARTSITE_AI_PHYSICAL_RECOVERY_BACKGROUND: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    SMARTSITE_AI_PHYSICAL_RECOVERY_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    BROWSER_CAMERA_UPLINK_ENABLED: z
      .enum(['false', 'true'])
      .default('false')
      .transform((v) => v === 'true'),
    SMARTSITE_AI_BROWSER_SESSION_GENERATIONS_ENABLED: z
      .enum(['false', 'true'])
      .default('false')
      .transform((v) => v === 'true'),
    STORAGE_PROVIDER: z.enum(['LOCAL', 'R2']).default('LOCAL'),
    STORAGE_LOCAL_ROOT: z
      .string()
      .trim()
      .min(1)
      .max(2048)
      .refine(isAbsolute, 'must be an absolute path')
      .optional(),
    R2_ENDPOINT: z
      .string()
      .trim()
      .optional()
      .transform((value) => value || undefined)
      .pipe(
        z
          .url()
          .refine((value) => {
            const url = new URL(value);
            return (
              url.protocol === 'https:' &&
              /^[a-z0-9]+(?:\.(?:eu|fedramp))?\.r2\.cloudflarestorage\.com$/.test(url.hostname) &&
              !url.username &&
              !url.password &&
              url.pathname === '/' &&
              !url.search &&
              !url.hash
            );
          }, 'must be an HTTPS Cloudflare R2 S3 endpoint without credentials')
          .optional(),
      ),
    R2_BUCKET: z
      .string()
      .trim()
      .optional()
      .transform((value) => value || undefined)
      .pipe(
        z
          .string()
          .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/)
          .optional(),
      ),
    R2_ACCESS_KEY_ID: z
      .string()
      .trim()
      .optional()
      .transform((value) => value || undefined),
    R2_SECRET_ACCESS_KEY: z
      .string()
      .trim()
      .optional()
      .transform((value) => value || undefined),
    // Compatibility for existing local files; new deployments use STORAGE_LOCAL_ROOT.
    SAFETY_UPLOAD_LOCAL_ROOT: z
      .string()
      .trim()
      .min(1)
      .max(2048)
      .refine(isAbsolute, 'must be an absolute path')
      .optional(),
    EVIDENCE_LOCAL_ROOT: z
      .string({ error: 'must be a string' })
      .trim()
      .min(1, 'must not be empty')
      .max(2048, 'must contain at most 2048 characters')
      .refine(isAbsolute, 'must be an absolute path')
      .optional(),
  })
  .superRefine((config, context) => {
    refineMf06Environment(config, context, LOCAL_SERVICE_TOKEN);
    productionDatabase(config, context);
    if (config.SAFETY_EPISODE_PROJECTION_ENABLED && !config.SAFETY_EPISODE_ROUTE_EPOCH) {
      context.addIssue({
        code: 'custom',
        path: ['SAFETY_EPISODE_ROUTE_EPOCH'],
        message: 'must be explicitly set when non-delivering episode projection is enabled',
      });
    }
    if (config.MF06_ENQUEUE_ENABLED && config.MF06_ENQUEUE_MAX_OUTSTANDING === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['MF06_ENQUEUE_MAX_OUTSTANDING'],
        message: 'must be explicitly set when MF06 enqueue is enabled',
      });
    }
    const trackedSchemaRequired =
      config.AI_TRACKED_FRAME_RUNTIME_ENABLED ||
      config.SAFETY_TRACKED_HISTORY_READ_ENABLED ||
      config.SAFETY_IDENTIFICATION_ENABLED;
    if (
      config.SAFETY_IDENTIFICATION_ENABLED &&
      !includesIdentificationProfile(config.SMARTSITE_DB_MIGRATION_PROFILE)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['SMARTSITE_DB_MIGRATION_PROFILE'],
        message: 'must explicitly select the identification database migration profile',
      });
    }
    if (
      (trackedSchemaRequired || config.DATABASE_SCHEMA !== undefined) &&
      !config.SMARTSITE_DB_MIGRATION_PROFILE
    ) {
      context.addIssue({
        code: 'custom',
        path: ['SMARTSITE_DB_MIGRATION_PROFILE'],
        message: 'must explicitly select the tracked database migration profile',
      });
    }
    if (
      (trackedSchemaRequired || config.SMARTSITE_DB_MIGRATION_PROFILE !== undefined) &&
      (!config.DATABASE_SCHEMA ||
        !/^[a-z_][a-z0-9_]{0,62}$/.test(config.DATABASE_SCHEMA) ||
        /^(pg_|information_schema$)/.test(config.DATABASE_SCHEMA))
    ) {
      context.addIssue({
        code: 'custom',
        path: ['DATABASE_SCHEMA'],
        message: 'must explicitly select a valid tracked database schema',
      });
    }
    if (config.AI_TRACKED_FRAME_RUNTIME_ENABLED) {
      const policy = config.AI_TRACKED_FRAME_RUNTIME_POLICY;
      if (
        !policy ||
        policy.profile.allowedCameraIds.some(
          (id) => !config.AI_CONFIGURATION_CAMERA_IDS.includes(id),
        )
      ) {
        context.addIssue({
          code: 'custom',
          path: ['AI_TRACKED_FRAME_RUNTIME_POLICY'],
          message: 'must explicitly scope the tracked runtime to configured cameras',
        });
      }
      if (
        !config.SMARTSITE_AI_SERVICE_TOKEN ||
        config.SMARTSITE_AI_SERVICE_TOKEN === LOCAL_SERVICE_TOKEN ||
        config.SMARTSITE_AI_SERVICE_TOKEN.length < 32
      ) {
        context.addIssue({
          code: 'custom',
          path: ['SMARTSITE_AI_SERVICE_TOKEN'],
          message: 'must be explicitly configured for tracked runtime',
        });
      }
    }
    if (Boolean(config.RESEND_API_KEY) !== Boolean(config.RESEND_FROM_EMAIL)) {
      context.addIssue({
        code: 'custom',
        path: ['RESEND_FROM_EMAIL'],
        message: 'configure both RESEND_API_KEY and RESEND_FROM_EMAIL to enable email delivery',
      });
    }
    if (config.LOG_FORMAT === 'pretty' && config.NODE_ENV !== 'development') {
      context.addIssue({
        code: 'custom',
        path: ['LOG_FORMAT'],
        message: 'pretty is allowed only in development',
      });
    }
    if (config.NODE_ENV !== 'production') return;
    if (config.CORS_ORIGINS === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['CORS_ORIGINS'],
        message: 'must be set explicitly in production (empty disables browser access)',
      });
    }
    if (config.AUTH_JWT_SECRET === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['AUTH_JWT_SECRET'],
        message: 'must be set in production',
      });
    } else if (config.AUTH_JWT_SECRET === LOCAL_JWT_SECRET) {
      context.addIssue({
        code: 'custom',
        path: ['AUTH_JWT_SECRET'],
        message: 'cannot use the local development secret in production',
      });
    }
    if (!config.SMARTSITE_AI_SERVICE_TOKEN?.trim()) {
      context.addIssue({
        code: 'custom',
        path: ['SMARTSITE_AI_SERVICE_TOKEN'],
        message: 'must be an explicitly configured non-empty string in production',
      });
    } else if (config.SMARTSITE_AI_SERVICE_TOKEN === LOCAL_SERVICE_TOKEN) {
      context.addIssue({
        code: 'custom',
        path: ['SMARTSITE_AI_SERVICE_TOKEN'],
        message: 'cannot use the default development token in production',
      });
    } else if (config.SMARTSITE_AI_SERVICE_TOKEN.length < 32) {
      context.addIssue({
        code: 'custom',
        path: ['SMARTSITE_AI_SERVICE_TOKEN'],
        message: 'must contain at least 32 characters in production',
      });
    }
  })
  .transform((config) => ({
    ...config,
    DATABASE_URL: config.DATABASE_URL ?? LOCAL_DATABASE_URL,
    CORS_ORIGINS: config.CORS_ORIGINS ?? ['http://localhost:5173'],
    AUTH_JWT_SECRET: config.AUTH_JWT_SECRET ?? LOCAL_JWT_SECRET,
    SMARTSITE_AI_SERVICE_TOKEN: config.SMARTSITE_AI_SERVICE_TOKEN?.trim()
      ? config.SMARTSITE_AI_SERVICE_TOKEN
      : LOCAL_SERVICE_TOKEN,
    LOG_FORMAT: config.LOG_FORMAT ?? (config.NODE_ENV === 'development' ? 'pretty' : 'json'),
  }));

export type BackendEnvironment = z.infer<typeof backendEnvironmentSchema>;

export class EnvironmentValidationError extends Error {
  constructor(readonly issues: ReadonlyArray<{ field: string; rule: string }>) {
    super(issues.map(({ field, rule }) => `${field} ${rule}`).join('; '));
    this.name = 'EnvironmentValidationError';
  }
}

// Never expose Zod's raw issues, which can retain secret input values.
export function parseEnvironment<T>(schema: z.ZodType<T>, input: Record<string, unknown>): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new EnvironmentValidationError(
      result.error.issues.map((issue) => ({ field: issue.path.join('.'), rule: issue.message })),
    );
  }
  return result.data;
}

export function validateEnvironment(input: Record<string, unknown>): BackendEnvironment {
  return parseEnvironment(backendEnvironmentSchema, input);
}
