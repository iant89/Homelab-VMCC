import type { ServiceUrlConfig, UrlSource, UrlTemplate, VmConfig } from '../../shared/types.js';

export interface ResolvedUrl {
  url?: string;
  source: UrlSource;
  config?: ServiceUrlConfig;
  error?: string;
}

const hasFields = (c?: ServiceUrlConfig) => !!c && !!(c.urlOverride || c.port || c.host || c.path || c.protocol);

/** Build and validate a URL from a config. Throws on invalid input. */
export function buildUrl(cfg: ServiceUrlConfig, defaultHost: string): string {
  let u: URL;
  if (cfg.urlOverride?.trim()) {
    u = new URL(cfg.urlOverride.trim());
  } else {
    const host = (cfg.host?.trim() || defaultHost).trim();
    if (!host || /[\s/?#@]/.test(host)) throw new Error(`Invalid hostname: ${host}`);
    const proto = cfg.protocol ?? 'http';
    const hostPart = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host; // bare IPv6
    u = new URL(`${proto}://${hostPart}`);
    if (cfg.port !== undefined) {
      if (!Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535) throw new Error(`Invalid port: ${cfg.port}`);
      u.port = String(cfg.port);
    }
    if (cfg.path) u.pathname = cfg.path.startsWith('/') ? cfg.path : `/${cfg.path}`;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Only http and https URLs are supported');
  if (u.username || u.password) throw new Error('URLs must not embed credentials');
  return u.toString();
}

/**
 * Precedence: per-service config → VM-specific template → global template for the service key.
 * The service URL is never derived from the display name.
 */
export function resolveServiceUrl(opts: { vm: VmConfig; serviceKey: string; serviceUrl?: ServiceUrlConfig; templates: UrlTemplate[] }): ResolvedUrl {
  const { vm, serviceKey, serviceUrl, templates } = opts;
  const vmTpl = templates.find((t) => t.serviceKey === serviceKey && t.vmId === vm.id);
  const globalTpl = templates.find((t) => t.serviceKey === serviceKey && !t.vmId);
  const layers: Array<[UrlSource, ServiceUrlConfig | undefined]> = [
    ['service', serviceUrl], ['vm-type', vmTpl?.config], ['type', globalTpl?.config],
  ];
  for (const [source, config] of layers) {
    if (!hasFields(config)) continue;
    try {
      return { url: buildUrl(config!, vm.serviceHost || vm.host), source, config };
    } catch (e) {
      return { source, config, error: (e as Error).message };
    }
  }
  return { source: 'none' };
}
