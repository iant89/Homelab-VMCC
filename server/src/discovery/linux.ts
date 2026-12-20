import { reconcileUnitLists } from '../systemd.js';
import type { Transport } from '../transport.js';
import { collectDiscoveryOutput as collect } from './collect.js';
import type { DiscoveryProvider } from './jobs.js';

export function linuxProviders(transportFor: (targetId: string) => Pick<Transport, 'exec'>,
  appliesTo: (targetId: string) => boolean = () => true): Map<string, DiscoveryProvider> {
  const systemctl = ['env', 'LC_ALL=C', 'TZ=UTC', 'systemctl'];
  const flags = ['--type=service', '--no-legend', '--no-pager', '--plain', '--full'];
  return new Map<string, DiscoveryProvider>([
    ['platform', {
      appliesTo,
      retryInterrupted: true,
      async run(targetId) {
        const output = await collect(transportFor(targetId), ['uname', '-sm'], 256);
        const match = /^Linux[ \t]+([A-Za-z0-9_.@:-]{1,64})$/.exec(output.trim());
        if (!match) throw new Error('Unsupported discovery platform');
        return [{ kind: 'platform', nativeKey: 'host', detected: { os: 'linux', architecture: match[1] } }];
      },
    }],
    ['systemd', {
      appliesTo,
      retryInterrupted: true,
      async run(targetId) {
        const transport = transportFor(targetId);
        const units = await collect(transport, [...systemctl, 'list-units', '--all', ...flags], 512 * 1024);
        const files = await collect(transport, [...systemctl, 'list-unit-files', ...flags], 512 * 1024);
        return reconcileUnitLists(units, files).map(unit => ({
          kind: 'systemd-service', nativeKey: unit.unitName,
          detected: { loadState: unit.loadState, activeState: unit.activeState, subState: unit.subState, enabledState: unit.enabledState },
        }));
      },
    }],
  ]);
}
