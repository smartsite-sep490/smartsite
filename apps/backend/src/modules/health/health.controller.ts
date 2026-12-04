import { Controller, Get, HttpStatus } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import {
  ApiOkResponse,
  ApiProperty,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import { DatabaseService } from '../../database/database.service.js';
import { ErrorResponseDto } from '../../common/http/error-response.dto.js';
import { PublicHttpException } from '../../common/http/public-http-exception.js';
import { Mf06ReleaseAdmissionService } from '../zones/mf06-release-admission.service.js';

class LiveHealthResponse {
  @ApiProperty({ enum: ['ok'] })
  status!: 'ok';

  @ApiProperty({ enum: ['smartsite-backend'] })
  service!: 'smartsite-backend';
}

class ReadyHealthResponse {
  @ApiProperty({ enum: ['ok', 'error'] })
  status!: 'ok' | 'error';

  @ApiProperty({ enum: ['smartsite-backend'] })
  service!: 'smartsite-backend';

  @ApiProperty({ enum: ['up', 'down'] })
  database!: 'up' | 'down';
}

@ApiTags('health')
@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(
    private readonly database: DatabaseService,
    private readonly mf06: Mf06ReleaseAdmissionService,
  ) {}

  @Get('live')
  @ApiOkResponse({ type: LiveHealthResponse, description: 'The API process is responding.' })
  live(): LiveHealthResponse {
    return { status: 'ok', service: 'smartsite-backend' };
  }

  @Get('ready')
  @ApiOkResponse({
    type: ReadyHealthResponse,
    description: 'PostgreSQL is reachable and any enabled production MF06 release is qualified.',
  })
  @ApiServiceUnavailableResponse({
    type: ErrorResponseDto,
    description: 'PostgreSQL or the enabled MF06 release is unavailable.',
  })
  async ready(): Promise<ReadyHealthResponse> {
    if (!(await this.database.isReachable())) {
      throw new PublicHttpException(HttpStatus.SERVICE_UNAVAILABLE, {
        code: 'DATABASE_UNAVAILABLE',
        message: 'Database unavailable',
        status: 'error',
        service: 'smartsite-backend',
        database: 'down',
      });
    }
    const admission = await this.mf06.checkHealth();
    if (!admission.ready)
      throw new PublicHttpException(HttpStatus.SERVICE_UNAVAILABLE, {
        code: 'SERVICE_UNAVAILABLE',
        message: `Release is not ready: ${admission.code}`,
        status: 'error',
        service: 'smartsite-backend',
      });
    return { status: 'ok', service: 'smartsite-backend', database: 'up' };
  }
}
