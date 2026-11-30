/** Private server-to-server transport; never return this handoff to Web/Mobile. */
export interface BrowserWorkerStartRequest {
  readonly cameraExternalId: string;
  readonly reader: {
    readonly siteId: string;
    readonly cameraId: string;
    readonly leaseId: string;
    readonly readerSecret: string;
  };
  readonly generation: {
    readonly workerGenerationId: string;
    readonly streamSessionId: string;
    readonly secret: string;
    readonly expiresAt: string;
  };
}

export interface BrowserWorkerStateReply {
  readonly state: 'RUNNING' | 'STOPPED';
  readonly generationId: string;
}
