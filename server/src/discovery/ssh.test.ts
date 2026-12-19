import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import ssh2 from 'ssh2';
import { linuxProviders } from './linux.js';

test('Linux collection works over loopback SSH and enforces channel output and timeout limits', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vmcc-discovery-ssh-'));
  process.env.VMCC_DATA_DIR = dir;
  const { SshTransport } = await import('../ssh.js');
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const server = new ssh2.Server({ hostKeys: [privateKey.export({ format: 'pem', type: 'pkcs1' })] }, client => {
    client.on('error', () => {});
    client.on('authentication', ctx => ctx.accept());
    client.on('ready', () => client.on('session', accept => {
      accept().on('exec', (acceptExec, _reject, info) => {
        const channel = acceptExec();
        const command = info.command;
        if (command === 'hold') return;
        if (command === 'large-output') channel.stderr.write('x'.repeat(100));
        else if (command === 'uname -sm') channel.write('Linux x86_64\n');
        else if (command.includes('systemctl list-units ')) channel.write('example.service loaded active running Example\n');
        else if (command.includes('systemctl list-unit-files ')) channel.write('example.service enabled\n');
        else { channel.exit(127); channel.end(); return; }
        channel.exit(0);
        channel.end();
      });
    }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const ssh = new SshTransport({ id: 'linux', name: 'Linux', host: '127.0.0.1', port: (server.address() as AddressInfo).port,
    username: 'fixture', authMethod: 'password', password: 'fixture', useSudo: true });
  t.after(async () => {
    ssh.dispose();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });
  const providers = linuxProviders(() => ssh);
  assert.equal((await providers.get('platform')!.run('linux'))?.[0].kind, 'platform');
  assert.equal((await providers.get('systemd')!.run('linux'))?.[0].nativeKey, 'example.service');
  await assert.rejects(ssh.exec(['large-output'], { maxOutputBytes: 32 }), /output exceeded/);
  await assert.rejects(ssh.exec(['hold'], { timeoutMs: 60 }), /timed out/);
  assert.equal((await ssh.exec(['uname', '-sm'])).stdout, 'Linux x86_64\n');
});
