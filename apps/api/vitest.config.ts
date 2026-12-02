import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/** 自动加载仓库根目录 .env 中的测试连接变量，未显式传入时默认开启本地真库集成测试 */
function loadRootEnv(): Record<string, string> {
  const rootEnvPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.env');
  const loaded: Record<string, string> = {};
  if (!fs.existsSync(rootEnvPath)) return loaded;
  for (const rawLine of fs.readFileSync(rootEnvPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim();
    if (!(key in process.env)) {
      loaded[key] = val;
    }
  }
  return loaded;
}

export default defineConfig({
  test: {
    env: loadRootEnv(),
  },
});
