/**
 * 灵枢 AI L3 多租户逻辑隔离静态门禁（AST 级扫描，零数据库依赖）：
 * 1. T1：严禁 apps/* 与非 @lingshu/db 包直接引入 drizzle-orm 或绕过事务封装调用裸 db.transaction()
 * 2. T2：packages/db/src/repositories/*.repository.ts 中：
 *    - 所有 *Platform 跨租户方法必须声明 tx: PlatformTx（严禁接受 TenantTx）
 *    - 所有租户侧方法若查询/更新/删除带 tenantId 的表，必须显式声明 tenantId 参数且 SQL 中含 tenantId 过滤（或使用 tenantWhere / createTenantScope）
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

/** 纯平台配置表仓储（无租户隔离概念） */
const PLATFORM_ONLY_REPOS = new Set([
  'catalogPricingRepository',
  'compliancePlatformRepository',
]);

/**
 * 经架构评审豁免的极窄无登录态/平台遗留方法白名单：
 * 新增豁免必须经过人工评审，严禁随意扩充。
 */
const EXEMPT_METHODS = new Set([
  // 认证前无 tenantId 窄事务（auth.repository.ts）
  'authRepository.findUserByMobile',
  'authRepository.existsTenantByName',
  'authRepository.registerMerchantAtomic',
  'authRepository.upsertPlatformAdmin',
  // 公开支付/退款回调最小列集反查与超时关单扫描（order.repository.ts）
  'orderRepository.lookupTxRouteByOutTradeNo',
  'orderRepository.lookupRefundRouteByOutRefundNo',
  'orderRepository.lookupOrderTenantById',
  'orderRepository.findExpiredUnpaidOrderKeys',
  // 公开邀请链接按 token 查询与提交申请（team-invite.repository.ts）
  'teamInviteRepository.findPublicInviteByToken',
  'teamInviteRepository.createPublicJoinRequest',
  // 租户主表管理端既有跨租户方法（已由 PlatformTx 品牌类型编译期锁死）
  'tenantRepository.listPaged',
  'tenantRepository.listPagedFiltered',
  'tenantRepository.listTenantStats',
  'tenantRepository.countActive',
]);

/** 自动从 packages/db/src/schema/*.ts 扫描所有带 tenantId 列的 Drizzle 表标识符 */
export function discoverTenantTableIdentifiers(rootDir) {
  const schemaDir = path.join(rootDir, 'packages', 'db', 'src', 'schema');
  const tenantTables = new Set();
  if (!fs.existsSync(schemaDir)) return tenantTables;

  for (const file of fs.readdirSync(schemaDir)) {
    if (!file.endsWith('.ts')) continue;
    const content = fs.readFileSync(path.join(schemaDir, file), 'utf8');
    const blocks = content.split(/export const /).slice(1);
    for (const block of blocks) {
      const m = block.match(/^(\w+)\s*=\s*pgTable\(/);
      if (!m) continue;
      if (/\btenantId\s*:/.test(block)) {
        tenantTables.add(m[1]);
      }
    }
  }
  return tenantTables;
}

/** 校验单个非 @lingshu/db 源文件是否绕过 Repository 直引 drizzle-orm 或裸调 db.transaction */
export function checkNonDbFileIsolation(relPath, content) {
  const violations = [];
  if (
    relPath.startsWith('packages/db/') ||
    relPath.endsWith('.test.ts') ||
    relPath.endsWith('.test.tsx') ||
    relPath.endsWith('.d.ts')
  ) {
    return violations;
  }

  if (/from\s+['"]drizzle-orm(?:\/[^'"]*)?['"]/.test(content)) {
    violations.push(
      `[租户隔离 T1] ${relPath} 严禁在 @lingshu/db 之外直接引入 drizzle-orm，请收口至 packages/db/src/repositories/`,
    );
  }

  if (/\bdb\.transaction\s*\(/.test(content)) {
    violations.push(
      `[租户隔离 T1] ${relPath} 严禁绕过事务封装直接调用 db.transaction()，请使用 withTenantTransaction 或 withPlatformAdminTransaction`,
    );
  }

  return violations;
}

/** AST 审计单个 Repository 源码文件的租户隔离规范 */
export function checkRepositorySourceIsolation(relPath, content, tenantTableIds) {
  const violations = [];
  const sourceFile = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

  function checkFunctionLike(repoName, methodName, fnNode) {
    const fullKey = repoName ? `${repoName}.${methodName}` : methodName;
    if (EXEMPT_METHODS.has(fullKey)) return;
    auditRepositoryMethod(relPath, sourceFile, repoName, methodName, fnNode, tenantTableIds, violations);
  }

  for (const stmt of sourceFile.statements) {
    // 1. 顶层导出/声明函数（防止绕过 *Repository 对象写法）
    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      checkFunctionLike('', stmt.name.text, stmt);
      continue;
    }

    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
      const declName = decl.name.text;

      // 2. 顶层箭头函数 / 函数表达式（如 export const findStores = async (tx: TenantTx) => ...）
      if (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer)) {
        checkFunctionLike('', declName, decl.initializer);
        continue;
      }

      // 3. *Repository 对象字面量（同时覆盖简写方法与箭头/函数表达式属性）
      if (declName.endsWith('Repository') && ts.isObjectLiteralExpression(decl.initializer)) {
        if (PLATFORM_ONLY_REPOS.has(declName)) continue;
        for (const prop of decl.initializer.properties) {
          if (ts.isMethodDeclaration(prop) && ts.isIdentifier(prop.name)) {
            checkFunctionLike(declName, prop.name.text, prop);
          } else if (
            ts.isPropertyAssignment(prop) &&
            ts.isIdentifier(prop.name) &&
            (ts.isArrowFunction(prop.initializer) || ts.isFunctionExpression(prop.initializer))
          ) {
            checkFunctionLike(declName, prop.name.text, prop.initializer);
          }
        }
      }
    }
  }

  return violations;
}

function auditRepositoryMethod(relPath, sourceFile, repoName, methodName, methodNode, tenantTableIds, violations) {
  const line = sourceFile.getLineAndCharacterOfPosition(methodNode.getStart(sourceFile)).line + 1;
  const params = methodNode.parameters;
  const firstParam = params[0];
  const firstParamType = firstParam?.type ? firstParam.type.getText(sourceFile) : '';

  const displayName = repoName ? `${repoName}.${methodName}` : methodName;

  // 规则 T2-A：*Platform 方法严禁接收 TenantTx（必须声明 PlatformTx）
  if (methodName.endsWith('Platform')) {
    if (firstParamType === 'TenantTx') {
      violations.push(
        `[租户隔离 T2] ${relPath}:${line} ${displayName} 为跨租户 *Platform 方法，事务参数必须声明为 PlatformTx 而非 TenantTx`,
      );
    }
    return;
  }

  if (!methodNode.body) return;
  const bodyText = methodNode.body.getText(sourceFile);

  // 提取实际在 .from(T) / .update(T) / .delete(T) / .*Join(T, ...) 中被读改删的租户表（不含纯 INSERT）
  const queriedTenantTables = new Set();
  const tableTargetRe = /\.(?:from|update|delete|innerJoin|leftJoin|rightJoin|fullJoin)\s*\(\s*([a-zA-Z_][a-zA-Z0-9_]*)/g;
  for (const match of bodyText.matchAll(tableTargetRe)) {
    const tableId = match[1];
    if (tableId && tenantTableIds.has(tableId)) {
      queriedTenantTables.add(tableId);
    }
  }
  if (queriedTenantTables.size === 0) return;

  // 规则 T2-B：读/改/删的每一张租户表都必须有 tenantId 过滤（tenantWhere / createTenantScope 或显式 table.tenantId）
  const missingTables = [...queriedTenantTables].filter((tableId) => {
    const hasExplicitCol = new RegExp(`\\b${tableId}\\.tenantId\\b`).test(bodyText);
    const hasHelperOnTable = new RegExp(
      `\\b(?:tenantWhere|selectFrom|update|deleteFrom|where)\\s*\\(\\s*${tableId}\\b`,
    ).test(bodyText);
    return !hasExplicitCol && !hasHelperOnTable;
  });

  if (missingTables.length > 0) {
    violations.push(
      `[租户隔离 T2] ${relPath}:${line} ${displayName} 读/改/删租户表 (${missingTables.join(', ')}) 但未检测到 tenantId 过滤条件（请使用 tenantWhere / createTenantScope 或显式 eq(table.tenantId, tenantId)）`,
    );
  }

  // 规则 T2-C：若方法签名直接声明了 tenantId 参数，禁止将其设为可选（tenantId?:）
  for (const p of params) {
    if (ts.isIdentifier(p.name) && p.name.text === 'tenantId' && p.questionToken) {
      violations.push(
        `[租户隔离 T2] ${relPath}:${line} ${displayName} 的 tenantId 参数严禁设为可选（tenantId?:）`,
      );
    }
  }
}

/** 运行全仓 L3 多租户静态隔离门禁 */
export function runTenantIsolationGate(rootDir, tsFiles) {
  const errors = [];
  const tenantTableIds = discoverTenantTableIdentifiers(rootDir);

  for (const file of tsFiles) {
    const rel = path.relative(rootDir, file).replace(/\\/g, '/');
    const content = fs.readFileSync(file, 'utf8');
    errors.push(...checkNonDbFileIsolation(rel, content));

    if (rel.startsWith('packages/db/src/repositories/') && rel.endsWith('.repository.ts')) {
      errors.push(...checkRepositorySourceIsolation(rel, content, tenantTableIds));
    }
  }

  return errors;
}
