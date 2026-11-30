#!/usr/bin/env node
/**
 * 灵枢 AI L3 自动化硬约束门禁脚本（零 Token 消耗强制兜底）
 * 检查项：
 * 1. SQL 迁移文件严禁出现物理外键 FOREIGN KEY / REFERENCES
 * 2. 包含 CREATE TABLE 的迁移 SQL 必须包含中文 COMMENT ON TABLE 与 COMMENT ON COLUMN
 * 3. 源码中严禁出现 console.log 与裸 any 类型
 * 4. 前端与 UI 包严禁出现紫色系 Tailwind 工具类（零紫色原则）
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const errors = [];

function walk(dir, exts, results = []) {
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, exts, results);
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

// 1 & 2. 检查数据库 SQL 迁移文件
const sqlFiles = walk(path.join(ROOT, 'packages', 'db'), ['.sql']);
for (const file of sqlFiles) {
  const rel = path.relative(ROOT, file);
  const raw = fs.readFileSync(file, 'utf8');
  const codeOnly = raw
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');

  if (/\bFOREIGN\s+KEY\b/i.test(codeOnly) || /\bREFERENCES\s+[a-zA-Z_"]/i.test(codeOnly)) {
    errors.push(`[SQL 禁物理外键] ${rel} 检测到 FOREIGN KEY 或 REFERENCES 约束`);
  }
  if (/\bCREATE\s+TABLE\b/i.test(codeOnly)) {
    if (!/\bCOMMENT\s+ON\s+TABLE\b/i.test(codeOnly) || !/\bCOMMENT\s+ON\s+COLUMN\b/i.test(codeOnly)) {
      errors.push(`[SQL 强制中文注释] ${rel} 包含建表语句但缺少 COMMENT ON TABLE / COLUMN`);
    }
  }
}

// 3. 检查源码中的 console.log 与 any
const tsFiles = [
  ...walk(path.join(ROOT, 'apps'), ['.ts', '.tsx']),
  ...walk(path.join(ROOT, 'packages'), ['.ts', '.tsx']),
];
for (const file of tsFiles) {
  const rel = path.relative(ROOT, file);
  if (rel.endsWith('.test.ts') || rel.endsWith('.test.tsx') || rel.endsWith('.d.ts')) continue;
  const content = fs.readFileSync(file, 'utf8');
  if (/\bconsole\.log\s*\(/.test(content)) {
    errors.push(`[禁 console.log] ${rel} 请改用结构化 Logger`);
  }
  if (/:\s*any\b|\bas\s+any\b/.test(content)) {
    errors.push(`[禁 any 类型] ${rel} 检测到裸 any，请使用 unknown + Zod 收窄`);
  }
}

// 4. 检查前端与 UI 包零紫色约束
const uiFiles = [
  ...walk(path.join(ROOT, 'apps', 'web-admin'), ['.tsx', '.ts', '.css']),
  ...walk(path.join(ROOT, 'apps', 'web-merchant'), ['.tsx', '.ts', '.css']),
  ...walk(path.join(ROOT, 'packages', 'ui'), ['.tsx', '.ts', '.css']),
];
const purplePattern = /\b(?:bg|text|border|from|to|via|ring)-(?:purple|violet|indigo|fuchsia)-\d{2,3}\b/;
for (const file of uiFiles) {
  const rel = path.relative(ROOT, file);
  const content = fs.readFileSync(file, 'utf8');
  if (purplePattern.test(content)) {
    errors.push(`[零紫色红线] ${rel} 检测到禁用紫色系 Tailwind 类`);
  }
}

if (errors.length > 0) {
  process.stderr.write(`L3 工程约束门禁未通过（共 ${errors.length} 项）：\n` + errors.map((e) => `  - ${e}`).join('\n') + '\n');
  process.exit(1);
}

process.stdout.write(`L3 工程约束门禁全部通过（SQL: ${sqlFiles.length}, TS: ${tsFiles.length}, UI: ${uiFiles.length}）。\n`);
