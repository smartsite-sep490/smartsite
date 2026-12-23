import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
  buildAiEnvironment,
  buildHiddenLaunchOptions,
  buildTapoRtspUrl,
  buildWindowsProcessInspectionScript,
  decideStart,
  loadRuntimeConfig,
  parseCredentialDocument,
  parseRuntimeArguments,
  processIdentityMatches,
  redactSensitiveText,
  selectChildEnvironment,
  splitAiEnvironments,
  validateRuntimeInputs,
} from './smartsite-runtime-lib.mjs';

const execFileAsync = promisify(execFile);

test('accepts the argument separator passed through by pnpm scripts', () => {
  assert.deepEqual(parseRuntimeArguments(['--', 'status', '--config', 'D:/runtime/control.json']), {
    command: 'status',
    source: undefined,
    configPath: 'D:/runtime/control.json',
    build: false,
  });
  assert.equal(parseRuntimeArguments(['--', 'start', '--source', 'mp4']).command, 'start');
});

test('accepts only the supported commands and named source profiles', () => {
  assert.deepEqual(
    parseRuntimeArguments([
      'start',
      '--source',
      'mp4',
      '--config',
      'D:/SmartSiteData/runtime/control.json',
    ]),
    {
      command: 'start',
      source: 'mp4',
      configPath: 'D:/SmartSiteData/runtime/control.json',
      build: false,
    },
  );
  assert.deepEqual(parseRuntimeArguments(['status', '--config', 'runtime.json']), {
    command: 'status',
    source: undefined,
    configPath: 'runtime.json',
    build: false,
  });
  assert.throws(
    () => parseRuntimeArguments(['start', '--source', 'rtsp://admin:secret@camera/stream']),
    /source must be one of mp4, laptop, tapo/i,
  );
});

test('redacts credentials, authorization and token values from operator output', () => {
  const text = [
    'opening rtsp://operator:camera-password@192.168.1.54:554/stream1',
    'opening rtsps://operator:secure-password@camera.example/stream1',
    'Authorization: Bearer top-secret-token',
    'SMARTSITE_AI_BACKEND_SERVICE_TOKEN=top-secret-token',
    'password=hunter2',
    'Password: another-secret',
    'camera healthy',
  ].join('\n');

  const redacted = redactSensitiveText(text);

  assert.equal(redacted.includes('camera-password'), false);
  assert.equal(redacted.includes('top-secret-token'), false);
  assert.equal(redacted.includes('hunter2'), false);
  assert.equal(redacted.includes('another-secret'), false);
  assert.equal(redacted.includes('secure-password'), false);
  assert.match(redacted, /rtsp:\/\/<redacted>@192\.168\.1\.54:554\/stream1/);
  assert.match(redacted, /camera healthy/);
});

test('launches child processes without a shell or visible Windows console', () => {
  const options = buildHiddenLaunchOptions({
    cwd: 'D:/Ky9-FPT/SmartSite/repos/smartsite-ai',
    env: { SAFE_VALUE: 'present' },
    stdoutFd: 8,
    stderrFd: 9,
  });

  assert.equal(options.cwd, 'D:/Ky9-FPT/SmartSite/repos/smartsite-ai');
  assert.equal(options.shell, false);
  assert.equal(options.windowsHide, true);
  assert.equal(options.detached, true);
  assert.deepEqual(options.stdio, ['ignore', 8, 9]);
  assert.equal(options.env.SAFE_VALUE, 'present');
});

test('start is idempotent for the same live source and rejects a conflicting source', () => {
  const state = {
    source: 'mp4',
    processes: {
      aiApi: { pid: 101 },
      aiSource: { pid: 102 },
    },
  };
  const alive = (pid) => pid === 101 || pid === 102;

  assert.deepEqual(decideStart(state, 'mp4', alive), { action: 'already-running' });
  assert.throws(() => decideStart(state, 'laptop', alive), /stop the mp4 runtime first/i);
  assert.deepEqual(
    decideStart(state, 'mp4', () => false),
    { action: 'replace-stale-state' },
  );
  assert.deepEqual(
    decideStart(state, 'mp4', (pid) => pid === 101),
    {
      action: 'restart-source',
    },
  );
});

test('loads a local config that contains paths and rejects embedded secret values', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'smartsite-runtime-test-'));
  try {
    const configPath = path.join(directory, 'runtime.json');
    await writeFile(
      configPath,
      JSON.stringify({
        schemaVersion: '1',
        dataRoot: path.join(directory, 'data'),
        aiRepo: path.join(directory, 'smartsite-ai'),
        pythonPath: path.join(directory, 'python.exe'),
        demoConfigurationPath: path.join(directory, 'demo.json'),
        modelSpecPath: path.join(directory, 'model.json'),
        evidenceRoot: path.join(directory, 'evidence'),
        sourceManifests: {
          mp4: path.join(directory, 'mp4.json'),
          laptop: path.join(directory, 'laptop.json'),
          tapo: path.join(directory, 'tapo.json'),
        },
        tapoCredentialPath: path.join(directory, 'tapo-credentials.txt'),
        backendServiceCredentialPath: path.join(directory, 'backend-service-token.txt'),
      }),
    );

    const config = await loadRuntimeConfig(configPath);
    assert.equal(config.schemaVersion, '1');
    assert.equal(config.sourceManifests.mp4, path.join(directory, 'mp4.json'));

    await writeFile(
      configPath,
      JSON.stringify({
        schemaVersion: '1',
        dataRoot: directory,
        aiRepo: directory,
        pythonPath: 'python',
        demoConfigurationPath: 'demo.json',
        modelSpecPath: 'model.json',
        evidenceRoot: 'evidence',
        sourceManifests: { mp4: 'mp4.json', laptop: 'laptop.json', tapo: 'tapo.json' },
        tapoCredentialPath: 'tapo.txt',
        backendServiceCredentialPath: 'backend-token.txt',
        password: 'must-not-be-here',
      }),
    );
    await assert.rejects(() => loadRuntimeConfig(configPath), /must not contain secret values/i);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('parses local credential references and safely builds the Tapo RTSP source', () => {
  const credentials = parseCredentialDocument(
    ['Username: camera user', 'Password: p@ss/word', 'Host: 192.168.1.54', 'Stream: stream1'].join(
      '\n',
    ),
    ['Username', 'Password', 'Host', 'Stream'],
  );

  assert.equal(
    buildTapoRtspUrl(credentials),
    'rtsp://camera%20user:p%40ss%2Fword@192.168.1.54:554/stream1',
  );
  assert.throws(
    () => buildTapoRtspUrl({ ...credentials, Host: '192.168.1.54/path' }),
    /host is invalid/i,
  );
});

test('builds a YOLO11s child environment without putting secrets in arguments or state', () => {
  const environment = buildAiEnvironment({
    baseEnv: { PATH: 'safe-path' },
    serviceToken: 'local-token',
    backendUrl: 'http://127.0.0.1:3000',
    aiRepo: 'D:/SmartSite/smartsite-ai',
    modelSpec: {
      artifactId: 'smartsite-yolo11s-ppe-local-trained',
      version: 'yolo11s-ppe-test',
      modelFamily: 'yolo11s',
      artifactPath: 'D:/SmartSiteData/models/best.pt',
      sha256: 'a'.repeat(64),
      sourceUrl: 'https://github.com/smartsite-sep490/smartsite-ai',
      license: 'AGPL-3.0-only',
      classMap: { 0: 'Person', 1: 'Hardhat' },
      confidenceThreshold: 0.25,
      device: 'cuda:0',
    },
    demoConfiguration: {
      cameraExternalId: 'CAM-DEMO-01',
      ppeRegionId: 'ppe-region-id',
    },
    sourceManifest: {
      cameras: [{ source: { kind: 'path', path: 'D:/SmartSiteData/demo.mp4' } }],
    },
    classMapPath: 'D:/SmartSiteData/runtime/control/class-map.json',
    regionConfigurationPath: 'D:/SmartSiteData/runtime/control/region.json',
  });

  assert.equal(environment.PYTHONPATH, 'D:/SmartSite/smartsite-ai/src');
  assert.equal(environment.SMARTSITE_AI_BACKEND_SERVICE_TOKEN, 'local-token');
  assert.equal(environment.SMARTSITE_AI_REALTIME_MODEL_FAMILY, 'yolo11s');
  assert.equal(environment.SMARTSITE_AI_REALTIME_SOURCE, 'D:/SmartSiteData/demo.mp4');
  assert.equal(environment.SMARTSITE_AI_REALTIME_CAMERA_EXTERNAL_ID, 'CAM-DEMO-01');
  assert.equal(environment.SMARTSITE_AI_REALTIME_PPE_REGION_ID, 'ppe-region-id');

  assert.throws(
    () =>
      buildAiEnvironment({
        baseEnv: {},
        serviceToken: 'local-token',
        backendUrl: 'http://127.0.0.1:3000',
        aiRepo: 'D:/SmartSite/smartsite-ai',
        modelSpec: {
          artifactId: 'artifact',
          version: 'version',
          modelFamily: 'yolo11s',
          artifactPath: 'D:/model.pt',
          sha256: 'a'.repeat(64),
          sourceUrl: 'https://example.test/model',
          license: 'test',
          confidenceThreshold: 0.25,
          device: 'cpu',
        },
        demoConfiguration: { cameraExternalId: 'camera', ppeRegionId: 'region' },
        sourceManifest: {
          cameras: [{ source: { kind: 'path', path: 'rtsp://user:secret@camera/stream' } }],
        },
        classMapPath: 'D:/class-map.json',
        regionConfigurationPath: 'D:/region.json',
      }),
    /credentialed camera sources must use an environment reference/i,
  );
});

test('locks the selected source manifest to the same model and Backend camera configuration', () => {
  const config = { modelSpecPath: 'D:/SmartSiteData/runtime/model.json' };
  const demo = {
    cameraId: 'camera-uuid',
    cameraExternalId: 'CAM-DEMO-01',
    ppeRegionId: 'ppe-region-uuid',
  };
  const manifest = {
    schemaVersion: '1',
    modelSpec: 'D:/SmartSiteData/runtime/model.json',
    cameras: [
      {
        cameraId: 'camera-uuid',
        cameraExternalId: 'CAM-DEMO-01',
        ppeRegionId: 'ppe-region-uuid',
        source: { kind: 'path', path: 'D:/demo.mp4' },
      },
    ],
  };

  assert.equal(validateRuntimeInputs(config, demo, manifest), manifest);
  // Identical omissions in both JSON files must never count as a match.
  for (const key of ['cameraId', 'cameraExternalId', 'ppeRegionId']) {
    for (const value of [undefined, null, '', '   ', 42]) {
      const invalid = JSON.parse(JSON.stringify({ ...demo, [key]: value }));
      const camera = { ...invalid, source: manifest.cameras[0].source };
      assert.throws(
        () => validateRuntimeInputs(config, invalid, { ...manifest, cameras: [camera] }),
        /missing or invalid identifier/i,
      );
    }
  }
  assert.throws(
    () =>
      validateRuntimeInputs(config, demo, {
        ...manifest,
        cameras: [{ ...manifest.cameras[0], cameraId: 'different-camera' }],
      }),
    /cameraId does not match/i,
  );
  assert.throws(
    () => validateRuntimeInputs(config, demo, { ...manifest, modelSpec: 'D:/other.json' }),
    /modelSpec does not match/i,
  );
});

test('matches a tracked PID only when its creation time and command fingerprint are unchanged', () => {
  const expected = { createdAt: '2026-09-30T01:02:03.000Z', commandSha256: 'a'.repeat(64) };
  assert.equal(processIdentityMatches(expected, { ...expected }), true);
  assert.equal(
    processIdentityMatches(expected, { ...expected, createdAt: '2026-09-30T01:03:03.000Z' }),
    false,
  );
  assert.equal(
    processIdentityMatches(expected, { ...expected, commandSha256: 'b'.repeat(64) }),
    false,
  );
  assert.equal(processIdentityMatches(undefined, expected), false);
});

test('failed cleanup requires an explicit stop before another start even when AI PIDs exited', () => {
  assert.throws(
    () =>
      decideStart({ stage: 'cleanup-required', source: 'mp4', processes: {} }, 'mp4', () => false),
    /cleanup.*stop/i,
  );
  assert.throws(
    () =>
      decideStart(
        {
          stage: 'cleanup-required',
          source: 'mp4',
          processes: { aiApi: { pid: 101 }, aiSource: { pid: 102 } },
        },
        'mp4',
        () => true,
      ),
    /cleanup.*stop/i,
  );
});

test(
  'Windows process inspection script returns a real creation timestamp for the current process',
  { skip: process.platform !== 'win32' },
  async () => {
    const script = buildWindowsProcessInspectionScript(process.pid);
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 10_000 },
    );
    const inspected = JSON.parse(stdout);

    assert.equal(typeof inspected.createdAt, 'string');
    assert.notEqual(inspected.createdAt, '');
    assert.equal(typeof inspected.commandLine, 'string');
    assert.notEqual(inspected.commandLine, '');
  },
);

test('allowlists child environment keys and keeps exclusive sources out of the realtime API', () => {
  const selected = selectChildEnvironment({
    PATH: 'safe-path',
    SYSTEMROOT: 'C:/Windows',
    CUDA_PATH: 'C:/CUDA',
    SMARTSITE_AI_STALE_SECRET: 'must-not-pass',
    UNRELATED_SECRET: 'must-not-pass',
  });
  assert.deepEqual(selected, {
    PATH: 'safe-path',
    SYSTEMROOT: 'C:/Windows',
    CUDA_PATH: 'C:/CUDA',
  });

  const combined = {
    ...selected,
    SMARTSITE_AI_REALTIME_SOURCE: 'rtsp://<credentialed-source>',
    SMARTSITE_AI_CAMERA_TAPO_SOURCE: 'rtsp://<credentialed-source>',
    SMARTSITE_AI_BACKEND_SERVICE_TOKEN: 'local-token',
  };
  const split = splitAiEnvironments(combined, 'tapo', {
    cameras: [{ source: { kind: 'env', name: 'SMARTSITE_AI_CAMERA_TAPO_SOURCE' } }],
  });
  assert.equal(split.worker.SMARTSITE_AI_REALTIME_SOURCE, 'rtsp://<credentialed-source>');
  assert.equal(split.api.SMARTSITE_AI_REALTIME_SOURCE, undefined);
  assert.equal(split.api.SMARTSITE_AI_CAMERA_TAPO_SOURCE, undefined);
  assert.equal(split.api.SMARTSITE_AI_BACKEND_SERVICE_TOKEN, 'local-token');
});

test('keeps durable ingestion with the worker while diagnostic preview stays read-only', () => {
  for (const profile of ['mp4', 'laptop', 'tapo']) {
    const combined = {
      SMARTSITE_AI_BACKEND_INGESTION_URL: 'http://127.0.0.1:3000',
      SMARTSITE_AI_BACKEND_SERVICE_TOKEN: 'local-token',
      SMARTSITE_AI_REALTIME_SOURCE: 'D:/sample.mp4',
    };
    const split = splitAiEnvironments(combined, profile, {
      cameras: [{ source: { kind: 'path', value: 'D:/sample.mp4' } }],
    });
    assert.equal(
      split.worker.SMARTSITE_AI_BACKEND_INGESTION_URL,
      combined.SMARTSITE_AI_BACKEND_INGESTION_URL,
    );
    assert.equal(split.worker.SMARTSITE_AI_BACKEND_SERVICE_TOKEN, 'local-token');
    // An explicit empty value also overrides an ingestion URL in the AI .env.
    assert.equal(split.api.SMARTSITE_AI_BACKEND_INGESTION_URL, '');
    assert.equal(split.api.SMARTSITE_AI_BACKEND_SERVICE_TOKEN, 'local-token');
    assert.equal(combined.SMARTSITE_AI_BACKEND_INGESTION_URL, 'http://127.0.0.1:3000');
  }
});

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));

function runPreflight(source, file) {
  return execFileAsync(
    process.execPath,
    ['scripts/smartsite-runtime.mjs', 'preflight', '--source', source, '--config', file],
    { cwd: repositoryRoot, env: selectChildEnvironment(process.env), timeout: 15_000 },
  );
}

test('preflight requires an explicit expected profile and never builds', () => {
  assert.equal(parseRuntimeArguments(['preflight', '--source', 'tapo']).command, 'preflight');
  assert.throws(() => parseRuntimeArguments(['preflight']), /requires --source/);
  assert.throws(
    () => parseRuntimeArguments(['preflight', '--source', 'mp4', '--build']),
    /only with start/,
  );
  assert.throws(() => parseRuntimeArguments(['stop', '--source', 'mp4']));
});

test('preflight refuses stale process state even when every port answers', async () => {
  const { runtimePreflight } = await import('./smartsite-runtime-lib.mjs');
  const healthy = { reachable: true };
  const live = { pid: 123, running: true };
  const snapshot = {
    stage: 'running',
    source: 'tapo',
    processes: { aiApi: live, aiSource: { ...live, pid: 124 } },
    health: { backend: healthy, web: healthy, aiApi: healthy },
  };
  assert.deepEqual(runtimePreflight(snapshot, 'tapo'), { infrastructureReady: true, blockers: [] });
  assert.deepEqual(
    runtimePreflight(
      {
        ...snapshot,
        stage: 'cleanup-required',
        processes: { aiApi: live },
        health: { backend: healthy, web: { reachable: false } },
      },
      'mp4',
    ).blockers,
    ['controller', 'source', 'aiSourceProcess', 'web', 'aiApi'],
  );
  assert.equal(
    runtimePreflight(
      { ...snapshot, processes: { aiApi: { running: false }, aiSource: live } },
      'tapo',
    ).infrastructureReady,
    false,
  );
  for (const pid of [live.pid, 0, -1, 1.2, '124', undefined]) {
    const state = { ...snapshot, processes: { aiApi: live, aiSource: { running: true, pid } } };
    assert.deepEqual(runtimePreflight(state, 'tapo'), {
      infrastructureReady: false,
      blockers: ['aiSourceProcess'],
    });
  }
  assert.equal(runtimePreflight({ ...snapshot, health: {} }, 'tapo').infrastructureReady, false);
});

test('preflight CLI rejects redirects and missing state without starting processes or exposing config', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'runtime-check-'));
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    if (req.url === '/') res.writeHead(302, { location: '/must-not-follow' });
    res.end();
  });
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    const config = JSON.parse(
      await readFile(new URL('./smartsite-runtime.config.example.json', import.meta.url), 'utf8'),
    );
    const file = path.join(dir, 'config.json');
    await writeFile(
      file,
      JSON.stringify({
        ...config,
        dataRoot: dir,
        backendUrl: origin,
        webUrl: origin,
        aiUrl: 'http://private.invalid',
      }),
    );
    await assert.rejects(runPreflight('tapo', file), (error) => {
      assert.equal(error.code, 1);
      const result = JSON.parse(error.stdout);
      assert.equal(result.infrastructureReady, false);
      assert.deepEqual(result.blockers, [
        'controller',
        'source',
        'aiApiProcess',
        'aiSourceProcess',
        'backend',
        'web',
        'aiApi',
      ]);
      assert.equal(error.stdout.includes(dir), false);
      assert.equal(error.stdout.includes('private.invalid'), false);
      return true;
    });
    assert.deepEqual(requests.sort(), ['/', '/api/v1/health/ready']);
    const assertSafeError = async (label) => {
      await assert.rejects(runPreflight('mp4', file), (error) => {
        assert.match(error.stderr, new RegExp(label));
        assert.equal(error.stderr.includes(dir), false);
        assert.equal(error.stderr.includes('PRIVATE_DATA'), false);
        return true;
      });
    };
    await mkdir(path.join(dir, 'control'));
    await writeFile(path.join(dir, 'control', 'state.json'), 'PRIVATE_DATA invalid');
    await assertSafeError('runtime state');
    await writeFile(file, 'PRIVATE_DATA invalid');
    await assertSafeError('runtime config');
    await rm(file);
    await assertSafeError('runtime config');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('preflight distinguishes SmartSite from a different app serving HTTP 200 on the same ports', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'preflight-target-'));
  const web = await readFile(new URL('../apps/web/index.html', import.meta.url), 'utf8');
  const backend = { status: 'ok', service: 'smartsite-backend', database: 'up' };
  const ai = { status: 'ready', service: 'smartsite-ai', scope: 'api', inference_ready: false };
  const payloads = new Map();
  let onReady;
  const server = createServer(async (req, res) => {
    if (req.url === '/health/ready') await onReady?.();
    const body = payloads.get(req.url) ?? '<html>login</html>';
    res.setHeader(
      'Content-Type',
      typeof body === 'string' ? 'text/html; charset=utf-8' : 'application/json',
    );
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const host = 'http://127.0.0.1:' + server.address().port;
    const config = JSON.parse(
      await readFile(new URL('./smartsite-runtime.config.example.json', import.meta.url), 'utf8'),
    );
    const file = path.join(dir, 'config.json');
    config.demoConfigurationPath = path.join(dir, 'demo.json');
    config.modelSpecPath = path.join(dir, 'spec.json');
    config.sourceManifests.mp4 = path.join(dir, 'source.json');
    const demo = { cameraId: 'test', cameraExternalId: 'test-1', ppeRegionId: 'area' };
    const spec = { model: 'test-only' };
    const manifest = { schemaVersion: '1', modelSpec: config.modelSpecPath, cameras: [demo] };
    await writeFile(config.demoConfigurationPath, JSON.stringify(demo));
    await writeFile(config.modelSpecPath, JSON.stringify(spec));
    await writeFile(config.sourceManifests.mp4, JSON.stringify(manifest));
    await writeFile(
      file,
      JSON.stringify({ ...config, dataRoot: dir, webUrl: host, aiUrl: host, backendUrl: host }),
    );
    const verify = async (expected, prefix = ['controller', 'source']) => {
      await assert.rejects(runPreflight('mp4', file), (err) => {
        assert.equal(err.code, 1);
        assert.deepEqual(JSON.parse(err.stdout).blockers, [
          ...prefix,
          'aiApiProcess',
          'aiSourceProcess',
          ...expected,
        ]);
        return true;
      });
    };
    await verify(['backend', 'web', 'aiApi']);
    payloads.set('/', web);
    payloads.set('/api/v1/health/ready', { ...backend, database: 'down' });
    payloads.set('/health/ready', backend);
    await verify(['backend', 'aiApi']);
    payloads.set('/api/v1/health/ready', backend);
    payloads.set('/health/ready', ai);
    await verify([]);
    payloads.set('/', web + ' '.repeat(131072));
    await verify(['web']);
    payloads.set('/', web);
    await mkdir(path.join(dir, 'control'));
    const state = {
      schemaVersion: '1',
      stage: 'running',
      source: 'mp4',
      repositoryRoot: path.resolve(repositoryRoot),
      processes: {},
      endpoints: { backendUrl: host, webUrl: host, aiUrl: host },
    };
    const saveState = (value) =>
      writeFile(path.join(dir, 'control', 'state.json'), JSON.stringify(value));
    await saveState(state);
    // Old state cannot prove which camera the running worker actually loaded.
    await verify([], ['controller']);
    const { runtimeInputFingerprint } = await import('./smartsite-runtime-lib.mjs');
    state.inputFingerprint = runtimeInputFingerprint(config, 'mp4', demo, spec, manifest);
    const fingerprint = (settings, source) =>
      runtimeInputFingerprint(settings, source, demo, spec, manifest);
    const changedBackend = {
      ...config,
      backendServiceCredentialPath: path.join(dir, 'other-service'),
    };
    const changedCamera = { ...config, tapoCredentialPath: path.join(dir, 'other-camera') };
    assert.notEqual(fingerprint(changedBackend, 'mp4'), state.inputFingerprint);
    assert.equal(fingerprint(changedCamera, 'mp4'), state.inputFingerprint);
    assert.notEqual(fingerprint(changedCamera, 'tapo'), fingerprint(config, 'tapo'));
    const { matchesRuntimeController } = await import('./smartsite-runtime-lib.mjs');
    const endpoints = state.endpoints;
    assert.equal(matchesRuntimeController(state, state.repositoryRoot, endpoints), true);
    assert.equal(matchesRuntimeController(state, dir, endpoints), false);
    assert.equal(
      matchesRuntimeController(state, state.repositoryRoot, {
        ...endpoints,
        aiUrl: host + '/other',
      }),
      false,
    );
    assert.equal(
      matchesRuntimeController({ ...state, schemaVersion: '2' }, state.repositoryRoot, endpoints),
      false,
    );
    await saveState(state);
    await verify([], []);
    for (const [fileName, original] of [
      [config.modelSpecPath, spec],
      [config.demoConfigurationPath, demo],
      [config.sourceManifests.mp4, manifest],
    ]) {
      await writeFile(fileName, JSON.stringify({ ...original, changed: true }));
      await verify([], ['controller']);
      await writeFile(fileName, JSON.stringify(original));
    }
    const otherManifest = path.join(dir, 'other-camera.json');
    await writeFile(otherManifest, JSON.stringify(manifest));
    const originalConfig = await readFile(file, 'utf8');
    const switched = JSON.parse(originalConfig);
    switched.sourceManifests.mp4 = otherManifest;
    await writeFile(file, JSON.stringify(switched));
    await verify([], ['controller']);
    await writeFile(file, originalConfig);
    await rm(config.sourceManifests.mp4);
    await verify([], ['controller']);
    await writeFile(config.sourceManifests.mp4, JSON.stringify(manifest));
    await verify([], []);
    onReady = () => saveState({ ...state, stage: 'stopping' });
    await verify([], ['controller']);
    onReady = undefined;
    await saveState({ ...state, repositoryRoot: dir });
    await verify([], ['controller']);
    await saveState(state);
    await writeFile(
      file,
      JSON.stringify({
        ...config,
        dataRoot: dir,
        webUrl: host,
        backendUrl: host,
        aiUrl: host + '?stale',
      }),
    );
    await verify(['aiApi'], ['controller']);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
