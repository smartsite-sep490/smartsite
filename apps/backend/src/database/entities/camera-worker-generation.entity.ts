import {
  Check,
  Column,
  Entity,
  ForeignKey,
  Generated,
  Index,
  PrimaryColumn,
  Unique,
} from 'typeorm';
import { CameraEntity } from './camera.entity.js';
import { CameraConfigurationBundleEntity } from './camera-configuration-bundle.entity.js';

@Entity({ name: 'camera_worker_generation' })
@ForeignKey(() => CameraEntity, ['cameraId', 'siteId'], ['id', 'siteId'], {
  name: 'fk_camera_worker_generation_camera_site',
  onDelete: 'RESTRICT',
})
@Unique('uq_camera_worker_generation_scope', ['id', 'cameraId', 'siteId', 'streamSessionId'])
@Index('uq_camera_worker_generation_current', ['cameraId'], { unique: true, where: 'is_current' })
@Index('idx_camera_worker_generation_camera_site', ['cameraId', 'siteId'])
@Check('chk_camera_worker_generation_hash', "credential_sha256 ~ '^[a-f0-9]{64}$'")
@Check(
  'chk_camera_worker_generation_current',
  'is_current=(superseded_at IS NULL AND revoked_at IS NULL)',
)
@Check(
  'chk_camera_worker_generation_times',
  `isfinite(issued_at) AND isfinite(expires_at)
  AND expires_at>=issued_at+INTERVAL '1 second' AND expires_at<=issued_at+INTERVAL '24 hours'
  AND (superseded_at IS NULL OR (isfinite(superseded_at) AND superseded_at>=issued_at))
  AND (revoked_at IS NULL OR (isfinite(revoked_at) AND revoked_at>=issued_at))`,
)
@Check(
  'camera_worker_generation_browser_reader_sha256_check',
  "browser_reader_sha256 IS NULL OR browser_reader_sha256 ~ '^[a-f0-9]{64}$'",
)
@Check(
  'chk_generation_browser_host_binding',
  `browser_host_id IS NULL OR (
    browser_reader_sha256 IS NOT NULL AND browser_host_id ~ '^[a-zA-Z0-9_-]{1,128}$'
  )`,
)
@Check(
  'chk_generation_physical_assignment',
  `num_nonnulls(physical_host_id,physical_source_kind,physical_source_revision,
    physical_probe_receipt_id,physical_activation_command_id)=0 OR (
    num_nonnulls(physical_host_id,physical_source_kind,physical_source_revision,
      physical_probe_receipt_id,physical_activation_command_id)=5
    AND physical_host_id ~ '^[a-zA-Z0-9_-]{1,128}$'
    AND physical_source_kind='LIVE'
    AND physical_source_revision BETWEEN 1 AND 9007199254740991)`,
)
export class CameraWorkerGenerationEntity {
  @PrimaryColumn({
    name: 'id',
    type: 'uuid',
    primaryKeyConstraintName: 'pk_camera_worker_generation',
  })
  id!: string;
  @Column({ name: 'camera_id', type: 'uuid' }) cameraId!: string;
  @Column({ name: 'site_id', type: 'uuid' }) siteId!: string;
  @Column({ name: 'stream_session_id', type: 'uuid' }) streamSessionId!: string;
  @Column({ name: 'credential_sha256', type: 'char', length: 64, select: false })
  credentialSha256!: string;
  @Column({ name: 'is_current', type: 'boolean' }) isCurrent!: boolean;
  @Column({ name: 'issued_at', type: 'timestamptz' }) issuedAt!: Date;
  @Column({ name: 'expires_at', type: 'timestamptz' }) expiresAt!: Date;
  @Column({ name: 'superseded_at', type: 'timestamptz', nullable: true })
  supersededAt!: Date | null;
  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true }) revokedAt!: Date | null;
  // Immutable assignment fields are read/written only by the scoped SQL authority paths.
  @Column({
    name: 'browser_reader_sha256',
    type: 'char',
    length: 64,
    nullable: true,
    select: false,
    insert: false,
    update: false,
  })
  browserReaderSha256!: string | null;
  @Column({
    name: 'browser_host_id',
    type: 'varchar',
    length: 128,
    nullable: true,
    select: false,
    insert: false,
    update: false,
  })
  browserHostId!: string | null;
  @Column({
    name: 'physical_host_id',
    type: 'varchar',
    length: 128,
    nullable: true,
    select: false,
    insert: false,
    update: false,
  })
  physicalHostId!: string | null;
  @Column({
    name: 'physical_source_kind',
    type: 'varchar',
    length: 8,
    nullable: true,
    select: false,
    insert: false,
    update: false,
  })
  physicalSourceKind!: 'LIVE' | null;
  @Column({
    name: 'physical_source_revision',
    type: 'bigint',
    nullable: true,
    select: false,
    insert: false,
    update: false,
  })
  physicalSourceRevision!: string | null;
  @Column({
    name: 'physical_probe_receipt_id',
    type: 'uuid',
    nullable: true,
    select: false,
    insert: false,
    update: false,
  })
  physicalProbeReceiptId!: string | null;
  @Column({
    name: 'physical_activation_command_id',
    type: 'uuid',
    nullable: true,
    select: false,
    insert: false,
    update: false,
  })
  physicalActivationCommandId!: string | null;
}

@Entity({ name: 'camera_configuration_application_receipt' })
@ForeignKey(
  'camera_worker_generation',
  ['workerGenerationId', 'cameraId', 'siteId', 'streamSessionId'],
  ['id', 'cameraId', 'siteId', 'streamSessionId'],
  { name: 'fk_camera_application_receipt_generation', onDelete: 'RESTRICT' },
)
@ForeignKey(
  () => CameraConfigurationBundleEntity,
  ['cameraId', 'configurationVersion', 'siteId', 'viewRevision', 'bundleSha256'],
  ['cameraId', 'configurationVersion', 'siteId', 'viewRevision', 'bundleSha256'],
  { name: 'fk_camera_application_receipt_bundle', onDelete: 'RESTRICT' },
)
@Unique('uq_camera_application_receipt_order', ['receiptOrder'])
@Index('idx_camera_application_receipt_generation_scope', [
  'workerGenerationId',
  'cameraId',
  'siteId',
  'streamSessionId',
  'receiptOrder',
])
@Index('idx_camera_application_receipt_bundle_scope', [
  'cameraId',
  'configurationVersion',
  'siteId',
  'viewRevision',
  'bundleSha256',
])
@Check(
  'chk_camera_application_receipt_versions',
  'configuration_version BETWEEN 1 AND 9007199254740991 AND view_revision BETWEEN 1 AND 9007199254740991',
)
@Check(
  'chk_camera_application_receipt_hashes',
  "bundle_sha256 ~ '^[a-f0-9]{64}$' AND payload_sha256 ~ '^[a-f0-9]{64}$'",
)
@Check(
  'chk_camera_application_receipt_outcome',
  "(outcome='LOADED' AND reason_code IS NULL) OR (outcome='REJECTED' AND (reason_code IS NULL OR reason_code ~ '^[A-Z][A-Z0-9_]{0,63}$'))",
)
@Check('chk_camera_application_receipt_time', 'isfinite(received_at)')
export class CameraConfigurationApplicationReceiptEntity {
  @PrimaryColumn({
    name: 'command_id',
    type: 'uuid',
    primaryKeyConstraintName: 'pk_camera_configuration_application_receipt',
  })
  commandId!: string;
  @Generated('increment')
  @Column({ name: 'receipt_order', type: 'bigint' })
  receiptOrder!: string;
  @Column({ name: 'camera_id', type: 'uuid' }) cameraId!: string;
  @Column({ name: 'site_id', type: 'uuid' }) siteId!: string;
  @Column({ name: 'worker_generation_id', type: 'uuid' }) workerGenerationId!: string;
  @Column({ name: 'stream_session_id', type: 'uuid' }) streamSessionId!: string;
  @Column({ name: 'configuration_version', type: 'bigint' }) configurationVersion!: string;
  @Column({ name: 'view_revision', type: 'bigint' }) viewRevision!: string;
  @Column({ name: 'bundle_sha256', type: 'char', length: 64 }) bundleSha256!: string;
  @Column({ name: 'outcome', type: 'varchar', length: 16 }) outcome!: 'LOADED' | 'REJECTED';
  @Column({ name: 'reason_code', type: 'varchar', length: 64, nullable: true }) reasonCode!:
    string | null;
  @Column({ name: 'payload_sha256', type: 'char', length: 64 }) payloadSha256!: string;
  @Column({ name: 'received_at', type: 'timestamptz' }) receivedAt!: Date;
}
