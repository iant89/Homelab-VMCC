import assert from 'node:assert/strict';
import { test } from 'node:test';
import { linuxProviders } from './linux.js';

test('Linux providers use fixed read-only commands and omit raw descriptions', async () => {
  const commands: string[][] = [];
  const providers = linuxProviders(target => {
    assert.equal(target, 'registered-target');
    return { async exec(argv, opts) {
      commands.push(argv);
      assert.equal(opts?.sudo, false);
      assert.equal(opts.timeoutMs, 10_000);
      assert.ok(opts.maxOutputBytes);
      const stdout = argv[0] === 'uname' ? 'Linux x86_64\n' : argv.includes('list-units')
        ? 'example.service loaded active running raw description\n' : 'example.service enabled\nother.service disabled\n';
      return { stdout, stderr: '', code: 0 };
    } };
  });
  assert.deepEqual(await providers.get('platform')!.run('registered-target'), [
    { kind: 'platform', nativeKey: 'host', detected: { os: 'linux', architecture: 'x86_64' } },
  ]);
  const units = await providers.get('systemd')!.run('registered-target');
  assert.deepEqual(units?.map(unit => unit.nativeKey), ['example.service', 'other.service']);
  assert.doesNotMatch(JSON.stringify(units), /raw description/);
  assert.deepEqual(commands.map(argv => argv[0] === 'uname' ? argv : argv.slice(3, 5)), [
    ['uname', '-sm'], ['systemctl', 'list-units'], ['systemctl', 'list-unit-files'],
  ]);
});

test('provider rejects unsupported platforms, oversized output and nonzero exit even with stdout', async () => {
  const outputs = [
    { stdout: 'FreeBSD x86_64', stderr: '', code: 0 },
    { stdout: 'Linux x86_64', stderr: 'x'.repeat(256), code: 0 },
    { stdout: 'example.service loaded active running example', stderr: '', code: 1 },
  ];
  const providers = linuxProviders(() => ({ exec: async () => outputs.shift()! }));
  await assert.rejects(providers.get('platform')!.run('target'), /Unsupported/);
  await assert.rejects(providers.get('platform')!.run('target'), /output limit/);
  await assert.rejects(providers.get('systemd')!.run('target'), /failed/);
  assert.equal(outputs.length, 0);
});
