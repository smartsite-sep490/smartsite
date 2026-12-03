import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { HealthController } from './health.controller.js';
import { ZonesModule } from '../zones/zones.module.js';

@Module({
  imports: [DatabaseModule, ZonesModule],
  controllers: [HealthController],
})
export class HealthModule {}
