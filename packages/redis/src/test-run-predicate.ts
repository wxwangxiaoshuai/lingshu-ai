/**
 * 删除谓词：登记与标记必须同时成立，保护前缀即使被误登记也不能删。
 * 前缀只做字面开头匹配，拒绝通配符，避免一次清扫打到哨兵或别人的键。
 */

const PROTECTED_PREFIXES = ['ls:sys:test_run', 'ls:sys:test_sentinel:', 'ls:sys:lock:'] as const;

export function isProtectedTestKey(key: string): boolean {
  return PROTECTED_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export function canDeleteRedisKey(input: {
  readonly key: string;
  readonly inRegistry: boolean;
  readonly inMarks: boolean;
}): boolean {
  if (isProtectedTestKey(input.key)) return false;
  return input.inRegistry && input.inMarks;
}

export function canUsePrefix(runId: string, prefix: string): boolean {
  if (/[*?[\]]/.test(prefix)) return false;
  if (!prefix.includes(runId)) return false;
  if (PROTECTED_PREFIXES.some((item) => prefix.startsWith(item))) return false;
  return true;
}
