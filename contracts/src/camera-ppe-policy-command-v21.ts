import {
  parseCameraPpePolicyV21,
  parseRegionPpePolicyV21,
  type CameraPpePolicyV21,
  type RegionPpePolicyV21,
} from './camera-ppe-policy-v21.js';

/** Shape only. Backend validates actor/target scope, revision and replay in one transaction. */
export interface PpePolicyChangeCommandV21<TPolicy extends RegionPpePolicyV21> {
  readonly commandId: string;
  readonly expectedConfigurationVersion: number;
  readonly policy: TPolicy;
}

export type CameraPpePolicyChangeCommandV21 = PpePolicyChangeCommandV21<CameraPpePolicyV21>;
export type RegionPpePolicyChangeCommandV21 = PpePolicyChangeCommandV21<RegionPpePolicyV21>;

/** First v2 adoption requires explicit choices for all currently active Regions. */
export interface InitializeCameraPpePolicyCommandV21 extends CameraPpePolicyChangeCommandV21 {
  readonly regionPolicies: readonly {
    readonly regionId: string;
    readonly policy: RegionPpePolicyV21;
  }[];
}

export function parseInitializeCameraPpePolicyCommandV21(
  value: unknown,
): InitializeCameraPpePolicyCommandV21 | null {
  if (
    !value ||
    typeof value !== 'object' ||
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
  )
    return null;
  const input = value as Record<string, unknown>;
  if (
    Reflect.ownKeys(input).length !== 4 ||
    !['commandId', 'expectedConfigurationVersion', 'policy', 'regionPolicies'].every((key) =>
      Object.hasOwn(input, key),
    )
  )
    return null;
  const base = parseCameraPpePolicyChangeCommandV21({
    commandId: input.commandId,
    expectedConfigurationVersion: input.expectedConfigurationVersion,
    policy: input.policy,
  });
  if (!base || !Array.isArray(input.regionPolicies) || input.regionPolicies.length > 64)
    return null;
  const bindings: { regionId: string; policy: RegionPpePolicyV21 }[] = [];
  const ids = new Set<string>();
  for (const binding of input.regionPolicies) {
    if (
      !binding ||
      typeof binding !== 'object' ||
      (Object.getPrototypeOf(binding) !== Object.prototype &&
        Object.getPrototypeOf(binding) !== null) ||
      Reflect.ownKeys(binding).length !== 2 ||
      !Object.hasOwn(binding, 'regionId') ||
      !Object.hasOwn(binding, 'policy') ||
      typeof binding.regionId !== 'string' ||
      !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(binding.regionId) ||
      ids.has(binding.regionId)
    )
      return null;
    const policy = parseRegionPpePolicyV21(binding.policy);
    if (!policy) return null;
    ids.add(binding.regionId);
    bindings.push({ regionId: binding.regionId, policy });
  }
  bindings.sort((a, b) => a.regionId.localeCompare(b.regionId));
  return { ...base, regionPolicies: bindings };
}

const keys = ['commandId', 'expectedConfigurationVersion', 'policy'] as const;

function parse<TPolicy extends RegionPpePolicyV21>(
  value: unknown,
  parsePolicy: (policy: unknown) => TPolicy | null,
): PpePolicyChangeCommandV21<TPolicy> | null {
  if (
    value === null ||
    typeof value !== 'object' ||
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
  )
    return null;
  const input = value as Record<string, unknown>;
  if (
    Reflect.ownKeys(input).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(input, key)) ||
    typeof input.commandId !== 'string' ||
    !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(input.commandId) ||
    typeof input.expectedConfigurationVersion !== 'number' ||
    !Number.isSafeInteger(input.expectedConfigurationVersion) ||
    input.expectedConfigurationVersion < 1
  )
    return null;
  const policy = parsePolicy(input.policy);
  return policy
    ? {
        commandId: input.commandId,
        expectedConfigurationVersion: input.expectedConfigurationVersion,
        policy,
      }
    : null;
}

export function parseCameraPpePolicyChangeCommandV21(
  value: unknown,
): CameraPpePolicyChangeCommandV21 | null {
  return parse(value, parseCameraPpePolicyV21);
}

export function parseRegionPpePolicyChangeCommandV21(
  value: unknown,
): RegionPpePolicyChangeCommandV21 | null {
  return parse(value, parseRegionPpePolicyV21);
}
