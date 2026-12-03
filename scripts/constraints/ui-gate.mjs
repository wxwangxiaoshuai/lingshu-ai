/**
 * UI 门禁执行器：收集命中 → 与棘轮基线比对 → 输出错误。
 *
 * 棘轮基线（ui-baseline.json）记录存量页面每条规则的命中数：只允许减少，不允许新增。
 * 986 范围内文件的基线必须为 0；范围外存量页面按 T-15c 分批清零后基线随之删除。
 * 命令：
 *   node scripts/check-constraints.mjs                       常规检查
 *   node scripts/check-constraints.mjs --update-ui-baseline  下调基线（只许减少；新增文件或命中数变多会被拒绝）
 *   node scripts/check-constraints.mjs --init-ui-baseline    首次生成基线（已存在则拒绝）
 */
import fs from 'node:fs';
import path from 'node:path';
import { oversizeWarning, scanUiSource } from './ui-rules.mjs';

export const BASELINE_FILE = 'scripts/constraints/ui-baseline.json';
const SCAN_DIRS = ['apps/web-admin', 'apps/web-merchant', 'apps/desktop-agent', 'packages/ui/src'];
const SKIP_DIRS = new Set(['node_modules', 'dist', 'dist-ui-preview', 'public']);

function walkUi(dir, results = []) {
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkUi(full, results);
    else if (/\.(?:tsx?|css)$/.test(entry.name)) results.push(full);
  }
  return results;
}

/** U5：packages/ui 的 PascalCase 导出必须登记到管理端画廊 registry（T-14 落地前以基线兜住存量） */
export function collectGalleryViolations(root) {
  const indexPath = path.join(root, 'packages/ui/src/index.tsx');
  if (!fs.existsSync(indexPath)) return [];
  const source = fs.readFileSync(indexPath, 'utf8');
  const exported = new Set();
  for (const m of source.matchAll(/export\s+(?:function|const)\s+([A-Z]\w*)/g)) exported.add(m[1]);
  for (const m of source.matchAll(/export\s*\{([^}]+)\}/g)) {
    for (const name of m[1].split(',')) {
      const id = name.replace(/\btype\b/, '').split(/\s+as\s+/).pop().trim();
      if (/^[A-Z]\w*$/.test(id) && !/^type\s/.test(name.trim())) exported.add(id);
    }
  }
  const registryPath = path.join(root, 'apps/web-admin/src/gallery/registry.ts');
  const registry = fs.existsSync(registryPath) ? fs.readFileSync(registryPath, 'utf8') : '';
  return [...exported]
    .filter((name) => !new RegExp(`['"\`]${name}['"\`]`).test(registry))
    .map((name) => ({
      file: 'packages/ui/src/index.tsx',
      rule: 'U5-gallery',
      line: 1,
      snippet: name,
      hint: '新增导出必须登记到 apps/web-admin/src/gallery/registry.ts（covers 或 exempt 并写明理由）',
    }));
}

export function collectUiViolations(root) {
  const violations = [];
  const warnings = [];
  for (const dir of SCAN_DIRS) {
    for (const file of walkUi(path.join(root, dir))) {
      const rel = path.relative(root, file).replace(/\\/g, '/');
      const text = fs.readFileSync(file, 'utf8');
      for (const hit of scanUiSource(rel, text)) violations.push({ file: rel, ...hit });
      const warn = oversizeWarning(rel, text);
      if (warn && !rel.endsWith('.test.tsx') && !rel.endsWith('.test.ts')) warnings.push(warn);
    }
  }
  violations.push(...collectGalleryViolations(root));
  return { violations, warnings };
}

/** 汇总为 { 文件: { 规则: 次数 } } */
export function countByFileRule(violations) {
  const counts = {};
  for (const v of violations) {
    counts[v.file] ??= {};
    counts[v.file][v.rule] = (counts[v.file][v.rule] ?? 0) + 1;
  }
  return counts;
}

export function readBaseline(root) {
  const file = path.join(root, BASELINE_FILE);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

/** 与基线比对：返回错误数组与「可下调」提示 */
export function evaluateAgainstBaseline(violations, baseline) {
  const errors = [];
  const hints = [];
  const counts = countByFileRule(violations);
  const base = baseline ?? {};
  const reported = new Set();
  for (const v of violations) {
    const allowed = base[v.file]?.[v.rule] ?? 0;
    const actual = counts[v.file][v.rule];
    const key = `${v.file}|${v.rule}`;
    if (actual > allowed && !reported.has(key)) {
      // 同一 (文件, 规则) 只在首次命中处报一次，避免刷屏；列出总数与基线
      reported.add(key);
      errors.push(
        `[UI 走样写法 ${v.rule}] ${v.file}:${v.line} 命中 "${v.snippet}"（本文件该规则共 ${actual} 处，基线允许 ${allowed} 处）—— ${v.hint}`,
      );
    }
  }
  for (const [file, rules] of Object.entries(base)) {
    for (const [rule, allowed] of Object.entries(rules)) {
      const actual = counts[file]?.[rule] ?? 0;
      if (actual < allowed) hints.push(`${file} ${rule}: ${allowed} → ${actual}，可运行 --update-ui-baseline 下调基线`);
    }
  }
  return { errors, hints };
}

/** 写基线：init 模式要求基线不存在；update 模式只允许减少 */
export function writeBaseline(root, violations, mode) {
  const next = countByFileRule(violations);
  const current = readBaseline(root);
  if (mode === 'init' && current) throw new Error('基线已存在，请使用 --update-ui-baseline 只下调不上调');
  if (mode === 'update') {
    for (const [file, rules] of Object.entries(next)) {
      for (const [rule, n] of Object.entries(rules)) {
        if (n > (current?.[file]?.[rule] ?? 0)) throw new Error(`拒绝上调基线：${file} ${rule} 现 ${n} 处，超过基线`);
      }
    }
  }
  fs.writeFileSync(path.join(root, BASELINE_FILE), JSON.stringify(next, null, 2) + '\n');
  return next;
}
