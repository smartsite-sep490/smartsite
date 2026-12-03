import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MANIFEST_PATH = 'infra/releases/mf06-reviewed-manifest.json';
export const TARGET_BASE_BRANCH = 'main';
export const ALLOWED_FEATURE_PREFIXES = Object.freeze(['apps/web/', 'apps/mobile/', 'docs/']);
export const ALLOWED_FEATURE_EXACT = Object.freeze(['README.md']);
export const REQUIRED_DISPATCH_WORKFLOWS = Object.freeze([
  'repository-checks.yml',
  'application-checks.yml',
]);

export const RECONCILE_COMMIT_HEADLINE = 'chore(mf06): reconcile reviewed manifest with main';
export const RECONCILE_MERGE_PREFIX =
  'chore(mf06): sync branch with main after manifest reconciliation';

export const DEFAULT_MAX_CHANGED_FILES = 300;
export const HARD_MAX_CHANGED_FILES = 2500;
export const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
export const MAX_API_RESPONSE_BYTES = 4 * 1024 * 1024;
const FILES_PER_PAGE = 100;

const SHA_RE = /^[0-9a-f]{40}$/;
const REPO_SEGMENT_RE = /^[A-Za-z0-9_.-]+$/;
const VALID_FILE_STATUSES = new Set([
  'added',
  'modified',
  'removed',
  'renamed',
  'copied',
  'changed',
]);
const RETRYABLE_RUN_CONCLUSIONS = new Set(['cancelled', 'skipped']);

const CREATE_COMMIT_ON_BRANCH_MUTATION = `
mutation CreateManifestReconcileCommit($input: CreateCommitOnBranchInput!) {
  createCommitOnBranch(input: $input) {
    commit {
      oid
    }
  }
}
`;

export function isValidCommitSha(value) {
  return typeof value === 'string' && SHA_RE.test(value);
}

function hasControlChar(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function isValidBranchRef(ref) {
  if (typeof ref !== 'string' || ref.length === 0 || ref.length > 255) return false;
  if (ref === 'HEAD' || ref.startsWith('refs/')) return false;
  if (ref.startsWith('/') || ref.endsWith('/') || ref.endsWith('.') || ref.endsWith('.lock')) {
    return false;
  }
  if (
    ref.includes('..') ||
    ref.includes('//') ||
    ref.includes('@{') ||
    ref.includes('\\') ||
    hasControlChar(ref) ||
    /[\s~^:?*[\]]/.test(ref)
  ) {
    return false;
  }
  return !ref.split('/').some((part) => !part || part === '.' || part.endsWith('.lock'));
}

export function isSafeRepoRelativePath(filePath) {
  if (typeof filePath !== 'string' || filePath.length === 0 || filePath.length > 512) return false;
  if (filePath.startsWith('/') || filePath.endsWith('/') || filePath.includes('\\')) return false;
  if (hasControlChar(filePath)) return false;
  return !filePath.split('/').some((part) => !part || part === '.' || part === '..');
}

export function isAllowedFeaturePath(filePath) {
  if (!isSafeRepoRelativePath(filePath)) return false;
  if (ALLOWED_FEATURE_EXACT.includes(filePath)) return true;
  return ALLOWED_FEATURE_PREFIXES.some((prefix) => filePath.startsWith(prefix));
}

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function gitBlobSha1(buffer) {
  return createHash('sha1').update(`blob ${buffer.length}\0`).update(buffer).digest('hex');
}

function decodeExactManifestContent(contentResponse, contextLabel) {
  if (!contentResponse || typeof contentResponse !== 'object') {
    throw new Error(`Invalid manifest content payload (${contextLabel})`);
  }
  if (
    contentResponse.type !== 'file' ||
    contentResponse.path !== MANIFEST_PATH ||
    contentResponse.encoding !== 'base64' ||
    typeof contentResponse.content !== 'string' ||
    !isValidCommitSha(contentResponse.sha)
  ) {
    throw new Error(`Ambiguous or non-file manifest content (${contextLabel})`);
  }
  const normalizedBase64 = contentResponse.content.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normalizedBase64) || normalizedBase64.length % 4 !== 0) {
    throw new Error(`Invalid base64 manifest encoding (${contextLabel})`);
  }
  const bytes = Buffer.from(normalizedBase64, 'base64');
  if (bytes.length === 0 || bytes.length > MAX_MANIFEST_BYTES) {
    throw new Error(`Manifest size out of bounds (${contextLabel})`);
  }
  if (typeof contentResponse.size === 'number' && contentResponse.size !== bytes.length) {
    throw new Error(`Manifest byte length mismatch (${contextLabel})`);
  }
  if (gitBlobSha1(bytes) !== contentResponse.sha) {
    throw new Error(`Manifest git blob digest mismatch (${contextLabel})`);
  }
  return bytes;
}

function assertValidMainManifestBytes(bytes) {
  let parsed;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new Error('Main manifest is not valid JSON');
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    parsed.version !== 'MF06_REVIEWED_CUTOVER_RELEASE_V1' ||
    parsed.provenance !== 'OPERATIONAL_REVIEWED' ||
    !isValidCommitSha(parsed.releaseCommit) ||
    !Array.isArray(parsed.files) ||
    parsed.files.length === 0 ||
    !Array.isArray(parsed.runtimeFiles) ||
    parsed.runtimeFiles.length === 0
  ) {
    throw new Error('Main manifest failed structural integrity verification');
  }
}

export function isReconciliationCommitMessage(message) {
  if (typeof message !== 'string') return false;
  const firstLine = message.split(/\r?\n/, 1)[0].trim();
  return firstLine === RECONCILE_COMMIT_HEADLINE || firstLine.startsWith(RECONCILE_MERGE_PREFIX);
}

function validatePullRequestMetadata(pr, { owner, repo, pullNumber, expectedHeadOid }) {
  if (!pr || typeof pr !== 'object') {
    return { ok: false, outcome: 'REJECTED_AMBIGUOUS_METADATA', reason: 'Missing pull request' };
  }
  if (pr.number !== pullNumber) {
    return {
      ok: false,
      outcome: 'REJECTED_AMBIGUOUS_METADATA',
      reason: 'Pull request number mismatch',
    };
  }
  if (pr.state !== 'open' || pr.merged === true || pr.merged_at != null) {
    return {
      ok: false,
      outcome: 'REJECTED_INELIGIBLE_PR',
      reason: `Pull request is not open (state=${String(pr.state ?? 'unknown')})`,
    };
  }

  const expectedFullName = `${owner}/${repo}`.toLowerCase();
  const baseRepo = pr.base?.repo;
  const headRepo = pr.head?.repo;

  if (
    !baseRepo ||
    typeof baseRepo.full_name !== 'string' ||
    baseRepo.full_name.toLowerCase() !== expectedFullName ||
    !Number.isSafeInteger(baseRepo.id) ||
    baseRepo.id <= 0
  ) {
    return {
      ok: false,
      outcome: 'REJECTED_AMBIGUOUS_METADATA',
      reason: 'Base repository metadata does not match target repository',
    };
  }

  if (pr.base?.ref !== TARGET_BASE_BRANCH) {
    return {
      ok: false,
      outcome: 'REJECTED_INELIGIBLE_PR',
      reason: `Base branch must be ${TARGET_BASE_BRANCH} (received ${String(pr.base?.ref ?? '')})`,
    };
  }

  if (!isValidCommitSha(pr.base?.sha)) {
    return {
      ok: false,
      outcome: 'REJECTED_AMBIGUOUS_METADATA',
      reason: 'Invalid pull request base commit SHA',
    };
  }

  if (
    !headRepo ||
    typeof headRepo.full_name !== 'string' ||
    !Number.isSafeInteger(headRepo.id) ||
    headRepo.id !== baseRepo.id ||
    headRepo.full_name.toLowerCase() !== expectedFullName
  ) {
    return {
      ok: false,
      outcome: 'REJECTED_INELIGIBLE_PR',
      reason: 'Fork or cross-repository pull requests are not eligible',
    };
  }

  if (pr.head?.ref === TARGET_BASE_BRANCH || !isValidBranchRef(pr.head?.ref)) {
    return {
      ok: false,
      outcome: 'REJECTED_INELIGIBLE_PR',
      reason: `Invalid or protected source branch ref (${String(pr.head?.ref ?? '')})`,
    };
  }

  if (!isValidCommitSha(pr.head?.sha)) {
    return {
      ok: false,
      outcome: 'REJECTED_AMBIGUOUS_METADATA',
      reason: 'Invalid pull request head commit SHA',
    };
  }

  if (expectedHeadOid !== undefined && expectedHeadOid !== '') {
    if (!isValidCommitSha(expectedHeadOid)) {
      return {
        ok: false,
        outcome: 'REJECTED_AMBIGUOUS_METADATA',
        reason: 'expectedHeadOid must be a 40-character lowercase hex SHA',
      };
    }
    if (pr.head.sha !== expectedHeadOid) {
      return {
        ok: false,
        outcome: 'STALE_HEAD_CONFLICT',
        reason: `PR head ${pr.head.sha} does not match expectedHeadOid ${expectedHeadOid}`,
      };
    }
  }

  if (!Number.isSafeInteger(pr.changed_files) || pr.changed_files < 0) {
    return {
      ok: false,
      outcome: 'REJECTED_AMBIGUOUS_METADATA',
      reason: 'Pull request changed_files count is missing or invalid',
    };
  }

  return {
    ok: true,
    sourceBranch: pr.head.ref,
    headSha: pr.head.sha,
    baseSha: pr.base.sha,
    expectedFileCount: pr.changed_files,
  };
}

async function listAllPullRequestFiles(api, { owner, repo, pullNumber, expectedFileCount, limit }) {
  if (expectedFileCount > limit) {
    return {
      ok: false,
      outcome: 'REJECTED_TRUNCATED_FILE_LIST',
      reason: `PR changed_files (${expectedFileCount}) exceeds maximum allowed (${limit})`,
    };
  }

  const maxPages = Math.ceil(limit / FILES_PER_PAGE) + 1;
  const files = [];
  const seen = new Set();

  for (let page = 1; page <= maxPages; page += 1) {
    const batch = await api.listPullFiles({
      owner,
      repo,
      pullNumber,
      page,
      perPage: FILES_PER_PAGE,
    });
    if (!Array.isArray(batch)) {
      return {
        ok: false,
        outcome: 'REJECTED_AMBIGUOUS_METADATA',
        reason: 'Pull request file listing returned a non-array response',
      };
    }
    if (batch.length > FILES_PER_PAGE) {
      return {
        ok: false,
        outcome: 'REJECTED_AMBIGUOUS_METADATA',
        reason: 'Pull request file page exceeded requested page size',
      };
    }
    for (const entry of batch) {
      if (
        !entry ||
        typeof entry !== 'object' ||
        !isSafeRepoRelativePath(entry.filename) ||
        !VALID_FILE_STATUSES.has(entry.status)
      ) {
        return {
          ok: false,
          outcome: 'REJECTED_AMBIGUOUS_METADATA',
          reason: 'Pull request file entry contains missing or unsafe metadata',
        };
      }
      if (
        entry.previous_filename !== undefined &&
        entry.previous_filename !== null &&
        !isSafeRepoRelativePath(entry.previous_filename)
      ) {
        return {
          ok: false,
          outcome: 'REJECTED_AMBIGUOUS_METADATA',
          reason: 'Pull request file entry contains invalid previous_filename metadata',
        };
      }
      if (seen.has(entry.filename)) {
        return {
          ok: false,
          outcome: 'REJECTED_AMBIGUOUS_METADATA',
          reason: `Duplicate pull request file entry: ${entry.filename}`,
        };
      }
      seen.add(entry.filename);
      files.push(entry);
      if (files.length > limit) {
        return {
          ok: false,
          outcome: 'REJECTED_TRUNCATED_FILE_LIST',
          reason: `Paginated PR files exceeded maximum allowed (${limit})`,
        };
      }
    }
    if (batch.length < FILES_PER_PAGE) break;
    if (page === maxPages) {
      return {
        ok: false,
        outcome: 'REJECTED_TRUNCATED_FILE_LIST',
        reason: 'Paginated PR file list reached page bound without terminating',
      };
    }
  }

  if (files.length !== expectedFileCount) {
    return {
      ok: false,
      outcome: 'REJECTED_TRUNCATED_FILE_LIST',
      reason: `Paginated file count (${files.length}) does not match PR changed_files (${expectedFileCount})`,
    };
  }

  return { ok: true, files };
}

export function classifyPullRequestFiles(files) {
  let manifestEntry = null;
  const blockedPaths = [];
  const renamedProtectedPaths = [];
  const allowedFeaturePaths = [];

  for (const entry of files) {
    const hasPrevious = entry.previous_filename !== undefined && entry.previous_filename !== null;
    if (entry.filename === MANIFEST_PATH || entry.previous_filename === MANIFEST_PATH) {
      if (entry.filename !== MANIFEST_PATH || hasPrevious || entry.status !== 'modified') {
        return {
          ok: false,
          outcome: 'REJECTED_RENAMED_PROTECTED_PATH',
          reason: `Manifest path must only be modified in place (status=${entry.status})`,
          blockedPaths: [entry.filename, ...(hasPrevious ? [entry.previous_filename] : [])],
        };
      }
      manifestEntry = entry;
      continue;
    }

    const currentAllowed = isAllowedFeaturePath(entry.filename);
    const previousAllowed = hasPrevious ? isAllowedFeaturePath(entry.previous_filename) : true;

    if (hasPrevious && (!currentAllowed || !previousAllowed)) {
      if (!previousAllowed) renamedProtectedPaths.push(entry.previous_filename);
      if (!currentAllowed) renamedProtectedPaths.push(entry.filename);
      continue;
    }

    if (!currentAllowed) {
      blockedPaths.push(entry.filename);
      continue;
    }

    allowedFeaturePaths.push(entry.filename);
  }

  if (renamedProtectedPaths.length > 0) {
    return {
      ok: false,
      outcome: 'REJECTED_RENAMED_PROTECTED_PATH',
      reason: 'PR renames or copies a non-allowlisted protected path',
      blockedPaths: renamedProtectedPaths,
    };
  }

  if (blockedPaths.length > 0) {
    return {
      ok: false,
      outcome: 'SKIPPED_PROTECTED_PATHS',
      reason: 'PR modifies protected Backend/contracts/tooling/CI paths and retains full review',
      blockedPaths,
    };
  }

  return {
    ok: true,
    hasManifestChange: manifestEntry !== null,
    allowedFeaturePaths,
  };
}

function isReusableWorkflowRun(run, sourceBranch, headSha) {
  if (!run || run.head_sha !== headSha || run.head_branch !== sourceBranch) return false;
  if (run.status === 'cancelled') return false;
  if (run.conclusion != null && RETRYABLE_RUN_CONCLUSIONS.has(run.conclusion)) return false;
  if (run.status === 'completed' && (typeof run.conclusion !== 'string' || !run.conclusion)) {
    return false;
  }
  return true;
}

async function dispatchMissingWorkflows(api, { owner, repo, sourceBranch, headSha }) {
  const results = [];
  let incomplete = false;

  for (const workflowId of REQUIRED_DISPATCH_WORKFLOWS) {
    try {
      const existing = await api.listWorkflowRuns({
        owner,
        repo,
        workflowId,
        branch: sourceBranch,
        headSha,
      });
      const runs = Array.isArray(existing?.workflow_runs) ? existing.workflow_runs : null;
      if (runs === null) {
        incomplete = true;
        results.push({ workflow: workflowId, status: 'failed', reason: 'Invalid runs payload' });
        continue;
      }
      const alreadyPresent = runs.some((run) => isReusableWorkflowRun(run, sourceBranch, headSha));
      if (alreadyPresent) {
        results.push({ workflow: workflowId, status: 'already_present' });
        continue;
      }
      await api.dispatchWorkflow({ owner, repo, workflowId, ref: sourceBranch });
      results.push({ workflow: workflowId, status: 'dispatched' });
    } catch (error) {
      incomplete = true;
      results.push({
        workflow: workflowId,
        status: 'failed',
        reason: sanitizeErrorMessage(error),
      });
    }
  }

  return { incomplete, results };
}

export function sanitizeErrorMessage(error) {
  const raw = error instanceof Error ? error.message : String(error ?? 'Unknown error');
  return raw
    .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(/gh[pousr]_[A-Za-z0-9_]+/g, '[REDACTED_TOKEN]')
    .replace(/github_pat_[A-Za-z0-9_]+/g, '[REDACTED_TOKEN]')
    .slice(0, 240);
}

export function isSuccessOutcome(outcome) {
  return (
    outcome === 'NO_OP_NO_MANIFEST_CHANGE' ||
    outcome === 'NO_OP_ALREADY_RECONCILED_AND_DISPATCHED' ||
    outcome === 'SKIPPED_PROTECTED_PATHS' ||
    outcome === 'RECONCILED' ||
    outcome === 'RECOVERED_DISPATCH'
  );
}

async function mergeAndVerifyThenDispatch({
  api,
  owner,
  repo,
  pullNumber,
  meta,
  fileLimit,
  mainSha,
  mainManifestBytes,
  preMergeHeadSha,
  commitSha,
}) {
  const mergeResult = await api.mergeBranch({
    owner,
    repo,
    base: meta.sourceBranch,
    head: mainSha,
    commitMessage: `${RECONCILE_MERGE_PREFIX} (${mainSha})`,
  });

  if (mergeResult?.status === 'conflict') {
    return {
      outcome: 'MERGE_CONFLICT_PRESERVED_SOURCE',
      mutated: commitSha !== null,
      pullNumber,
      sourceBranch: meta.sourceBranch,
      headSha: meta.headSha,
      preMergeHeadSha,
      commitSha,
      finalHeadSha: preMergeHeadSha,
      mainSha,
      reason:
        'Non-destructive merge from main conflicted outside the manifest; feature commits preserved',
    };
  }

  let currentHeadSha = preMergeHeadSha;
  let mergeCommitSha = null;

  if (mergeResult?.status === 'merged') {
    if (!isValidCommitSha(mergeResult.sha)) {
      throw new Error('Branch merge returned an invalid commit SHA');
    }
    const parents = mergeResult.parents;
    if (
      !Array.isArray(parents) ||
      parents.length !== 2 ||
      parents[0] !== preMergeHeadSha ||
      parents[1] !== mainSha
    ) {
      return {
        outcome: 'STALE_HEAD_CONFLICT',
        mutated: true,
        pullNumber,
        sourceBranch: meta.sourceBranch,
        headSha: meta.headSha,
        preMergeHeadSha,
        commitSha,
        mergeCommitSha: mergeResult.sha,
        finalHeadSha: mergeResult.sha,
        mainSha,
        reason:
          'Merge commit parents did not match expected [preMergeHeadSha, mainSha]; concurrent branch update detected before dispatch',
      };
    }
    mergeCommitSha = mergeResult.sha;
    currentHeadSha = mergeResult.sha;
  } else if (mergeResult?.status === 'up_to_date') {
    const branchRefAfter = await api.getBranchRef({ owner, repo, branch: meta.sourceBranch });
    const actualBranchSha = branchRefAfter?.object?.sha;
    if (actualBranchSha !== preMergeHeadSha) {
      return {
        outcome: 'STALE_HEAD_CONFLICT',
        mutated: commitSha !== null,
        pullNumber,
        sourceBranch: meta.sourceBranch,
        headSha: meta.headSha,
        preMergeHeadSha,
        commitSha,
        finalHeadSha: isValidCommitSha(actualBranchSha) ? actualBranchSha : preMergeHeadSha,
        mainSha,
        reason:
          'Source branch head moved concurrently during up-to-date merge check; refusing dispatch',
      };
    }
  } else {
    throw new Error(`Unexpected merge branch status: ${String(mergeResult?.status ?? 'unknown')}`);
  }

  // Readback verification: confirm PR head, manifest diff cleared, and exact manifest bytes match main.
  const prAfter = await api.getPull({ owner, repo, pullNumber });
  const metaAfter = validatePullRequestMetadata(prAfter, {
    owner,
    repo,
    pullNumber,
    expectedHeadOid: currentHeadSha,
  });
  if (!metaAfter.ok) {
    return {
      outcome:
        metaAfter.outcome === 'STALE_HEAD_CONFLICT' ? 'STALE_HEAD_CONFLICT' : 'VERIFICATION_FAILED',
      mutated: commitSha !== null || mergeCommitSha !== null,
      pullNumber,
      sourceBranch: meta.sourceBranch,
      commitSha,
      mergeCommitSha,
      finalHeadSha: currentHeadSha,
      mainSha,
      reason: `Readback PR verification failed: ${metaAfter.reason}`,
    };
  }

  const listedAfter = await listAllPullRequestFiles(api, {
    owner,
    repo,
    pullNumber,
    expectedFileCount: metaAfter.expectedFileCount,
    limit: fileLimit,
  });
  if (!listedAfter.ok) {
    return {
      outcome: 'VERIFICATION_FAILED',
      mutated: commitSha !== null || mergeCommitSha !== null,
      pullNumber,
      sourceBranch: meta.sourceBranch,
      commitSha,
      mergeCommitSha,
      finalHeadSha: currentHeadSha,
      mainSha,
      reason: `Readback file list verification failed: ${listedAfter.reason}`,
    };
  }

  const classAfter = classifyPullRequestFiles(listedAfter.files);
  if (!classAfter.ok || classAfter.hasManifestChange) {
    return {
      outcome: 'VERIFICATION_FAILED',
      mutated: commitSha !== null || mergeCommitSha !== null,
      pullNumber,
      sourceBranch: meta.sourceBranch,
      commitSha,
      mergeCommitSha,
      finalHeadSha: currentHeadSha,
      mainSha,
      reason: classAfter.ok
        ? 'Readback verification found manifest diff still present on pull request'
        : `Readback path classification failed: ${classAfter.reason}`,
    };
  }

  const verifiedHeadPayload = await api.getContent({
    owner,
    repo,
    path: MANIFEST_PATH,
    ref: currentHeadSha,
  });
  const verifiedHeadBytes = decodeExactManifestContent(verifiedHeadPayload, 'verified-head');
  if (!verifiedHeadBytes.equals(mainManifestBytes)) {
    return {
      outcome: 'VERIFICATION_FAILED',
      mutated: commitSha !== null || mergeCommitSha !== null,
      pullNumber,
      sourceBranch: meta.sourceBranch,
      commitSha,
      mergeCommitSha,
      finalHeadSha: currentHeadSha,
      mainSha,
      reason: 'Readback manifest bytes on source branch do not match main manifest bytes',
    };
  }

  const dispatch = await dispatchMissingWorkflows(api, {
    owner,
    repo,
    sourceBranch: meta.sourceBranch,
    headSha: currentHeadSha,
  });
  if (dispatch.incomplete) {
    return {
      outcome: 'DISPATCH_INCOMPLETE',
      mutated: commitSha !== null || mergeCommitSha !== null,
      pullNumber,
      sourceBranch: meta.sourceBranch,
      commitSha,
      mergeCommitSha,
      finalHeadSha: currentHeadSha,
      mainSha,
      manifestSha256: sha256Hex(mainManifestBytes),
      dispatches: dispatch.results,
      reason: 'Manifest reconciled cleanly, but one or more CI dispatches failed; rerun safely',
    };
  }

  return {
    outcome: 'RECONCILED',
    mutated: commitSha !== null || mergeCommitSha !== null,
    pullNumber,
    sourceBranch: meta.sourceBranch,
    previousHeadSha: meta.headSha,
    commitSha,
    mergeCommitSha,
    finalHeadSha: currentHeadSha,
    mainSha,
    manifestSha256: sha256Hex(mainManifestBytes),
    dispatches: dispatch.results,
  };
}

export async function reconcileMf06Manifest({
  owner,
  repo,
  pullNumber,
  expectedHeadOid,
  api,
  maxChangedFiles = DEFAULT_MAX_CHANGED_FILES,
}) {
  if (
    typeof owner !== 'string' ||
    !REPO_SEGMENT_RE.test(owner) ||
    typeof repo !== 'string' ||
    !REPO_SEGMENT_RE.test(repo) ||
    !Number.isSafeInteger(pullNumber) ||
    pullNumber <= 0
  ) {
    return {
      outcome: 'REJECTED_AMBIGUOUS_METADATA',
      mutated: false,
      reason: 'Invalid owner, repo, or pullNumber',
    };
  }

  const fileLimit = Math.min(
    Math.max(
      1,
      Number.isSafeInteger(maxChangedFiles) ? maxChangedFiles : DEFAULT_MAX_CHANGED_FILES,
    ),
    HARD_MAX_CHANGED_FILES,
  );

  const pr = await api.getPull({ owner, repo, pullNumber });
  const meta = validatePullRequestMetadata(pr, { owner, repo, pullNumber, expectedHeadOid });
  if (!meta.ok) {
    return { outcome: meta.outcome, mutated: false, pullNumber, reason: meta.reason };
  }

  const listed = await listAllPullRequestFiles(api, {
    owner,
    repo,
    pullNumber,
    expectedFileCount: meta.expectedFileCount,
    limit: fileLimit,
  });
  if (!listed.ok) {
    return {
      outcome: listed.outcome,
      mutated: false,
      pullNumber,
      sourceBranch: meta.sourceBranch,
      headSha: meta.headSha,
      reason: listed.reason,
    };
  }

  const classification = classifyPullRequestFiles(listed.files);
  if (!classification.ok) {
    return {
      outcome: classification.outcome,
      mutated: false,
      pullNumber,
      sourceBranch: meta.sourceBranch,
      headSha: meta.headSha,
      reason: classification.reason,
      blockedPaths: classification.blockedPaths.slice(0, 20),
    };
  }

  // Case 1: No manifest diff on PR. Distinguish normal no-op from recovery rerun after failed merge or CI dispatch.
  if (!classification.hasManifestChange) {
    const headCommit = await api.getCommit({ owner, repo, ref: meta.headSha });
    const headMessage = headCommit?.commit?.message ?? '';
    if (!isReconciliationCommitMessage(headMessage)) {
      return {
        outcome: 'NO_OP_NO_MANIFEST_CHANGE',
        mutated: false,
        pullNumber,
        sourceBranch: meta.sourceBranch,
        headSha: meta.headSha,
      };
    }

    const mainRef = await api.getBranchRef({ owner, repo, branch: TARGET_BASE_BRANCH });
    const mainSha = mainRef?.object?.sha;
    if (!isValidCommitSha(mainSha)) {
      return {
        outcome: 'REJECTED_AMBIGUOUS_METADATA',
        mutated: false,
        pullNumber,
        reason: 'Could not resolve immutable main branch SHA',
      };
    }

    const [mainManifestPayload, headManifestPayload] = await Promise.all([
      api.getContent({ owner, repo, path: MANIFEST_PATH, ref: mainSha }),
      api.getContent({ owner, repo, path: MANIFEST_PATH, ref: meta.headSha }),
    ]);
    const mainManifestBytes = decodeExactManifestContent(mainManifestPayload, 'main');
    assertValidMainManifestBytes(mainManifestBytes);
    const headManifestBytes = decodeExactManifestContent(headManifestPayload, 'head');

    if (!headManifestBytes.equals(mainManifestBytes)) {
      return {
        outcome: 'VERIFICATION_FAILED',
        mutated: false,
        pullNumber,
        sourceBranch: meta.sourceBranch,
        headSha: meta.headSha,
        mainSha,
        reason: 'Head manifest bytes do not match current main manifest during recovery',
      };
    }

    // Verify whether immutable mainSha is already merged into meta.headSha before dispatching.
    // If manifest commit succeeded earlier but merge failed, retry merge + CAS + readback first.
    const comparison = await api.compareCommits({
      owner,
      repo,
      base: meta.headSha,
      head: mainSha,
    });
    const compareStatus = comparison?.status;
    const aheadBy = comparison?.ahead_by;
    if (
      !['identical', 'behind', 'ahead', 'diverged'].includes(compareStatus) ||
      !Number.isSafeInteger(aheadBy) ||
      aheadBy < 0
    ) {
      return {
        outcome: 'VERIFICATION_FAILED',
        mutated: false,
        pullNumber,
        sourceBranch: meta.sourceBranch,
        headSha: meta.headSha,
        mainSha,
        reason: 'Ambiguous commit ancestry comparison between source branch and main',
      };
    }

    const mainAlreadyMerged =
      (compareStatus === 'identical' || compareStatus === 'behind') && aheadBy === 0;
    if (!mainAlreadyMerged) {
      return mergeAndVerifyThenDispatch({
        api,
        owner,
        repo,
        pullNumber,
        meta,
        fileLimit,
        mainSha,
        mainManifestBytes,
        preMergeHeadSha: meta.headSha,
        commitSha: null,
      });
    }

    const branchRefNow = await api.getBranchRef({ owner, repo, branch: meta.sourceBranch });
    if (branchRefNow?.object?.sha !== meta.headSha) {
      return {
        outcome: 'STALE_HEAD_CONFLICT',
        mutated: false,
        pullNumber,
        sourceBranch: meta.sourceBranch,
        headSha: meta.headSha,
        mainSha,
        reason: 'Source branch head moved concurrently before dispatch recovery',
      };
    }

    const dispatch = await dispatchMissingWorkflows(api, {
      owner,
      repo,
      sourceBranch: meta.sourceBranch,
      headSha: meta.headSha,
    });
    if (dispatch.incomplete) {
      return {
        outcome: 'DISPATCH_INCOMPLETE',
        mutated: false,
        pullNumber,
        sourceBranch: meta.sourceBranch,
        headSha: meta.headSha,
        mainSha,
        dispatches: dispatch.results,
        reason: 'One or more required read-only CI workflow dispatches failed',
      };
    }
    const dispatchedAny = dispatch.results.some((item) => item.status === 'dispatched');
    return {
      outcome: dispatchedAny ? 'RECOVERED_DISPATCH' : 'NO_OP_ALREADY_RECONCILED_AND_DISPATCHED',
      mutated: false,
      pullNumber,
      sourceBranch: meta.sourceBranch,
      headSha: meta.headSha,
      mainSha,
      manifestSha256: sha256Hex(mainManifestBytes),
      dispatches: dispatch.results,
    };
  }

  // Case 2: Eligible pure Web/Mobile/docs/README PR with stale manifest diff.
  const mainRef = await api.getBranchRef({ owner, repo, branch: TARGET_BASE_BRANCH });
  const mainSha = mainRef?.object?.sha;
  if (!isValidCommitSha(mainSha)) {
    return {
      outcome: 'REJECTED_AMBIGUOUS_METADATA',
      mutated: false,
      pullNumber,
      sourceBranch: meta.sourceBranch,
      headSha: meta.headSha,
      reason: 'Could not resolve immutable main branch SHA',
    };
  }

  const [mainManifestPayload, headManifestPayload] = await Promise.all([
    api.getContent({ owner, repo, path: MANIFEST_PATH, ref: mainSha }),
    api.getContent({ owner, repo, path: MANIFEST_PATH, ref: meta.headSha }),
  ]);
  const mainManifestBytes = decodeExactManifestContent(mainManifestPayload, 'main');
  assertValidMainManifestBytes(mainManifestBytes);
  const headManifestBytes = decodeExactManifestContent(headManifestPayload, 'head');

  let preMergeHeadSha = meta.headSha;
  let commitSha = null;

  if (!headManifestBytes.equals(mainManifestBytes)) {
    const commitResult = await api.createCommitOnBranch({
      repositoryNameWithOwner: `${owner}/${repo}`,
      branchName: meta.sourceBranch,
      expectedHeadOid: meta.headSha,
      headline: RECONCILE_COMMIT_HEADLINE,
      body: `Copy exact ${MANIFEST_PATH} bytes from main (${mainSha}) for PR #${pullNumber}.`,
      filePath: MANIFEST_PATH,
      fileContentsBase64: mainManifestBytes.toString('base64'),
    });
    if (commitResult?.conflict) {
      return {
        outcome: 'STALE_HEAD_CONFLICT',
        mutated: false,
        pullNumber,
        sourceBranch: meta.sourceBranch,
        headSha: meta.headSha,
        mainSha,
        reason: commitResult.reason ?? 'expectedHeadOid did not match current branch tip',
      };
    }
    if (!isValidCommitSha(commitResult?.oid)) {
      throw new Error('createCommitOnBranch did not return a valid commit OID');
    }
    commitSha = commitResult.oid;
    preMergeHeadSha = commitResult.oid;
  }

  return mergeAndVerifyThenDispatch({
    api,
    owner,
    repo,
    pullNumber,
    meta,
    fileLimit,
    mainSha,
    mainManifestBytes,
    preMergeHeadSha,
    commitSha,
  });
}

function encodePathSegments(filePath) {
  return filePath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

async function readBoundedText(response) {
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > MAX_API_RESPONSE_BYTES) {
    throw new Error('GitHub API response exceeded byte budget');
  }
  return bytes.toString('utf8');
}

function validateApiUrl(rawUrl, fallback) {
  const url = new URL(rawUrl || fallback);
  if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(url.hostname)) {
    throw new Error('GitHub API URL must use HTTPS');
  }
  return url.href.replace(/\/+$/, '');
}

export function createGitHubApiClient({
  token,
  apiUrl = 'https://api.github.com',
  graphqlUrl = 'https://api.github.com/graphql',
  fetcher = globalThis.fetch,
}) {
  if (typeof token !== 'string' || token.trim().length === 0) {
    throw new Error('Missing GitHub authentication token');
  }
  const restBase = validateApiUrl(apiUrl, 'https://api.github.com');
  const gqlEndpoint = validateApiUrl(graphqlUrl, 'https://api.github.com/graphql');

  const baseHeaders = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'User-Agent': 'smartsite-mf06-manifest-reconcile',
    'X-GitHub-Api-Version': '2022-11-28',
  };

  async function rest(method, path, { body, expectedStatuses = [200] } = {}) {
    const response = await fetcher(`${restBase}${path}`, {
      method,
      redirect: 'error',
      headers: {
        ...baseHeaders,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = response.status === 204 ? '' : await readBoundedText(response);
    if (!expectedStatuses.includes(response.status)) {
      let summary = `HTTP ${response.status}`;
      try {
        const parsed = text ? JSON.parse(text) : null;
        if (typeof parsed?.message === 'string') summary = `${summary}: ${parsed.message}`;
      } catch {
        // Keep bounded HTTP status summary only.
      }
      throw new Error(sanitizeErrorMessage(`GitHub REST ${method} ${path} failed (${summary})`));
    }
    if (response.status === 204 || text.length === 0)
      return { status: response.status, data: null };
    return { status: response.status, data: JSON.parse(text) };
  }

  return {
    async getPull({ owner, repo, pullNumber }) {
      const { data } = await rest(
        'GET',
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${pullNumber}`,
      );
      return data;
    },

    async listPullFiles({ owner, repo, pullNumber, page, perPage }) {
      const { data } = await rest(
        'GET',
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${pullNumber}/files?per_page=${perPage}&page=${page}`,
      );
      return data;
    },

    async getBranchRef({ owner, repo, branch }) {
      const { data } = await rest(
        'GET',
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodePathSegments(branch)}`,
      );
      return data;
    },

    async getCommit({ owner, repo, ref }) {
      const { data } = await rest(
        'GET',
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(ref)}`,
      );
      return data;
    },

    async compareCommits({ owner, repo, base, head }) {
      if (!isValidCommitSha(base) || !isValidCommitSha(head)) {
        throw new Error('compareCommits requires 40-char immutable base and head SHAs');
      }
      const { data } = await rest(
        'GET',
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`,
      );
      return data;
    },

    async getContent({ owner, repo, path, ref }) {
      const { data } = await rest(
        'GET',
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodePathSegments(path)}?ref=${encodeURIComponent(ref)}`,
      );
      return data;
    },

    async createCommitOnBranch({
      repositoryNameWithOwner,
      branchName,
      expectedHeadOid,
      headline,
      body,
      filePath,
      fileContentsBase64,
    }) {
      if (branchName === TARGET_BASE_BRANCH || !isValidBranchRef(branchName)) {
        throw new Error('Refusing to commit directly to protected or invalid branch');
      }
      if (filePath !== MANIFEST_PATH) {
        throw new Error('Refusing to commit any path other than the MF06 reviewed manifest');
      }
      if (!isValidCommitSha(expectedHeadOid)) {
        throw new Error('Refusing commit without a 40-char expectedHeadOid');
      }
      const response = await fetcher(gqlEndpoint, {
        method: 'POST',
        redirect: 'error',
        headers: { ...baseHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: CREATE_COMMIT_ON_BRANCH_MUTATION,
          variables: {
            input: {
              branch: { repositoryNameWithOwner, branchName },
              expectedHeadOid,
              message: { headline, body },
              fileChanges: {
                additions: [{ path: filePath, contents: fileContentsBase64 }],
              },
            },
          },
        }),
      });
      const text = await readBoundedText(response);
      if (response.status !== 200) {
        throw new Error(
          sanitizeErrorMessage(
            `GitHub GraphQL createCommitOnBranch failed (HTTP ${response.status})`,
          ),
        );
      }
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
        const message = sanitizeErrorMessage(parsed.errors.map((e) => e.message).join('; '));
        if (/expectedHeadOid|expected head|head oid|is at [0-9a-f]{40}/i.test(message)) {
          return { conflict: true, reason: message };
        }
        throw new Error(`GitHub GraphQL createCommitOnBranch error: ${message}`);
      }
      const oid = parsed?.data?.createCommitOnBranch?.commit?.oid;
      return { conflict: false, oid };
    },

    async mergeBranch({ owner, repo, base, head, commitMessage }) {
      if (base === TARGET_BASE_BRANCH || !isValidBranchRef(base) || !isValidCommitSha(head)) {
        throw new Error('Refusing unsafe branch merge target or non-immutable head SHA');
      }
      const { status, data } = await rest(
        'POST',
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/merges`,
        {
          body: { base, head, commit_message: commitMessage },
          expectedStatuses: [201, 204, 409],
        },
      );
      if (status === 204) return { status: 'up_to_date', sha: null, parents: null };
      if (status === 409) return { status: 'conflict', sha: null, parents: null };
      const parents = Array.isArray(data?.parents)
        ? data.parents.map((parent) => (typeof parent?.sha === 'string' ? parent.sha : null))
        : null;
      return { status: 'merged', sha: data?.sha ?? null, parents };
    },

    async listWorkflowRuns({ owner, repo, workflowId, branch, headSha }) {
      const query = new URLSearchParams({
        branch,
        head_sha: headSha,
        per_page: '20',
      });
      const { data } = await rest(
        'GET',
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${encodeURIComponent(workflowId)}/runs?${query.toString()}`,
      );
      return data;
    },

    async dispatchWorkflow({ owner, repo, workflowId, ref }) {
      if (
        ref === TARGET_BASE_BRANCH ||
        !isValidBranchRef(ref) ||
        !REQUIRED_DISPATCH_WORKFLOWS.includes(workflowId)
      ) {
        throw new Error('Refusing workflow dispatch on protected branch or unapproved workflow');
      }
      await rest(
        'POST',
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${encodeURIComponent(workflowId)}/dispatches`,
        { body: { ref }, expectedStatuses: [204] },
      );
    },
  };
}

function parseRepoSlug(slug) {
  if (typeof slug !== 'string') throw new Error('GITHUB_REPOSITORY is required');
  const parts = slug.split('/');
  if (parts.length !== 2 || !REPO_SEGMENT_RE.test(parts[0]) || !REPO_SEGMENT_RE.test(parts[1])) {
    throw new Error('GITHUB_REPOSITORY must be in owner/repo format');
  }
  return { owner: parts[0], repo: parts[1] };
}

function parsePullNumber(raw) {
  if (typeof raw !== 'string' || !/^[1-9][0-9]*$/.test(raw.trim())) {
    throw new Error('PR_NUMBER must be a positive integer');
  }
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error('PR_NUMBER exceeds safe integer range');
  }
  return value;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { owner, repo } = parseRepoSlug(process.env.GITHUB_REPOSITORY);
    const pullNumber = parsePullNumber(process.env.PR_NUMBER);
    const expectedHeadOid = (process.env.EXPECTED_HEAD_OID ?? '').trim() || undefined;
    const api = createGitHubApiClient({
      token: process.env.GITHUB_TOKEN,
      apiUrl: process.env.GITHUB_API_URL,
      graphqlUrl: process.env.GITHUB_GRAPHQL_URL,
    });
    const result = await reconcileMf06Manifest({
      owner,
      repo,
      pullNumber,
      expectedHeadOid,
      api,
    });
    console.log(JSON.stringify(result));
    if (!isSuccessOutcome(result.outcome)) process.exitCode = 1;
  } catch (error) {
    console.error(JSON.stringify({ outcome: 'ERROR', reason: sanitizeErrorMessage(error) }));
    process.exitCode = 1;
  }
}
