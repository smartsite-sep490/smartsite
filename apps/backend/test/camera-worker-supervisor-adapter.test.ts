import assert from 'node:assert/strict';
import { ChildProcess } from 'node:child_process';
import { test } from 'node:test';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import {
  workerRuntimeCommand,
  operatorSupervisorPorts,
} from '../src/scripts/camera-worker-supervisor-adapter.js';

const cameraId = '11111111-1111-4111-8111-111111111111';
const root = tmpdir();
const input = {
  pythonExecutable: path.join(root, 'python.exe'),
  manifestFile: path.join(root, 'reviewed.json'),
  workingDirectory: root,
  workerEnvironment: { SMARTSITE_AI_BACKEND_SERVICE_TOKEN: 'fixture-service-token' },
};
const context = {
  cameraId,
  credentialFile: path.join(root, 'fresh.json'),
  outboxPath: path.join(root, 'retained.sqlite3'),
};

test('worker stop confirms an exit already in progress when the signal could not be sent', async (t) => {
  const dir = await mkdtemp(path.join(root, 'supervisor-stop-race-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const manifest = path.join(dir, 'manifest.json');
  const credential = path.join(dir, 'credential.json');
  await writeFile(manifest, '{}');
  await writeFile(credential, '{}');
  const prototype = ChildProcess.prototype as ChildProcess & { spawn(): void };
  t.mock.method(prototype, 'spawn', function (this: ChildProcess) {
    process.nextTick(() => this.emit('spawn'));
  });
  const kill = t.mock.method(ChildProcess.prototype, 'kill', function (this: ChildProcess) {
    setImmediate(() => this.emit('close', 0, null));
    return false;
  });
  const ports = await operatorSupervisorPorts(
    { ...input, pythonExecutable: process.execPath, manifestFile: manifest, workingDirectory: dir },
    {},
  );
  const worker = await ports.launch({ ...context, credentialFile: credential });
  await worker.stop();
  assert.equal(kill.mock.callCount(), 1);
  assert.deepEqual(await worker.exited, { code: 0, termination: 'EXITED' });
});

test('fixed isolated runtime command binds camera/outbox and never passes issuer env', () => {
  const command = workerRuntimeCommand(input, context, {
    PATH: 'tools',
    DATABASE_URL: 'issuer-secret',
    DIRECT_URL: 'secret',
    PYTHONPATH: 'injection',
    NODE_OPTIONS: 'injection',
  });
  assert.equal(command.executable, input.pythonExecutable);
  assert.deepEqual(command.args, [
    '-I',
    '-B',
    '-m',
    'smartsite_ai.tools.run_camera_runtime',
    '--manifest',
    input.manifestFile,
    '--generation-credential-file',
    context.credentialFile,
    '--expected-camera-id',
    cameraId,
    '--expected-outbox',
    context.outboxPath,
  ]);
  assert.equal(command.options.shell, false);
  assert.equal(command.options.windowsHide, true);
  assert.equal(command.options.env?.DATABASE_URL, undefined);
  assert.equal(command.options.env?.PYTHONPATH, undefined);
  assert.equal(command.options.env?.SMARTSITE_AI_BACKEND_SERVICE_TOKEN, 'fixture-service-token');
});

test('command rejects relative executable/manifest/cwd and startup-injection overrides', () => {
  for (const key of ['pythonExecutable', 'manifestFile', 'workingDirectory'] as const)
    assert.throws(() => workerRuntimeCommand({ ...input, [key]: 'relative' }, context, {}));
  assert.throws(() =>
    workerRuntimeCommand({ ...input, workerEnvironment: { NODE_OPTIONS: 'unsafe' } }, context, {}),
  );
  assert.throws(() => workerRuntimeCommand(input, { ...context, credentialFile: 'relative' }, {}));
});

test('adapter refuses dotenv discovery and linked/missing paths before issuer or child use', async () => {
  const dir = await mkdtemp(path.join(root, 'supervisor-adapter-'));
  const file = path.join(dir, 'manifest.json');
  await writeFile(file, '{}');
  await writeFile(path.join(dir, '.env'), 'DATABASE_URL=fixture-secret');
  await assert.rejects(
    operatorSupervisorPorts(
      { ...input, pythonExecutable: file, manifestFile: file, workingDirectory: dir },
      {},
    ),
    /dotenv/,
  );
  await assert.rejects(
    operatorSupervisorPorts(
      {
        ...input,
        pythonExecutable: path.join(dir, 'missing'),
        manifestFile: file,
        workingDirectory: dir,
      },
      {},
    ),
  );
  const linked = path.join(dir, 'linked-directory');
  const target = path.join(dir, 'real-directory');
  await mkdir(target);
  await symlink(target, linked, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(
    operatorSupervisorPorts(
      {
        ...input,
        pythonExecutable: process.execPath,
        manifestFile: file,
        workingDirectory: linked,
      },
      {},
    ),
    /Invalid reviewed worker path/,
  );
});

test('recovery refuses a changed manifest before starting any replacement process', async () => {
  const dir = await mkdtemp(path.join(root, 'supervisor-manifest-'));
  const manifest = path.join(dir, 'manifest.json'),
    credential = path.join(dir, 'credential.json');
  await writeFile(manifest, '{"camera":"original"}');
  await writeFile(credential, '{}');
  const ports = await operatorSupervisorPorts(
    { ...input, pythonExecutable: process.execPath, manifestFile: manifest, workingDirectory: dir },
    {},
  );
  await writeFile(manifest, '{"camera":"replacement"}');
  await assert.rejects(
    ports.launch({ ...context, credentialFile: credential }),
    /manifest changed/,
  );
});
