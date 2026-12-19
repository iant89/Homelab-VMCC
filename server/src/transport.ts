export interface ExecResult {
  stdout: string;
  stderr: string;
  code: number | null;
}

export interface ExecOptions {
  timeoutMs?: number;
  /** Reject once combined stdout and stderr exceed this byte limit. */
  maxOutputBytes?: number;
  /** Prefix the command with `sudo -n` when the VM is configured for it. */
  sudo?: boolean;
}

export interface StreamHandle {
  close(): void;
  done: Promise<void>;
}

export interface ShellHandle {
  write(data: string | Buffer): void;
  resize(cols: number, rows: number): void;
  close(): void;
  onData(cb: (data: Buffer) => void): void;
  onClose(cb: () => void): void;
}

/** A command channel to one VM. Commands are always argv arrays, never free-form strings. */
export interface Transport {
  exec(argv: string[], opts?: ExecOptions): Promise<ExecResult>;
  stream(argv: string[], onData: (chunk: string) => void, opts?: ExecOptions): Promise<StreamHandle>;
  shell(size: { cols: number; rows: number }): Promise<ShellHandle>;
  dispose(): void;
}

/** Quote a single argument for a POSIX shell. */
export function quoteArg(a: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(a)) return a;
  return `'${a.replace(/'/g, `'\\''`)}'`;
}

export function buildCommand(argv: string[], sudo?: boolean): string {
  if (!argv.length) throw new Error('empty command');
  return [...(sudo ? ['sudo', '-n'] : []), ...argv].map(quoteArg).join(' ');
}
