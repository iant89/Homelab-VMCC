import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './store.js';

export type CredentialAuthMethod = 'key' | 'password' | 'agent';

export interface CredentialInput {
  name: string;
  username: string;
  authMethod: CredentialAuthMethod;
  privateKeyPath?: string;
  password?: string;
  passphrase?: string;
}

export interface CredentialRecord extends CredentialInput {
  id: string;
  createdAt: string;
}

export interface CredentialSummary extends Omit<CredentialRecord, 'password' | 'passphrase'> {
  hasPassword: boolean;
  hasPassphrase: boolean;
}

interface VaultData { credentials: CredentialRecord[] }
interface EncryptedEnvelope { version: 1; iv: string; tag: string; data: string }

const KEY_ENV = 'VMCC_VAULT_KEY';

/** AES-GCM encrypted credential storage. The vault key can be supplied out-of-band via env. */
export class CredentialVault {
  private readonly file: string;
  private key: Buffer;
  private data: VaultData;

  constructor(dataDir = DATA_DIR, envKey = process.env[KEY_ENV]) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.file = path.join(dataDir, 'credentials.vault');
    const keyFile = path.join(dataDir, 'credentials.key');
    const vaultExists = fs.existsSync(this.file);
    if (vaultExists) { try { fs.chmodSync(this.file, 0o600); } catch { /* platform may not support POSIX mode bits */ } }
    const configuredKey = this.parseEnvKey(envKey);
    if (configuredKey) {
      this.key = configuredKey;
      if (!vaultExists) {
        this.data = { credentials: [] };
        this.flush();
      } else {
        try { this.data = this.decryptFile(configuredKey); }
        catch (envError) {
          if (!fs.existsSync(keyFile)) throw envError;
          const previousKey = this.loadLocalKey(dataDir);
          try { this.data = this.decryptFile(previousKey); }
          catch { throw envError; }
          this.key = configuredKey;
          this.flush();
          fs.unlinkSync(keyFile);
        }
      }
    } else {
      this.key = this.loadLocalKey(dataDir);
      this.data = vaultExists ? this.decryptFile(this.key) : { credentials: [] };
      if (!vaultExists) this.flush();
    }
  }

  list(): CredentialSummary[] {
    return this.data.credentials.map(({ password, passphrase, ...record }) => ({
      ...record, hasPassword: !!password, hasPassphrase: !!passphrase,
    })).sort((a, b) => a.name.localeCompare(b.name));
  }

  get(id: string): CredentialRecord | undefined {
    return this.data.credentials.find(credential => credential.id === id);
  }

  create(input: CredentialInput): CredentialSummary {
    const record: CredentialRecord = { ...input, id: crypto.randomUUID(), createdAt: new Date().toISOString() };
    this.data.credentials.push(record);
    this.flush();
    return this.summary(record);
  }

  remove(id: string): boolean {
    const index = this.data.credentials.findIndex(credential => credential.id === id);
    if (index < 0) return false;
    this.data.credentials.splice(index, 1);
    this.flush();
    return true;
  }

  private summary({ password, passphrase, ...record }: CredentialRecord): CredentialSummary {
    return { ...record, hasPassword: !!password, hasPassphrase: !!passphrase };
  }

  private parseEnvKey(envKey?: string): Buffer | undefined {
    if (!envKey) return undefined;
    if (!/^[a-fA-F0-9]{64}$/.test(envKey)) throw new Error(`${KEY_ENV} must be a 64-character hex key (generate one with: openssl rand -hex 32)`);
    return Buffer.from(envKey, 'hex');
  }

  private loadLocalKey(dataDir: string): Buffer {
    const keyFile = path.join(dataDir, 'credentials.key');
    if (fs.existsSync(keyFile)) {
      const key = fs.readFileSync(keyFile);
      if (key.length !== 32) throw new Error(`Invalid credential vault key at ${keyFile}`);
      try { fs.chmodSync(keyFile, 0o600); } catch { /* platform may not support POSIX mode bits */ }
      return key;
    }
    const key = crypto.randomBytes(32);
    fs.writeFileSync(keyFile, key, { flag: 'wx', mode: 0o600 });
    return key;
  }

  private decryptFile(key: Buffer = this.key): VaultData {
    let envelope: EncryptedEnvelope;
    try {
      envelope = JSON.parse(fs.readFileSync(this.file, 'utf8')) as EncryptedEnvelope;
      if (envelope.version !== 1) throw new Error('unsupported vault version');
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'));
      decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
      const decrypted = Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()]);
      const value = JSON.parse(decrypted.toString('utf8')) as VaultData;
      if (!value || !Array.isArray(value.credentials)) throw new Error('invalid vault contents');
      return value;
    } catch (error) {
      throw new Error(`Cannot open SSH credential vault. Check ${KEY_ENV} or restore credentials.key with credentials.vault.`, { cause: error });
    }
  }

  private flush(): void {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(this.data), 'utf8'), cipher.final()]);
    const envelope: EncryptedEnvelope = {
      version: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: encrypted.toString('base64'),
    };
    const temporary = `${this.file}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(envelope), { mode: 0o600 });
    fs.renameSync(temporary, this.file);
  }
}

export const credentialVault = new CredentialVault();
