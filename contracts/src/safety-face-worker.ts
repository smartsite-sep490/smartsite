import {
  parseWorkerEventDeliveryContext,
  type WorkerEventDeliveryContext,
} from './worker-event-delivery.js';

export interface SafetyFaceDrainRequest {
  schemaVersion: '1.0.0';
  siteId: string;
  context: WorkerEventDeliveryContext;
}
export interface SafetyFaceDrainResponse {
  schemaVersion: '1.0.0';
  state: 'DISABLED' | 'IDLE' | 'BUSY' | 'PROCESSED';
  processed: 0 | 1;
}
export const SAFETY_FACE_DRAIN_PATH = '/api/v1/integrations/ai/safety-face/jobs/drain';
export function parseSafetyFaceDrainRequest(value: unknown): SafetyFaceDrainRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (
    Object.keys(v).sort().join(',') !== 'context,schemaVersion,siteId' ||
    v.schemaVersion !== '1.0.0' ||
    typeof v.siteId !== 'string' ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v.siteId)
  )
    return null;
  const context = parseWorkerEventDeliveryContext(v.context);
  return context?.sourceKind === 'LIVE'
    ? { schemaVersion: '1.0.0', siteId: v.siteId.toLowerCase(), context }
    : null;
}
export function parseSafetyFaceDrainResponse(value: unknown): SafetyFaceDrainResponse | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (
    Object.keys(v).sort().join(',') !== 'processed,schemaVersion,state' ||
    v.schemaVersion !== '1.0.0' ||
    !['DISABLED', 'IDLE', 'BUSY', 'PROCESSED'].includes(v.state as string) ||
    v.processed !== (v.state === 'PROCESSED' ? 1 : 0)
  )
    return null;
  return v as unknown as SafetyFaceDrainResponse;
}
