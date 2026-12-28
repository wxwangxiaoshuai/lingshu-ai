import fs from 'node:fs/promises';
import path from 'node:path';

export interface StoredDeviceCredentials {
  readonly deviceId: string;
  readonly deviceSecret: string;
  readonly tenantName: string;
  readonly storeName: string | null;
}

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

/**
 * 基于 Electron safeStorage 的设备长期凭证加密存储（明文密钥永不落纯文本盘）
 */
export function createDeviceCredentialStore(deps: {
  readonly userDataDir: string;
  readonly safeStorage: SafeStorageLike;
}) {
  const credPath = path.join(deps.userDataDir, 'device-credentials.enc');

  return {
    async load(): Promise<StoredDeviceCredentials | null> {
      try {
        const raw = await fs.readFile(credPath);
        if (!deps.safeStorage.isEncryptionAvailable()) {
          return null;
        }
        const plain = deps.safeStorage.decryptString(raw);
        const parsed = JSON.parse(plain) as Partial<StoredDeviceCredentials>;
        if (!parsed.deviceId || !parsed.deviceSecret) return null;
        return {
          deviceId: parsed.deviceId,
          deviceSecret: parsed.deviceSecret,
          tenantName: parsed.tenantName ?? '畅营家商家',
          storeName: parsed.storeName ?? null,
        };
      } catch {
        return null;
      }
    },

    async save(creds: StoredDeviceCredentials): Promise<void> {
      if (!deps.safeStorage.isEncryptionAvailable()) {
        throw new Error('SAFE_STORAGE_UNAVAILABLE');
      }
      await fs.mkdir(deps.userDataDir, { recursive: true });
      const encrypted = deps.safeStorage.encryptString(JSON.stringify(creds));
      await fs.writeFile(credPath, encrypted, { mode: 0o600 });
    },

    async clear(): Promise<void> {
      await fs.unlink(credPath).catch(() => {});
    },
  };
}

export type DeviceCredentialStore = ReturnType<typeof createDeviceCredentialStore>;
