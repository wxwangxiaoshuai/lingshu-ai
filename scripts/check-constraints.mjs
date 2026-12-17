#!/usr/bin/env node
/**
 * 灵枢 AI L3 自动化硬约束门禁脚本（零 Token 消耗强制兜底）
 * 检查项：
 * 1. SQL 迁移文件严禁出现物理外键 FOREIGN KEY / REFERENCES
 * 2. 包含 CREATE TABLE 的迁移 SQL 必须逐表包含 COMMENT ON TABLE 与 COMMENT ON COLUMN
 * 3. 源码严禁 console.log、裸 any、跨 apps/* 互引、apps/* 重复领域枚举与业务裸 throw new Error
 * 4. 前端与 UI 包严禁紫色系 Tailwind 类、原生 window.alert/confirm/prompt 与绕过 @lingshu/ui 直引 sonner
 * 5. apps/api/src 目录归属规范（禁止根目录/infra 根目录散落文件、禁止生产源码含 in-memory 假库、禁止 feature-NNN 编号测试）
 * 6. 前端业务源码严禁直接使用原生 <button>/<input>/<select>/<option>/<textarea>（必须复用基于 Radix+shadcn 封装的 @lingshu/ui）
 * 7. 代码命名去外部品牌化（严禁在源码标识符/注释中使用 Feishu/Lark/ChatGPT/Notion 等第三方设计参考品牌）
 */
import fs from 'node:fs';
import { runGovernance } from './constraints/governance.mjs';
import path from 'node:path';
import { runTenantIsolationGate } from './constraints/tenant-isolation-rules.mjs';

const ROOT = process.cwd();
const errors = [];

function walk(dir, exts, results = []) {
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'dist-ui-preview' || entry.name.startsWith('.')) {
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

  const tableRegex = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([\s\S]*?)\)\s*;/gi;
  const colRegex =
    /^([a-zA-Z_][a-zA-Z0-9_]*)\s+(?:TEXT|VARCHAR|CHAR|INTEGER|INT|BIGINT|SMALLINT|SERIAL|BIGSERIAL|BOOLEAN|BOOL|TIMESTAMPTZ|TIMESTAMP|DATE|JSONB|JSON|UUID|BYTEA|VECTOR|REAL|FLOAT|DOUBLE|NUMERIC|DECIMAL)\b/i;

  for (const [, tableName, body] of codeOnly.matchAll(tableRegex)) {
    if (!new RegExp(`COMMENT\\s+ON\\s+TABLE\\s+${tableName}\\s+IS`, 'i').test(codeOnly)) {
      errors.push(`[SQL 强制中文表注释] ${rel} 表 ${tableName} 缺少 COMMENT ON TABLE`);
    }
    for (const line of body.split('\n')) {
      const colMatch = line.trim().match(colRegex);
      if (!colMatch) continue;
      const colName = colMatch[1];
      if (!new RegExp(`COMMENT\\s+ON\\s+COLUMN\\s+${tableName}\\.${colName}\\s+IS`, 'i').test(codeOnly)) {
        errors.push(`[SQL 强制中文字段注释] ${rel} 字段 ${tableName}.${colName} 缺少 COMMENT ON COLUMN`);
      }
    }
  }
}

// 3. 检查源码中的 console.log、any、跨 app 引用、重复枚举与裸抛异常
const tsFiles = [
  ...walk(path.join(ROOT, 'apps'), ['.ts', '.tsx']),
  ...walk(path.join(ROOT, 'packages'), ['.ts', '.tsx']),
];
const duplicatedEnumPatterns = [
  /z\.enum\(\s*\[\s*['"]KYB_TRIAL['"]/,
  /z\.enum\(\s*\[\s*['"]MONTHLY['"]/,
  /['"]platform_admin['"]\s*\|\s*['"]tenant_owner['"]/,
];

for (const file of tsFiles) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  if (rel.endsWith('.test.ts') || rel.endsWith('.test.tsx') || rel.endsWith('.d.ts')) continue;
  const content = fs.readFileSync(file, 'utf8');

  if (/\bconsole\.log\s*\(/.test(content)) {
    errors.push(`[禁 console.log] ${rel} 请改用结构化 Logger`);
  }
  if (/:\s*any\b|\bas\s+any\b/.test(content)) {
    errors.push(`[禁 any 类型] ${rel} 检测到裸 any，请使用 unknown + Zod 收窄`);
  }
  if (rel.startsWith('apps/') && /from\s+['"][^'"]*\/apps\//.test(content)) {
    errors.push(`[禁 apps 互引] ${rel} 严禁直接引用其他 apps/* 模块，共享逻辑请下沉 packages/*`);
  }
  if (rel !== 'packages/shared/src/enums.ts' && duplicatedEnumPatterns.some((re) => re.test(content))) {
    errors.push(`[SSOT 禁重复枚举] ${rel} 请从 @lingshu/shared 导入枚举/Zod Schema，严禁重复手写`);
  }
  if (rel.startsWith('apps/api/src/modules/') && /\bthrow\s+new\s+Error\s*\(/.test(content)) {
    errors.push(`[统一异常] ${rel} 业务模块严禁裸 throw new Error()，请使用 AppError`);
  }
}

// 4. 检查前端与 UI 包零紫色约束及 UI 组件复用门禁
const uiFiles = [
  ...walk(path.join(ROOT, 'apps', 'web-admin'), ['.tsx', '.ts', '.css', '.html']),
  ...walk(path.join(ROOT, 'apps', 'web-merchant'), ['.tsx', '.ts', '.css', '.html']),
  ...walk(path.join(ROOT, 'apps', 'desktop-agent'), ['.tsx', '.ts', '.css', '.html']),
  ...walk(path.join(ROOT, 'packages', 'ui'), ['.tsx', '.ts', '.css']),
];
const purplePattern = /\b(?:bg|text|border|from|to|via|ring)-(?:purple|violet|indigo|fuchsia|pink)-\d{2,3}\b/;
const cssHex = /#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{4}|[\da-f]{3})(?![\w-])/i;
const arbitraryColor = /\b(?:bg|text|border|outline|ring|ring-offset|divide|fill|stroke|from|via|to|shadow|decoration|accent|caret)-\[([^\]\n]*)\]/g;
const arbitraryColorProperty = /\[(?:color|background(?:-color)?|border(?:-[\w-]+)?|outline(?:-color)?|fill|stroke|box-shadow|text-shadow)\s*:\s*([^\]\n]+)\]/g;
const styleColorLiteral = /\b(?:color|background(?:Color)?|border\w*Color|outlineColor|fill|stroke|boxShadow|textShadow)\s*[:=]\s*(?:\{\s*)?(['"])([^'"\n]*)\1/g;

function hasHardcodedColor(file, source) {
  if (!file.endsWith('.css')) {
    return [arbitraryColor, arbitraryColorProperty].some((pattern) =>
      [...source.matchAll(pattern)].some((match) => cssHex.test(match[1])))
      || [...source.matchAll(styleColorLiteral)].some((match) => cssHex.test(match[2]))
      || [...source.matchAll(/\bstyle\s*=\s*(['"])([^\n]*?)\1/g)].some((match) => cssHex.test(match[2]));
  }
  const declarations = source.replace(/\/\*[\s\S]*?\*\/|url\([^)]*\)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/gi, '');
  return [...declarations.matchAll(/(?:[;{])\s*[-\w]+\s*:\s*([^;{}]+)/g)]
    .some((match) => cssHex.test(match[1]));
}

for (const file of uiFiles) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  const content = fs.readFileSync(file, 'utf8');

  if (rel !== 'packages/ui/src/tokens.css' && hasHardcodedColor(rel, content)) {
    errors.push(`[UI 禁硬编码颜色] ${rel} 请使用 @lingshu/ui 的语义 Token`);
  }
  if (purplePattern.test(content)) {
    errors.push(`[零紫色红线] ${rel} 检测到禁用紫色系 Tailwind 类`);
  }
  if (rel.startsWith('apps/') && /\bwindow\.(?:alert|confirm|prompt)\s*\(/.test(content)) {
    errors.push(`[禁原生弹窗] ${rel} 请使用 @lingshu/ui 的 toast / Modal / Drawer 替代`);
  }
  if (rel.startsWith('apps/') && /from\s+['"]sonner['"]/.test(content)) {
    errors.push(`[UI 统一封装] ${rel} 请从 @lingshu/ui 导入 toast / AppToaster，禁止直引 sonner`);
  }
}

// 5. 检查 apps/api 目录归属规范、生产零内存假库及禁止按需求编号命名测试
const apiSrcDir = path.join(ROOT, 'apps', 'api', 'src');
if (fs.existsSync(apiSrcDir)) {
  const allowedRootFiles = new Set(['app.ts', 'server.ts']);
  for (const entry of fs.readdirSync(apiSrcDir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    if (!entry.isDirectory() && !allowedRootFiles.has(entry.name)) {
      errors.push(`[API 目录规范] apps/api/src/${entry.name} 禁止散落在 src/ 根目录，请归入对应模块或 apps/api/test/`);
    }
  }
  const apiInfraDir = path.join(apiSrcDir, 'infra');
  if (fs.existsSync(apiInfraDir)) {
    for (const entry of fs.readdirSync(apiInfraDir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      if (!entry.isDirectory()) {
        errors.push(`[Infra 目录规范] apps/api/src/infra/${entry.name} 禁止散落在 infra/ 根目录，请归入 infra/<capability>/ 子目录`);
      }
    }
  }
  for (const file of walk(apiSrcDir, ['.ts'])) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    if (rel.endsWith('.test.ts') || rel.endsWith('.d.ts')) continue;
    const base = path.basename(rel);
    const content = fs.readFileSync(file, 'utf8');
    if (base.includes('.in-memory.') || base === 'in-memory-db.ts') {
      errors.push(`[生产零内存假库] ${rel} 严禁在生产源码目录存放内存假库文件`);
    }
    if (/\bcreateInMemory[A-Z]\w*\b/.test(content) || /in-memory-db/.test(content)) {
      errors.push(`[生产零内存假库] ${rel} 生产源码严禁定义或引用 createInMemory* / in-memory-db，请使用真实中间件或隔离至 test/fixtures/`);
    }
  }
}
for (const file of tsFiles) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  const base = path.basename(rel);
  if (/^feature-\d+/i.test(base)) {
    errors.push(`[测试命名规范] ${rel} 严禁按需求编号命名测试文件，请改用业务域语义命名`);
  }
}

// 6. 检查前端业务应用源码零原生交互/表单标签（必须复用基于 Radix+shadcn 封装的 @lingshu/ui）
const nativeControlTagRegex = /<(?:button|input|select|option|textarea)(?=[\s/>])/;
const frontendAppDirs = [
  path.join(ROOT, 'apps', 'web-admin', 'src'),
  path.join(ROOT, 'apps', 'web-merchant', 'src'),
  path.join(ROOT, 'apps', 'desktop-agent', 'src'),
];
for (const dir of frontendAppDirs) {
  for (const file of walk(dir, ['.tsx'])) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    if (rel.endsWith('.test.tsx')) continue;
    const raw = fs.readFileSync(file, 'utf8');
    // 剥离多行注释与独立/空白前缀单行注释（保留 URL 字面量中的 https://）
    const codeOnly = raw
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[\s;{(])\/\/[^\n]*/gm, '$1');
    const match = codeOnly.match(nativeControlTagRegex);
    if (match) {
      errors.push(
        `[禁裸用原生 UI 控件] ${rel} 检测到原生标签 ${match[0]}>，请复用 @lingshu/ui 中基于 Radix UI + shadcn 封装的公用组件（缺失时先沉淀到 packages/ui）`,
      );
    }
  }
}

// 7. 检查代码去外部品牌化（禁止在代码标识符/注释中冠以第三方设计参考品牌名）
const externalBrandPattern = /\b(?:feishu|lark|chatgpt)\w*\b|飞书/i;
for (const file of [...tsFiles, ...walk(path.join(ROOT, 'packages', 'ui', 'src'), ['.css'])]) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  if (rel.endsWith('.d.ts')) continue;
  const content = fs.readFileSync(file, 'utf8');
  const match = content.match(externalBrandPattern);
  if (match) {
    errors.push(
      `[代码去外部品牌化] ${rel} 检测到外部品牌标识 "${match[0]}"，请改用中立或灵枢自身语义命名（如 Button / Card）`,
    );
  }
}

// 8. UI 走样写法门禁（986 / FR-13）：Token 唯一真源、apps 只写布局类、AI 渐变受控、新组件登记画廊；存量按棘轮基线只减不增
const uiGate = await import('./constraints/ui-gate.mjs');
const uiScan = uiGate.collectUiViolations(ROOT);
const baselineMode = process.argv.includes('--init-ui-baseline')
  ? 'init'
  : process.argv.includes('--update-ui-baseline')
    ? 'update'
    : null;
if (baselineMode) {
  try {
    const written = uiGate.writeBaseline(ROOT, uiScan.violations, baselineMode);
    process.stdout.write(`UI 基线已写入 ${uiGate.BASELINE_FILE}（${Object.keys(written).length} 个文件）。\n`);
  } catch (error) {
    errors.push(`[UI 基线] ${error.message}`);
  }
}
const uiEval = uiGate.evaluateAgainstBaseline(uiScan.violations, uiGate.readBaseline(ROOT));
errors.push(...uiEval.errors);
for (const hint of uiEval.hints) process.stdout.write(`[UI 基线可下调] ${hint}\n`);
if (uiScan.warnings.length > 0) {
  process.stdout.write(`[体量提示 U6] ${uiScan.warnings.length} 个 UI 源文件超过 300 行（仅提示，不阻断）：\n`);
  for (const warn of uiScan.warnings.slice(0, 8)) process.stdout.write(`  ${warn.replace('[体量提示 U6] ', '')}\n`);
}

// 9. 全仓 L3 防直连外部模型逃逸门禁（979 / 978 / 977）：仅允许 packages/model-runtime 引入外部模型 SDK 或硬编码厂商端点
const MODEL_SDK_IMPORT_REGEX =
  /(?:from\s+['"]|import\s*\(\s*['"]|require\s*\(\s*['"])(?:ai|@ai-sdk\/[^'"]+|openai|@anthropic-ai\/sdk|@google\/genai|@google\/generative-ai|cohere-ai|@jina-ai\/[^'"]+|@volcengine\/openapi|@alicloud\/dashscope|elevenlabs|@elevenlabs\/[^'"]+|kling-sdk)['"]/;
const VENDOR_ENDPOINT_REGEX =
  /https?:\/\/(?:api\.deepseek\.com|dashscope\.aliyuncs\.com|ark\.cn-beijing\.volces\.com|api\.moonshot\.cn|open\.bigmodel\.cn|api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com|api\.jina\.ai|api\.cohere\.com|green-cip\.cn-[a-z0-9-]+\.aliyuncs\.com|tms\.tencentcloudapi\.com|ims\.tencentcloudapi\.com|ocr\.tencentcloudapi\.com|openspeech\.bytedance\.com|api\.klingai\.com|api\.minimax\.chat)/i;
const FORBIDDEN_MODEL_SDK_DEP =
  /^(?:ai|@ai-sdk\/.+|openai|@anthropic-ai\/sdk|@google\/genai|@google\/generative-ai|cohere-ai|@jina-ai\/.+|@volcengine\/openapi|@alicloud\/dashscope|elevenlabs|@elevenlabs\/.+|kling-sdk)$/;

// 9a. 扫描源码直连 import 与厂商端点硬编码
for (const file of tsFiles) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  if (rel.startsWith('packages/model-runtime/') || rel.endsWith('.d.ts')) continue;
  const content = fs.readFileSync(file, 'utf8');
  if (MODEL_SDK_IMPORT_REGEX.test(content)) {
    errors.push(`[L3 禁直连模型 SDK] ${rel} 严禁绕过 packages/model-runtime 直接引入外部模型 SDK`);
  }
  if (!rel.endsWith('.test.ts') && !rel.endsWith('.test.tsx') && VENDOR_ENDPOINT_REGEX.test(content)) {
    errors.push(`[L3 禁硬编码厂商端点] ${rel} 严禁在 packages/model-runtime 之外硬编码模型厂商 API 域名`);
  }
}

// 9b. 扫描非 packages/model-runtime 包的 package.json 依赖声明
for (const dir of ['apps', 'packages']) {
  const parent = path.join(ROOT, dir);
  if (!fs.existsSync(parent)) continue;
  for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (dir === 'packages' && entry.name === 'model-runtime') continue;
    const pkgPath = path.join(parent, entry.name, 'package.json');
    if (!fs.existsSync(pkgPath)) continue;
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
      for (const dep of Object.keys(pkg[field] ?? {})) {
        if (FORBIDDEN_MODEL_SDK_DEP.test(dep)) {
          errors.push(
            `[L3 禁声明模型 SDK 依赖] ${dir}/${entry.name}/package.json (${field}.${dep}) 仅允许 packages/model-runtime 声明模型 SDK`,
          );
        }
      }
    }
  }
}

// 10. L3 多租户逻辑隔离静态门禁（T1 禁绕过仓储直写 SQL/裸事务，T2 AST 扫描 Repository 租户隔离）
errors.push(...runTenantIsolationGate(ROOT, tsFiles));

// 11. L3 DSH Headless 精选包黑名单门禁（Feature 972 / D-01 / BR-05）：严禁安装或引用 11 个本地副作用/直连模型商 DSH 包
const FORBIDDEN_DSH_PACKAGES = new Set([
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
const FORBIDDEN_DSH_IMPORT_REGEX =
  /(?:from\s+['"]|import\s*\(\s*['"]|require\s*\(\s*['"])(@deepseek-ai\/dsh-(?:fs-local|shell|terminal|sandbox-local|spill-local|llm-deepseek(?:-account|-api-key)?|session-persistence-sqlite|skill-filesystem|file-reference-local))(?:\/[^'"]*)?['"]/;

for (const file of tsFiles) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  if (rel.endsWith('.d.ts')) continue;
  const content = fs.readFileSync(file, 'utf8');
  const match = content.match(FORBIDDEN_DSH_IMPORT_REGEX);
  if (match) {
    errors.push(`[L3 禁引 DSH 本地/直连黑名单包] ${rel} 严禁引用禁用包 ${match[1]}`);
  }
}

for (const dir of ['apps', 'packages']) {
  const parent = path.join(ROOT, dir);
  if (!fs.existsSync(parent)) continue;
  for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const pkgPath = path.join(parent, entry.name, 'package.json');
    if (!fs.existsSync(pkgPath)) continue;
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
      for (const dep of Object.keys(pkg[field] ?? {})) {
        if (FORBIDDEN_DSH_PACKAGES.has(dep)) {
          errors.push(
            `[L3 禁装 DSH 本地/直连黑名单包] ${dir}/${entry.name}/package.json (${field}.${dep}) 严禁安装本地副作用或直连模型商 DSH 包`,
          );
        }
      }
    }
  }
}

errors.push(...runGovernance(ROOT, tsFiles));

if (errors.length > 0) {
  process.stderr.write(`L3 工程约束门禁未通过（共 ${errors.length} 项）：\n` + errors.map((e) => `  - ${e}`).join('\n') + '\n');
  process.exit(1);
}

process.stdout.write(`L3 工程约束门禁全部通过（SQL: ${sqlFiles.length}, TS: ${tsFiles.length}, UI: ${uiFiles.length}）。\n`);
