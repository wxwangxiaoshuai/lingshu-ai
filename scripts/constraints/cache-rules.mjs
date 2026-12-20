import ts from 'typescript';

function unwrapExpr(expr) {
  let cur = expr;
  while (
    cur &&
    (ts.isAsExpression(cur) ||
      ts.isTypeAssertionExpression(cur) ||
      ts.isSatisfiesExpression(cur) ||
      ts.isParenthesizedExpression(cur))
  ) {
    cur = cur.expression;
  }
  return cur;
}

function propKeyName(name) {
  if (!name) return undefined;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  return undefined;
}

function isBillingOrAuthPolicyRef(expr, policyAliases) {
  const inner = unwrapExpr(expr);
  if (!inner) return false;
  if (ts.isIdentifier(inner)) return policyAliases.has(inner.text);
  if (ts.isPropertyAccessExpression(inner)) {
    return (
      inner.expression.getText() === 'DEFAULT_CACHE_POLICIES' &&
      (inner.name.text === 'BILLING' || inner.name.text === 'AUTH')
    );
  }
  if (ts.isElementAccessExpression(inner)) {
    const arg = unwrapExpr(inner.argumentExpression);
    return (
      inner.expression.getText() === 'DEFAULT_CACHE_POLICIES' &&
      ts.isStringLiteral(arg) &&
      (arg.text === 'BILLING' || arg.text === 'AUTH')
    );
  }
  return false;
}

function isBillingOrAuthLiteral(expr, sensitivityAliases) {
  const inner = unwrapExpr(expr);
  if (!inner) return false;
  if (ts.isIdentifier(inner)) return sensitivityAliases.has(inner.text);
  return ts.isStringLiteral(inner) && (inner.text === 'BILLING' || inner.text === 'AUTH');
}

function isZeroNumericLiteral(expr) {
  const inner = unwrapExpr(expr);
  return Boolean(inner && ts.isNumericLiteral(inner) && Number(inner.text) === 0);
}

function checkForbiddenOverrides(obj, emitAt) {
  for (const prop of obj.properties) {
    if (ts.isShorthandPropertyAssignment(prop)) {
      const key = prop.name.text;
      if (key === 'maxStaleMs' || key === 'maxEntries') emitAt(prop, `forbidden_${key}`);
      continue;
    }
    if (!ts.isPropertyAssignment(prop)) continue;
    const key = propKeyName(prop.name);
    if (key !== 'maxStaleMs' && key !== 'maxEntries') continue;
    if (!isZeroNumericLiteral(prop.initializer)) emitAt(prop, `forbidden_${key}`);
  }
}

function isPersistentMapScope(node, source) {
  let enclosingFn = null;
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isPropertyDeclaration(p) || ts.isConstructorDeclaration(p)) return true;
    if (ts.isFunctionLike(p)) {
      enclosingFn = p;
      break;
    }
  }
  if (!enclosingFn) return true;
  if (ts.isFunctionDeclaration(enclosingFn) && enclosingFn.parent === source) {
    return Boolean(enclosingFn.name && /^(?:create|make|build)/.test(enclosingFn.name.text));
  }
  if (
    (ts.isArrowFunction(enclosingFn) || ts.isFunctionExpression(enclosingFn)) &&
    ts.isVariableDeclaration(enclosingFn.parent) &&
    ts.isIdentifier(enclosingFn.parent.name) &&
    /^(?:create|make|build)/.test(enclosingFn.parent.name.text)
  ) {
    const stmt = enclosingFn.parent.parent?.parent;
    return Boolean(stmt && ts.isVariableStatement(stmt) && stmt.parent === source);
  }
  return false;
}

/**
 * 936 C3：缓存生命周期静态门禁（敏感度红线 + 缓存模块无界 Map 回退拦截）
 * - 覆盖变量别名、下标访问、Object.assign、as const/satisfies、简写属性；
 * - 覆盖顶层/类属性/构造函数/顶层 create|make|build 工厂（含箭头函数与函数表达式）。
 */
export function inspectCacheLifecycle(file, source, emitNode) {
  if (/\.test\.|\.spec\.|\/test\//.test(file)) return;

  const policyAliases = new Set();
  const sensitivityAliases = new Set();
  const isCacheModule =
    file === 'packages/compliance/src/cache/versioned-snapshot.ts' ||
    file === 'packages/model-runtime/src/infra/config-cache.ts' ||
    file === 'packages/model-runtime/src/core/capability-introspector.ts' ||
    file === 'packages/core-domains/src/catalog-pricing/catalog-pricing.cache.ts' ||
    /(?:cache|snapshot)[^/]*\.ts$/i.test(file) ||
    /\/cache\/[^/]+\.ts$/i.test(file);

  const emitAt = (node, detail) => emitNode('C3', detail, node);

  function collectAliases(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      if (isBillingOrAuthPolicyRef(node.initializer, policyAliases)) {
        policyAliases.add(node.name.text);
      }
      if (isBillingOrAuthLiteral(node.initializer, sensitivityAliases)) {
        sensitivityAliases.add(node.name.text);
      }
    }
    ts.forEachChild(node, collectAliases);
  }
  collectAliases(source);

  function visit(node) {
    if (ts.isObjectLiteralExpression(node)) {
      const hasBillingOrAuth = node.properties.some((prop) => {
        if (ts.isSpreadAssignment(prop)) {
          return isBillingOrAuthPolicyRef(prop.expression, policyAliases);
        }
        if (ts.isShorthandPropertyAssignment(prop) && prop.name.text === 'sensitivity') {
          return sensitivityAliases.has('sensitivity');
        }
        if (ts.isPropertyAssignment(prop) && propKeyName(prop.name) === 'sensitivity') {
          return isBillingOrAuthLiteral(prop.initializer, sensitivityAliases);
        }
        return false;
      });
      if (hasBillingOrAuth) checkForbiddenOverrides(node, emitAt);
    }

    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.expression.getText() === 'Object' &&
      node.expression.name.text === 'assign'
    ) {
      const hitPolicy = node.arguments.some(
        (arg) =>
          isBillingOrAuthPolicyRef(arg, policyAliases) ||
          (ts.isObjectLiteralExpression(arg) &&
            arg.properties.some(
              (p) =>
                (ts.isPropertyAssignment(p) &&
                  propKeyName(p.name) === 'sensitivity' &&
                  isBillingOrAuthLiteral(p.initializer, sensitivityAliases)) ||
                (ts.isShorthandPropertyAssignment(p) &&
                  p.name.text === 'sensitivity' &&
                  sensitivityAliases.has('sensitivity')),
            )),
      );
      if (hitPolicy) {
        for (const arg of node.arguments) {
          if (ts.isObjectLiteralExpression(arg)) checkForbiddenOverrides(arg, emitAt);
        }
      }
    }

    if (
      isCacheModule &&
      file !== 'packages/redis/src/cache/managed-versioned-cache.ts' &&
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'Map' &&
      (!node.arguments || node.arguments.length === 0) &&
      isPersistentMapScope(node, source)
    ) {
      emitAt(node, 'unboundedMapCache');
    }

    ts.forEachChild(node, visit);
  }
  visit(source);
}
