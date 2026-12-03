import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import type { BackendEnvironment } from '../../config/environment.js';
import { DatabaseService } from '../../database/database.service.js';
import { verifyMainAuthorityCutoverRelease } from './main-authority-cutover-release.js';

type VerifiedRelease = Awaited<ReturnType<typeof verifyMainAuthorityCutoverRelease>>;
export type Mf06ReleaseAdmission =
  | { ready: true }
  | {
      ready: false;
      code:
        | 'MF06_RELEASE_UNAVAILABLE'
        | 'MF06_RELEASE_SCHEMA_UNVERIFIED'
        | 'SCHEMA_MIGRATION_PENDING'
        | 'MF06_EPOCH_NOT_READY'
        | 'MF06_EPOCH_MANIFEST_MISMATCH'
        | 'MF06_SOURCE_REGISTRY_MISMATCH'
        | 'MF06_RELEASE_DATABASE_UNAVAILABLE';
    };
const identifier = /^[a-z_][a-z0-9_]{0,62}$/;
const digest = /^[0-9a-f]{64}$/;
const ready = { ready: true } as const;
const unavailable = (code: Extract<Mf06ReleaseAdmission, { ready: false }>['code']) =>
  ({ ready: false, code }) as const;

/** One fresh statement before claiming work; event-time authorization remains independent. */
export async function readMf06ReleaseAdmission(
  source: DataSource,
  release: VerifiedRelease,
  signal?: AbortSignal,
): Promise<Mf06ReleaseAdmission> {
  signal?.throwIfAborted();
  const schema = source.driver.schema;
  if (
    typeof schema !== 'string' ||
    !identifier.test(schema) ||
    /^(pg_|information_schema$)/.test(schema) ||
    !digest.test(release.manifestSha256) ||
    !digest.test(release.sourceRegistryHash)
  )
    return unavailable('MF06_RELEASE_SCHEMA_UNVERIFIED');
  const prefix = `"${schema}".`;
  try {
    const [epoch]: {
      schemaValid: boolean;
      epochId: string | null;
      manifestSha256: string | null;
      sourceRegistryHash: string | null;
      qualified: boolean | null;
    }[] = await source.query(
      `SELECT current_schema()=$1 AND pg_catalog.pg_my_temp_schema()=0
        AND current_setting('session_replication_role')='origin'
        AND EXISTS(SELECT 1 FROM pg_proc p WHERE p.pronamespace=$1::regnamespace
          AND p.proname='mf06_authority_control_guard')
        AND NOT EXISTS(SELECT 1 FROM unnest($2::text[]) AS required(name)
          LEFT JOIN pg_class r ON r.relname=required.name
            AND r.relnamespace=$1::regnamespace AND r.relkind='r'
          WHERE r.oid IS NULL) AS "schemaValid",
        h.epoch_id AS "epochId",e.writer_manifest_hash AS "manifestSha256",
        b.source_registry_hash AS "sourceRegistryHash",
        e.state='READY' AND e.closed_at IS NULL AND e.gapped_at IS NULL
          AND e.activated_at IS NOT NULL AND e.activated_at<=statement_timestamp()
          AND b.captured_at=e.baseline_at AND b.captured_at<=e.activated_at
          AND c.operation='MAIN_AUTHORITY_BASELINE' AND b.transaction_id=c.transaction_id
          AND w.transaction_id=c.transaction_id AND w.confirmed_at>=b.captured_at
          AND w.confirmed_at<=statement_timestamp()
          AND NOT EXISTS(SELECT 1 FROM ${prefix}authorization_history_gap g
            WHERE (g.epoch_id=e.epoch_id OR g.observed_at>=b.captured_at)
              AND g.observed_at<=statement_timestamp()) AS qualified
        FROM ${prefix}authorization_history_control h
        LEFT JOIN ${prefix}authorization_history_epoch e USING(epoch_id)
        LEFT JOIN ${prefix}authorization_history_baseline b USING(epoch_id)
        LEFT JOIN ${prefix}authorization_history_command c ON c.command_id=b.command_id
        LEFT JOIN ${prefix}authorization_history_commit_receipt w ON w.command_id=c.command_id
        WHERE h.singleton=1`,
      [
        schema,
        [
          'authorization_history_control',
          'authorization_history_epoch',
          'authorization_history_baseline',
          'authorization_history_command',
          'authorization_history_commit_receipt',
          'authorization_history_gap',
        ],
      ],
    );
    signal?.throwIfAborted();
    if (!epoch) return unavailable('MF06_EPOCH_NOT_READY');
    if (epoch.schemaValid !== true) return unavailable('MF06_RELEASE_SCHEMA_UNVERIFIED');
    if (!epoch.epochId || !epoch.manifestSha256) return unavailable('MF06_EPOCH_NOT_READY');
    if (epoch.manifestSha256 !== release.manifestSha256)
      return unavailable('MF06_EPOCH_MANIFEST_MISMATCH');
    if (epoch.qualified !== true) return unavailable('MF06_EPOCH_NOT_READY');
    if (epoch.sourceRegistryHash !== release.sourceRegistryHash)
      return unavailable('MF06_SOURCE_REGISTRY_MISMATCH');
    return ready;
  } catch {
    signal?.throwIfAborted();
    return unavailable('MF06_RELEASE_DATABASE_UNAVAILABLE');
  }
}

@Injectable()
export class Mf06ReleaseAdmissionService {
  private healthResult?: { until: number; admission: Mf06ReleaseAdmission };
  private healthProbe?: Promise<Mf06ReleaseAdmission>;

  constructor(
    private readonly source: DataSource,
    private readonly config: ConfigService<BackendEnvironment, true>,
    private readonly database: DatabaseService = new DatabaseService(source),
  ) {}

  /** Public health probes share a short snapshot; worker admission is never cached. */
  async checkHealth(): Promise<Mf06ReleaseAdmission> {
    if (this.healthResult && this.healthResult.until > Date.now())
      return this.healthResult.admission;
    if (this.healthProbe) return this.healthProbe;
    this.healthProbe = this.check()
      .then((admission) => {
        this.healthResult = { admission, until: Date.now() + 500 };
        return admission;
      })
      .finally(() => {
        this.healthProbe = undefined;
      });
    return this.healthProbe;
  }

  async check(verified?: VerifiedRelease, signal?: AbortSignal): Promise<Mf06ReleaseAdmission> {
    try {
      signal?.throwIfAborted();
      if (this.config.get('NODE_ENV', { infer: true }) !== 'production') return ready;
      // Application schema remains required even when the optional MF06 worker is off.
      if (!(await this.database.isSchemaCurrent())) return unavailable('SCHEMA_MIGRATION_PENDING');
      signal?.throwIfAborted();
      if (this.config.get('MF06_WORKER_ENABLED', { infer: true }) !== true) return ready;
      const manifestPath = this.config.get('MF06_CUTOVER_MANIFEST_PATH', { infer: true });
      const reviewedManifestSha256 = this.config.get('MF06_CUTOVER_MANIFEST_SHA256', {
        infer: true,
      });
      const releaseRoot = this.config.get('MF06_CUTOVER_RELEASE_ROOT', { infer: true });
      const releaseCommit = this.config.get('MF06_CUTOVER_RELEASE_COMMIT', { infer: true });
      if (!manifestPath || !reviewedManifestSha256 || !releaseRoot || !releaseCommit)
        return unavailable('MF06_RELEASE_UNAVAILABLE');
      const timeout = AbortSignal.timeout(10_000);
      const release =
        verified ??
        (await verifyMainAuthorityCutoverRelease(
          { manifestPath, reviewedManifestSha256, releaseRoot, releaseCommit },
          'production',
          signal ? AbortSignal.any([signal, timeout]) : timeout,
        ));
      signal?.throwIfAborted();
      if (
        release.provenance !== 'OPERATIONAL_REVIEWED' ||
        release.manifestSha256 !== reviewedManifestSha256 ||
        release.releaseCommit !== releaseCommit
      )
        return unavailable('MF06_RELEASE_UNAVAILABLE');
      return await readMf06ReleaseAdmission(this.source, release, signal);
    } catch {
      signal?.throwIfAborted();
      return unavailable('MF06_RELEASE_UNAVAILABLE');
    }
  }
}
