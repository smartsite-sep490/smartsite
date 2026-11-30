import {
  Controller,
  Get,
  Header,
  Param,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { parseCameraMediaFrame } from '@smartsite/contracts/camera-preview';
import type { Request, Response } from 'express';
import { invalid, uuid } from '../../common/configuration/commands.js';
import { ServiceAuthGuard } from '../auth/service-auth.guard.js';
import { CameraBrowserUplinkService } from './camera-browser-uplink.service.js';

@Controller('integrations/ai/sites/:siteId/cameras/:cameraId/browser-uplink/:leaseId')
@UseGuards(ServiceAuthGuard)
export class CameraBrowserFrameReaderController {
  constructor(private readonly capture: CameraBrowserUplinkService) {}

  @Get('frame')
  @Header('Cache-Control', 'no-store')
  async read(
    @Req() request: Request,
    @Res() response: Response,
    @Param('siteId') siteId: string,
    @Param('cameraId') cameraId: string,
    @Param('leaseId') leaseId: string,
  ) {
    const header = 'x-browser-frame-reader-secret';
    const secret = request.headers[header];
    const count = request.rawHeaders.filter(
      (value, index) => index % 2 === 0 && value.toLowerCase() === header,
    ).length;
    if (count !== 1 || typeof secret !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(secret))
      throw new UnauthorizedException();

    const rawAfter = request.query.afterSequence ?? '0';
    if (
      Object.keys(request.query).some((key) => key !== 'afterSequence') ||
      typeof rawAfter !== 'string' ||
      !/^(0|[1-9][0-9]{0,15})$/.test(rawAfter) ||
      !Number.isSafeInteger(Number(rawAfter))
    )
      invalid('Invalid frame sequence cursor');

    const frame = await this.capture.readClaimedBrowserFrame(
      uuid(siteId).toLowerCase(),
      uuid(cameraId).toLowerCase(),
      uuid(leaseId).toLowerCase(),
      Number(rawAfter),
      secret,
    );
    if (!frame) {
      response.status(204).end();
      return;
    }
    response.json(
      parseCameraMediaFrame({
        type: 'media-frame',
        mediaVersion: 1,
        cameraExternalId: frame.cameraExternalId,
        sessionId: frame.leaseId,
        sequenceNumber: String(frame.sequence),
        capturedAt: frame.capturedAt,
        width: frame.width,
        height: frame.height,
        imageDataUrl: `data:image/jpeg;base64,${frame.jpegBytes.toString('base64')}`,
      }),
    );
  }
}
