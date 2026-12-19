import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isValidUnit, parseListUnits, parseShow, parseSystemdTimestamp, journalArgv } from './systemd.js';
import { buildUrl, resolveServiceUrl } from './urls.js';
import { buildCommand } from './transport.js';
import type { VmConfig } from '../../shared/types.js';

const vm: VmConfig = { id: 'a', name: 'A', host: 'jupiter', port: 22, username: 'u', authMethod: 'agent', useSudo: false };

test('unit validation rejects injection attempts', () => {
  for (const ok of ['ssh.service', 'getty@tty1.service', 'docker.service', 'php8.2-fpm.service']) assert.ok(isValidUnit(ok), ok);
  for (const bad of ['', '-x.service', 'a b.service', 'a;rm -rf /.service', '$(id).service', 'a.service\nb', 'x', 'a.socket', '../x.service', 'a`id`.service', 1, null]) {
    assert.ok(!isValidUnit(bad), String(bad));
  }
});

test('commands are quoted', () => {
  assert.equal(buildCommand(['systemctl', 'start', '--', 'a.service'], false), 'systemctl start -- a.service');
  assert.equal(buildCommand(['echo', "it's; rm"]), "echo 'it'\\''s; rm'");
  assert.equal(buildCommand(['systemctl', 'stop'], true), 'sudo -n systemctl stop');
});

test('parsers', () => {
  const rows = parseListUnits('ssh.service loaded active running OpenBSD Secure Shell server\n● foo.service loaded failed failed Foo thing\n');
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[1], { unit: 'foo.service', load: 'loaded', active: 'failed', sub: 'failed', desc: 'Foo thing' });
  assert.deepEqual(parseShow('A=1\nB=x=y\n'), { A: '1', B: 'x=y' });
  assert.equal(parseSystemdTimestamp('Mon 2025-01-06 10:00:00 UTC'), Date.UTC(2025, 0, 6, 10));
  assert.equal(parseSystemdTimestamp('n/a'), undefined);
});

test('journal args are bounded', () => {
  assert.deepEqual(journalArgv('a.service', 99999, true).slice(0, 5), ['journalctl', '-u', 'a.service', '-n', '1000']);
  assert.throws(() => journalArgv('bad;x', 10, false));
});

test('url resolution never guesses from names', () => {
  assert.equal(resolveServiceUrl({ vm, serviceKey: 'jellyfin', templates: [] }).source, 'none');
  const tpl = (o: object) => ({ id: '1', serviceKey: 'jellyfin', config: o });
  const g = resolveServiceUrl({ vm, serviceKey: 'jellyfin', templates: [tpl({ port: 8096 })] });
  assert.equal(g.url, 'http://jupiter:8096/');
  const vmSpecific = resolveServiceUrl({ vm, serviceKey: 'jellyfin', templates: [tpl({ port: 8096 }), { ...tpl({ protocol: 'https', port: 9000, path: 'x' }), vmId: 'a' }] });
  assert.equal(vmSpecific.url, 'https://jupiter:9000/x');
  const svc = resolveServiceUrl({ vm, serviceKey: 'jellyfin', serviceUrl: { urlOverride: 'https://media.example.com/' }, templates: [tpl({ port: 1 })] });
  assert.equal(svc.url, 'https://media.example.com/');
  assert.equal(svc.source, 'service');
  assert.throws(() => buildUrl({ urlOverride: 'javascript:alert(1)' }, 'h'));
  assert.throws(() => buildUrl({ urlOverride: 'http://u:p@h/' }, 'h'));
  assert.throws(() => buildUrl({ port: 70000 }, 'h'));
  assert.ok(resolveServiceUrl({ vm, serviceKey: 'x', serviceUrl: { urlOverride: 'ftp://x' }, templates: [] }).error);
});
