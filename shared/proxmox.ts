export interface ProxmoxConnectionInput {
  name: string;
  url: string;
  tokenId: string;
  tokenSecret?: string;
  verifyTls: boolean;
}

export interface ProxmoxConnection extends Omit<ProxmoxConnectionInput, 'tokenSecret'> {
  id: string;
  hasTokenSecret: boolean;
}

export interface ProxmoxGuest {
  connectionId: string;
  connectionName: string;
  node: string;
  vmid: number;
  type: 'qemu' | 'lxc';
  name: string;
  status: 'running' | 'stopped' | string;
  cpus?: number;
  maxmem?: number;
  maxdisk?: number;
}

export interface ProxmoxGuestIpResult {
  addresses: string[];
  source: 'qemu-guest-agent' | 'lxc-host';
  warning?: 'guest-agent-unavailable' | 'no-addresses-reported' | 'interface-query-unavailable';
}
