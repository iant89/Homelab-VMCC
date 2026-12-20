import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { approvedProbeUrls, createEndpointProbe, probeHead } from './endpoint-probe.js';

test('only exact approved private IPv4 URLs reach the probe and duplicate tests are bounded', async () => {
  const approved = 'http://192.168.2.5:8080/status';
  const invalid = ['http://127.0.0.1/status', 'http://169.254.169.254/', 'https://example.test/',
    'http://192.168.2.5/status?state=x', 'http://192.168.2.5/status#fragment'];
  for (const url of invalid) assert.equal(approvedProbeUrls(`${approved},${url}`, () => {}).size, 0);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const calls: string[] = [];
  const check = createEndpointProbe(approvedProbeUrls(approved), async url => {
    calls.push(url.href);
    await held;
    return { outcome: 'responded', statusCode: 200 };
  });
  for (const url of [...invalid, `${approved}/other`, approved.replace('8080', '8081')]) {
    assert.deepEqual(await check(url), { outcome: 'not_approved' });
  }
  const running = check(approved);
  assert.deepEqual(await check(approved), { outcome: 'busy' });
  release();
  assert.deepEqual(await running, { outcome: 'responded', statusCode: 200 });
  assert.deepEqual(calls, [approved]);
});

test('HEAD probe reports a redirect without following it and times out on a silent endpoint', async t => {
  const seen: string[] = [];
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    if (req.url === '/silent') return;
    res.writeHead(302, { Location: '/must-not-follow', Server: 'nginx/1.25 (private detail)' }).end();
  }).listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  assert.deepEqual(await probeHead(new URL(`${base}/redirect`)), { outcome: 'redirect', statusCode: 302 });
  assert.deepEqual(await probeHead(new URL(`${base}/redirect`), 4000, true), { outcome: 'redirect', statusCode: 302, serverHint: 'nginx' });
  assert.deepEqual(await probeHead(new URL(`${base}/silent`), 100), { outcome: 'timeout' });
  assert.deepEqual(seen, ['HEAD /redirect', 'HEAD /redirect', 'HEAD /silent']);
});
