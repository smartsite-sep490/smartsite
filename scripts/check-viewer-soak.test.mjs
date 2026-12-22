import assert from 'node:assert/strict';
import test from 'node:test';
import { checkViewerSoak } from './check-viewer-soak.mjs';

const hour = 3600000;
const start = Date.parse('2026-12-19T16:00:00Z');
const end = start + 12 * hour;
const row = (i) => ({
  ts: start + i * hour,
  available: true,
  err: false,
  hidden: false,
  state: 'aligned_exact',
  session: i < 11 ? 'first' : 'second',
  seq: String(i % 11),
});
const samples = Array.from({ length: 13 }, (_, i) => row(i));
const check = (safety = samples, manager = samples) =>
  checkViewerSoak({ manager, safety }, start, end, hour);

test('both viewers advance through the entire requested window across a shared handoff', async () => {
  const result = await check();
  assert.equal(result.ok, true);
  assert.equal(result.safety.samples, 13);
  assert.equal(result.manager.rotations, 1);
  assert.equal(JSON.stringify(result).includes('second'), false);
});
test('a completed harness cannot compensate for a truncated or absent role', async () => {
  for (const rows of [
    [],
    samples.slice(0, 4),
    samples.slice(2),
    samples.filter((_, i) => i !== 6),
  ]) {
    assert.equal((await check(rows)).ok, false);
    assert.equal((await check(samples, rows)).ok, false);
  }
});
test('reject stale, unavailable, malformed or out-of-order frames and obsolete sessions', async () => {
  for (const patch of [
    { seq: '5' },
    { seq: '4' },
    { seq: '1.2' },
    { session: '' },
    { hidden: true },
    { err: true },
    { available: false },
    { state: 'pending' },
  ]) {
    const rows = samples.map((r, i) => (i === 6 ? { ...r, ...patch } : r));
    assert.equal((await check(rows)).ok, false, JSON.stringify(patch));
  }
  assert.equal(
    (await check(samples.map((r, i) => (i === 12 ? { ...r, session: 'first' } : r)))).ok,
    false,
  );
});
test('allow repeated samples within the frame budget and reject unrelated streams', async () => {
  const duplicate = { ...samples[0], ts: start + 10 };
  assert.equal((await check([samples[0], duplicate, ...samples.slice(1)])).ok, true);
  assert.equal((await check(samples.map((r) => ({ ...r, session: 'other' })))).ok, false);
});
test('refuse short windows or budgets large enough to conceal a stopped viewer', async () => {
  const roles = { manager: samples, safety: samples };
  for (const args of [
    [start, end - 1, hour],
    [start, end, 0],
    [start, end, Number.NaN],
    [start, end, end - start],
  ]) {
    await assert.rejects(checkViewerSoak(roles, ...args));
  }
});

test('reject viewers switching to the same session at materially different times', async () => {
  const early = samples.map((r, i) =>
    i >= 4 ? { ...r, session: 'second', seq: String(i - 4) } : r,
  );
  assert.equal((await check(early)).ok, false);
});
test('reject duplicate timestamps instead of hiding gaps', async () => {
  await assert.rejects(check([samples[0], ...samples]));
});
test('a series of one-frame sessions or a frozen handoff cannot count as advances', async () => {
  for (const rows of [
    samples.map((r, i) => (i > 1 ? { ...r, session: String(i), seq: 0 } : r)),
    samples.map((r, i) => (i === 12 ? { ...r, seq: 0 } : r)),
  ])
    assert.equal((await check(rows, rows)).ok, false);
});
test('reject a clock rollback even if the sample lands outside the window', async () => {
  await assert.rejects(check([samples[0], { ...samples[0], ts: 0 }, ...samples.slice(1)]));
});
test('roles must catch up with each other during a session even if both are advancing', async () => {
  const faster = samples.map((r, i) => ({ ...r, seq: i * 100 }));
  const slower = samples.map((r, i) => ({
    ...r,
    seq: i * 100 - (i === 4 ? 80 : i === 5 ? 160 : i === 6 ? 220 : i === 7 ? 260 : 0),
  }));
  assert.equal((await check(faster, slower)).ok, false);
  assert.equal((await check(slower, faster)).ok, false);
});

test('CLI rejects ambiguous local dates before opening viewer logs', async () => {
  const { parseUtc } = await import('./check-viewer-soak.mjs');
  assert.equal(parseUtc('2026-12-19T16:00:00Z'), start);
  assert.equal(parseUtc('2026-12-19T16:00:00.001Z'), start + 1);
  for (const invalid of ['2026-12-19T16:00:00', '2026-02-30T16:00:00Z', '2026-12-19'])
    assert.throws(() => parseUtc(invalid));
});

test('a repeated peer frame at the catch-up deadline proves the viewer is still behind', async () => {
  const slow = [...samples.slice(0, 12), { ...row(12), ts: end - hour / 2 }];
  const fast = slow.map((r) => (r.session === 'second' ? { ...r, seq: Number(r.seq) + 10 } : r));
  const held = [...slow, row(12)];
  for (const report of [await check(held, fast), await check(fast, held)]) {
    assert.equal(report.manager.ok, true);
    assert.equal(report.safety.ok, true);
    assert.equal(report.ok, false);
  }
  const caughtUp = [...slow, { ...row(12), seq: 10 }];
  assert.equal((await check(caughtUp, fast)).ok, true);
});
