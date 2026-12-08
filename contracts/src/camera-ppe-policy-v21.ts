import {
  parseRegionPpePolicyForItems,
  resolvePpePolicyAtLocationForItems,
  type CameraPpePolicy,
  type RegionPpePolicy,
} from './camera-ppe-policy.js';

/** Explicit new-version policy vocabulary; never widens the existing five-item defaults. */
export const CAMERA_POLICY_PPE_ITEMS_V21 = Object.freeze([
  'HARD_HAT',
  'SAFETY_VEST',
  'GLOVES',
  'BOOTS',
  'GOGGLES',
  'MASK',
] as const);
export type CameraPolicyPpeItemV21 = (typeof CAMERA_POLICY_PPE_ITEMS_V21)[number];
export type CameraPpePolicyV21 = CameraPpePolicy<CameraPolicyPpeItemV21>;
export type RegionPpePolicyV21 = RegionPpePolicy<CameraPolicyPpeItemV21>;

export function parseRegionPpePolicyV21(value: unknown): RegionPpePolicyV21 | null {
  return parseRegionPpePolicyForItems(value, CAMERA_POLICY_PPE_ITEMS_V21);
}

export function parseCameraPpePolicyV21(value: unknown): CameraPpePolicyV21 | null {
  const policy = parseRegionPpePolicyV21(value);
  return policy?.mode === 'INHERIT' ? null : policy;
}

export function resolvePpePolicyV21AtLocation(
  cameraPolicy: CameraPpePolicyV21,
  containingPolicies: readonly RegionPpePolicyV21[],
) {
  return resolvePpePolicyAtLocationForItems(
    cameraPolicy,
    containingPolicies,
    CAMERA_POLICY_PPE_ITEMS_V21,
  );
}
