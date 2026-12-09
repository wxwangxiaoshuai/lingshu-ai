#!/usr/bin/env node
/**
 * 灵枢 AI — DSH Headless 精选包校验与私有源发布脚本（Feature 972 / T1 / R2-02）
 *
 * 功能：
 * 1. 从本地 deepseek-harness 源码仓扫描白名单 29 个 Headless Core + Seam 包；
 * 2. 自动计算 @deepseek-ai/* 传递依赖闭包，强制校验闭包内零黑名单本地副作用包；
 * 3. 支持 --dry-run（仅校验闭包与清单）及 --publish --registry <url> 发布至私有 npm 源。
 *
 * 用法：
 *   node scripts/publish-dsh-headless.mjs --dry-run
 *   node scripts/publish-dsh-headless.mjs --publish --registry https://npm.pkg.github.com --source ../deepseek-harness
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/** 精选 Headless 白名单（29 包，已按 R2-02 对齐 @deepseek-ai/dsh-util-time 与 @deepseek-ai/dsh-util-values） */
export const DSH_HEADLESS_WHITELIST = [
  // Core
  '@deepseek-ai/dsh-scope',
  '@deepseek-ai/dsh-agent',
  '@deepseek-ai/dsh-agent-loop',
  '@deepseek-ai/dsh-tools',
  '@deepseek-ai/dsh-tool-executor-native',
  '@deepseek-ai/dsh-system-prompt',
  '@deepseek-ai/dsh-session',
  // LLM / Compaction / Spill
  '@deepseek-ai/dsh-llm',
  '@deepseek-ai/dsh-token-meter',
  '@deepseek-ai/dsh-compaction',
  '@deepseek-ai/dsh-compaction-basic',
  '@deepseek-ai/dsh-compaction-tool-result-pruner',
  '@deepseek-ai/dsh-spill',
  '@deepseek-ai/dsh-spill-policy',
  // Session Format / Persistence / Checkpoint / Title
  '@deepseek-ai/dsh-session-format',
  '@deepseek-ai/dsh-session-format-catalog',
  '@deepseek-ai/dsh-session-persistence',
  '@deepseek-ai/dsh-session-projection',
  '@deepseek-ai/dsh-session-checkpoint-policy',
  '@deepseek-ai/dsh-session-title',
  // Guard Seam（D-05）
  '@deepseek-ai/dsh-repeat-tool-reminder',
  '@deepseek-ai/dsh-tool-call-timeout-policy',
  // Pure Utils（R2-02 精确包名）
  '@deepseek-ai/dsh-error',
  '@deepseek-ai/dsh-util-time',
  '@deepseek-ai/dsh-timeout',
  '@deepseek-ai/dsh-util-values',
  '@deepseek-ai/dsh-deque',
  '@deepseek-ai/dsh-chunked-list',
  '@deepseek-ai/dsh-util-crypto',
];

/** L3 严禁发布/安装的 11 个本地副作用与直连模型商 DSH 包黑名单 */
export const DSH_FORBIDDEN_BLACKLIST = new Set([
  '@deepseek-ai/dsh-fs-local',
  '@deepseek-ai/dsh-shell',
  '@deepseek-ai/dsh-terminal',
  '@deepseek-ai/dsh-sandbox-local',
  '@deepseek-ai/dsh-spill-local',
  '@deepseek-ai/dsh-llm-deepseek',
  '@deepseek-ai/dsh-llm-deepseek-account',
  '@deepseek-ai/dsh-llm-deepseek-api-key',
  '@deepseek-ai/dsh-session-persistence-sqlite',
  '@deepseek-ai/dsh-skill-filesystem',
  '@deepseek-ai/dsh-file-reference-local',
]);

function parseArgs(argv) {
  const args = {
    source: path.resolve(process.cwd(), '../deepseek-harness'),
    registry: 'https://npm.pkg.github.com',
    dryRun: true,
    publish: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--publish') {
      args.publish = true;
      args.dryRun = false;
    } else if (token === '--dry-run') {
      args.dryRun = true;
      args.publish = false;
    } else if (token === '--source' && argv[i + 1]) {
      args.source = path.resolve(argv[++i]);
    } else if (token === '--registry' && argv[i + 1]) {
      args.registry = argv[++i];
    }
  }
  return args;
}

function scanWorkspacePackages(packagesRoot) {
  const catalog = new Map();
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'lib' || entry.name.startsWith('.')) {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (!entry.isDirectory()) continue;
      const pkgJsonPath = path.join(full, 'package.json');
      if (fs.existsSync(pkgJsonPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
        if (pkg.name) {
          catalog.set(pkg.name, { dir: full, pkg });
        }
      }
      walk(full);
    }
  }
  walk(packagesRoot);
  return catalog;
}

function resolveClosure(catalog) {
  const missingWhitelist = DSH_HEADLESS_WHITELIST.filter((name) => !catalog.has(name));
  if (missingWhitelist.length > 0) {
    throw new Error(`白名单包在源码仓缺失：${missingWhitelist.join(', ')}`);
  }

  const visited = new Set();
  const externalScoped = new Set();
  const forbiddenHits = [];
  const queue = [...DSH_HEADLESS_WHITELIST];

  while (queue.length > 0) {
    const name = queue.shift();
    if (visited.has(name)) continue;
    if (DSH_FORBIDDEN_BLACKLIST.has(name)) {
      forbiddenHits.push(name);
      continue;
    }
    const entry = catalog.get(name);
    if (!entry) {
      externalScoped.add(name);
      continue;
    }
    visited.add(name);
    for (const field of ['dependencies', 'peerDependencies']) {
      for (const dep of Object.keys(entry.pkg[field] ?? {})) {
        if (dep.startsWith('@deepseek-ai/') && !visited.has(dep)) {
          queue.push(dep);
        }
      }
    }
  }

  if (forbiddenHits.length > 0) {
    throw new Error(`传递依赖闭包命中 L3 黑名单包，严禁发布：${forbiddenHits.join(', ')}`);
  }

  return {
    localPackages: [...visited].sort().map((name) => catalog.get(name)),
    externalScoped: [...externalScoped].sort(),
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const packagesRoot = path.join(opts.source, 'packages');
  if (!fs.existsSync(packagesRoot)) {
    process.stderr.write(`错误：未找到 deepseek-harness packages 目录：${packagesRoot}\n`);
    process.exit(1);
  }

  const catalog = scanWorkspacePackages(packagesRoot);
  const { localPackages, externalScoped } = resolveClosure(catalog);

  process.stdout.write(
    `DSH Headless 闭包校验通过：白名单 ${DSH_HEADLESS_WHITELIST.length} 包，本地闭包 ${localPackages.length} 包，外部公开依赖 ${externalScoped.length} 包（${externalScoped.join(', ')}），黑名单命中 0。\n`,
  );

  if (opts.dryRun) {
    process.stdout.write('模式：--dry-run（未执行远程发布）。\n');
    return;
  }

  for (const item of localPackages) {
    process.stdout.write(`发布 ${item.pkg.name}@${item.pkg.version} -> ${opts.registry} ...\n`);
    execFileSync('pnpm', ['publish', '--no-git-checks', '--registry', opts.registry], {
      cwd: item.dir,
      stdio: 'inherit',
    });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
