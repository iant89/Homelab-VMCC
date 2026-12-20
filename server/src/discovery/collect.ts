import type { Transport } from '../transport.js';

export async function collectDiscoveryOutput(transport: Pick<Transport, 'exec'>, argv: string[], maxOutputBytes: number) {
  const result = await transport.exec(argv, { timeoutMs: 10_000, maxOutputBytes, sudo: false });
  if (result.code !== 0 || Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr) > maxOutputBytes) {
    throw new Error('Discovery command failed or exceeded its output limit');
  }
  return result.stdout;
}
