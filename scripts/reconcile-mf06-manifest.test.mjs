import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MANIFEST_PATH,
  RECONCILE_COMMIT_HEADLINE,
  RECONCILE_MERGE_PREFIX,
  REQUIRED_DISPATCH_WORKFLOWS,
  createGitHubApiClient,
  isAllowedFeaturePath,
  isSuccessOutcome,
  reconcileMf06Manifest,
  sanitizeErrorMessage,
} from './reconcile-mf06-manifest.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OWNER = 'smartsite-sep490';
const REPO = 'smartsite';
const REPO_ID = 9001;

const MAIN_SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const BASE_SHA = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const HEAD_SHA = 'cccccccccccccccccccccccccccccccccccccccc';
const COMMIT_SHA = 'dddddddddddddddddddddddddddddddddddddddd';
const MERGE_SHA = 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
const OTHER_SHA = 'ffffffffffffffffffffffffffffffffffffffff';

function makeManifestBytes(releaseCommit, marker) {
  return Buffer.from(
    `${JSON.stringify(
      {
        version: 'MF06_REVIEWED_CUTOVER_RELEASE_V1',
        releaseCommit,
        captureProfile: 'NAMED_V2_CONTROLLED_CUTOVER_V1',
        provenance: 'OPERATIONAL_REVIEWED',
        sourceRegistryHash: '1'.repeat(64),
        files: [{ path: 'apps/backend/src/config/environment.ts', sha256: marker.repeat(64) }],
        runtimeFiles: [{ path: 'config/environment.js', sha256: marker.repeat(64) }],
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
}

const MAIN_MANIFEST = makeManifestBytes(MAIN_SHA, 'a');
const STALE_MANIFEST = makeManifestBytes(BASE_SHA, 'b');

function contentPayload(bytes, overrides = {}) {
  const sha = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  return {
    type: 'file',
    path: MANIFEST_PATH,
    encoding: 'base64',
    size: bytes.length,
    sha,
    content: bytes.toString('base64'),
    ...overrides,
  };
}

function makePr(overrides = {}) {
  return {
    number: 418,
    state: 'open',
    merged: false,
    merged_at: null,
    changed_files: 2,
    base: {
      ref: 'main',
      sha: BASE_SHA,
      repo: { id: REPO_ID, full_name: `${OWNER}/${REPO}`, fork: false },
    },
    head: {
      ref: 'feat/web-dashboard',
      sha: HEAD_SHA,
      repo: { id: REPO_ID, full_name: `${OWNER}/${REPO}`, fork: false },
    },
    ...overrides,
  };
}

function createFakeApi({
  pr = makePr(),
  files = [
    { filename: 'apps/web/src/App.tsx', status: 'modified' },
    { filename: MANIFEST_PATH, status: 'modified' },
  ],
  mainSha = MAIN_SHA,
  mainManifest = MAIN_MANIFEST,
  headManifest = STALE_MANIFEST,
  headCommitMessage = 'feat(web): update dashboard cards',
  commitConflict = false,
  mergeStatus = 'merged',
  mergeParentsOverride = undefined,
  upToDateRaceSha = null,
  mainMergedInitially = false,
  clearManifestDiffOnCommit = false,
  existingRunsByWorkflow = {},
  failDispatchWorkflows = new Set(),
  keepManifestDiffAfterWrite = false,
} = {}) {
  const initialHeadSha = pr.head?.sha ?? HEAD_SHA;
  const state = {
    pr: structuredClone(pr),
    files: structuredClone(files),
    mergeStatus,
    mergeParentsOverride,
    upToDateRaceSha,
    branchHeadSha: initialHeadSha,
    mergedMainRefs: new Set(mainMergedInitially ? [initialHeadSha] : []),
    manifestsByRef: new Map([
      [mainSha, Buffer.from(mainManifest)],
      [initialHeadSha, Buffer.from(headManifest)],
    ]),
    commitsByRef: new Map([[initialHeadSha, headCommitMessage]]),
    runsByWorkflow: new Map(
      REQUIRED_DISPATCH_WORKFLOWS.map((w) => [w, structuredClone(existingRunsByWorkflow[w] ?? [])]),
    ),
    calls: {
      createCommitOnBranch: [],
      mergeBranch: [],
      compareCommits: [],
      dispatchWorkflow: [],
      listPullFilesPages: [],
      getBranchRef: [],
    },
  };

  const api = {
    state,
    async getPull() {
      return structuredClone(state.pr);
    },
    async listPullFiles({ page, perPage }) {
      state.calls.listPullFilesPages.push({ page, perPage });
      const start = (page - 1) * perPage;
      return structuredClone(state.files.slice(start, start + perPage));
    },
    async getBranchRef({ branch }) {
      state.calls.getBranchRef.push(branch);
      if (branch === 'main') {
        return { ref: 'refs/heads/main', object: { sha: mainSha } };
      }
      assert.equal(branch, state.pr.head.ref);
      return { ref: `refs/heads/${branch}`, object: { sha: state.branchHeadSha } };
    },
    async getCommit({ ref }) {
      return {
        sha: ref,
        commit: { message: state.commitsByRef.get(ref) ?? '' },
      };
    },
    async compareCommits({ base, head }) {
      state.calls.compareCommits.push({ base, head });
      assert.equal(head, mainSha);
      if (state.mergedMainRefs.has(base)) {
        return { status: 'behind', ahead_by: 0, behind_by: 1 };
      }
      return { status: 'diverged', ahead_by: 2, behind_by: 1 };
    },
    async getContent({ path, ref }) {
      assert.equal(path, MANIFEST_PATH);
      const bytes = state.manifestsByRef.get(ref);
      assert.ok(bytes, `Missing fake manifest for ref ${ref}`);
      return contentPayload(bytes);
    },
    async createCommitOnBranch(input) {
      state.calls.createCommitOnBranch.push(structuredClone(input));
      if (commitConflict || input.expectedHeadOid !== state.pr.head.sha) {
        return { conflict: true, reason: 'expectedHeadOid mismatch' };
      }
      const writtenBytes = Buffer.from(input.fileContentsBase64, 'base64');
      state.manifestsByRef.set(COMMIT_SHA, writtenBytes);
      state.commitsByRef.set(COMMIT_SHA, `${input.headline}\n\n${input.body}`);
      state.pr.head.sha = COMMIT_SHA;
      state.branchHeadSha = COMMIT_SHA;
      if (
        !keepManifestDiffAfterWrite &&
        (state.mergeStatus === 'up_to_date' || clearManifestDiffOnCommit)
      ) {
        state.files = state.files.filter((f) => f.filename !== MANIFEST_PATH);
        state.pr.changed_files = state.files.length;
      }
      return { conflict: false, oid: COMMIT_SHA };
    },
    async mergeBranch(input) {
      state.calls.mergeBranch.push(structuredClone(input));
      if (state.mergeStatus === 'conflict') {
        return { status: 'conflict', sha: null, parents: null };
      }
      if (state.mergeStatus === 'up_to_date') {
        if (state.upToDateRaceSha) {
          state.branchHeadSha = state.upToDateRaceSha;
          state.pr.head.sha = state.upToDateRaceSha;
        } else {
          state.mergedMainRefs.add(state.pr.head.sha);
          if (!keepManifestDiffAfterWrite) {
            state.files = state.files.filter((f) => f.filename !== MANIFEST_PATH);
            state.pr.changed_files = state.files.length;
          }
        }
        return { status: 'up_to_date', sha: null, parents: null };
      }
      const preMergeHead = state.pr.head.sha;
      const currentManifest = state.manifestsByRef.get(preMergeHead) ?? mainManifest;
      const parents =
        state.mergeParentsOverride !== undefined
          ? state.mergeParentsOverride
          : [preMergeHead, input.head];
      state.manifestsByRef.set(MERGE_SHA, Buffer.from(currentManifest));
      state.commitsByRef.set(MERGE_SHA, input.commitMessage);
      state.pr.head.sha = MERGE_SHA;
      state.branchHeadSha = MERGE_SHA;
      state.pr.base.sha = input.head;
      state.mergedMainRefs.add(MERGE_SHA);
      if (!keepManifestDiffAfterWrite) {
        state.files = state.files.filter((f) => f.filename !== MANIFEST_PATH);
        state.pr.changed_files = state.files.length;
      }
      return { status: 'merged', sha: MERGE_SHA, parents };
    },
    async listWorkflowRuns({ workflowId }) {
      return { workflow_runs: structuredClone(state.runsByWorkflow.get(workflowId) ?? []) };
    },
    async dispatchWorkflow(input) {
      state.calls.dispatchWorkflow.push(structuredClone(input));
      if (failDispatchWorkflows.has(input.workflowId)) {
        throw new Error(`Transient 503 dispatching ${input.workflowId}`);
      }
      const runs = state.runsByWorkflow.get(input.workflowId) ?? [];
      runs.push({
        head_sha: state.pr.head.sha,
        head_branch: input.ref,
        status: 'queued',
        conclusion: null,
      });
      state.runsByWorkflow.set(input.workflowId, runs);
    },
  };
  return api;
}

test('no-op when eligible PR has no MF06 manifest change (zero writes, zero dispatches)', async () => {
  const api = createFakeApi({
    pr: makePr({ changed_files: 3 }),
    files: [
      { filename: 'apps/web/src/Page.tsx', status: 'modified' },
      { filename: 'apps/mobile/app/index.tsx', status: 'added' },
      { filename: 'README.md', status: 'modified' },
    ],
  });
  const result = await reconcileMf06Manifest({
    owner: OWNER,
    repo: REPO,
    pullNumber: 418,
    expectedHeadOid: HEAD_SHA,
    api,
  });
  assert.equal(result.outcome, 'NO_OP_NO_MANIFEST_CHANGE');
  assert.equal(result.mutated, false);
  assert.equal(isSuccessOutcome(result.outcome), true);
  assert.equal(api.state.calls.createCommitOnBranch.length, 0);
  assert.equal(api.state.calls.mergeBranch.length, 0);
  assert.equal(api.state.calls.dispatchWorkflow.length, 0);
});

test('reconciles pure Web/Mobile/docs/README PR with exact Main bytes, single path, merge, readback, and both CI dispatches (including pagination)', async () => {
  const webFiles = Array.from({ length: 105 }, (_, i) => ({
    filename: `apps/web/src/components/Item${i}.tsx`,
    status: 'modified',
  }));
  const allFiles = [
    ...webFiles,
    { filename: 'apps/mobile/app/alerts.tsx', status: 'modified' },
    { filename: 'docs/guide.md', status: 'added' },
    { filename: 'README.md', status: 'modified' },
    { filename: MANIFEST_PATH, status: 'modified' },
  ];
  const api = createFakeApi({
    pr: makePr({ changed_files: allFiles.length }),
    files: allFiles,
  });

  const result = await reconcileMf06Manifest({
    owner: OWNER,
    repo: REPO,
    pullNumber: 418,
    expectedHeadOid: HEAD_SHA,
    api,
  });

  assert.equal(result.outcome, 'RECONCILED');
  assert.equal(result.mutated, true);
  assert.equal(result.commitSha, COMMIT_SHA);
  assert.equal(result.mergeCommitSha, MERGE_SHA);
  assert.equal(result.finalHeadSha, MERGE_SHA);
  assert.equal(result.mainSha, MAIN_SHA);
  assert.equal(isSuccessOutcome(result.outcome), true);

  // Paginated across 2 pages before write + 2 pages on readback
  assert.ok(api.state.calls.listPullFilesPages.some((p) => p.page === 2));

  // Committed ONLY the manifest with exact immutable Main bytes & CAS expectedHeadOid
  assert.equal(api.state.calls.createCommitOnBranch.length, 1);
  const commitCall = api.state.calls.createCommitOnBranch[0];
  assert.equal(commitCall.branchName, 'feat/web-dashboard');
  assert.equal(commitCall.expectedHeadOid, HEAD_SHA);
  assert.equal(commitCall.filePath, MANIFEST_PATH);
  assert.deepEqual(Buffer.from(commitCall.fileContentsBase64, 'base64'), MAIN_MANIFEST);

  // Non-destructive merge into source branch from immutable mainSha
  assert.equal(api.state.calls.mergeBranch.length, 1);
  assert.equal(api.state.calls.mergeBranch[0].base, 'feat/web-dashboard');
  assert.equal(api.state.calls.mergeBranch[0].head, MAIN_SHA);

  // Explicit read-only CI dispatch for both required workflows on source branch
  assert.deepEqual(
    api.state.calls.dispatchWorkflow.map((d) => ({ workflow: d.workflowId, ref: d.ref })),
    [
      { workflow: 'repository-checks.yml', ref: 'feat/web-dashboard' },
      { workflow: 'application-checks.yml', ref: 'feat/web-dashboard' },
    ],
  );
});

test('skips redundant commit when head manifest already matches exact Main bytes and only merges from Main', async () => {
  const api = createFakeApi({ headManifest: MAIN_MANIFEST });
  const result = await reconcileMf06Manifest({
    owner: OWNER,
    repo: REPO,
    pullNumber: 418,
    expectedHeadOid: HEAD_SHA,
    api,
  });
  assert.equal(result.outcome, 'RECONCILED');
  assert.equal(result.commitSha, null);
  assert.equal(result.mergeCommitSha, MERGE_SHA);
  assert.equal(api.state.calls.createCommitOnBranch.length, 0);
  assert.equal(api.state.calls.mergeBranch.length, 1);
  assert.equal(api.state.calls.dispatchWorkflow.length, 2);
});

for (const protectedPath of [
  'apps/backend/src/modules/cameras/cameras.controller.ts',
  'contracts/src/camera-configuration-image.ts',
  'packages/api-client/src/index.ts',
  'pnpm-lock.yaml',
  'package.json',
  '.github/workflows/application-checks.yml',
  'scripts/package-mf06-release.mjs',
  'infra/compose.yaml',
]) {
  test(`does not rewrite manifest when PR touches protected path: ${protectedPath}`, async () => {
    const api = createFakeApi({
      pr: makePr({ changed_files: 3 }),
      files: [
        { filename: 'apps/web/src/App.tsx', status: 'modified' },
        { filename: protectedPath, status: 'modified' },
        { filename: MANIFEST_PATH, status: 'modified' },
      ],
    });
    const result = await reconcileMf06Manifest({
      owner: OWNER,
      repo: REPO,
      pullNumber: 418,
      expectedHeadOid: HEAD_SHA,
      api,
    });
    assert.equal(result.outcome, 'SKIPPED_PROTECTED_PATHS');
    assert.equal(result.mutated, false);
    assert.deepEqual(result.blockedPaths, [protectedPath]);
    assert.equal(api.state.calls.createCommitOnBranch.length, 0);
    assert.equal(api.state.calls.mergeBranch.length, 0);
    assert.equal(api.state.calls.dispatchWorkflow.length, 0);
  });
}

test('rejects fork PR, closed PR, wrong base branch, and source=main with zero writes', async () => {
  const cases = [
    [
      'fork PR',
      makePr({
        head: {
          ref: 'feat/web-dashboard',
          sha: HEAD_SHA,
          repo: { id: 999999, full_name: 'attacker/smartsite', fork: true },
        },
      }),
    ],
    [
      'deleted fork repo',
      makePr({
        head: { ref: 'feat/web-dashboard', sha: HEAD_SHA, repo: null },
      }),
    ],
    ['closed PR', makePr({ state: 'closed' })],
    ['merged PR', makePr({ state: 'open', merged: true })],
    [
      'wrong base branch',
      makePr({
        base: {
          ref: 'release/v1',
          sha: BASE_SHA,
          repo: { id: REPO_ID, full_name: `${OWNER}/${REPO}`, fork: false },
        },
      }),
    ],
    [
      'source branch is main',
      makePr({
        head: {
          ref: 'main',
          sha: HEAD_SHA,
          repo: { id: REPO_ID, full_name: `${OWNER}/${REPO}`, fork: false },
        },
      }),
    ],
  ];

  for (const [label, pr] of cases) {
    const api = createFakeApi({ pr });
    const result = await reconcileMf06Manifest({
      owner: OWNER,
      repo: REPO,
      pullNumber: 418,
      expectedHeadOid: HEAD_SHA,
      api,
    });
    assert.equal(result.outcome, 'REJECTED_INELIGIBLE_PR', label);
    assert.equal(result.mutated, false, label);
    assert.equal(isSuccessOutcome(result.outcome), false, label);
    assert.equal(api.state.calls.createCommitOnBranch.length, 0, label);
    assert.equal(api.state.calls.mergeBranch.length, 0, label);
    assert.equal(api.state.calls.dispatchWorkflow.length, 0, label);
  }
});

test('rejects truncated/oversized file lists, renamed protected paths, and ambiguous metadata', async () => {
  // Oversized changed_files
  {
    const api = createFakeApi({ pr: makePr({ changed_files: 500 }) });
    const res = await reconcileMf06Manifest({
      owner: OWNER,
      repo: REPO,
      pullNumber: 418,
      expectedHeadOid: HEAD_SHA,
      api,
      maxChangedFiles: 300,
    });
    assert.equal(res.outcome, 'REJECTED_TRUNCATED_FILE_LIST');
    assert.equal(api.state.calls.createCommitOnBranch.length, 0);
  }

  // Truncated pagination (PR reports 5 files but API only returns 2)
  {
    const api = createFakeApi({ pr: makePr({ changed_files: 5 }) });
    const res = await reconcileMf06Manifest({
      owner: OWNER,
      repo: REPO,
      pullNumber: 418,
      expectedHeadOid: HEAD_SHA,
      api,
    });
    assert.equal(res.outcome, 'REJECTED_TRUNCATED_FILE_LIST');
    assert.equal(api.state.calls.createCommitOnBranch.length, 0);
  }

  // Renamed protected Backend file into apps/web/
  {
    const api = createFakeApi({
      pr: makePr({ changed_files: 2 }),
      files: [
        {
          filename: 'apps/web/src/moved.ts',
          previous_filename: 'apps/backend/src/secret.ts',
          status: 'renamed',
        },
        { filename: MANIFEST_PATH, status: 'modified' },
      ],
    });
    const res = await reconcileMf06Manifest({
      owner: OWNER,
      repo: REPO,
      pullNumber: 418,
      expectedHeadOid: HEAD_SHA,
      api,
    });
    assert.equal(res.outcome, 'REJECTED_RENAMED_PROTECTED_PATH');
    assert.equal(api.state.calls.createCommitOnBranch.length, 0);
  }

  // Deleted manifest path rejected
  {
    const api = createFakeApi({
      pr: makePr({ changed_files: 2 }),
      files: [
        { filename: 'apps/web/src/App.tsx', status: 'modified' },
        { filename: MANIFEST_PATH, status: 'removed' },
      ],
    });
    const res = await reconcileMf06Manifest({
      owner: OWNER,
      repo: REPO,
      pullNumber: 418,
      expectedHeadOid: HEAD_SHA,
      api,
    });
    assert.equal(res.outcome, 'REJECTED_RENAMED_PROTECTED_PATH');
    assert.equal(api.state.calls.createCommitOnBranch.length, 0);
  }

  // Path traversal attempt rejected
  {
    assert.equal(isAllowedFeaturePath('apps/web/../apps/backend/src/a.ts'), false);
    const api = createFakeApi({
      pr: makePr({ changed_files: 2 }),
      files: [
        { filename: 'apps/web/../apps/backend/src/a.ts', status: 'modified' },
        { filename: MANIFEST_PATH, status: 'modified' },
      ],
    });
    const res = await reconcileMf06Manifest({
      owner: OWNER,
      repo: REPO,
      pullNumber: 418,
      expectedHeadOid: HEAD_SHA,
      api,
    });
    assert.equal(res.outcome, 'REJECTED_AMBIGUOUS_METADATA');
    assert.equal(api.state.calls.createCommitOnBranch.length, 0);
  }
});

test('stale expectedHeadOid prevents writes both before commit and on GraphQL CAS conflict', async () => {
  // Pre-check stale head
  {
    const api = createFakeApi();
    const res = await reconcileMf06Manifest({
      owner: OWNER,
      repo: REPO,
      pullNumber: 418,
      expectedHeadOid: OTHER_SHA,
      api,
    });
    assert.equal(res.outcome, 'STALE_HEAD_CONFLICT');
    assert.equal(res.mutated, false);
    assert.equal(api.state.calls.createCommitOnBranch.length, 0);
    assert.equal(api.state.calls.mergeBranch.length, 0);
    assert.equal(api.state.calls.dispatchWorkflow.length, 0);
  }

  // Concurrent push race rejected by GraphQL createCommitOnBranch CAS
  {
    const api = createFakeApi({ commitConflict: true });
    const res = await reconcileMf06Manifest({
      owner: OWNER,
      repo: REPO,
      pullNumber: 418,
      expectedHeadOid: HEAD_SHA,
      api,
    });
    assert.equal(res.outcome, 'STALE_HEAD_CONFLICT');
    assert.equal(res.mutated, false);
    assert.equal(api.state.calls.createCommitOnBranch.length, 1);
    assert.equal(api.state.calls.mergeBranch.length, 0);
    assert.equal(api.state.calls.dispatchWorkflow.length, 0);
  }
});

test('merge conflict outside manifest preserves source feature and does not force-push or dispatch checks', async () => {
  const api = createFakeApi({ mergeStatus: 'conflict' });
  const res = await reconcileMf06Manifest({
    owner: OWNER,
    repo: REPO,
    pullNumber: 418,
    expectedHeadOid: HEAD_SHA,
    api,
  });
  assert.equal(res.outcome, 'MERGE_CONFLICT_PRESERVED_SOURCE');
  assert.equal(isSuccessOutcome(res.outcome), false);
  assert.equal(res.commitSha, COMMIT_SHA);
  assert.equal(res.finalHeadSha, COMMIT_SHA);
  assert.equal(api.state.pr.head.sha, COMMIT_SHA);
  assert.equal(api.state.calls.dispatchWorkflow.length, 0);
});

test('supports safe recovery rerun when correction commit succeeded but a later CI dispatch failed', async () => {
  const failSet = new Set(['application-checks.yml']);
  const api = createFakeApi({ failDispatchWorkflows: failSet });

  // Run 1: commit + merge + readback succeed, repository-checks dispatches, application-checks fails 503
  const run1 = await reconcileMf06Manifest({
    owner: OWNER,
    repo: REPO,
    pullNumber: 418,
    expectedHeadOid: HEAD_SHA,
    api,
  });
  assert.equal(run1.outcome, 'DISPATCH_INCOMPLETE');
  assert.equal(run1.mutated, true);
  assert.equal(run1.finalHeadSha, MERGE_SHA);
  assert.equal(isSuccessOutcome(run1.outcome), false);
  assert.deepEqual(
    run1.dispatches.map((d) => [d.workflow, d.status]),
    [
      ['repository-checks.yml', 'dispatched'],
      ['application-checks.yml', 'failed'],
    ],
  );

  // Run 2 (safe recovery rerun after transient CI outage resolves): zero extra commits/merges, dispatches ONLY missing workflow
  failSet.clear();
  const run2 = await reconcileMf06Manifest({
    owner: OWNER,
    repo: REPO,
    pullNumber: 418,
    expectedHeadOid: MERGE_SHA,
    api,
  });
  assert.equal(run2.outcome, 'RECOVERED_DISPATCH');
  assert.equal(run2.mutated, false);
  assert.equal(isSuccessOutcome(run2.outcome), true);
  assert.equal(api.state.calls.createCommitOnBranch.length, 1);
  assert.equal(api.state.calls.mergeBranch.length, 1);
  assert.deepEqual(
    run2.dispatches.map((d) => [d.workflow, d.status]),
    [
      ['repository-checks.yml', 'already_present'],
      ['application-checks.yml', 'dispatched'],
    ],
  );

  // Run 3 (idempotent rerun once both workflows are queued/present): clean no-op
  const run3 = await reconcileMf06Manifest({
    owner: OWNER,
    repo: REPO,
    pullNumber: 418,
    expectedHeadOid: MERGE_SHA,
    api,
  });
  assert.equal(run3.outcome, 'NO_OP_ALREADY_RECONCILED_AND_DISPATCHED');
  assert.equal(run3.mutated, false);
  assert.equal(api.state.calls.dispatchWorkflow.length, 3);
});

test('createGitHubApiClient enforces non-force API sequence, blocks main/other paths, and redacts tokens', async () => {
  const requests = [];
  const fakeSecret = 'ghs_SuperSecretToken1234567890';
  const fetcher = async (url, init) => {
    requests.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.Authorization, `Bearer ${fakeSecret}`);

    if (url.endsWith('/graphql')) {
      return new Response(
        JSON.stringify({ data: { createCommitOnBranch: { commit: { oid: COMMIT_SHA } } } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/merges')) {
      return new Response(
        JSON.stringify({
          sha: MERGE_SHA,
          parents: [{ sha: COMMIT_SHA }, { sha: MAIN_SHA }],
        }),
        {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        },
      );
    }
    if (url.includes('/compare/')) {
      return new Response(JSON.stringify({ status: 'behind', ahead_by: 0, behind_by: 1 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/dispatches')) {
      return new Response(null, { status: 204 });
    }
    return new Response(JSON.stringify({ message: `Failure Bearer ${fakeSecret}` }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const client = createGitHubApiClient({ token: fakeSecret, fetcher });

  // Defense-in-depth refusals before any network call
  await assert.rejects(
    client.createCommitOnBranch({
      repositoryNameWithOwner: `${OWNER}/${REPO}`,
      branchName: 'main',
      expectedHeadOid: HEAD_SHA,
      headline: RECONCILE_COMMIT_HEADLINE,
      body: 'test',
      filePath: MANIFEST_PATH,
      fileContentsBase64: MAIN_MANIFEST.toString('base64'),
    }),
    /protected or invalid branch/,
  );
  await assert.rejects(
    client.createCommitOnBranch({
      repositoryNameWithOwner: `${OWNER}/${REPO}`,
      branchName: 'feat/web',
      expectedHeadOid: HEAD_SHA,
      headline: RECONCILE_COMMIT_HEADLINE,
      body: 'test',
      filePath: 'apps/backend/src/app.module.ts',
      fileContentsBase64: MAIN_MANIFEST.toString('base64'),
    }),
    /MF06 reviewed manifest/,
  );
  await assert.rejects(
    client.mergeBranch({
      owner: OWNER,
      repo: REPO,
      base: 'main',
      head: HEAD_SHA,
      commitMessage: RECONCILE_MERGE_PREFIX,
    }),
    /unsafe branch merge/,
  );
  await assert.rejects(
    client.dispatchWorkflow({
      owner: OWNER,
      repo: REPO,
      workflowId: 'mf06-manifest-reconcile.yml',
      ref: 'feat/web',
    }),
    /unapproved workflow/,
  );
  assert.equal(requests.length, 0);

  // Valid commit + merge + dispatch use only non-force endpoints
  const committed = await client.createCommitOnBranch({
    repositoryNameWithOwner: `${OWNER}/${REPO}`,
    branchName: 'feat/web',
    expectedHeadOid: HEAD_SHA,
    headline: RECONCILE_COMMIT_HEADLINE,
    body: 'copy exact main bytes',
    filePath: MANIFEST_PATH,
    fileContentsBase64: MAIN_MANIFEST.toString('base64'),
  });
  assert.deepEqual(committed, { conflict: false, oid: COMMIT_SHA });

  const merged = await client.mergeBranch({
    owner: OWNER,
    repo: REPO,
    base: 'feat/web',
    head: MAIN_SHA,
    commitMessage: `${RECONCILE_MERGE_PREFIX} (${MAIN_SHA})`,
  });
  assert.deepEqual(merged, {
    status: 'merged',
    sha: MERGE_SHA,
    parents: [COMMIT_SHA, MAIN_SHA],
  });

  const compared = await client.compareCommits({
    owner: OWNER,
    repo: REPO,
    base: MERGE_SHA,
    head: MAIN_SHA,
  });
  assert.deepEqual(compared, { status: 'behind', ahead_by: 0, behind_by: 1 });

  await client.dispatchWorkflow({
    owner: OWNER,
    repo: REPO,
    workflowId: 'application-checks.yml',
    ref: 'feat/web',
  });

  // Never calls git/refs force update endpoints
  assert.equal(
    requests.some((r) => r.url.includes('/git/refs')),
    false,
  );

  // Token redaction on error
  await assert.rejects(client.getPull({ owner: OWNER, repo: REPO, pullNumber: 418 }), (err) => {
    assert.equal(err.message.includes(fakeSecret), false);
    assert.match(err.message, /\[REDACTED\]/);
    return true;
  });
  assert.equal(sanitizeErrorMessage(`Bearer ${fakeSecret}`).includes(fakeSecret), false);

  // GraphQL CAS conflict, 204 up_to_date, and 409 merge conflict parsing
  const edgeClient = createGitHubApiClient({
    token: fakeSecret,
    fetcher: async (url) => {
      if (url.endsWith('/graphql')) {
        return new Response(
          JSON.stringify({
            errors: [{ message: `expectedHeadOid is at ${OTHER_SHA}, not ${HEAD_SHA}` }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/merges')) {
        return new Response(null, { status: 409 });
      }
      return new Response(null, { status: 204 });
    },
  });
  const casConflict = await edgeClient.createCommitOnBranch({
    repositoryNameWithOwner: `${OWNER}/${REPO}`,
    branchName: 'feat/web',
    expectedHeadOid: HEAD_SHA,
    headline: RECONCILE_COMMIT_HEADLINE,
    body: 'copy exact main bytes',
    filePath: MANIFEST_PATH,
    fileContentsBase64: MAIN_MANIFEST.toString('base64'),
  });
  assert.equal(casConflict.conflict, true);
  const merge409 = await edgeClient.mergeBranch({
    owner: OWNER,
    repo: REPO,
    base: 'feat/web',
    head: MAIN_SHA,
    commitMessage: `${RECONCILE_MERGE_PREFIX} (${MAIN_SHA})`,
  });
  assert.deepEqual(merge409, { status: 'conflict', sha: null, parents: null });
});

test('merge CAS rejects concurrent push when 201 merge parents do not match [preMergeHeadSha, mainSha]', async () => {
  // Concurrent push RACER_SHA landed between createCommitOnBranch (COMMIT_SHA) and REST /merges
  const api = createFakeApi({
    mergeParentsOverride: [OTHER_SHA, MAIN_SHA],
  });
  const result = await reconcileMf06Manifest({
    owner: OWNER,
    repo: REPO,
    pullNumber: 418,
    expectedHeadOid: HEAD_SHA,
    api,
  });
  assert.equal(result.outcome, 'STALE_HEAD_CONFLICT');
  assert.equal(result.preMergeHeadSha, COMMIT_SHA);
  assert.equal(isSuccessOutcome(result.outcome), false);
  assert.equal(api.state.calls.dispatchWorkflow.length, 0);

  // Also reject missing or reversed parents on 201 merge
  for (const badParents of [null, [COMMIT_SHA], [MAIN_SHA, COMMIT_SHA]]) {
    const apiBad = createFakeApi({ mergeParentsOverride: badParents });
    const badRes = await reconcileMf06Manifest({
      owner: OWNER,
      repo: REPO,
      pullNumber: 418,
      expectedHeadOid: HEAD_SHA,
      api: apiBad,
    });
    assert.equal(badRes.outcome, 'STALE_HEAD_CONFLICT');
    assert.equal(apiBad.state.calls.dispatchWorkflow.length, 0);
  }
});

test('merge CAS rejects concurrent push when 204 up_to_date observes moved source branch ref', async () => {
  const api = createFakeApi({
    mergeStatus: 'up_to_date',
    upToDateRaceSha: OTHER_SHA,
  });
  const result = await reconcileMf06Manifest({
    owner: OWNER,
    repo: REPO,
    pullNumber: 418,
    expectedHeadOid: HEAD_SHA,
    api,
  });
  assert.equal(result.outcome, 'STALE_HEAD_CONFLICT');
  assert.equal(result.preMergeHeadSha, COMMIT_SHA);
  assert.equal(isSuccessOutcome(result.outcome), false);
  assert.equal(api.state.calls.getBranchRef.includes('feat/web-dashboard'), true);
  assert.equal(api.state.calls.dispatchWorkflow.length, 0);
});

test('retries workflow runs completed with cancelled or skipped conclusion while reusing success/in_progress runs', async () => {
  // Both workflows previously completed with retryable conclusions (cancelled & skipped)
  {
    const api = createFakeApi({
      pr: makePr({
        changed_files: 1,
        head: {
          ref: 'feat/web-dashboard',
          sha: MERGE_SHA,
          repo: { id: REPO_ID, full_name: `${OWNER}/${REPO}`, fork: false },
        },
      }),
      files: [{ filename: 'apps/web/src/App.tsx', status: 'modified' }],
      headManifest: MAIN_MANIFEST,
      headCommitMessage: `${RECONCILE_MERGE_PREFIX} (${MAIN_SHA})`,
      mainMergedInitially: true,
      existingRunsByWorkflow: {
        'repository-checks.yml': [
          {
            head_sha: MERGE_SHA,
            head_branch: 'feat/web-dashboard',
            status: 'completed',
            conclusion: 'cancelled',
          },
        ],
        'application-checks.yml': [
          {
            head_sha: MERGE_SHA,
            head_branch: 'feat/web-dashboard',
            status: 'completed',
            conclusion: 'skipped',
          },
        ],
      },
    });
    const res = await reconcileMf06Manifest({
      owner: OWNER,
      repo: REPO,
      pullNumber: 418,
      expectedHeadOid: MERGE_SHA,
      api,
    });
    assert.equal(res.outcome, 'RECOVERED_DISPATCH');
    assert.equal(res.mutated, false);
    assert.deepEqual(
      res.dispatches.map((d) => [d.workflow, d.status]),
      [
        ['repository-checks.yml', 'dispatched'],
        ['application-checks.yml', 'dispatched'],
      ],
    );
    assert.equal(api.state.calls.dispatchWorkflow.length, 2);
  }

  // Completed success + in_progress are reused (zero duplicate dispatches)
  {
    const api = createFakeApi({
      pr: makePr({
        changed_files: 1,
        head: {
          ref: 'feat/web-dashboard',
          sha: MERGE_SHA,
          repo: { id: REPO_ID, full_name: `${OWNER}/${REPO}`, fork: false },
        },
      }),
      files: [{ filename: 'apps/web/src/App.tsx', status: 'modified' }],
      headManifest: MAIN_MANIFEST,
      headCommitMessage: `${RECONCILE_MERGE_PREFIX} (${MAIN_SHA})`,
      mainMergedInitially: true,
      existingRunsByWorkflow: {
        'repository-checks.yml': [
          {
            head_sha: MERGE_SHA,
            head_branch: 'feat/web-dashboard',
            status: 'completed',
            conclusion: 'success',
          },
        ],
        'application-checks.yml': [
          {
            head_sha: MERGE_SHA,
            head_branch: 'feat/web-dashboard',
            status: 'in_progress',
            conclusion: null,
          },
        ],
      },
    });
    const res = await reconcileMf06Manifest({
      owner: OWNER,
      repo: REPO,
      pullNumber: 418,
      expectedHeadOid: MERGE_SHA,
      api,
    });
    assert.equal(res.outcome, 'NO_OP_ALREADY_RECONCILED_AND_DISPATCHED');
    assert.equal(api.state.calls.dispatchWorkflow.length, 0);
  }
});

test('retry after manifest commit succeeded but merge failed retries merge before dispatch instead of dispatching unmerged source', async () => {
  // Run 1: manifest commit clears manifest diff in GitHub PR files, then merge conflicts (409)
  const api = createFakeApi({
    mergeStatus: 'conflict',
    clearManifestDiffOnCommit: true,
  });
  const run1 = await reconcileMf06Manifest({
    owner: OWNER,
    repo: REPO,
    pullNumber: 418,
    expectedHeadOid: HEAD_SHA,
    api,
  });
  assert.equal(run1.outcome, 'MERGE_CONFLICT_PRESERVED_SOURCE');
  assert.equal(run1.commitSha, COMMIT_SHA);
  assert.equal(run1.finalHeadSha, COMMIT_SHA);
  assert.equal(api.state.calls.dispatchWorkflow.length, 0);
  assert.equal(
    api.state.files.some((f) => f.filename === MANIFEST_PATH),
    false,
  );

  // Run 2: rerun while merge STILL conflicts must retry merge and still refuse dispatch on unmerged COMMIT_SHA
  const run2 = await reconcileMf06Manifest({
    owner: OWNER,
    repo: REPO,
    pullNumber: 418,
    expectedHeadOid: COMMIT_SHA,
    api,
  });
  assert.equal(run2.outcome, 'MERGE_CONFLICT_PRESERVED_SOURCE');
  assert.equal(run2.mutated, false);
  assert.equal(api.state.calls.createCommitOnBranch.length, 1);
  assert.equal(api.state.calls.mergeBranch.length, 2);
  assert.equal(api.state.calls.dispatchWorkflow.length, 0);

  // Run 3: once merge succeeds cleanly, rerun merges COMMIT_SHA + MAIN_SHA -> MERGE_SHA and dispatches CI on MERGE_SHA
  api.state.mergeStatus = 'merged';
  const run3 = await reconcileMf06Manifest({
    owner: OWNER,
    repo: REPO,
    pullNumber: 418,
    expectedHeadOid: COMMIT_SHA,
    api,
  });
  assert.equal(run3.outcome, 'RECONCILED');
  assert.equal(run3.mutated, true);
  assert.equal(run3.commitSha, null);
  assert.equal(run3.mergeCommitSha, MERGE_SHA);
  assert.equal(run3.finalHeadSha, MERGE_SHA);
  assert.equal(api.state.calls.createCommitOnBranch.length, 1);
  assert.equal(api.state.calls.mergeBranch.length, 3);
  assert.deepEqual(
    api.state.calls.dispatchWorkflow.map((d) => ({ workflow: d.workflowId, ref: d.ref })),
    [
      { workflow: 'repository-checks.yml', ref: 'feat/web-dashboard' },
      { workflow: 'application-checks.yml', ref: 'feat/web-dashboard' },
    ],
  );
  // Confirm dispatched runs belong to MERGE_SHA (NOT unmerged COMMIT_SHA)
  for (const wf of REQUIRED_DISPATCH_WORKFLOWS) {
    assert.deepEqual(
      api.state.runsByWorkflow.get(wf).map((r) => r.head_sha),
      [MERGE_SHA],
    );
  }
});

test('readback fails closed and skips CI dispatch if manifest diff still remains after write', async () => {
  const api = createFakeApi({ keepManifestDiffAfterWrite: true });
  const result = await reconcileMf06Manifest({
    owner: OWNER,
    repo: REPO,
    pullNumber: 418,
    expectedHeadOid: HEAD_SHA,
    api,
  });
  assert.equal(result.outcome, 'VERIFICATION_FAILED');
  assert.equal(isSuccessOutcome(result.outcome), false);
  assert.equal(api.state.calls.dispatchWorkflow.length, 0);
});

test('workflow YAML enforces trusted-base immutable checkout, minimal permissions, PR concurrency, and zero PR code execution', async () => {
  const workflowPath = resolve(ROOT, '.github/workflows/mf06-manifest-reconcile.yml');
  const yaml = await readFile(workflowPath, 'utf8');

  assert.match(yaml, /^permissions:\s*\{\}\s*$/m);
  assert.match(yaml, /pull_request_target:/);
  assert.match(yaml, /workflow_dispatch:/);
  assert.match(yaml, /cancel-in-progress:\s*false/);
  assert.match(
    yaml,
    /group:\s*mf06-manifest-reconcile-\$\{\{\s*github\.event\.pull_request\.number \|\| inputs\.pull_number\s*\}\}/,
  );

  // Exact minimal job permissions only
  assert.match(yaml, /contents:\s*write/);
  assert.match(yaml, /pull-requests:\s*read/);
  assert.match(yaml, /actions:\s*write/);
  assert.doesNotMatch(yaml, /id-token:|packages:|security-events:|deployments:|statuses:|checks:/);

  // Trusted base/Main immutable SHA checkout ONLY; never checks out PR head or runs pnpm
  const usesLines = yaml.split(/\r?\n/).filter((line) => /^\s*(?:-\s*)?uses:/.test(line));
  assert.equal(usesLines.length, 2);
  for (const line of usesLines) {
    assert.match(line, /uses:\s*actions\/(checkout|setup-node)@[0-9a-f]{40}\b/);
  }
  const refLines = yaml.split(/\r?\n/).filter((line) => /^\s*ref:/.test(line));
  assert.deepEqual(
    refLines.map((line) => line.trim()),
    ['ref: ${{ github.sha }}'],
  );
  assert.match(yaml, /persist-credentials:\s*false/);
  assert.match(yaml, /sparse-checkout:/);
  assert.match(yaml, /scripts\/reconcile-mf06-manifest\.mjs/);
  assert.doesNotMatch(yaml, /\bpnpm\b/);
  assert.doesNotMatch(yaml, /\bgit\s+(push|reset|checkout|cherry-pick)\b/);

  // No expression interpolation inside run: lines (script injection prevention)
  for (const line of yaml.split(/\r?\n/)) {
    if (/^\s*run:/.test(line)) {
      assert.doesNotMatch(line, /\$\{\{/);
    }
  }
});
