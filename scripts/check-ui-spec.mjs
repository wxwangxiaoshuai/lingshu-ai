#!/usr/bin/env node
/**
 * AC-13 规范真源校验：
 * 1. lingshu-ui-ux 规范中出现的十六进制色值必须存在于 packages/ui/src/tokens.css；
 * 2. 规范目录内的相对链接必须可打开；
 * 3. 规范文件名不得含外部品牌名。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const specDir = path.join(root, '.agents/skills/lingshu-ui-ux');
const tokensCss = fs.readFileSync(path.join(root, 'packages/ui/src/tokens.css'), 'utf8').toLowerCase();
const BRAND_NAME = /feishu|lark|chatgpt|notion|飞书/i;

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)],
  );
}

const errors = [];
const files = [...walk(specDir).filter((f) => f.endsWith('.md')), path.join(root, 'AGENTS.md')];
for (const file of files) {
  const rel = path.relative(root, file);
  if (BRAND_NAME.test(path.basename(file))) errors.push(`${rel}: 文件名含外部品牌名`);
  const text = fs.readFileSync(file, 'utf8');
  text.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(/#[0-9a-fA-F]{6}\b/g)) {
      if (!tokensCss.includes(m[0].toLowerCase())) errors.push(`${rel}:${i + 1} 色值 ${m[0]} 不在 tokens.css`);
    }
    for (const m of line.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
      const target = m[1];
      if (/^(https?:|mailto:)/.test(target)) continue;
      if (!fs.existsSync(path.resolve(path.dirname(file), target))) errors.push(`${rel}:${i + 1} 链接不可打开 ${target}`);
    }
  });
}

if (errors.length > 0) {
  console.error(`UI 规范校验未通过（${errors.length} 项）：\n${errors.map((e) => `  - ${e}`).join('\n')}`);
  process.exit(1);
}
console.log('UI 规范校验通过：色值与 tokens.css 一致、链接可打开、文件名无外部品牌。');
