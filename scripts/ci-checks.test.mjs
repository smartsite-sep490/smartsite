import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { assertCheckResults, changedPaths, planChecks, readWorkspaces } from './ci-checks.mjs';

const workspaces = [
  {
    name: '@smartsite/web',
    directory: 'apps/web',
    dependencies: ['@smartsite/api-client', '@smartsite/contracts'],
  },
  { name: '@smartsite/backend', directory: 'apps/backend', dependencies: ['@smartsite/contracts'] },
  { name: '@smartsite/mobile', directory: 'apps/mobile', dependencies: ['@smartsite/api-client'] },
  {
    name: '@smartsite/api-client',
    directory: 'packages/api-client',
    dependencies: ['@smartsite/contracts'],
  },
  { name: '@smartsite/contracts', directory: 'contracts', dependencies: [] },
];
const all = workspaces.map(({ name }) => name).sort();
const names = (plan) => plan.workspaces.map(({ name }) => name);

for (const [path, expected, smoke] of [
  ['apps/web/src/page.tsx', ['@smartsite/web'], { web: true, backend: false }],
  ['apps/backend/src/service.ts', ['@smartsite/backend'], { web: false, backend: true }],
  ['apps/mobile/app/index.tsx', ['@smartsite/mobile'], { web: false, backend: false }],
  [
    'packages/api-client/src/index.ts',
    ['@smartsite/api-client', '@smartsite/mobile', '@smartsite/web'],
    { web: true, backend: false },
  ],
  ['contracts/schemas/event.json', all, { web: true, backend: true }],
  ['infra/docker/web.Dockerfile', ['@smartsite/web'], { web: true, backend: false }],
  ['infra/docker/nginx.conf', ['@smartsite/web'], { web: true, backend: false }],
  ['infra/docker/backend.Dockerfile', ['@smartsite/backend'], { web: false, backend: true }],
  [
    'infra/releases/mf06-reviewed-manifest.json',
    ['@smartsite/backend'],
    { web: false, backend: true },
  ],
  ['infra/compose.yaml', all, { web: true, backend: true }],
  ['pnpm-lock.yaml', all, { web: true, backend: true }],
  ['.github/workflows/application-checks.yml', all, { web: true, backend: true }],
  ['scripts/package-mf06-release.mjs', all, { web: true, backend: true }],
  ['new-root-config.json', all, { web: true, backend: true }],
  ['packages/new-package/source.ts', all, { web: true, backend: true }],
]) {
  test(`selects affected checks for ${path}`, () => {
    const plan = planChecks([path], workspaces);
    assert.deepEqual(names(plan), expected);
    assert.deepEqual(plan.smoke, smoke);
    assert.equal(plan.tooling, true);
  });
}

test('documentation-only changes skip application jobs and main always selects everything', () => {
  const docs = ['README.md', 'docs/architecture/diagram.svg', 'apps/web/README.md'];
  assert.deepEqual(names(planChecks(docs, workspaces)), []);
  assert.equal(planChecks(docs, workspaces).tooling, false);
  assert.deepEqual(names(planChecks(docs, workspaces, { full: true })), all);
  // Markdown imported by an app is not assumed to be documentation.
  assert.deepEqual(names(planChecks(['apps/web/src/help.md'], workspaces)), ['@smartsite/web']);
  assert.deepEqual(names(planChecks(['docs/contract-vectors.json'], workspaces)), all);
  assert.deepEqual(names(planChecks(['infra/releases/README.md'], workspaces)), []);
  assert.deepEqual(names(planChecks(['README.mjs'], workspaces)), all);
});

test('unions changes and follows indirect workspace dependents, including dev dependencies', () => {
  assert.deepEqual(names(planChecks(['apps/mobile/a.ts', 'apps/web/b.ts'], workspaces)), [
    '@smartsite/mobile',
    '@smartsite/web',
  ]);
  const graph = [
    ...workspaces,
    { name: '@smartsite/helper', directory: 'packages/helper', dependencies: [] },
    {
      name: '@smartsite/consumer',
      directory: 'packages/consumer',
      dependencies: ['@smartsite/helper'],
    },
    {
      name: '@smartsite/indirect',
      directory: 'packages/indirect',
      dependencies: ['@smartsite/consumer'],
    },
  ];
  assert.deepEqual(names(planChecks(['packages/helper/a.ts'], graph)), [
    '@smartsite/consumer',
    '@smartsite/helper',
    '@smartsite/indirect',
  ]);
});

test('the final gate rejects a selected skipped, cancelled or failed job and detection failure', () => {
  const selected = planChecks(['apps/backend/src/a.ts'], workspaces);
  const success = {
    changes: 'success',
    tooling: 'success',
    checks: 'success',
    containers: 'success',
  };
  assert.doesNotThrow(() => assertCheckResults(selected, success));
  for (const job of Object.keys(success)) {
    for (const result of ['failure', 'cancelled', 'skipped', undefined]) {
      assert.throws(
        () => assertCheckResults(selected, { ...success, [job]: result }),
        new RegExp(job),
      );
    }
  }
  assert.doesNotThrow(() =>
    assertCheckResults(planChecks(['README.md'], workspaces), {
      changes: 'success',
      tooling: 'skipped',
      checks: 'skipped',
      containers: 'skipped',
    }),
  );
  assert.doesNotThrow(() =>
    assertCheckResults(planChecks(['apps/mobile/a.ts'], workspaces), {
      ...success,
      containers: 'skipped',
    }),
  );
});

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'smartsite-ci-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.name', 'CI fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'core.autocrlf', 'false');
  return { root, git };
}

test('reads the workspace dependency graph from manifests rather than app-specific rules', async (t) => {
  const { root } = await fixture(t);
  for (const [directory, manifest] of [
    ['contracts', { name: '@smartsite/contracts' }],
    [
      'apps/web',
      { name: '@smartsite/web', devDependencies: { '@smartsite/contracts': 'workspace:*' } },
    ],
    [
      'packages/helper',
      {
        name: '@smartsite/helper',
        dependencies: { react: '19' },
        peerDependencies: { '@smartsite/web': 'workspace:*' },
      },
    ],
  ]) {
    await mkdir(join(root, directory), { recursive: true });
    await writeFile(join(root, directory, 'package.json'), JSON.stringify(manifest));
  }
  const graph = await readWorkspaces(root);
  assert.deepEqual(names(planChecks(['contracts/a.ts'], graph)), [
    '@smartsite/contracts',
    '@smartsite/helper',
    '@smartsite/web',
  ]);
});

test('uses the complete PR merge-base diff with both sides of renames and NUL-safe paths', async (t) => {
  const { root, git } = await fixture(t);
  await mkdir(join(root, 'apps/web'), { recursive: true });
  await mkdir(join(root, 'apps/mobile'), { recursive: true });
  await writeFile(join(root, 'apps/web/old name.ts'), 'export const example = 1;\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  git('mv', 'apps/web/old name.ts', 'apps/mobile/new name.ts');
  git('commit', '-qm', 'move');
  await writeFile(join(root, 'apps/mobile/second.ts'), 'second');
  git('add', '.');
  git('commit', '-qm', 'second commit');
  const head = git('rev-parse', 'HEAD');
  const paths = changedPaths(base, head, root);
  assert.deepEqual(paths.sort(), [
    'apps/mobile/new name.ts',
    'apps/mobile/second.ts',
    'apps/web/old name.ts',
  ]);
  assert.deepEqual(names(planChecks(paths, workspaces)), ['@smartsite/mobile', '@smartsite/web']);
  assert.throws(() => changedPaths('missing', head, root));
  assert.throws(() => changedPaths('f'.repeat(40), head, root));
  // Unrelated base-branch changes must not appear in the PR scope.
  git('checkout', '-qb', 'other-base', base);
  await writeFile(join(root, 'root-config.json'), '{}');
  git('add', '.');
  git('commit', '-qm', 'base advanced');
  assert.deepEqual(changedPaths(git('rev-parse', 'HEAD'), head, root).sort(), paths);
});

test('CLI emits a machine-readable plan and fails closed on an unavailable base', async (t) => {
  const { root, git } = await fixture(t);
  await mkdir(join(root, 'contracts'));
  await writeFile(join(root, 'contracts/package.json'), '{"name":"@smartsite/contracts"}');
  await writeFile(join(root, 'README.md'), 'Documentation');
  git('add', '.');
  git('commit', '-qm', 'base');
  const sha = git('rev-parse', 'HEAD');
  const output = join(root, 'output');
  const script = new URL('./ci-checks.mjs', import.meta.url);
  execFileSync(process.execPath, [fileURLToPath(script)], {
    cwd: root,
    env: {
      ...process.env,
      GITHUB_EVENT_NAME: 'pull_request',
      BASE_SHA: sha,
      HEAD_SHA: sha,
      GITHUB_OUTPUT: output,
    },
  });
  const lines = await readFile(output, 'utf8');
  assert.match(lines, /plan=/);
  assert.throws(() =>
    execFileSync(process.execPath, [fileURLToPath(script)], {
      cwd: root,
      env: {
        ...process.env,
        GITHUB_EVENT_NAME: 'pull_request',
        BASE_SHA: 'f'.repeat(40),
        HEAD_SHA: sha,
      },
      stdio: 'pipe',
    }),
  );
});
