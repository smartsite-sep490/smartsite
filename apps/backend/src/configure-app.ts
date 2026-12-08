import type { Server as HttpServer } from 'node:http';
import { ConfigService } from '@nestjs/config';
import { HttpStatus, NotFoundException, ValidationPipe } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { ExpressAdapter, NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import type { BackendEnvironment } from './config/environment.js';
import { requestIdMiddleware } from './common/http/request-id.js';
import {
  HttpExceptionFilter,
  normalizeBodyParserError,
} from './common/http/http-exception.filter.js';
import { installRequestLogging } from './observability/logger.js';
import { PublicHttpException } from './common/http/public-http-exception.js';

import { validationIssues } from './common/http/validation-issues.js';
import { CameraBrowserContinuousIngestService } from './modules/cameras/camera-browser-continuous-ingest.service.js';
import { CameraPreviewWebSocketGateway } from './modules/cameras/camera-preview-websocket.gateway.js';

export async function configureApplication(app: NestExpressApplication): Promise<void> {
  const config = app.get<ConfigService<BackendEnvironment, true>>(ConfigService);
  app.use(requestIdMiddleware);
  installRequestLogging(app);
  app.use(helmet());
  // Mount CORS before parsers so preflight and parser errors have the same public headers.
  app.getHttpAdapter().enableCors({
    origin: config.get('CORS_ORIGINS', { infer: true }),
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Request-Id',
      'X-Uplink-Lease-Id',
      'X-Uplink-Sequence',
      'X-Uplink-Captured-At',
      'X-Uplink-Width',
      'X-Uplink-Height',
    ],
    exposedHeaders: ['X-Request-Id', 'Retry-After'],
    credentials: true,
  });
  app.useBodyParser('json', { limit: '1mb' });
  app.useBodyParser('urlencoded', { extended: true, limit: '1mb' });
  app.use(normalizeBodyParserError);

  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: false },
      exceptionFactory: (errors) =>
        new PublicHttpException(HttpStatus.BAD_REQUEST, {
          code: 'VALIDATION_FAILED',
          message: 'Validation failed',
          issues: validationIssues(errors),
        }),
    }),
  );
  app.enableShutdownHooks(['SIGINT', 'SIGTERM']);

  if (config.get('NODE_ENV', { infer: true }) === 'development') {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .setTitle('SmartSite API')
        .setDescription(
          'SmartSite foundation APIs, including authenticated AI observation ingestion for MF05/MF06.',
        )
        .setVersion('0.1.0')
        .addBearerAuth({ type: 'http', scheme: 'bearer' }, 'user-token')
        .addBearerAuth({ type: 'http', scheme: 'bearer' }, 'ai-service-token')
        .build(),
      { autoTagControllers: false },
    );
    SwaggerModule.setup('api/docs', app, document);
  }

  await app.init();
  const continuousIngest = app.get(CameraBrowserContinuousIngestService, { strict: false });
  const previewWs = app.get(CameraPreviewWebSocketGateway, { strict: false });
  if (continuousIngest) {
    continuousIngest.attachToServer(
      app.getHttpServer() as HttpServer,
      previewWs
        ? (request, socket, head) => previewWs.handleUpgrade(request, socket, head)
        : undefined,
    );
  }
  // Nest scopes its default 404 handler to the API prefix. Cover other paths too.
  const filter = app.get(HttpExceptionFilter);
  const adapter = app.getHttpAdapter() as ExpressAdapter;
  adapter.setNotFoundHandler((req: Request, res: Response) => {
    filter.reply(new NotFoundException(), req, res);
  });
}
