import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import ts from 'typescript';
import { inspectCacheLifecycle } from './cache-rules.mjs';

const rules = {
  L1: '租约续期和槽写入必须走共享租约，禁止私有实现或丢弃失权结果',
  M1: '商家端会话/门店键与 QueryClient 必须由 session/browser-context 和 context-boundary 统一管理',
  T3: '禁止断言事务品牌，请从对应事务工厂获取',
  T4: '租户仓储参数 tenantId 必填，跨租户请拆分 *Platform + PlatformTx',
  S1: '禁止清空 Redis 库，请按本次运行的唯一标识回收键',
  S2: '禁止新增内存中间件替身，请使用真实中间件',
  Q2: '禁止在原幂等键上递归追加延迟后缀，请分离业务身份与投递身份',
  Q3: '禁止用 _requeue_ 或 delay 后缀拉长业务键，请只更换投递身份',
  Q4: '禁止把调用方裸 idempotencyKey 直接做成全队列 jobId',
  Q5: '知识库重跑或补扫必须先读取可重放输入',
  Q6: '工作台重试必须复用已保存的请求身份',
  P1: '确认限量查询是否需要稳定遍历全部记录',
  P2: '循环等待 I/O 请核对批量能力或有界规模',
  R1: '检查空异常处理的降级依据、可观测性及恢复路径',
  C1: '核实查询缓存的身份隔离与失效边界',
  C2: '确认响应契约是否已在共享包定义',
  B1: '确认读价异常不会回退到硬编码积分继续扣费',
  B2: '确认金额或积分运算满足整数精度约束',
  B3: '禁止计费报价与套餐策略硬编码兜底或重复定义 loadPlanAgentPolicy',
  E1: '外部恢复边界违规：本地/DISPATCH未知异常不得计上游熔断，自动化路径不得放宽UNKNOWN释冻守卫或裸调releaseHold',
  C3: '缓存生命周期违规：禁止 BILLING/AUTH 配置非零 maxStaleMs/maxEntries，禁止生产缓存模块绕过公共引擎使用无界 Map 缓存',
  A1: '受保护的商家端/管理端路由必须显式挂载 preHandler 鉴权守卫（requireMerchantAuth / requireAdminAuth），严禁裸注册路由',
  Q1: '核实队列幂等键的租户、任务作用域及重放语义',
};

function nameOf(expr) {
  if (ts.isElementAccessExpression(expr)) return expr.argumentExpression?.text;
  return expr.name?.text ?? expr.text;
}

function enclosingName(node) {
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isFunctionLike(p) && p.name) return p.name.getText();
    if (ts.isVariableDeclaration(p)) return p.name.getText();
  }
  return '<module>';
}

function directRules(node, file, emit) {
  if (ts.isCallExpression(node)) {
    const fn = nameOf(node.expression);
    const first = node.arguments[0];
    const raw = fn === 'sendCommand' && first && ts.isArrayLiteralExpression(first) ? first.elements[0] : first;
    const command = ['call', 'sendCommand'].includes(fn) ? raw?.text : fn;
    if (/^flush(db|all)$/i.test(command)) emit('S1', command);
  }
  const name = ts.isCallExpression(node) || ts.isNewExpression(node) ? nameOf(node.expression) : node.name?.text;
  if (/^(?:create|make|build)?InMemory\w*(?:Store|Session|Lock|Redis|Queue|Database|CreditGate|Throttle)/.test(name)
    && (ts.isClassDeclaration(node) || ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)
      || ts.isCallExpression(node) || ts.isNewExpression(node))) emit('S2', name);
  if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
    const target = node.type.getText().split('.').at(-1);
    const factory = target === 'TenantTx' ? 'withTenantTransaction' : 'withPlatformAdminTransaction';
    const allowed = file === 'packages/db/src/client.ts' && enclosingName(node) === factory
      && node.expression.getText() === 'rawTx';
    if (['TenantTx', 'PlatformTx'].includes(target) && !allowed) {
      emit('T3', target + ':' + node.expression.getText().replace(/\s/g, ''));
    }
  }
  if (file.startsWith('packages/db/src/repositories/') && ts.isParameter(node)
    && node.name.getText() === 'tenantId' && (node.questionToken || node.initializer)
    && !(node.parent.name?.getText().endsWith('Platform')
      && node.parent.parameters.some(param => param.type?.getText().split('.').at(-1) === 'PlatformTx'))) emit('T4', 'tenantId');
  if (ts.isPropertyAssignment(node) && name === 'idempotencyKey' && ts.isTemplateExpression(node.initializer)
    && node.initializer.templateSpans.some(span =>
      nameOf(span.expression) === 'idempotencyKey' && span.literal.text.startsWith(':delay:'))) {
    emit('Q2', 'delay');
  }
  if (ts.isCallExpression(node) && nameOf(node.expression) === 'sanitizeBullMqJobId'
    && node.arguments.some(arg => /\bidempotencyKey\b/.test(arg.getText()))) {
    emit('Q4', 'sanitizeBullMqJobId');
  }
  const isMerchantProd = file.startsWith('apps/web-merchant/src/') && !/\.(?:test|spec)\.|\/test\//.test(file);
  if (isMerchantProd && file !== 'apps/web-merchant/src/session/context-boundary.tsx'
    && ts.isNewExpression(node) && nameOf(node.expression) === 'QueryClient') {
    emit('M1', 'newQueryClient');
  }
  if (isMerchantProd && file !== 'apps/web-merchant/src/session/browser-context.ts'
    && ts.isCallExpression(node) && /^(?:getItem|setItem|removeItem)$/.test(nameOf(node.expression) ?? '')) {
    const owner = node.expression.expression?.getText() ?? '';
    const keyArg = node.arguments[0]?.getText() ?? '';
    if (/(?:(?:localStorage|sessionStorage)|\[['"](?:localStorage|sessionStorage)['"]\])$/.test(owner)
      && /(?:\bMERCHANT_STORE_STORAGE_KEY\b|\bCONTEXT_KEY\b|ls\.merchant\.(?:currentStoreId|context))/.test(keyArg)) {
      emit('M1', 'directStorage');
    }
  }
  const isProtectedRoutesFile =
    /^apps\/api\/src\/modules\/.*\/(?:merchant|admin)-.*\.routes\.ts$/.test(file) &&
    !/(?:merchant|admin)-auth\.routes\.ts$/.test(file);
  if (isProtectedRoutesFile && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
    const method = node.expression.name.text;
    const targetObj = node.expression.expression.getText();
    if (/^(?:get|post|put|patch|delete)$/.test(method) && /^(?:app|fastify|merchantApp|adminApp)$/.test(targetObj)) {
      const routePath = node.arguments[0]?.getText() ?? '';
      const optsArg = node.arguments.length >= 3 ? node.arguments[1] : undefined;
      const hasInlinePreHandler =
        optsArg &&
        ts.isObjectLiteralExpression(optsArg) &&
        optsArg.properties.some(
          (p) =>
            (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
            p.name.getText() === 'preHandler',
        );
      const hasVarPreHandler =
        optsArg &&
        ts.isIdentifier(optsArg) &&
        new RegExp(`\\b${optsArg.text}\\s*=\\s*\\{[^}]*\\bpreHandler\\b`).test(node.getSourceFile().text);
      if (!hasInlinePreHandler && !hasVarPreHandler) {
        emit('A1', `${method}:${routePath.replace(/['"`]/g, '')}`);
      }
    }
  }
}

function inspectIdentityFile(file, content, emitAt) {
  if (/_requeue_/.test(content) && !/\.test\.|\.spec\.|\/test\//.test(file)) {
    const line = content.split('\n').findIndex(row => row.includes('_requeue_')) + 1;
    emitAt('Q3', '_requeue_', line);
  }
  const replayTargets = {
    'packages/kb/src/services/kb-management.service.ts': ['enqueueIngest', 'retryFailedDocument', 'retryTenantDocumentAdmin'],
    'apps/job-worker/src/handlers/kb-handlers.ts': ['vectorSweep'],
  };
  const names = replayTargets[file];
  if (names) {
    const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
    const visit = node => {
      const fnName = ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isFunctionExpression(node)
        ? node.name?.getText()
        : ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node) ? node.name.getText() : undefined;
      if (fnName && names.includes(fnName)) {
        const body = node.getText();
        if ((/jobQueue\.enqueue|queuePort\.enqueue/.test(body) || fnName === 'enqueueIngest' || fnName === 'vectorSweep')
          && !body.includes('loadReplayableIngestPayload')) {
          const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
          emitAt('Q5', fnName, line);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  if (file.endsWith('useWorkbenchController.ts')) {
    const retry = content.split('retryLast:')[1] ?? '';
    if (retry.includes('sendMessage') && !retry.includes('reuseClientRequestId')) {
      const line = content.split('\n').findIndex(row => row.includes('retryLast:')) + 1;
      emitAt('Q6', 'retryLast', line);
    }
    if (/idempotencyKey:\s*makeClientKey\('msg'\)/.test(content) && !content.includes('reuseClientRequestId')) {
      const line = content.split('\n').findIndex(row => row.includes("makeClientKey('msg')")) + 1;
      emitAt('Q6', 'makeClientKey', line);
    }
  }
}

// 语义线索只提示，不以匹配次数判定业务违规。
function hints(node, file, emit) {
  if (ts.isCallExpression(node)) {
    const fn = nameOf(node.expression);
    if (fn === 'limit' && /job|sweep|maintenance|handler/i.test(file)) emit('P1');
    if (fn === 'enqueue') emit('Q1');
    if (fn === 'catch' && /(?:price|meter|points)/i.test(node.expression.getText())
      && /=>\s*\d/.test(node.arguments[0]?.getText() ?? '')) emit('B1');
    if (fn === 'catch' && node.arguments[0]?.body?.statements?.length === 0) emit('R1');
  }
  if (ts.isCatchClause(node) && !node.block.statements.length) emit('R1');
  if (ts.isAwaitExpression(node)) {
    for (let p = node.parent; p && !ts.isFunctionLike(p); p = p.parent) {
      if (ts.isIterationStatement(p, false)) return emit('P2');
    }
  }
  if (ts.isPropertyAssignment(node) && node.name.getText() === 'queryKey'
    && !/tenant|session|storeId|userId/i.test(node.initializer.getText())) emit('C1');
  if ((ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node))
    && file.startsWith('apps/') && /^Api(Success|Error|Result)/.test(node.name.text)) emit('C2');
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.SlashToken
    && /(?:\b(?:amount|points|micros|cents)|Amount|Points|Micros|Cents)\b/.test(node.getText())) emit('B2');
}

function discarded(node) {
  let parent = node.parent;
  while (ts.isAwaitExpression(parent) || ts.isParenthesizedExpression(parent)) parent = parent.parent;
  return ts.isExpressionStatement(parent) || ts.isVoidExpression(parent);
}

export function inspect(file, content) {
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
  const issues = [];
  const aliases = new Set();
  const isLease = name => /(?:lock|lease|handle|slot)$/i.test(name) || aliases.has(name);
  function visit(node) {
    const emit = (code, identity) => {
      const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      const key = identity && [file, code, enclosingName(node), identity].join('|');
      issues.push({ key, line, message: '[' + code + '] ' + file + ':' + line + ' ' + rules[code] });
    };
    directRules(node, file, emit);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isIdentifier(node.left) && isLease(node.right.getText())) aliases.add(node.left.text);
    if (ts.isVariableDeclaration(node) && node.initializer && isLease(node.initializer.getText())) {
      aliases.add(node.name.getText());
    }
    if (!/\.(?:test|spec)\.|\/test\//.test(file)) {
      const shared = file === 'packages/redis/src/lease-script.ts';
      const session = file === 'packages/core-domains/src/infra/session/session.store.ts';
      if (ts.isStringLiteralLike(node) && !shared &&
        /redis\.call\(\s*['"](?:ZADD|PEXPIRE(?:AT)?)['"]/i.test(node.text) &&
        !(session && /ZADD['"],\s*userSetKey,\s*score,\s*sid/.test(node.text))) emit('L1', 'lua');
      if (ts.isCallExpression(node) && file !== 'packages/redis/src/lease.ts') {
        const fn = nameOf(node.expression);
        const owner = node.expression.expression?.getText() ?? '';
        if (/^(?:renewLockAndSlot|renewConcurrencySlot|extendIfMatch)$/i.test(fn) ||
            (fn === 'extend' && isLease(owner) && discarded(node)) ||
            (/^zadd$/i.test(fn) && /conc|lease|slot/i.test(node.getText()))) emit('L1', fn);
      }
    }
    if (!/\.(?:test|spec)\.|\/test\//.test(file)) {
      const inQuoteGuardScope =
        file === 'packages/agent-runtime/src/adapters/db-hitl-gate.ts' ||
        file === 'apps/api/src/modules/agent/agent-hitl.service.ts' ||
        file.startsWith('apps/agent-worker/src/');
      if (inQuoteGuardScope && ts.isCallExpression(node) && nameOf(node.expression) === 'catch') {
        const calleeText = node.expression.expression?.getText() ?? '';
        const handler = node.arguments[0];
        if (
          /(?:price|pricing|getActiveMeterByKey|getTempHireUnitPoints|getPlanAgentPolicy|loadPlanAgentPolicy|loadWorkerPlanAgentPolicy|quoteFixedPrice|tempHire)/i.test(calleeText) &&
          handler &&
          ts.isArrowFunction(handler) &&
          (ts.isNumericLiteral(handler.body) ||
            handler.body.kind === ts.SyntaxKind.NullKeyword ||
            (ts.isIdentifier(handler.body) && handler.body.text === 'undefined'))
        ) {
          emit('B3', 'catch-fallback');
        }
      }
      if (
        file !== 'packages/core-domains/src/catalog-pricing/plan-agent-policy.ts' &&
        (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) &&
        node.name &&
        /^(?:loadWorkerPlanAgentPolicy|loadPlanAgentPolicy)$/.test(node.name.getText())
      ) {
        emit('B3', node.name.getText());
      }
    }
    // 937 E1：纯 AST 精确拦截 3 类外部调用恢复退化反模式（0 误报、无假绿）
    if (file === 'packages/model-runtime/src/domain/error-classifier.ts' && ts.isObjectLiteralExpression(node)) {
      const propValue = (key) => {
        for (const prop of node.properties) {
          if (ts.isPropertyAssignment(prop) && nameOf(prop.name) === key) return prop.initializer.getText().trim();
        }
        return undefined;
      };
      if (propValue('dispatchCategory') === "'LOCAL_PERSISTENCE_FAILURE'" && propValue('countsAsCircuitFailure') === 'true') {
        emit('E1', 'localErrorCountsAsCircuit');
      }
      if (propValue('countsAsCircuitFailure') === 'true') {
        for (let p = node.parent; p; p = p.parent) {
          if (ts.isIfStatement(p) && /phase\s*===\s*['"]DISPATCH['"]/.test(p.expression.getText())) {
            emit('E1', 'dispatchUnknownCountsAsCircuit');
            break;
          }
        }
      }
    }
    if (
      file === 'packages/db/src/repositories/model-async-job.repository.ts' &&
      ts.isMethodDeclaration(node) &&
      nameOf(node.name) === 'transitionStatusPlatform'
    ) {
      const bodyText = node.body ? node.body.getText() : '';
      if (!/in\s*\(\s*['"]READY['"]\s*,\s*['"]REJECTED['"]\s*\)/.test(bodyText)) {
        emit('E1', 'transitionPhaseGuard');
      }
    }
    if (
      (file === 'packages/model-runtime/src/core/async-job-engine.ts' ||
        file === 'packages/model-runtime/src/core/async-dispatch.ts') &&
      ts.isCallExpression(node) &&
      nameOf(node.expression) === 'releaseHold' &&
      /\bbillingPort\b/.test(node.expression.getText())
    ) {
      emit('E1', 'directReleaseHold');
    }
    if (!/\.test\.|\.spec\.|\/test\//.test(file)) hints(node, file, emit);
    ts.forEachChild(node, visit);
  }
  visit(source);
  inspectCacheLifecycle(file, source, (code, detail, targetNode) => {
    const line = source.getLineAndCharacterOfPosition(targetNode.getStart()).line + 1;
    issues.push({
      key: [file, code, detail, detail].join('|'),
      line,
      message: '[' + code + '] ' + file + ':' + line + ' ' + rules[code],
    });
  });
  inspectIdentityFile(file, content, (code, identity, line) => {
    issues.push({
      key: [file, code, identity, identity].join('|'),
      line,
      message: '[' + code + '] ' + file + ':' + line + ' ' + rules[code],
    });
  });
  return issues;
}

// 存量按文件、作用域、规则及操作分别计数，删除旧命中不能抵扣异地新增。
export function ratchet(issues, baseline) {
  const remaining = new Map(Object.entries(baseline));
  const errors = [];
  for (const issue of issues) {
    if (!issue.key) continue;
    const available = remaining.get(issue.key) ?? 0;
    if (available > 0) remaining.set(issue.key, available - 1);
    else errors.push(issue.message);
  }
  const stale = [...remaining].filter(([, count]) => count > 0).map(([key]) => key);
  return { errors, stale };
}

function changedLines(root) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 ** 2 });
  const changes = new Map();
  try {
    for (const file of git('ls-files', '-oz', '--exclude-standard', '--', 'apps', 'packages').split('\0')) {
      if (file) changes.set(file, [[1, Infinity]]);
    }
    let file;
    // 合并请求可通过 SHA 指定对比基点，本地默认仅提示工作区变化。
    const base = process.env.GOVERNANCE_BASE_SHA ?? 'HEAD';
    if (base !== 'HEAD' && !/^[a-f0-9]{7,64}$/i.test(base)) throw new Error('无效对比提交');
    for (const line of git('diff', '--no-ext-diff', '--no-color', '-U0', base, '--', 'apps', 'packages').split('\n')) {
      if (line.startsWith('+++ b/')) file = line.slice(6);
      const hunk = /^@@ .*?\+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!file || !hunk) continue;
      const start = Number(hunk[1]);
      if (!changes.has(file)) changes.set(file, []);
      changes.get(file).push([start, start + Number(hunk[2] ?? 1) - 1]);
    }
    return changes;
  } catch {
    process.stderr.write('无法获取工作区差异，只执行全量硬约束。\n');
    return new Map();
  }
}

export function runGovernance(root, files) {
  const baseline = JSON.parse(fs.readFileSync(new URL('./governance-baseline.json', import.meta.url), 'utf8'));
  const changed = changedLines(root);
  const hard = [];
  const notes = new Set();
  for (const full of files) {
    const file = path.relative(root, full).split(path.sep).join('/');
    for (const issue of inspect(file, fs.readFileSync(full, 'utf8'))) {
      if (issue.key) hard.push(issue);
      else if (changed.get(file)?.some(([a, b]) => a <= issue.line && issue.line <= b)) notes.add(issue.message);
    }
  }
  const { errors, stale } = ratchet(hard, baseline);
  for (const key of stale) process.stderr.write('[请收紧历史基线] ' + key + '\n');
  for (const note of notes) process.stderr.write('[待评审] ' + note + '\n');
  return errors;
}
