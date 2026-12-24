import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(import.meta.dirname, '..');
const MANIFEST_SHA256 = createHash('sha256')
  .update(readFileSync(join(REPO_ROOT, 'infra/releases/mf06-reviewed-manifest.json')))
  .digest('hex');
const GIT_SHA = 'a'.repeat(40);
const BUILD_ID = '12345678-1234-4123-8123-1234567890ab';
const CANDIDATE = `smartsite-backend-main-${GIT_SHA.slice(0, 7)}-${BUILD_ID.slice(0, 8)}`;

function resolveBashExecutable() {
  if (process.platform === 'win32') {
    const gitBash = 'C:\\Program Files\\Git\\bin\\bash.exe';
    if (existsSync(gitBash)) return gitBash;
  }
  return 'bash';
}

const toPosixPath = (value) => value.replaceAll('\\', '/');

async function runReleaseScript(shimDir, action, extraEnv = {}) {
  const bash = resolveBashExecutable();
  const wrapper = [
    'command -v cygpath >/dev/null 2>&1 && SHIM="$(cygpath -u "$1")" || SHIM="$1"',
    'export PATH="$SHIM:$PATH"',
    'shift',
    'exec bash infra/cloud-run-release.sh "$@" </dev/null',
  ].join('\n');

  try {
    const { stdout, stderr } = await execFileAsync(
      bash,
      ['-c', wrapper, '_', toPosixPath(shimDir), action],
      {
        cwd: REPO_ROOT,
        timeout: 15_000,
        env: {
          ...process.env,
          PROJECT_ID: 'synthetic-project',
          REGION: 'asia-southeast1',
          SERVICE: 'smartsite-backend',
          GIT_SHA,
          BUILD_ID,
          IMAGE_TAG: 'asia-southeast1-docker.pkg.dev/synthetic-project/repo/image:tag',
          ...extraEnv,
        },
      },
    );
    return { code: 0, stdout, stderr };
  } catch (error) {
    return {
      code: typeof error.code === 'number' ? error.code : 1,
      stdout: String(error.stdout ?? ''),
      stderr: String(error.stderr ?? ''),
    };
  }
}

function servicePayload({
  manifestSha = MANIFEST_SHA256,
  servingRevision = 'smartsite-backend-main-f99fa2b-77534d11',
  readyStatus = 'True',
  readyReason = '',
} = {}) {
  return JSON.stringify({
    spec: {
      template: {
        spec: {
          containers: [
            {
              env: [
                { name: 'DATABASE_URL', value: 'postgres://user:super_secret_pw@ep.invalid/db' },
                { name: 'MF06_CUTOVER_MANIFEST_SHA256', value: manifestSha },
                { name: 'MF06_CUTOVER_RELEASE_COMMIT', value: 'b'.repeat(40) },
                { name: 'MF06_CUTOVER_MANIFEST_PATH', value: '/legacy/manifest.json' },
                { name: 'MF06_CUTOVER_RELEASE_ROOT', value: '/legacy/source' },
              ],
            },
          ],
        },
      },
    },
    status: {
      conditions: [{ type: 'Ready', status: readyStatus, reason: readyReason }],
      traffic: servingRevision ? [{ revisionName: servingRevision, percent: 100 }] : [],
    },
  });
}

async function createShims(t, options = {}) {
  const tempBase = await realpath(tmpdir());
  const root = await mkdtemp(join(tempBase, 'cloud-run-release-test-'));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const shimDir = join(root, 'shim bin');
  const pythonDir = join(root, 'gcloud python', 'bin');
  await mkdir(shimDir, { recursive: true });
  await mkdir(pythonDir, { recursive: true });

  const pythonLog = join(root, 'python-calls.log');
  const curlLog = join(root, 'curl-calls.log');
  const nodeExe = toPosixPath(process.execPath);

  const pyShimScript = join(root, 'py-shim.cjs');
  await writeFile(
    pyShimScript,
    `const fs = require('node:fs');
const crypto = require('node:crypto');
const [logFile, ...args] = process.argv.slice(2);
const code = args[1] || '';
if (code.includes('["releaseCommit"]')) {
  fs.appendFileSync(logFile, JSON.stringify({ args, stdin: null }) + '\\n');
  console.log(${JSON.stringify(options.releaseCommit ?? 'c'.repeat(40))});
} else if (code.includes('reviewedManifestSha256')) {
  fs.appendFileSync(logFile, JSON.stringify({ args, stdin: null }) + '\\n');
  console.log('${'2'.repeat(64)}');
} else if (code.includes('sha256')) {
  fs.appendFileSync(logFile, JSON.stringify({ args, stdin: null }) + '\\n');
  console.log(crypto.createHash('sha256').update(fs.readFileSync(args[2])).digest('hex'));
} else if (code.includes('MF06_CUTOVER_MANIFEST_SHA256')) {
  const stdin = fs.readFileSync(0, 'utf8');
  fs.appendFileSync(logFile, JSON.stringify({ args, stdin }) + '\\n');
  const parsed = JSON.parse(stdin);
  const env = parsed.spec.template.spec.containers[0].env || [];
  console.log((env.find((entry) => entry.name === 'MF06_CUTOVER_MANIFEST_SHA256') || {}).value || '');
} else if (code.includes('["status"]["traffic"]')) {
  const stdin = fs.readFileSync(0, 'utf8');
  fs.appendFileSync(logFile, JSON.stringify({ args, stdin }) + '\\n');
  const rows = JSON.parse(stdin).status.traffic;
  const candidate = args[2];
  const hit = rows.find((row) => row.tag === 'main-candidate' && row.revisionName === candidate);
  if (!hit) process.exit(1);
  console.log(hit.url);
} else {
  process.exit(1);
}
`,
    'utf8',
  );

  const pythonBin = join(pythonDir, 'py-exec');
  await writeFile(
    pythonBin,
    `#!/bin/sh
exec "${nodeExe}" "${toPosixPath(pyShimScript)}" "${toPosixPath(pythonLog)}" "$@"
`,
    'utf8',
  );
  await chmod(pythonBin, 0o755);

  const barePython3 = join(shimDir, 'python3');
  await writeFile(
    barePython3,
    `#!/bin/sh
echo 'bare python3 on PATH must not be invoked' >&2
exit 127
`,
    'utf8',
  );
  await chmod(barePython3, 0o755);

  const serviceDescribeJson =
    options.serviceDescribeJson ?? servicePayload({ manifestSha: '1'.repeat(64) });
  const buildTrigger = options.buildTrigger ?? 'trigger-123';
  const latestBuildId = options.latestBuildId ?? BUILD_ID;
  const curlExit = options.curlExit ?? 0;
  const sleepBin = join(shimDir, 'sleep');
  await writeFile(sleepBin, '#!/bin/sh\nexit 0\n');
  await chmod(sleepBin, 0o755);
  const reportedPython = options.pythonLocation ?? toPosixPath(pythonBin);

  const gcloudBin = join(shimDir, 'gcloud');
  const gcloudLog = join(root, 'gcloud-calls.log');
  await writeFile(
    gcloudBin,
    `#!/bin/sh
printf '%s\\n' "$*" >> "${toPosixPath(gcloudLog)}"
case "$*" in
  *"info --format=value(basic.python_location)"*)
    printf '%s\\n' '${reportedPython}'
    ;;
  *"run services describe"*"--format=json(status.traffic)"*)
    printf '%s\\n' '{"status":{"traffic":[{"tag":"main-candidate","revisionName":"${CANDIDATE}","url":"https://candidate.example.invalid"}]}}'
    ;;
  *"run services describe"*"--format=json"*)
    printf '%s\\n' '${serviceDescribeJson}'
    ;;
  *"builds describe"*)
    printf '%s\\n' '${buildTrigger}'
    ;;
  *"builds list"*)
    ${options.supersedeAfterProbe ? `if test -f "${toPosixPath(curlLog)}"; then echo newer; exit 0; fi` : ''}
    printf '%s\\n' '${latestBuildId}'
    ;;
  *"artifacts docker images describe"*)
    ${options.allowCandidate ? `printf '%s\\n' 'sha256:${'d'.repeat(64)}'` : 'echo "unexpected gcloud args: $*" >&2; exit 99'}
    ;;
  *"run services update "*)
    echo 'stop before candidate inspection' >&2
    exit 42
    ;;
  *"run services update-traffic"*)
    # Fail cleanly after verifying curl received the resolved candidate URL so host /workspace is not touched.
    echo 'stop before host /workspace write' >&2
    exit 42
    ;;
  *)
    echo "unexpected gcloud args: $*" >&2
    exit 99
    ;;
esac
`,
    'utf8',
  );
  await chmod(gcloudBin, 0o755);

  const curlBin = join(shimDir, 'curl');
  await writeFile(
    curlBin,
    `#!/bin/sh
printf '%s\\n' "$*" >> "${toPosixPath(curlLog)}"
if [ "$(wc -l < "${toPosixPath(curlLog)}")" -le ${options.transient ?? 0} ]; then echo 503; exit 0; fi
echo ${options.httpStatus ?? 200}
exit ${curlExit}
`,
    'utf8',
  );
  await chmod(curlBin, 0o755);

  return { root, shimDir, pythonDir, pythonBin, pythonLog, curlLog, gcloudLog };
}

test('prepare synchronizes all four MF06 settings from approved package in the image update', async (t) => {
  const fx = await createShims(t, {
    allowCandidate: true,
    serviceDescribeJson: servicePayload({ manifestSha: '1'.repeat(64) }),
  });
  const result = await runReleaseScript(fx.shimDir, 'prepare');
  assert.equal(result.code, 42, result.stderr);
  const calls = (await readFile(fx.gcloudLog, 'utf8')).trim().split('\n');
  const update = calls.find((line) => line.startsWith('run services update '));
  assert.ok(update);
  assert.ok(
    update.includes(
      `--image=asia-southeast1-docker.pkg.dev/synthetic-project/repo/image@sha256:${'d'.repeat(64)}`,
    ),
  );
  assert.ok(
    update.includes(
      `--update-env-vars=MF06_CUTOVER_MANIFEST_PATH=/app/reviewed-manifest.json,MF06_CUTOVER_MANIFEST_SHA256=${'2'.repeat(64)},MF06_CUTOVER_RELEASE_ROOT=/app/reviewed-source,MF06_CUTOVER_RELEASE_COMMIT=${'c'.repeat(40)}`,
    ),
  );
  assert.ok(update.includes('--no-traffic'));
  assert.equal(update.includes('--set-env-vars'), false);
  assert.equal(update.includes('DATABASE_URL'), false);
  assert.equal(update.includes('super_secret_pw'), false);
});

test('prepare refuses malformed package commit before updating any Cloud Run revision', async (t) => {
  const fx = await createShims(t, {
    allowCandidate: true,
    releaseCommit: 'not-a-commit',
    serviceDescribeJson: servicePayload({ manifestSha: '2'.repeat(64) }),
  });
  const result = await runReleaseScript(fx.shimDir, 'prepare');
  assert.equal(result.code, 1, result.stderr);
  assert.match(result.stderr, /Invalid packaged MF06 release identity/);
  assert.equal((await readFile(fx.gcloudLog, 'utf8')).includes('run services update '), false);
});

test('prepare reads the two image identity fields without inheriting old Cloud Run pins', async (t) => {
  const fx = await createShims(t, { allowCandidate: true });
  const res = await runReleaseScript(fx.shimDir, 'prepare');
  assert.equal(res.code, 42, res.stderr);
  assert.equal(res.stderr.includes('bare python3 on PATH must not be invoked'), false);

  const calls = (await readFile(fx.pythonLog, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => call.args[1].includes('/workspace/.mf06-release-info.json')));
  const gcloudCalls = await readFile(fx.gcloudLog, 'utf8');
  assert.equal(gcloudCalls.includes('run services describe'), false);
});

test('promote uses gcloud python_location (quoted) for candidate URL JSON parser instead of bare python3', async (t) => {
  const fx = await createShims(t);
  const res = await runReleaseScript(fx.shimDir, 'promote');
  assert.equal(res.code, 42, res.stderr);
  assert.equal(res.stderr.includes('bare python3 on PATH must not be invoked'), false);

  const calls = (await readFile(fx.pythonLog, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(calls.length, 1);
  assert.ok(calls[0].args[1].includes('["status"]["traffic"]'));
  assert.equal(calls[0].args[2], CANDIDATE);

  const curlArgs = await readFile(fx.curlLog, 'utf8');
  assert.match(curlArgs, /https:\/\/candidate\.example\.invalid\/api\/v1\/health\/ready/);
});

test('fails closed when gcloud info python_location is missing, directory, or non-executable', async (t) => {
  const fx = await createShims(t);
  const nonExecutable = join(fx.root, 'not-executable.txt');
  await writeFile(nonExecutable, 'plain non-executable payload\n', 'utf8');
  await chmod(nonExecutable, 0o644);

  for (const invalidTarget of ['', join(fx.root, 'does-not-exist'), fx.root, nonExecutable]) {
    const caseFx = await createShims(t, { pythonLocation: toPosixPath(invalidTarget) });
    for (const action of ['preflight', 'prepare', 'promote']) {
      const res = await runReleaseScript(caseFx.shimDir, action);
      assert.equal(res.code, 1, `expected failure for "${invalidTarget}" on ${action}`);
      assert.match(res.stderr, /Missing executable Python from gcloud info/);
    }
  }
});

test('preflight permits building a changed package without manually editing Cloud Run pins', async (t) => {
  const oldPin = '89dd945589a1063ff4c0306ac884e2ce9ee8c3d0d121b3bfab0619cd948a74a0';
  const fx = await createShims(t, {
    serviceDescribeJson: servicePayload({ manifestSha: oldPin }),
  });

  const res = await runReleaseScript(fx.shimDir, 'preflight');
  assert.equal(res.code, 0, res.stderr);
  assert.equal(res.stdout.includes('super_secret_pw'), false);
  assert.equal(res.stderr.includes('super_secret_pw'), false);
  assert.equal(res.stderr.includes('DATABASE_URL'), false);
  assert.equal(existsSync(fx.curlLog), false);
});

test('preflight blocks superseded trigger builds before build and push', async (t) => {
  const fx = await createShims(t, {
    latestBuildId: '99999999-1234-4123-8123-1234567890ab',
    serviceDescribeJson: servicePayload(),
  });

  const res = await runReleaseScript(fx.shimDir, 'preflight');
  assert.equal(res.code, 1);
  assert.match(res.stderr, /Superseded Main build/);
  assert.equal(existsSync(fx.curlLog), false);
});

test('preflight permits recovery when old serving revision is unhealthy while promote still gates candidate readiness', async (t) => {
  const fx = await createShims(t, {
    buildTrigger: 'trigger-123',
    serviceDescribeJson: servicePayload({
      manifestSha: MANIFEST_SHA256,
      servingRevision: 'smartsite-backend-main-oldbug1-11111111',
      readyStatus: 'False',
      readyReason: 'HealthCheckContainerError',
    }),
    curlExit: 22,
  });

  const preflight = await runReleaseScript(fx.shimDir, 'preflight');
  assert.equal(preflight.code, 0, preflight.stderr);
  assert.equal(existsSync(fx.curlLog), false, 'preflight must not probe old serving readiness');

  const promote = await runReleaseScript(fx.shimDir, 'promote');
  assert.equal(promote.code, 22, 'promote must still fail when new candidate /health/ready fails');
  assert.match(
    await readFile(fx.curlLog, 'utf8'),
    /https:\/\/candidate\.example\.invalid\/api\/v1\/health\/ready/,
  );
});

test('preflight and prepare support planned epoch rollover when template pin is updated while traffic stays on old revision', async (t) => {
  const oldServingRevision = 'smartsite-backend-main-f99fa2b-77534d11';
  const preflightFx = await createShims(t, {
    buildTrigger: '',
    serviceDescribeJson: servicePayload({
      manifestSha: MANIFEST_SHA256,
      servingRevision: oldServingRevision,
    }),
  });
  const preflight = await runReleaseScript(preflightFx.shimDir, 'preflight');
  assert.equal(preflight.code, 0, preflight.stderr);
  assert.equal(existsSync(preflightFx.curlLog), false);

  const prepareFx = await createShims(t, {
    serviceDescribeJson: servicePayload({
      manifestSha: '2'.repeat(64),
      servingRevision: oldServingRevision,
    }),
  });
  const prepare = await runReleaseScript(prepareFx.shimDir, 'prepare');
  assert.equal(prepare.code, 99, prepare.stderr);
  assert.match(prepare.stderr, /unexpected gcloud args: artifacts docker images describe/);
});

test('cloudbuild.backend.yaml runs preflight before build and push', async () => {
  const yaml = await readFile(join(REPO_ROOT, 'cloudbuild.backend.yaml'), 'utf8');
  const preflightIndex = yaml.indexOf('id: preflight');
  const buildIndex = yaml.indexOf('id: build');
  const pushIndex = yaml.indexOf('id: push');
  assert.ok(preflightIndex !== -1, 'expected preflight step in cloudbuild.backend.yaml');
  assert.ok(preflightIndex < buildIndex, 'preflight must execute before build');
  assert.ok(buildIndex < pushIndex, 'build must execute before push');
});

test('promote waits for candidate readiness across a short MF06 transition', async (t) => {
  const fx = await createShims(t, { transient: 4 });
  const res = await runReleaseScript(fx.shimDir, 'promote');
  assert.equal(res.code, 42, res.stderr);
  assert.equal((await readFile(fx.curlLog, 'utf8')).trim().split('\n').length, 5);
});
test('promote checks for a superseding build again after readiness', async (t) => {
  const fx = await createShims(t, { supersedeAfterProbe: true });
  const res = await runReleaseScript(fx.shimDir, 'promote');
  assert.match(res.stderr, /Superseded Main build/);
  assert.doesNotMatch(await readFile(fx.gcloudLog, 'utf8'), /update-traffic/);
});
for (const status of [302, 403, 503]) {
  test('promote never sends traffic to a candidate returning ' + status, async (t) => {
    const fx = await createShims(t, { httpStatus: status });
    const res = await runReleaseScript(fx.shimDir, 'promote');
    assert.equal(res.code, 22, res.stderr);
    const attempts = (await readFile(fx.curlLog, 'utf8')).trim().split('\n').length;
    assert.equal(attempts, status === 503 ? 16 : 1);
    assert.doesNotMatch(await readFile(fx.gcloudLog, 'utf8'), /update-traffic/);
  });
}
