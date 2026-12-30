import { promises as fs } from 'node:fs';
import path from 'node:path';

export interface PendingTerminalReceipt {
  readonly executionId: string;
  readonly publishItemId?: string;
  readonly status: 'COMPLETED' | 'FAILED';
  readonly failureReason?: 'PRE_SUBMIT_ABORTED' | 'PLATFORM_REJECTED';
  readonly payload: Record<string, unknown>;
  readonly createdAtIso: string;
}

/**
 * 桌面端本地持久化未确认终态补报队列（P1-6 / P2-3）：
 * 覆盖 COMPLETED 与明确未发 FAILED，仅收到云端 ACK 后从本地队列移除。
 */
export class TerminalReceiptQueue {
  private readonly filePath: string;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(userDataDir: string) {
    this.filePath = path.join(userDataDir, 'viral-pending-receipts.json');
  }

  private async withWriteLock(fn: () => Promise<void>): Promise<void> {
    const next = this.writeChain.then(fn, fn);
    this.writeChain = next.catch(() => {});
    return next;
  }

  private async writeAtomic(items: readonly PendingTerminalReceipt[]): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(items, null, 2), 'utf8');
    await fs.rename(tmpPath, this.filePath);
  }

  async list(): Promise<PendingTerminalReceipt[]> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as PendingTerminalReceipt[]) : [];
    } catch {
      return [];
    }
  }

  async enqueue(receipt: PendingTerminalReceipt): Promise<void> {
    await this.withWriteLock(async () => {
      const items = await this.list();
      const filtered = items.filter((i) => i.executionId !== receipt.executionId);
      filtered.push(receipt);
      await this.writeAtomic(filtered);
    });
  }

  async acknowledge(executionId: string): Promise<void> {
    await this.withWriteLock(async () => {
      const items = await this.list();
      const next = items.filter((i) => i.executionId !== executionId);
      await this.writeAtomic(next);
    });
  }
}

/** 启动时清 os.tmpdir()/lingshu-exec-*、{userData}/tmp-viral/ 与 {userData}/preprocess-tmp/ 防止崩溃残留大视频 */
export async function cleanupDesktopTempDirsOnBoot(osTmpDir: string, userDataDir: string): Promise<void> {
  const viralTmp = path.join(userDataDir, 'tmp-viral');
  const preprocessTmp = path.join(userDataDir, 'preprocess-tmp');
  await Promise.all([
    fs.rm(viralTmp, { recursive: true, force: true }).catch(() => {}),
    fs.rm(preprocessTmp, { recursive: true, force: true }).catch(() => {}),
  ]);
  try {
    const entries = await fs.readdir(osTmpDir);
    await Promise.all(
      entries
        .filter((name) => name.startsWith('lingshu-exec-'))
        .map((name) => fs.rm(path.join(osTmpDir, name), { recursive: true, force: true }).catch(() => {})),
    );
  } catch {
    // 忽略目录读取失败
  }
}
