import assert from 'node:assert/strict';
import { test } from 'node:test';
import { discoveryBrowserUrl } from '../../../shared/discovery-url.js';

test('discovery browser URLs are explicit canonical HTTP(S) URLs', () => {
  assert.equal(discoveryBrowserUrl(' HTTPS://EXAMPLE.test:443/status '), 'https://example.test/status');
  assert.equal(discoveryBrowserUrl('http://[::1]:8080/'), 'http://[::1]:8080/');
  for (const input of [
    '', '//example.test', 'example.test', 'https:/example.test', 'https:///example.test', '/local',
    'file:///etc/passwd', 'javascript:alert(1)', 'https://@example.test/', 'https://user:pass@example.test/',
    'https://example.test:65536/', 'https://example.test:0/', 'https://example.test\\other.test/',
    'https://example.test/with space', 'http://example.test/\npath',
  ]) assert.equal(discoveryBrowserUrl(input), null, input);
});
