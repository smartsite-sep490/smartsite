import { execFileSync } from 'node:child_process';
import { appendFile, readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export async function readWorkspaces(root) {
  const directories = ['contracts'];
  for (const parent of ['apps', 'packages']) {
    const entries = await readdir(resolve(root, parent), { withFileTypes: true }).catch((error) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    directories.push(
      ...entries.filter((entry) => entry.isDirectory()).map((entry) => `${parent}/${entry.name}`),
    );
  }
  const packages = await Promise.all(
    directories.map(async (directory) => {
      const manifest = JSON.parse(await readFile(resolve(root, directory, 'package.json'), 'utf8'));
      if (typeof manifest.name !== 'string' || !manifest.name)
        throw new Error(`Missing workspace name: ${directory}`);
      return {
        name: manifest.name,
        directory,
        dependencies: Object.keys({
          ...manifest.dependencies,
          ...manifest.devDependencies,
          ...manifest.peerDependencies,
          ...manifest.optionalDependencies,
        }),
      };
    }),
  );
  if (new Set(packages.map(({ name }) => name)).size !== packages.length)
    throw new Error('Duplicate workspace names');
  return packages;
}

export function changedPaths(base, head, root = process.cwd()) {
  if (![base, head].every((sha) => /^[0-9a-f]{40}$/.test(sha ?? '')))
    throw new Error('Explicit base and head commit SHAs are required');
  // Treat renames as deletion + addition so both package owners are checked.
  return execFileSync(
    'git',
    ['diff', '--name-only', '--no-renames', '-z', `${base}...${head}`, '--'],
    {
      cwd: root,
      encoding: 'utf8',
      stdio: 'pipe',
      maxBuffer: 16 * 1024 * 1024,
    },
  )
    .split('\0')
    .filter(Boolean);
}

export function planChecks(paths, workspaces, { full = false } = {}) {
  const selected = new Set();
  const reasons = [];
  for (const path of paths) {
    if (
      /^(README|CONTRIBUTING|AGENTS|CHANGELOG|LICENSE)(\.(md|txt))?$/.test(path) ||
      /^docs\/.*\.(md|txt|png|jpe?g|svg|webp|pdf)$/.test(path) ||
      /^(apps|packages)\/[^/]+\/(README|CONTRIBUTING|AGENTS)(\.md)?$/.test(path) ||
      /^(contracts|infra\/releases)\/README\.md$/.test(path)
    )
      continue;
    let owner = workspaces.find(({ directory }) => path.startsWith(`${directory}/`));
    if (!owner && /^(infra\/docker\/(web\.Dockerfile|nginx\.conf))$/.test(path))
      owner = workspaces.find(({ name }) => name === '@smartsite/web');
    if (
      !owner &&
      /^(infra\/docker\/backend\.Dockerfile|infra\/releases\/|infra\/cloud-run-release\.sh$|cloudbuild\.backend\.yaml$)/.test(
        path,
      )
    )
      owner = workspaces.find(({ name }) => name === '@smartsite/backend');
    if (owner) selected.add(owner.name);
    else {
      full = true;
      reasons.push(`Shared or unclassified: ${path}`);
    }
  }
  if (full) workspaces.forEach(({ name }) => selected.add(name));
  // Walk the actual reverse dependency graph, including indirect consumers.
  let changed = true;
  while (changed) {
    changed = false;
    for (const workspace of workspaces) {
      if (
        !selected.has(workspace.name) &&
        workspace.dependencies.some((name) => selected.has(name))
      ) {
        selected.add(workspace.name);
        changed = true;
      }
    }
  }
  return {
    workspaces: workspaces
      .filter(({ name }) => selected.has(name))
      .map(({ name, directory }) => ({ name, directory }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    smoke: { web: selected.has('@smartsite/web'), backend: selected.has('@smartsite/backend') },
    tooling: selected.size > 0,
    full,
    reasons,
  };
}

export function assertCheckResults(plan, results) {
  const required = {
    changes: true,
    tooling: plan.tooling,
    checks: plan.workspaces.length > 0,
    containers: plan.smoke.web || plan.smoke.backend,
  };
  for (const [job, selected] of Object.entries(required)) {
    const acceptable = selected ? ['success'] : ['success', 'skipped'];
    if (!acceptable.includes(results[job]))
      throw new Error(
        `${job}: expected ${selected ? 'success' : 'success or unselected skip'}, received ${results[job] ?? 'no result'}`,
      );
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv[2] === '--verify') {
      assertCheckResults(JSON.parse(process.env.CHECK_PLAN), JSON.parse(process.env.CHECK_RESULTS));
      console.log('All selected checks passed.');
    } else {
      const event = process.env.GITHUB_EVENT_NAME;
      if (!['push', 'pull_request', 'workflow_dispatch'].includes(event))
        throw new Error(`Unsupported CI event: ${event}`);
      const full = event !== 'pull_request';
      const paths = full ? [] : changedPaths(process.env.BASE_SHA, process.env.HEAD_SHA);
      const plan = planChecks(paths, await readWorkspaces(process.cwd()), { full });
      console.log(JSON.stringify({ changedPaths: paths, ...plan }, null, 2));
      if (process.env.GITHUB_OUTPUT) {
        await appendFile(
          process.env.GITHUB_OUTPUT,
          `plan=${JSON.stringify(plan)}\nworkspaces=${JSON.stringify(plan.workspaces)}\napplications=${plan.workspaces.length > 0}\ntooling=${plan.tooling}\ncontainers=${plan.smoke.web || plan.smoke.backend}\n`,
        );
      }
      if (process.env.GITHUB_STEP_SUMMARY)
        await appendFile(
          process.env.GITHUB_STEP_SUMMARY,
          `### Selected application checks\n\n${plan.workspaces.map(({ name }) => `- ${name}`).join('\n') || 'Documentation only: no application suites.'}\n\n${plan.reasons.map((reason) => `- ${reason}`).join('\n')}\n`,
        );
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
