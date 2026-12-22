import { WorkforceDirectoryModule } from '../workforce/directory/directory.module.js';
import { LiveFaceMatcher } from './live-face-matcher.js';
import { Module } from '@nestjs/common';
import { CameraSourceController } from './camera-source.controller.js';
import { CameraSourceService } from './camera-source.service.js';
import { CameraPhysicalRecoveryService } from './camera-physical-recovery.service.js';
import { CameraBrowserUplinkController } from './camera-browser-uplink.controller.js';
import { CameraBrowserFrameReaderController } from './camera-browser-frame-reader.controller.js';
import { CameraBrowserUplinkService } from './camera-browser-uplink.service.js';
import { CameraBrowserContinuousIngestService } from './camera-browser-continuous-ingest.service.js';
import { CameraBrowserWorkerRuntime } from './camera-browser-worker-runtime.js';
import { CameraPreviewController } from './camera-preview.controller.js';
import { CameraPreviewService } from './camera-preview.service.js';
import { CameraPreviewWebSocketGateway } from './camera-preview-websocket.gateway.js';
import { DatabaseModule } from '../../database/database.module.js';
import { SitesModule } from '../sites/sites.module.js';
import { ZonesModule } from '../zones/zones.module.js';
import { CameraConfigurationService } from './camera-configuration.service.js';
import { AuthModule } from '../auth/auth.module.js';
import { CamerasController } from './cameras.controller.js';
import { CameraPpePolicyV21Controller } from './camera-ppe-policy-v21.controller.js';
import { CameraPpePolicyController } from './camera-ppe-policy.controller.js';
import { CameraPpePolicyService } from './camera-ppe-policy.service.js';
import { CameraPpePolicyRuntime } from './camera-ppe-policy-runtime.js';
import { CameraConfigurationImageController } from './camera-configuration-image.controller.js';
import {
  CAMERA_CONFIGURATION_IMAGE_FETCH,
  CameraConfigurationImageService,
} from './camera-configuration-image.service.js';
import { CameraConfigurationReferenceController } from './camera-configuration-reference.controller.js';
import { CameraConfigurationReferenceService } from './camera-configuration-reference.service.js';
import { CameraApplicationStatusController } from './camera-application-status.controller.js';
import { CameraApplicationStatusService } from './camera-application-status.service.js';

@Module({
  imports: [WorkforceDirectoryModule, DatabaseModule, SitesModule, ZonesModule, AuthModule],
  controllers: [
    CameraSourceController,
    CameraBrowserUplinkController,
    CameraBrowserFrameReaderController,
    CameraPreviewController,
    CameraApplicationStatusController,
    CamerasController,
    CameraPpePolicyController,
    CameraPpePolicyV21Controller,
    CameraConfigurationImageController,
    CameraConfigurationReferenceController,
  ],
  providers: [
    CameraSourceService,
    CameraPhysicalRecoveryService,
    CameraBrowserUplinkService,
    CameraBrowserContinuousIngestService,
    CameraBrowserWorkerRuntime,
    CameraPpePolicyRuntime,
    CameraPreviewService,
    LiveFaceMatcher,
    CameraPreviewWebSocketGateway,
    CameraApplicationStatusService,
    { provide: CAMERA_CONFIGURATION_IMAGE_FETCH, useFactory: () => globalThis.fetch },
    CameraConfigurationService,
    CameraPpePolicyService,
    CameraConfigurationImageService,
    CameraConfigurationReferenceService,
  ],
  exports: [CameraConfigurationService, CameraSourceService],
})
export class CamerasModule {}
