import { spawn, type SpawnOptions } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  openPrivateWorkerFile,
  parseWorkerGenerationArguments,
  type WorkerGenerationCredential,
} from './worker-generation-delivery.js';
import { lstat, readFile, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { bootstrapUnownedCameraWorker, provisionCameraWorker } from './provision-camera-worker.js';
import {
  workerChildEnvironment,
  type OwnedWorker,
  type SupervisorPorts,
} from './camera-worker-supervisor.js';

export interface WorkerRuntimeInput {
  pythonExecutable: string;
  manifestFile: string;
  workingDirectory: string;
  workerEnvironment: Record<string, string>;
}
type Context = Parameters<SupervisorPorts['launch']>[0];

export function workerRuntimeCommand(
  input: WorkerRuntimeInput,
  context: Context,
  parent: NodeJS.ProcessEnv,
) {
  if (
    [
      input.pythonExecutable,
      input.manifestFile,
      input.workingDirectory,
      context.credentialFile,
      context.outboxPath,
      ...(context.browserReaderAssignmentFile === undefined
        ? []
        : [context.browserReaderAssignmentFile]),
    ].some((value) => !path.isAbsolute(value))
  )
    throw new Error('Absolute reviewed worker paths required');
  return {
    executable: input.pythonExecutable,
    args: [
      '-I',
      '-B',
      '-m',
      'smartsite_ai.tools.run_camera_runtime',
      '--manifest',
      input.manifestFile,
      '--generation-credential-file',
      context.credentialFile,
      '--expected-camera-id',
      context.cameraId,
      '--expected-outbox',
      context.outboxPath,
      ...(context.browserReaderAssignmentFile === undefined
        ? []
        : ['--browser-reader-assignment-file', context.browserReaderAssignmentFile]),
    ],
    options: {
      cwd: input.workingDirectory,
      shell: false,
      windowsHide: true,
      stdio: 'ignore',
      env: workerChildEnvironment(parent, input.workerEnvironment),
    } satisfies SpawnOptions,
  };
}

async function checkedPath(value: string, directory: boolean): Promise<void> {
  if (!path.isAbsolute(value)) throw new Error('Invalid reviewed worker path');
  const metadata = await lstat(value),
    resolved = await realpath(value);
  const normalize = (entry: string) =>
    process.platform === 'win32' ? path.resolve(entry).toLowerCase() : path.resolve(entry);
  if (
    metadata.isSymbolicLink() ||
    normalize(value) !== normalize(resolved) ||
    (directory ? !metadata.isDirectory() : !metadata.isFile())
  )
    throw new Error('Invalid reviewed worker path');
}

/** Compose the trusted supervisor callback with the same isolated Python launcher. */
export function createBrowserWorkerLauncher(
  scope: { siteId: string; cameraId: string; credentialDirectory: string; outboxPath: string },
  launch: SupervisorPorts['launch'],
) {
  const { siteId, cameraId, credentialDirectory, outboxPath } = scope;
  if (!path.isAbsolute(credentialDirectory) || !path.isAbsolute(outboxPath))
    throw new Error('Absolute browser worker paths required');
  return async (
    reader: { leaseId: string; readerSecret: string },
    generation: WorkerGenerationCredential,
  ): Promise<OwnedWorker> => {
    if (reader.leaseId !== generation.streamSessionId)
      throw new Error('Browser reader lease does not match the worker generation');
    const prefix = randomUUID();
    const credentialFile = path.join(credentialDirectory, `${prefix}-generation.json`);
    const browserReaderAssignmentFile = path.join(credentialDirectory, `${prefix}-reader.json`);
    const created: string[] = [];
    const cleanup = () => Promise.all(created.map((file) => rm(file, { force: true })));
    const write = async (output: string, document: object) => {
      const file = await openPrivateWorkerFile(output);
      created.push(output);
      try {
        await file.writeFile(JSON.stringify(document) + '\n');
        await file.sync();
      } finally {
        await file.close();
      }
    };
    try {
      await write(credentialFile, { schemaVersion: '1.0.0', cameraId, ...generation });
      await write(browserReaderAssignmentFile, { siteId, cameraId, ...reader });
      const worker = await launch({
        cameraId,
        outboxPath,
        credentialFile,
        browserReaderAssignmentFile,
      });
      const exited = worker.exited.finally(cleanup);
      void exited.catch(() => {});
      return {
        exited,
        sourceGapSignal: worker.sourceGapSignal,
        stop: async () => {
          await worker.stop();
          await exited;
        },
      };
    } catch (error) {
      await cleanup();
      throw error;
    }
  };
}

/** Test-only operator composition; importing it does not issue credentials or start a worker. */
export async function operatorSupervisorPorts(
  input: WorkerRuntimeInput,
  issuerEnvironment: NodeJS.ProcessEnv,
): Promise<SupervisorPorts> {
  const issuer = { ...issuerEnvironment };
  const worker = { ...input, workerEnvironment: { ...input.workerEnvironment } };
  workerChildEnvironment(issuer, worker.workerEnvironment);
  await checkedPath(worker.pythonExecutable, false);
  await checkedPath(worker.manifestFile, false);
  await checkedPath(worker.workingDirectory, true);
  const manifestDigest = createHash('sha256')
    .update(await readFile(worker.manifestFile))
    .digest('hex');
  // Refuse implicit dotenv discovery; protected-directory/ACL verification is still an operator gate.
  const dotenv = await lstat(path.join(worker.workingDirectory, '.env')).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return false;
      throw new Error('Invalid worker working directory');
    },
  );
  if (dotenv) throw new Error('Worker working directory must not contain dotenv');
  return {
    issue: (args) => {
      const command = parseWorkerGenerationArguments(args);
      if (command.transition) throw new Error('Supervisor cannot use manual recovery');
      return command.expectedCurrentGenerationId
        ? provisionCameraWorker(args, issuer, randomUUID())
        : bootstrapUnownedCameraWorker(args, issuer);
    },
    launch: async (context): Promise<OwnedWorker> => {
      await checkedPath(worker.pythonExecutable, false);
      await checkedPath(worker.manifestFile, false);
      await checkedPath(worker.workingDirectory, true);
      await checkedPath(context.credentialFile, false);
      if (context.browserReaderAssignmentFile !== undefined)
        await checkedPath(context.browserReaderAssignmentFile, false);
      if (
        createHash('sha256')
          .update(await readFile(worker.manifestFile))
          .digest('hex') !== manifestDigest
      )
        throw new Error('Reviewed worker manifest changed; reconciliation required');
      const command = workerRuntimeCommand(worker, context, issuer);
      const child = spawn(command.executable, command.args, command.options);
      let forced = false;
      const exited = new Promise<{ code: number | null; termination: 'EXITED' | 'FORCED' }>(
        (resolve, reject) => {
          child.once('error', () => reject(new Error('Owned worker process failed')));
          child.once('close', (code) =>
            resolve({ code, termination: forced ? 'FORCED' : 'EXITED' }),
          );
        },
      );
      // Attach a handler before awaiting spawn so launch errors cannot become unhandled rejections.
      void exited.catch(() => {});
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', resolve);
        child.once('error', () => reject(new Error('Owned worker process could not start')));
      });
      const closesWithinGrace = () =>
        Promise.race([exited.then(() => true), delay(2000, false, { ref: false })]);
      return {
        exited,
        stop: async () => {
          if (child.exitCode !== null || child.signalCode !== null) {
            await exited;
            return;
          }
          const windows = process.platform === 'win32';
          let signalled = child.kill(windows ? 'SIGTERM' : 'SIGINT');
          if (windows) {
            forced ||= signalled;
          } else if (signalled) {
            if (await closesWithinGrace()) return;
            signalled = child.kill('SIGKILL');
            forced ||= signalled;
          }
          // The process can exit before kill returns while the close event is still pending.
          if (!signalled && !(await closesWithinGrace()))
            throw new Error('Owned worker stop was not confirmed');
          await exited;
        },
      };
    },
  };
}
