import assert from 'node:assert/strict';
import { test } from 'node:test';
import { discoveryAllowlist, discoveryTargetAllowed } from './targets.js';

test('SSH discovery is default-deny and demo mode cannot authorize real targets', () => {
  assert.equal(discoveryAllowlist(undefined).size, 0);
  assert.throws(() => discoveryAllowlist('linux,192.0.2.1'), /VM IDs/);
  assert.throws(() => discoveryAllowlist('linux,'), /VM IDs/);
  const allowed = discoveryAllowlist('linux, backup,linux');
  assert.equal(discoveryTargetAllowed('linux', {}, false, allowed), true);
  assert.equal(discoveryTargetAllowed('other', {}, false, allowed), false);
  assert.equal(discoveryTargetAllowed('linux', undefined, false, allowed), false);
  assert.equal(discoveryTargetAllowed('linux', { mock: {} }, false, allowed), false);
  assert.equal(discoveryTargetAllowed('linux', {}, true, allowed), false);
  assert.equal(discoveryTargetAllowed('mock', { mock: {} }, true, allowed), true);
});
