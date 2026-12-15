import { Body, Controller, Header, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { ServiceAuthGuard } from '../../auth/service-auth.guard.js';
import { readWorkerGenerationSecret } from '../../../integrations/ai/worker-generation-secret.js';
import { invalid } from '../../../common/configuration/commands.js';
import { AutomaticSafetyFaceService } from './automatic-safety-face.service.js';

@Controller('integrations/ai/safety-face/jobs')
@UseGuards(ServiceAuthGuard)
export class AutomaticSafetyFaceController {
  constructor(private readonly jobs: AutomaticSafetyFaceService) {}
  @Post('drain')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  drain(@Req() request: Request, @Body() body: unknown) {
    const secret = readWorkerGenerationSecret(request);
    if (Object.keys(request.query).length)
      invalid('Automatic Face jobs accept no query configuration');
    return this.jobs.drain(body, secret);
  }
}
