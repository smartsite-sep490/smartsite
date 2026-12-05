import { z } from 'zod';

const safeInteger = z.number().int();
const positiveInteger = safeInteger.min(1);
const pendingInteger = positiveInteger.max(Number.MAX_SAFE_INTEGER - 1);
const lowerUuid = z.uuid().refine((value) => value === value.toLowerCase(), 'must be lowercase');
const policySchema = z
  .strictObject({
    profile: z.strictObject({
      wireVersion: z.enum(['1.6.0', '1.7.0', '1.8.0']),
      routeEpoch: lowerUuid,
      profileSha256: z.string().regex(/^[0-9a-f]{64}$/),
      additionalProfiles: z
        .strictObject({ '1.8.0': z.string().regex(/^[0-9a-f]{64}$/) })
        .readonly()
        .optional(),
      allowedCameraIds: z
        .array(lowerUuid)
        .min(1)
        .refine((ids) => new Set(ids).size === ids.length, 'must contain distinct camera IDs'),
      clockToleranceMs: safeInteger.min(0),
    }),
    pending: z.strictObject({
      pendingTtlMs: pendingInteger,
      maxPendingFrames: pendingInteger,
      maxPendingParts: pendingInteger,
      maxPendingPayloadBytes: pendingInteger,
    }),
    heads: z.strictObject({
      firstFramePolicy: z.literal('FIRST_COMMITTED_CAPTURE'),
      maxCaptureGapMs: safeInteger.min(0),
      maxSourceSequenceGap: z
        .string()
        .refine(
          (value) =>
            /^[1-9][0-9]{0,19}$/.test(value) && BigInt(value) <= 18_446_744_073_709_551_615n,
          'must be a positive unsigned 64-bit decimal',
        ),
      maxSegmentRows: positiveInteger,
    }),
    recovery: z.strictObject({
      mode: z.enum(['TIMER', 'REQUEST_DRIVEN']).optional(),
      intervalMs: positiveInteger.max(2_147_483_647),
      maxFramesPerCamera: positiveInteger,
      automaticResume: z
        .strictObject({
          hostId: z
            .string()
            .min(1)
            .max(128)
            .regex(/^[a-zA-Z0-9_-]+$/),
          minPersistentMs: positiveInteger,
          maxStarts: positiveInteger.max(3),
        })
        .optional(),
    }),
    maxRecipients: positiveInteger.max(4096),
  })
  .superRefine(({ profile, recovery, pending }, context) => {
    if (profile.additionalProfiles && profile.wireVersion !== '1.7.0') {
      context.addIssue({
        code: 'custom',
        message: 'additional Mask profile requires the v1.7 default',
      });
    }
    if (recovery.mode === 'REQUEST_DRIVEN' && recovery.automaticResume) {
      context.addIssue({
        code: 'custom',
        message: 'request-driven recovery cannot run autonomous source-gap timers',
      });
    }
    const automatic = recovery.automaticResume;
    if (
      automatic &&
      (automatic.minPersistentMs < recovery.intervalMs ||
        automatic.minPersistentMs >= pending.pendingTtlMs)
    ) {
      context.addIssue({
        code: 'custom',
        message: 'automatic resume must detect gaps before pending expiry',
      });
    }
  });

export const trackedRuntimePolicyEnvironment = z
  .string()
  .max(32_768)
  .transform((value, context) => {
    let candidate: unknown;
    try {
      candidate = JSON.parse(value);
    } catch {
      context.addIssue({ code: 'custom', message: 'must contain a valid tracked runtime policy' });
      return z.NEVER;
    }
    const parsed = policySchema.safeParse(candidate);
    if (!parsed.success) {
      context.addIssue({ code: 'custom', message: 'must contain a valid tracked runtime policy' });
      return z.NEVER;
    }
    return parsed.data;
  });
