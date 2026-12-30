import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  assertWithinAuthorizedRoot,
  isIgnoredSyncFileName,
  MAX_SCAN_DEPTH,
  MAX_SCAN_FILES,
  resolveMimeByExtension,
} from './path-guard.js';

export interface ScannedCandidateFile {
  readonly filePath: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly mtimeMs: number;
  /** 一级子目录名称（自动作为 932 素材标签线索，根目录下文件为空） */
  readonly subFolderTag?: string;
}

export interface StageOneScanResult {
  readonly allCandidates: readonly ScannedCandidateFile[];
  readonly recent30dCount: number;
  readonly recent30dBytes: number;
  readonly totalBytes: number;
  readonly truncated: boolean;
  /** 921：预览阶段顺带统计 > 20 MB 或 HEIC/HEIF 图片数（零额外 I/O） */
  readonly oversizeOrHeicImageCount: number;
}

/**
 * 阶段 1 只读快速扫描（仅 readdir + stat，零哈希 I/O，满足 NFR-01 ≤2s 弹出首次预览 Modal）
 */
export async function scanFolderStageOne(
  authorizedRealRoot: string,
  nowMs = Date.now(),
): Promise<StageOneScanResult> {
  const candidates: ScannedCandidateFile[] = [];
  let truncated = false;

  async function walk(dirPath: string, depth: number, topSubFolder?: string): Promise<void> {
    if (depth > MAX_SCAN_DEPTH || candidates.length >= MAX_SCAN_FILES) {
      if (candidates.length >= MAX_SCAN_FILES) truncated = true;
      return;
    }
    const entries = await fsp.readdir(dirPath, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (candidates.length >= MAX_SCAN_FILES) {
        truncated = true;
        return;
      }
      if (entry.name.startsWith('.')) continue;
      const fullPath = path.join(dirPath, entry.name);
      const safeReal = await assertWithinAuthorizedRoot(authorizedRealRoot, fullPath);
      if (!safeReal) continue;

      if (entry.isDirectory()) {
        const nextTag = depth === 0 ? entry.name.slice(0, 30) : topSubFolder;
        await walk(safeReal, depth + 1, nextTag);
        continue;
      }
      if (!entry.isFile() || isIgnoredSyncFileName(entry.name)) continue;
      const mimeType = resolveMimeByExtension(entry.name);
      if (!mimeType) continue;
      const st = await fsp.stat(safeReal).catch(() => null);
      if (!st || !st.isFile() || st.size <= 0) continue;
      candidates.push({
        filePath: safeReal,
        fileName: entry.name,
        mimeType,
        sizeBytes: st.size,
        mtimeMs: st.mtimeMs,
        subFolderTag: topSubFolder,
      });
    }
  }

  await walk(authorizedRealRoot, 0, undefined);
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const cutoff30d = nowMs - 30 * 86_400_000;
  const imageMaxBytes = 20 * 1024 * 1024;
  let recent30dCount = 0;
  let recent30dBytes = 0;
  let totalBytes = 0;
  let oversizeOrHeicImageCount = 0;
  for (const c of candidates) {
    totalBytes += c.sizeBytes;
    if (c.mtimeMs >= cutoff30d) {
      recent30dCount += 1;
      recent30dBytes += c.sizeBytes;
    }
    if (c.mimeType === 'image/heic' || c.mimeType === 'image/heif' || (c.mimeType.startsWith('image/') && c.sizeBytes > imageMaxBytes)) {
      oversizeOrHeicImageCount += 1;
    }
  }
  return { allCandidates: candidates, recent30dCount, recent30dBytes, totalBytes, truncated, oversizeOrHeicImageCount };
}

/** 流式计算文件 SHA-256（不将大视频一次性读入内存） */
export async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}
