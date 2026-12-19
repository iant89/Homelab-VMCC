import assert from 'node:assert/strict';
import { test } from 'node:test';
import { discoveryAllowlist, discoveryTargetAllowed } from './targets.js';

test('SSH discovery is default-deny and demo mode cannot authorize real targets', () => {
  assert.equal(discoveryAllowlist(undefined).size, 0);
  assert.deepEqual([...discoveryAllowlist('linux')], ['linux']);
  const allowed = discoveryAllowlist('linux, backup,linux');
  assert.equal(discoveryTargetAllowed('linux', {}, false, allowed), true);
  assert.equal(discoveryTargetAllowed('other', {}, false, allowed), false);
  assert.equal(discoveryTargetAllowed('linux', undefined, false, allowed), false);
  assert.equal(discoveryTargetAllowed('linux', { mock: {} }, false, allowed), false);
  assert.equal(discoveryTargetAllowed('linux', {}, true, allowed), false);
  assert.equal(discoveryTargetAllowed('mock', { mock: {} }, true, allowed), true);
});


test('malformed optional configuration disables all SSH discovery without throwing or logging the input', () => {
  for (const input of ['linux,192.0.2.1', 'linux,', 'linux,,backup', '"linux"', 'Linux Host']) {
    const warnings: string[] = [];
    const ids = discoveryAllowlist(input, message => warnings.push(message));
    assert.equal(ids.size, 0);
    assert.equal(discoveryTargetAllowed('linux', {}, false, ids), false);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /SSH discovery disabled: VMCC_DISCOVERY_SSH_TARGETS/);
    assert.ok(!warnings[0].includes(input));
  }
});
