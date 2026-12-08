import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCameraPpePolicyChangeCommand } from '../src/camera-ppe-policy-command.js';
import {
  parseCameraPpePolicyChangeCommandV21,
  parseRegionPpePolicyChangeCommandV21,
  parseInitializeCameraPpePolicyCommandV21,
} from '../src/camera-ppe-policy-command-v21.js';
const base = {
  commandId: '11111111-1111-4111-8111-111111111111',
  expectedConfigurationVersion: 1,
  policy: { mode: 'EXPLICIT', requiredPpe: ['MASK', 'HARD_HAT'] },
};
test('v2.1 management commands canonicalize six items while legacy commands stay strict', () => {
  const parsed = parseCameraPpePolicyChangeCommandV21(base);
  assert.ok(parsed);
  assert.deepEqual(parsed.policy, { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT', 'MASK'] });
  assert.equal(parseCameraPpePolicyChangeCommand(base), null);
  assert.equal(
    parseCameraPpePolicyChangeCommandV21({ ...base, policy: { mode: 'INHERIT' } }),
    null,
  );
  assert.ok(parseRegionPpePolicyChangeCommandV21({ ...base, policy: { mode: 'INHERIT' } }));
  for (const policy of [
    { mode: 'EXPLICIT', requiredPpe: ['HARNESS'] },
    { mode: 'EXPLICIT', requiredPpe: ['HOOK'] },
    { mode: 'EXPLICIT', requiredPpe: ['MASK', 'MASK'] },
    { mode: 'DISABLED', reason: ' ' },
    { mode: 'EXPLICIT', requiredPpe: ['MASK'], zoneId: 'untrusted' },
  ])
    assert.equal(parseCameraPpePolicyChangeCommandV21({ ...base, policy }), null);
  for (const invalid of [
    { ...base, siteId: 'untrusted' },
    { ...base, [Symbol('scope')]: true },
    { ...base, expectedConfigurationVersion: 0 },
    Object.create(base),
  ])
    assert.equal(parseCameraPpePolicyChangeCommandV21(invalid), null);
});
test('v2.1 adoption requires unique explicit Region choices and preserves inherited semantics', () => {
  const binding = { regionId: '22222222-2222-4222-8222-222222222222', policy: { mode: 'INHERIT' } };
  assert.ok(parseInitializeCameraPpePolicyCommandV21({ ...base, regionPolicies: [binding] }));
  for (const regionPolicies of [
    [binding, binding],
    [{ ...binding, policy: { mode: 'EXPLICIT', requiredPpe: ['HOOK'] } }],
    [{ ...binding, actor: 'untrusted' }],
  ])
    assert.equal(parseInitializeCameraPpePolicyCommandV21({ ...base, regionPolicies }), null);
  assert.equal(parseInitializeCameraPpePolicyCommandV21(base), null);
});
