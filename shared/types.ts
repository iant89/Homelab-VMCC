/** Types shared by the VM Control Center backend and frontend (type-only module). */

// ───────────────────────── VMs ─────────────────────────

export type VmConnectionState = 'online' | 'offline' | 'unknown';
export type SshAuthMethod = 'key' | 'password' | 'agent';

export interface CredentialSummary {
  id: string;
  name: string;
  username: string;
  authMethod: SshAuthMethod;
  privateKeyPath?: string;
  createdAt: string;
  hasPassword: boolean;
  hasPassphrase: boolean;
}

export interface CredentialInput {
  name: string;
  username: string;
  authMethod: SshAuthMethod;
  privateKeyPath?: string;
  password?: string;
  passphrase?: string;
}

export interface VmConfig {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  /** Reference to a reusable encrypted SSH credential entry. */
  credentialId?: string;
  authMethod: SshAuthMethod;
  privateKeyPath?: string;
  passphrase?: string;
  password?: string;
  /** Prefix mutating systemctl / journalctl commands with `sudo -n`. */
  useSudo: boolean;
  /** Hostname used when building service URLs. Defaults to `host`. */
  serviceHost?: string;
  description?: string;
  /** Simulated VM (demo mode). No network access is performed. */
  mock?: { profile: string; offline?: boolean; /** go offline this many ms after server start (demo) */ offlineAfterMs?: number };
}

export interface VmStatus {
  state: VmConnectionState;
  checkedAt?: string;
  lastOnlineAt?: string;
  error?: string;
}

/** VmConfig without secrets, plus runtime status. */
export interface VmSummary extends Omit<VmConfig, 'password' | 'passphrase'> {
  hasPassword: boolean;
  hasPassphrase: boolean;
  status: VmStatus;
  serviceCount: number;
  runningCount: number;
  failedCount: number;
}

export interface VmInput extends Partial<Omit<VmConfig, 'id'>> {
  id?: string;
  name: string;
  host: string;
  username: string;
}

// ───────────────────────── Services ─────────────────────────

export type EnabledState = string; // enabled | disabled | static | masked | indirect | generated | alias | unknown …

export interface ServiceUrlConfig {
  /** Full URL; when present it wins over every other field. */
  urlOverride?: string;
  protocol?: 'http' | 'https';
  /** Hostname or IP. Defaults to the VM's service host. */
  host?: string;
  port?: number;
  /** Optional path, e.g. `/admin`. */
  path?: string;
}

export type UrlSource = 'service' | 'vm-type' | 'type' | 'none';

export interface MonitoringPrefs {
  enabled: boolean;
  alertOnFailure: boolean;
}

/** User-defined metadata. Never touched by discovery. */
export interface ServiceUserMeta {
  displayName?: string;
  description?: string;
  url?: ServiceUrlConfig;
  tags: string[];
  notes?: string;
  monitoring: MonitoringPrefs;
}

export interface ServiceDiscoveryOrigin {
  jobId: string;
  resourceId: number;
  importedAt: string;
}

/** Persisted discovered state (separate from user metadata). */
export interface DiscoveredServiceRecord {
  id: string;
  vmId: string;
  unitName: string;
  description: string;
  loadState: string;
  activeState: string;
  subState: string;
  enabledState: EnabledState;
  available: boolean;
  discoveredAt: string;
  lastSeenAt: string;
  lastUpdatedAt: string;
  discoveryOrigin?: ServiceDiscoveryOrigin;
  importDefaults?: Pick<ServiceUserMeta, 'displayName' | 'notes'>;
}

/** API view of a service: discovered state merged with user metadata. */
export interface ManagedService {
  id: string; // `${vmId}:${unitName}`
  vmId: string;
  unitName: string;
  displayName: string;
  description: string;
  activeState: string;
  subState: string;
  enabledState: EnabledState;
  serviceUrl?: string;
  discoveredAt: string;
  lastUpdatedAt: string;
  tags: string[];
  notes?: string;

  // ── extensions ──
  loadState: string;
  /** false when the unit disappeared from the VM during the latest discovery. */
  available: boolean;
  lastSeenAt: string;
  serviceKey: string; // unit name without `.service` — used for URL templates
  category: string;
  systemdDescription: string;
  hasCustomDisplayName: boolean;
  urlConfig?: ServiceUrlConfig;
  urlSource: UrlSource;
  urlError?: string;
  monitoring: MonitoringPrefs;
  vmName: string;
  vmHost: string;
  vmState: VmConnectionState;
  discoveryOrigin?: ServiceDiscoveryOrigin;
}

export interface ServiceConfigUpdate {
  displayName?: string | null;
  description?: string | null;
  tags?: string[];
  notes?: string | null;
  monitoring?: Partial<MonitoringPrefs>;
  /** `null` clears the per-service URL configuration. */
  url?: ServiceUrlConfig | null;
}

export interface ServiceSummary {
  total: number;
  running: number;
  stopped: number;
  failed: number;
  enabled: number;
  disabled: number;
  unavailable: number;
  vmsTotal: number;
  vmsOnline: number;
  vmsUnreachable: number;
  lastDiscoveryAt?: string;
}

export type LifecycleOp = 'start' | 'stop' | 'restart' | 'enable' | 'disable';

export interface LifecycleResult {
  op: LifecycleOp;
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  /** Service state re-read from systemd after the operation. */
  service: ManagedService;
}

export interface ServiceMetrics {
  collectedAt: string;
  mainPid?: number;
  memoryBytes?: number;
  cpuPercent?: number;
  cpuAvailable: boolean;
  activeSince?: string;
  uptimeSeconds?: number;
  stateChangedAt?: string;
  restartCount?: number;
  tasks?: number;
}

export interface ServiceDependencies {
  requires: string[];
  wants: string[];
  after: string[];
  before: string[];
  conflicts: string[];
  requiredBy: string[];
  wantedBy: string[];
}

export const LOG_LINE_OPTIONS = [50, 100, 250, 500] as const;

export interface LogsResponse {
  lines: string[];
  requested: number;
  fetchedAt: string;
}

// ───────────────────────── Network tests ─────────────────────────

export type PingOutcome = 'success' | 'packet_loss' | 'host_unreachable' | 'dns_failure' | 'error';

export interface PingResult {
  outcome: PingOutcome;
  message: string;
  target: string;
  ip?: string;
  transmitted: number;
  received: number;
  lossPercent: number;
  minMs?: number;
  avgMs?: number;
  maxMs?: number;
  durationMs: number;
  /** How the probe was performed. `tcp` is a fallback when ICMP is unavailable. */
  method: 'icmp' | 'tcp' | 'simulated';
  testedAt: string;
}

export type ConnectionOutcome =
  | 'success'
  | 'http_error'
  | 'no_url'
  | 'refused'
  | 'timeout'
  | 'dns_failure'
  | 'tls_failure'
  | 'error';

export interface TestConnectionResult {
  outcome: ConnectionOutcome;
  message: string;
  endpoint?: string;
  statusCode?: number;
  statusText?: string;
  responseTimeMs?: number;
  tls: { applicable: boolean; valid?: boolean; error?: string; protocol?: string; issuer?: string; validTo?: string };
  testedAt: string;
}

// ───────────────────────── Settings ─────────────────────────

export interface UrlTemplate {
  id: string;
  /** Matches ManagedService.serviceKey, e.g. `jellyfin`. */
  serviceKey: string;
  /** When set, applies to that VM only (takes precedence over global templates). */
  vmId?: string;
  config: ServiceUrlConfig;
}

export interface AppSettings {
  refreshIntervalSec: number;
  urlTemplates: UrlTemplate[];
}

// ───────────────────────── Realtime ─────────────────────────

export interface Snapshot {
  services: ManagedService[];
  vms: VmSummary[];
  summary: ServiceSummary;
}

export interface ApiError {
  error: string;
  details?: unknown;
}
