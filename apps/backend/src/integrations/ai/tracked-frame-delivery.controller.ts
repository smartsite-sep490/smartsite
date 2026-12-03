import { Body, Controller, Header, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { invalid } from '../../common/configuration/commands.js';
import { ServiceAuthGuard } from '../../modules/auth/service-auth.guard.js';
import { TrackedFrameDeliveryService } from './tracked-frame-delivery.service.js';
import { readWorkerGenerationSecret as workerSecret } from './worker-generation-secret.js';

/** Additive combined store-and-process tracked-part delivery endpoint (REQUEST_DRIVEN only). */
@Controller('integrations/ai')
@UseGuards(ServiceAuthGuard)
export class TrackedFrameDeliveryController {
  constructor(private readonly delivery: TrackedFrameDeliveryService) {}

  @Post('tracked-parts/deliver')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  deliverPart(@Req() request: Request, @Body() body: unknown) {
    const secret = workerSecret(request);
    if (Object.keys(request.query).length)
      invalid('Tracked part delivery accepts no query configuration');
    if (!body || typeof body !== 'object' || Array.isArray(body))
      invalid('Tracked part envelope is invalid');
    const envelope = body as Record<string, unknown>;
    if (
      Object.keys(envelope).length !== 3 ||
      envelope.schemaVersion !== '1.0.0' ||
      !Object.hasOwn(envelope, 'event') ||
      !Object.hasOwn(envelope, 'context')
    )
      invalid('Tracked part envelope is invalid');
    return this.delivery.deliver(envelope.event, envelope.context, secret);
  }
}
