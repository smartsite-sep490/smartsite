import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const minimumWindow = 12 * 60 * 60 * 1000;

async function* recordedSamples(file) {
  const input = createReadStream(file, { encoding: 'utf8' });
  const lines = createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const line of lines) yield JSON.parse(line);
  } finally {
    lines.close();
    input.destroy();
  }
}

async function inspect(rows, start, end, budget) {
  let lastSample = -1,
    lastProgress = start,
    previousSeq = -1,
    session;
  let samples = 0,
    invalid = 0,
    maxGapMs = 0,
    advances = 0;
  const sessions = new Map();
  for await (const row of rows) {
    if (!Number.isSafeInteger(row?.ts) || row.ts < 0) throw new Error('Invalid sample time');

    if (row.ts <= lastSample) throw new Error('Out of order samples');
    lastSample = row.ts;
    if (row.ts < start || row.ts > end) continue;
    samples++;
    if (
      row.available !== true ||
      row.err !== false ||
      row.hidden !== false ||
      row.state !== 'aligned_exact' ||
      typeof row.session !== 'string' ||
      !row.session.trim() ||
      !['string', 'number'].includes(typeof row.seq) ||
      !/^\d+$/.test(row.seq) ||
      !Number.isSafeInteger(Number(row.seq))
    ) {
      invalid++;
      continue;
    }
    if (row.session !== session) {
      if (sessions.has(row.session)) {
        invalid++;
        continue;
      }
      session = row.session;
      sessions.set(session, []);
      previousSeq = -1;
    }
    const seq = Number(row.seq);
    if (seq < previousSeq) {
      invalid++;
      continue;
    }
    const frames = sessions.get(session);
    if (seq === previousSeq) {
      // Repeats extend observation coverage but never count as progress.
      frames.at(-1).observedUntil = row.ts;
      continue;
    }
    frames.push({ ts: row.ts, seq, observedUntil: row.ts });
    if (previousSeq >= 0) advances++;
    maxGapMs = Math.max(maxGapMs, row.ts - lastProgress);
    lastProgress = row.ts;
    previousSeq = seq;
  }
  // Count both unobserved tails. A dead probe has no further samples to report a gap.
  maxGapMs = Math.max(maxGapMs, end - lastProgress);
  return {
    sessions,
    report: {
      samples,
      invalid,
      advances,
      rotations: Math.max(0, sessions.size - 1),
      maxGapMs,
      ok:
        invalid === 0 &&
        advances > 0 &&
        maxGapMs <= budget &&
        [...sessions.values()].every((frames) => frames.length >= 2),
    },
  };
}

// Compare the observed sequence envelopes, allowing different sampling phases.
// A lead near the end is inconclusive if the other viewer stopped sampling
// before the catch-up deadline. Each role has its own tail coverage check.
function keepsUp(source, peer, budget) {
  let cursor = 0;
  for (const { ts, seq } of source) {
    if (ts + budget > peer.at(-1).observedUntil) break;
    while (cursor + 1 < peer.length && peer[cursor + 1].ts <= ts + budget) cursor++;
    if (peer[cursor].seq < seq) return false;
  }
  return true;
}

export async function checkViewerSoak(roles, start, end, budget) {
  if (
    ![start, end, budget].every(Number.isSafeInteger) ||
    start < 0 ||
    end - start < minimumWindow ||
    budget <= 0 ||
    2 * budget >= end - start
  )
    throw new Error('Invalid soak window or frame budget');
  const manager = await inspect(roles.manager, start, end, budget);
  const safety = await inspect(roles.safety, start, end, budget);
  const safetyOrder = [...safety.sessions];
  const sharedSessions =
    manager.sessions.size > 0 &&
    manager.sessions.size === safety.sessions.size &&
    [...manager.sessions].every(([session, frames], i) => {
      const [other, peer] = safetyOrder[i];
      return (
        session === other &&
        Math.abs(frames[0].ts - peer[0].ts) <= budget &&
        Math.abs(frames.at(-1).ts - peer.at(-1).ts) <= budget &&
        keepsUp(frames, peer, budget) &&
        keepsUp(peer, frames, budget)
      );
    });
  return {
    ok: sharedSessions && manager.report.ok && safety.report.ok,
    sharedSessions,
    manager: manager.report,
    safety: safety.report,
  };
}

export function parseUtc(value) {
  const ts = Date.parse(value);
  if (
    !Number.isFinite(ts) ||
    new Date(ts).toISOString() !== value.replace(/(T\d\d:\d\d:\d\d)Z$/, '$1.000Z')
  )
    throw new Error('Expected UTC ISO timestamp');
  return ts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [dir, from, to, gap] = process.argv.slice(2);
  try {
    const report = await checkViewerSoak(
      {
        manager: recordedSamples(join(dir, 'manager.jsonl')),
        safety: recordedSamples(join(dir, 'safety.jsonl')),
      },
      parseUtc(from),
      parseUtc(to),
      Number(gap),
    );
    console.log(JSON.stringify(report));
    if (!report.ok) process.exitCode = 1;
  } catch {
    console.error(
      'Invalid soak input. Expected log directory, start and end timestamps, and maximum frame gap in ms.',
    );
    process.exitCode = 2;
  }
}
