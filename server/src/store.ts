import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const DATA_DIR = process.env.VMCC_DATA_DIR ? path.resolve(process.env.VMCC_DATA_DIR) : path.join(root, 'data');

/** Tiny JSON-file store with debounced atomic writes. No database required. */
export class JsonStore<T> {
  private timer?: NodeJS.Timeout;
  readonly file: string;
  data: T;
  readonly existed: boolean;

  constructor(name: string, defaults: T) {
    this.file = path.join(DATA_DIR, name);
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    this.existed = fs.existsSync(this.file);
    let data = defaults;
    if (this.existed) {
      try {
        data = { ...defaults, ...JSON.parse(fs.readFileSync(this.file, 'utf8')) };
      } catch (e) {
        console.error(`[store] could not parse ${this.file}, using defaults:`, (e as Error).message);
        fs.copyFileSync(this.file, `${this.file}.corrupt-${Date.now()}`);
      }
    }
    this.data = data;
  }

  save(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 200);
  }

  flush(): void {
    clearTimeout(this.timer);
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}
