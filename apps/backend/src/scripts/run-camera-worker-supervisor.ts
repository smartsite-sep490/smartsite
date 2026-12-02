import 'reflect-metadata';
import { open, lstat, realpath } from 'node:fs/promises';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { DataSource } from 'typeorm';
import { validateEnvironment } from '../config/environment.js';
import { CameraBrowserUplinkService } from '../modules/cameras/camera-browser-uplink.service.js';
import { CamerasModule } from '../modules/cameras/cameras.module.js';
import { createBrowserWorkerSupervisor } from './browser-worker-supervisor.js';
import {
  createBrowserWorkerLauncher,
  operatorSupervisorPorts,
} from './camera-worker-supervisor-adapter.js';
import { superviseCameraWorker, type SupervisorPorts } from './camera-worker-supervisor.js';
import type { EventEmitter } from 'node:events';

const normalizePath = (value: string) =>
  process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);

@Module({})
class BrowserSupervisorApplication {}

export function isSupervisorEntry(argument: string | undefined, modulePath: string): boolean {
  return argument !== undefined && normalizePath(argument) === normalizePath(modulePath);
}

export function bindSupervisorSignals(
  emitter: Pick<EventEmitter, 'on' | 'removeListener'>,
  controller: AbortController,
) {
  const stop = () => controller.abort();
  // Keep handlers installed during asynchronous owned-child cleanup, including repeated Ctrl+C.
  emitter.on('SIGINT', stop);
  emitter.on('SIGTERM', stop);
  return () => {
    emitter.removeListener('SIGINT', stop);
    emitter.removeListener('SIGTERM', stop);
  };
}

const absolutePath = z
  .string()
  .min(1)
  .refine((value) => path.isAbsolute(value));
const configuration = z
  .object({
    cameraId: z.uuid(),
    allowedCameraIds: z.array(z.uuid()).min(1).max(256),
    credentialDirectory: absolutePath,
    outboxPath: absolutePath,
    databaseIdentity: z
      .string()
      .regex(/^127\.0\.0\.1:5433\/smartsite_test\/[a-z_][a-z0-9_]{0,62}$/),
    leaseMs: z.number().int().min(1000).max(86400000),
    maximumStarts: z.number().int().min(1).max(3),
    initialExpectedGenerationId: z.uuid().optional(),
    browserSiteId: z.uuid().optional(),
    worker: z
      .object({
        pythonExecutable: absolutePath,
        manifestFile: absolutePath,
        workingDirectory: absolutePath,
      })
      .strict(),
  })
  .strict()
  .refine((value) => {
    const schema = value.databaseIdentity.split('/').at(-1)!;
    return !['public', 'information_schema'].includes(schema) && !schema.startsWith('pg_');
  })
  .refine((value) =>
    value.allowedCameraIds.some((id) => id.toLowerCase() === value.cameraId.toLowerCase()),
  )
  .refine(
    (value) => value.browserSiteId === undefined || value.initialExpectedGenerationId === undefined,
  );

export function parseSupervisorConfiguration(input: unknown) {
  // Never expose validation issues: unknown fields may themselves contain credentials.
  const result = configuration.safeParse(input);
  if (!result.success) throw new Error('Invalid test supervisor configuration');
  return result.data;
}

export async function runOperatorSupervisor(
  args: readonly string[],
  environment: NodeJS.ProcessEnv,
  signal: AbortSignal,
  onBrowserStartFailed?: () => void,
) {
  if (args.length !== 2 || args[0] !== '--config' || !path.isAbsolute(args[1]!))
    throw new Error('An explicit absolute --config file is required');
  const configPath = args[1]!;
  const metadata = await lstat(configPath);
  const resolved = await realpath(configPath);
  if (
    !metadata.isFile() ||
    metadata.isSymbolicLink() ||
    normalizePath(configPath) !== normalizePath(resolved)
  )
    throw new Error('A regular reviewed configuration file is required');
  const handle = await open(configPath, 'r');
  let input: unknown;
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== metadata.dev || opened.ino !== metadata.ino)
      throw new Error('Reviewed configuration file changed during opening');
    if (opened.size > 65536) throw new Error('Supervisor configuration exceeds size limit');
    const buffer = Buffer.alloc(65537);
    let total = 0;
    while (total < buffer.length) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    if (total > 65536) throw new Error('Supervisor configuration exceeds size limit');
    input = JSON.parse(buffer.subarray(0, total).toString('utf8'));
  } finally {
    await handle.close();
  }
  const { worker, ...options } = parseSupervisorConfiguration(input);
  const workerEnvironment: Record<string, string> = {};
  for (const key of [
    'SMARTSITE_AI_BACKEND_SERVICE_TOKEN',
    'SMARTSITE_AI_BACKEND_INGESTION_URL',
    'SMARTSITE_AI_WORKER_SOURCE',
    'EVIDENCE_LOCAL_ROOT',
    'PYTHONDONTWRITEBYTECODE',
  ]) {
    if (environment[key] !== undefined) workerEnvironment[key] = environment[key]!;
  }
  const ports = await operatorSupervisorPorts({ ...worker, workerEnvironment }, environment);
  if (options.browserSiteId)
    return superviseBrowser(options, ports.launch, environment, signal, onBrowserStartFailed);
  return superviseCameraWorker(options, ports, signal);
}

async function superviseBrowser(
  options: Omit<ReturnType<typeof parseSupervisorConfiguration>, 'worker'>,
  launch: SupervisorPorts['launch'],
  environment: NodeJS.ProcessEnv,
  signal: AbortSignal,
  onBrowserStartFailed?: () => void,
) {
  if (signal.aborted) return { status: 'CANCELLED' } as const;
  const [schema] = options.databaseIdentity.split('/').slice(-1);
  const value = environment.DATABASE_URL;
  if (!value || environment.BROWSER_CAMERA_UPLINK_ENABLED !== 'true')
    throw new Error('Explicit browser test database and enabled capture are required');
  const url = new URL(value);
  if (
    !['postgresql:', 'postgres:'].includes(url.protocol) ||
    url.hostname !== '127.0.0.1' ||
    url.port !== '5433' ||
    url.pathname !== '/smartsite_test' ||
    url.username !== 'smartsite_test' ||
    !url.password ||
    url.search ||
    url.hash
  )
    throw new Error('Browser supervisor database identity mismatch');

  const config = validateEnvironment({
    NODE_ENV: 'test',
    DATABASE_URL: value,
    DATABASE_SCHEMA: schema,
    SMARTSITE_DB_MIGRATION_PROFILE: 'tracked-v17-identification-ppe',
    AI_CONFIGURATION_CAMERA_IDS: options.allowedCameraIds.join(','),
    BROWSER_CAMERA_UPLINK_ENABLED: 'true',
    SMARTSITE_AI_PREVIEW_SOURCES: environment.SMARTSITE_AI_PREVIEW_SOURCES,
  });
  const app = await NestFactory.createApplicationContext(
    {
      module: BrowserSupervisorApplication,
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          ignoreEnvVars: true,
          skipProcessEnv: true,
          load: [() => config],
        }),
        CamerasModule,
        ThrottlerModule.forRoot([]),
      ],
    },
    { logger: false, abortOnError: false },
  );
  try {
    const database = app.get(DataSource);
    const [identity] = await database.query(
      'SELECT current_database() AS db, current_schema() AS schema, current_user AS role',
    );
    if (
      identity?.db !== 'smartsite_test' ||
      identity?.schema !== schema ||
      identity?.role !== 'smartsite_test'
    )
      throw new Error('Connected browser test database identity mismatch');
    const scope = {
      siteId: options.browserSiteId!.toLowerCase(),
      cameraId: options.cameraId.toLowerCase(),
      credentialDirectory: options.credentialDirectory,
      outboxPath: options.outboxPath,
      allowedCameraIds: options.allowedCameraIds.map((id) => id.toLowerCase()),
      leaseMs: options.leaseMs,
      maximumStarts: options.maximumStarts,
    };
    const status = await createBrowserWorkerSupervisor(
      scope,
      app.get(CameraBrowserUplinkService),
      database,
      createBrowserWorkerLauncher(scope, launch),
    ).run(signal, onBrowserStartFailed);
    return { status };
  } finally {
    await app.close();
  }
}

if (isSupervisorEntry(process.argv[1], fileURLToPath(import.meta.url))) {
  const controller = new AbortController();
  const releaseSignals = bindSupervisorSignals(process, controller);
  void runOperatorSupervisor(process.argv.slice(2), process.env, controller.signal, () => {
    process.stderr.write('Browser camera AI could not start. Waiting for a new capture session.\n');
  })
    .then(
      (result) => {
        process.stdout.write(JSON.stringify(result) + '\n');
        // A bounded budget being consumed is not operational readiness.
        process.exitCode = result.status === 'CANCELLED' ? 0 : 2;
      },
      () => {
        process.stderr.write('Supervisor stopped; operator reconciliation may be required.\n');
        process.exitCode = 1;
      },
    )
    .finally(releaseSignals);
}
