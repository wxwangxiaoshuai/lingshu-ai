import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const MAX_SCAN_DEPTH = 5;
export const MAX_SCAN_FILES = 2_000;

const MAC_FORBIDDEN_ROOTS = new Set([
  '/',
  '/System',
  '/Library',
  '/Applications',
  '/Users',
  '/private',
  '/etc',
  '/var',
]);

const EXT_TO_MIME: Readonly<Record<string, string>> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
};

const IGNORED_EXTS = new Set(['.tmp', '.part', '.crdownload', '.download', '.swp', '.ds_store']);

/** 按文件名扩展名解析 932 支持的媒体 MIME 类型 */
export function resolveMimeByExtension(fileName: string): string | null {
  const ext = path.extname(fileName).toLowerCase();
  return EXT_TO_MIME[ext] ?? null;
}

/** 静默过滤隐藏文件、临时下载文件与非媒体文件 */
export function isIgnoredSyncFileName(fileName: string): boolean {
  if (!fileName || fileName.startsWith('.') || fileName.startsWith('~$')) return true;
  const lower = fileName.toLowerCase();
  if (lower === 'thumbs.db' || lower === 'desktop.ini') return true;
  const ext = path.extname(lower);
  if (IGNORED_EXTS.has(ext)) return true;
  return !resolveMimeByExtension(fileName);
}

/** 校验待授权目录是否安全且不与已有白名单父子重叠（BR-01 安全红线） */
export async function validateAuthorizableFolder(
  candidatePath: string,
  existingRealRoots: readonly string[],
): Promise<{ readonly ok: true; readonly realPath: string } | { readonly ok: false; readonly reasonZh: string }> {
  const realPath = await fs.realpath(candidatePath).catch(() => null);
  if (!realPath) return { ok: false, reasonZh: '文件夹不存在或无法访问，请重新选择' };

  const stat = await fs.stat(realPath).catch(() => null);
  if (!stat?.isDirectory()) return { ok: false, reasonZh: '请选择文件夹而不是单个文件' };

  const normalized = path.resolve(realPath);
  const home = path.resolve(os.homedir());
  const parsed = path.parse(normalized);

  if (normalized === parsed.root || normalized === home) {
    return {
      ok: false,
      reasonZh: '为保护电脑隐私，暂不支持授权整个磁盘或用户主目录，请选择具体素材文件夹',
    };
  }
  if (process.platform === 'darwin' && MAC_FORBIDDEN_ROOTS.has(normalized)) {
    return { ok: false, reasonZh: '不支持授权系统目录，请选择门店实拍文件夹' };
  }
  if (process.platform === 'win32') {
    const lower = normalized.toLowerCase();
    if (/^[a-z]:\\(windows|program files|program files \(x86\)|programdata)(\\|$)/.test(lower)) {
      return { ok: false, reasonZh: '不支持授权系统目录，请选择门店实拍文件夹' };
    }
  }

  for (const existing of existingRealRoots) {
    const relA = path.relative(existing, normalized);
    const relB = path.relative(normalized, existing);
    const isSubOfExisting = relA === '' || (!relA.startsWith('..') && !path.isAbsolute(relA));
    const isParentOfExisting = relB === '' || (!relB.startsWith('..') && !path.isAbsolute(relB));
    if (isSubOfExisting || isParentOfExisting) {
      return { ok: false, reasonZh: '该目录与已授权目录存在包含关系，请勿重复添加' };
    }
  }

  return { ok: true, realPath: normalized };
}

/** 扫描/读取前强制校验真实路径仍在授权根目录下（严禁跟随符号链接越界） */
export async function assertWithinAuthorizedRoot(
  authorizedRealRoot: string,
  targetPath: string,
): Promise<string | null> {
  const realTarget = await fs.realpath(targetPath).catch(() => null);
  if (!realTarget) return null;
  const rel = path.relative(authorizedRealRoot, realTarget);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  return realTarget;
}

/** 校验拖入项为常规文件（拒绝目录与符号链接） */
export async function validateDroppedRegularFile(filePath: string): Promise<string | null> {
  const lst = await fs.lstat(filePath).catch(() => null);
  if (!lst || lst.isSymbolicLink() || !lst.isFile()) return null;
  const real = await fs.realpath(filePath).catch(() => null);
  return real;
}

/** 批量窗口写稳防抖：老文件（mtime 距今 >= 10s）免等，新近写入文件统一一次 1.5s 窗口批量复核 */
export async function filterStableFilesBatch(
  filePaths: readonly string[],
  nowMs = Date.now(),
  intervalMs = 1_500,
): Promise<{ readonly stable: readonly string[]; readonly pendingRetry: readonly string[] }> {
  const stable: string[] = [];
  const candidates: Array<{ path: string; size: number; mtimeMs: number }> = [];
  const pendingRetry: string[] = [];

  for (const filePath of filePaths) {
    const first = await fs.stat(filePath).catch(() => null);
    if (!first || !first.isFile() || first.size <= 0) {
      pendingRetry.push(filePath);
      continue;
    }
    if (nowMs - first.mtimeMs >= 10_000) {
      stable.push(filePath);
    } else {
      candidates.push({ path: filePath, size: first.size, mtimeMs: first.mtimeMs });
    }
  }

  if (candidates.length > 0) {
    await new Promise((r) => setTimeout(r, intervalMs));
    await Promise.all(
      candidates.map(async (c) => {
        const second = await fs.stat(c.path).catch(() => null);
        if (second?.isFile() && second.size === c.size && second.mtimeMs === c.mtimeMs) {
          stable.push(c.path);
        } else {
          pendingRetry.push(c.path);
        }
      }),
    );
  }
  return { stable, pendingRetry };
}

/** 将本机绝对路径转换为脱敏人话位置提示（严禁回传原始绝对路径） */
export function buildSafeLocationHint(realPath: string, desktopDir: string): string {
  const base = path.basename(realPath);
  const relDesktop = path.relative(desktopDir, realPath);
  if (relDesktop === '' || (!relDesktop.startsWith('..') && !path.isAbsolute(relDesktop))) {
    const parts = relDesktop.split(path.sep).filter(Boolean);
    return parts.length > 0 ? `电脑桌面 → ${parts.join(' → ')}` : '电脑桌面';
  }
  const parent = path.basename(path.dirname(realPath));
  return parent ? `本机文件夹 → ${parent} → ${base}` : `本机文件夹 → ${base}`;
}
