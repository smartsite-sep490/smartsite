import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AuthService } from '../src/modules/auth/auth.service.js';
import { CameraConfigurationService } from '../src/modules/cameras/camera-configuration.service.js';
import { CameraBrowserContinuousIngestService } from '../src/modules/cameras/camera-browser-continuous-ingest.service.js';
import { createTestConfig } from './support/config.js';

test('Nest resolves the continuous camera relay using the registered DataSource provider', async () => {
  const module = await Test.createTestingModule({
    providers: [
      CameraBrowserContinuousIngestService,
      { provide: ConfigService, useValue: createTestConfig() },
      { provide: AuthService, useValue: {} },
      { provide: CameraConfigurationService, useValue: {} },
      { provide: DataSource, useValue: {} },
    ],
  }).compile();
  try {
    assert.ok(
      module.get(CameraBrowserContinuousIngestService) instanceof
        CameraBrowserContinuousIngestService,
    );
  } finally {
    await module.close();
  }
});
