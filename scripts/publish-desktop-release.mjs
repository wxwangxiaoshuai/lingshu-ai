#!/usr/bin/env node
/**
 * 畅营家桌面执行端发布脚本（零新增第三方依赖）：
 * 1) 扫描打包输出目录（默认 apps/desktop-agent/release），匹配 macOS arm64/x64 (.dmg) 与 Windows x64 (.exe)
 * 2) 流式计算各安装包字节数与 SHA-256，生成符合 DesktopReleaseManifestSchema 的 latest.json
 * 3) 非 --dry-run 时通过腾讯云 COS V5 签名上传安装包（长缓存）与 latest.json（60s 短缓存）
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TARGET_SPECS = [
  { target: 'macos-arm64', label: 'macOS（Apple 芯片）', match: (n) => /-arm64\.dmg$/i.test(n) },
  { target: 'macos-x64', label: 'macOS（Intel 芯片）', match: (n) => /-x64\.dmg$/i.test(n) },
  { target: 'windows-x64', label: 'Windows（64 位）', match: (n) => /-x64\.exe$/i.test(n) },
];

export function parseCliArgs(argv) {
  const opts = {
    dir: 'apps/desktop-agent/release',
    version: '',
    baseUrl: process.env.DESKTOP_RELEASE_BASE_URL || 'https://cdn.cyjhub.com/desktop-releases',
    prefix: 'desktop-releases',
    notes: '',
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--dir' && argv[i + 1]) opts.dir = argv[++i];
    else if (arg === '--version' && argv[i + 1]) opts.version = argv[++i];
    else if (arg === '--base-url' && argv[i + 1]) opts.baseUrl = argv[++i];
    else if (arg === '--prefix' && argv[i + 1]) opts.prefix = argv[++i];
    else if (arg === '--notes' && argv[i + 1]) opts.notes = argv[++i];
  }
  opts.baseUrl = opts.baseUrl.replace(/\/+$/, '');
  opts.prefix = opts.prefix.replace(/^\/+|\/+$/g, '');
  return opts;
}

async function computeFileSha256AndSize(filePath) {
  const stat = await fsp.stat(filePath);
  const hash = crypto.createHash('sha256');
  await new Promise((resolve, reject) => {
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', resolve);
  });
  return { sizeBytes: stat.size, sha256: hash.digest('hex') };
}

/** 扫描本地产物目录并构建标准 DesktopReleaseManifest */
export async function buildReleaseManifest({ dir, version, baseUrl, notes, now = new Date() }) {
  const resolvedDir = path.resolve(dir);
  const entries = await fsp.readdir(resolvedDir);
  const normalizedBaseUrl = baseUrl.replace(/\/+$/, '');
  const artifacts = [];
  const filesToUpload = [];

  for (const spec of TARGET_SPECS) {
    const matched = entries.find((name) => spec.match(name));
    if (!matched) continue;
    const fullPath = path.join(resolvedDir, matched);
    const { sizeBytes, sha256 } = await computeFileSha256AndSize(fullPath);
    artifacts.push({
      target: spec.target,
      label: spec.label,
      fileName: matched,
      downloadUrl: `${normalizedBaseUrl}/v${version}/${encodeURIComponent(matched)}`,
      sizeBytes,
      sha256,
    });
    filesToUpload.push({ target: spec.target, fileName: matched, fullPath, sizeBytes });
  }

  if (artifacts.length === 0) {
    throw new Error(`未在目录 ${resolvedDir} 中找到任何桌面端安装包（*-arm64.dmg / *-x64.dmg / *-x64.exe）`);
  }

  const manifest = {
    version,
    publishedAt: now.toISOString(),
    ...(notes ? { releaseNotes: notes } : {}),
    artifacts,
  };
  return { manifest, filesToUpload };
}

function hmacSha1Hex(key, content) {
  return crypto.createHmac('sha1', key).update(content).digest('hex');
}

function buildCosAuthorization({ secretId, secretKey, method, objectKey, host, expiresSeconds = 600 }) {
  const nowSec = Math.floor(Date.now() / 1000);
  const keyTime = `${nowSec};${nowSec + expiresSeconds}`;
  const signKey = hmacSha1Hex(secretKey, keyTime);
  const httpString = `${method.toLowerCase()}\n/${objectKey}\n\nhost=${encodeURIComponent(host)}\n`;
  const stringToSign = `sha1\n${keyTime}\n${crypto.createHash('sha1').update(httpString).digest('hex')}\n`;
  const signature = hmacSha1Hex(signKey, stringToSign);
  return [
    'q-sign-algorithm=sha1',
    `q-ak=${secretId}`,
    `q-sign-time=${keyTime}`,
    `q-key-time=${keyTime}`,
    'q-header-list=host',
    'q-url-param-list=',
    `q-signature=${signature}`,
  ].join('&');
}

async function uploadToCos({ secretId, secretKey, bucket, region, objectKey, body, contentType, cacheControl }) {
  const host = `${bucket}.cos.${region}.myqcloud.com`;
  const authorization = buildCosAuthorization({ secretId, secretKey, method: 'PUT', objectKey, host });
  const res = await fetch(`https://${host}/${objectKey}`, {
    method: 'PUT',
    headers: {
      Host: host,
      Authorization: authorization,
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
      'Content-Length': String(Buffer.byteLength(body)),
    },
    body,
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`上传 COS 失败 (${res.status}) ${objectKey}: ${errText.slice(0, 200)}`);
  }
}

async function resolveDefaultVersion() {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const pkgRaw = await fsp.readFile(path.join(rootDir, 'apps/desktop-agent/package.json'), 'utf8');
  return JSON.parse(pkgRaw).version;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const version = opts.version || (await resolveDefaultVersion());
  const { manifest, filesToUpload } = await buildReleaseManifest({
    dir: opts.dir,
    version,
    baseUrl: opts.baseUrl,
    notes: opts.notes,
  });

  const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
  const manifestPath = path.join(path.resolve(opts.dir), 'latest.json');
  await fsp.writeFile(manifestPath, manifestJson, 'utf8');

  if (opts.dryRun) {
    process.stdout.write(`[dry-run] 已生成发布清单：${manifestPath}\n${manifestJson}`);
    return;
  }

  const secretId = process.env.TENCENT_COS_SECRET_ID || process.env.COS_SECRET_ID;
  const secretKey = process.env.TENCENT_COS_SECRET_KEY || process.env.COS_SECRET_KEY;
  const bucket = process.env.TENCENT_COS_BUCKET || process.env.COS_BUCKET;
  const region = process.env.TENCENT_COS_REGION || process.env.COS_REGION;
  if (!secretId || !secretKey || !bucket || !region) {
    throw new Error('缺少腾讯云 COS 上传凭证，请配置 TENCENT_COS_SECRET_ID / KEY / BUCKET / REGION 或使用 --dry-run');
  }

  for (const file of filesToUpload) {
    const objectKey = `${opts.prefix}/v${version}/${file.fileName}`;
    const body = await fsp.readFile(file.fullPath);
    await uploadToCos({
      secretId,
      secretKey,
      bucket,
      region,
      objectKey,
      body,
      contentType: 'application/octet-stream',
      cacheControl: 'public, max-age=31536000, immutable',
    });
    process.stdout.write(`[cos] 已上传 ${objectKey} (${file.sizeBytes} bytes)\n`);
  }

  const manifestKey = `${opts.prefix}/latest.json`;
  await uploadToCos({
    secretId,
    secretKey,
    bucket,
    region,
    objectKey: manifestKey,
    body: Buffer.from(manifestJson, 'utf8'),
    contentType: 'application/json; charset=utf-8',
    cacheControl: 'public, max-age=60',
  });
  process.stdout.write(`[cos] 已更新发布清单 ${manifestKey} (v${version})\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  });
}
