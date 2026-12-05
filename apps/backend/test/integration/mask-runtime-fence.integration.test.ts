import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { MaskPolicyStorage1795046400017 } from '../../src/database/migrations/1795046400017-MaskPolicyStorage.js';
import { buildMigrationOptions } from '../../src/database/typeorm.migration-profile.js';
import {
  TrackedFrameRuntimeModule,
  type TrackedFrameRuntimeOptions,
} from '../../src/integrations/ai/tracked-frame-runtime.module.js';
import { createTestConfig } from '../support/config.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import { resolveTestDatabaseUrl } from '../support/test-environment.js';

@Module({})
class RuntimeDependencies {}

for (const mixed of [false, true])
  test(`explicit v1.8 storage fence includes mixed default-v1.7 composition=${mixed}`, async () => {
    const owned = createIsolatedTestDatabase();
    const db = owned.dataSource;
    db.setOptions(
      buildMigrationOptions(
        { DATABASE_URL: resolveTestDatabaseUrl() },
        { profile: 'tracked-v17-identification-ppe', schema: db.driver.schema!, runtime: true },
      ),
    );
    const options: TrackedFrameRuntimeOptions = {
      profile: {
        wireVersion: mixed ? '1.7.0' : '1.8.0',
        routeEpoch: randomUUID(),
        profileSha256: 'a'.repeat(64),
        ...(mixed ? { additionalProfiles: { '1.8.0': 'b'.repeat(64) } } : {}),
        allowedCameraIds: [randomUUID()],
        clockToleranceMs: 1000,
      },
      pending: {
        pendingTtlMs: 30000,
        maxPendingFrames: 16,
        maxPendingParts: 32,
        maxPendingPayloadBytes: 100000,
      },
      heads: {
        firstFramePolicy: 'FIRST_COMMITTED_CAPTURE',
        maxCaptureGapMs: 10000,
        maxSourceSequenceGap: '1',
        maxSegmentRows: 32,
      },
      recovery: { intervalMs: 10_000, maxFramesPerCamera: 4 },
      maxRecipients: 4,
    };
    const bootstrap = async () => {
      const registered = Reflect.apply(
        TrackedFrameRuntimeModule.register,
        TrackedFrameRuntimeModule,
        [options],
      );
      const dependencies = [
        { provide: DataSource, useValue: db },
        { provide: ConfigService, useValue: createTestConfig() },
      ];
      const context = await Test.createTestingModule({
        imports: [
          {
            module: RuntimeDependencies,
            global: true,
            providers: dependencies,
            exports: [DataSource, ConfigService],
          },
          registered,
        ],
      }).compile();
      try {
        await context.init();
      } finally {
        await context.close();
      }
    };
    try {
      await owned.initialize();
      const missingFence = /Tracked database fencing is unavailable for 1.8.0/;
      await assert.rejects(bootstrap(), missingFence);
      await db.transaction((manager) =>
        new MaskPolicyStorage1795046400017().up(manager.queryRunner!),
      );
      await bootstrap();
      await db.query(
        'ALTER TABLE ai_observation_event DISABLE TRIGGER trg_claim_tracked_generation_wire',
      );
      await assert.rejects(bootstrap(), missingFence);
      await db.query(
        'ALTER TABLE ai_observation_event ENABLE TRIGGER trg_claim_tracked_generation_wire',
      );
      await bootstrap();
    } finally {
      await owned.dispose();
    }
  });
