/** Explicit reviewed opt-ins; no profile enables runtime workflows or runs migrations. */
export const TRACKED_MIGRATION_PROFILES = [
  'tracked-v16',
  'tracked-v16-identification',
  'tracked-v16-identification-ppe',
  'tracked-v17-identification-ppe',
  'tracked-v17-identification-ppe-authority',
  'tracked-v18-identification-ppe-mask',
  'tracked-v18-identification-ppe-mask-authority',
] as const;

export function includesIdentificationProfile(profile: string | undefined): boolean {
  return profile === 'tracked-v16-identification' || includesCameraPpeProfile(profile);
}

export function includesCameraPpeProfile(profile: string | undefined): boolean {
  return profile === 'tracked-v16-identification-ppe' || includesCameraPpeWireV17(profile);
}

export function includesCameraPpeWireV17(profile: string | undefined): boolean {
  return (
    profile === 'tracked-v17-identification-ppe' ||
    profile === 'tracked-v17-identification-ppe-authority' ||
    includesMaskPolicyProfile(profile)
  );
}

export function includesMaskPolicyProfile(profile: string | undefined): boolean {
  return (
    profile === 'tracked-v18-identification-ppe-mask' ||
    profile === 'tracked-v18-identification-ppe-mask-authority'
  );
}

/** Only complete journal/cutover/retrospective inventories confer this capability. */
export function includesAuthorityProfile(profile: string | undefined): boolean {
  return (
    profile === 'tracked-v17-identification-ppe-authority' ||
    profile === 'tracked-v18-identification-ppe-mask-authority'
  );
}
