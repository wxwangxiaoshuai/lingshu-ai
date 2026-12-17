import {
  tenantAgentMemoryRepository,
  withTenantTransaction,
  type LingShuDb,
  type TenantAgentMemoryRow,
} from '@lingshu/db';
import {
  AGENT_MEMORY_TOKEN_BUDGET,
  BUSINESS_PROFILE_KEYS,
  BUSINESS_PROFILE_META,
} from '@lingshu/shared';
import type { MemorySlotPort } from '../ports/extension-ports.js';

const PROFILE_KEY_SET = new Set<string>(
  BUSINESS_PROFILE_KEYS.map((k) => BUSINESS_PROFILE_META[k].memoryKey),
);

function estimateLineTokens(line: string): number {
  return Math.ceil(line.length / 2);
}

function compareTeamMemoryRows(a: TenantAgentMemoryRow, b: TenantAgentMemoryRow): number {
  const scopeRankA = a.scope === 'STORE' ? 0 : 1;
  const scopeRankB = b.scope === 'STORE' ? 0 : 1;
  if (scopeRankA !== scopeRankB) return scopeRankA - scopeRankB;
  const agentRankA = a.agentCode ? 0 : 1;
  const agentRankB = b.agentCode ? 0 : 1;
  if (agentRankA !== agentRankB) return agentRankA - agentRankB;
  if (a.weight !== b.weight) return b.weight - a.weight;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function compareUserMemoryRows(a: TenantAgentMemoryRow, b: TenantAgentMemoryRow): number {
  if (a.weight !== b.weight) return b.weight - a.weight;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * L3 双层记忆静态快照三段确定性拼接纯函数（保障层 3 Prompt Cache 字节级稳定）：
 * 1) 零动态时间戳，同数据输入保证字节级完全一致；
 * 2) 严格总预算 <= tokenBudget（默认 1500 Tokens），三段按优先级保底：
 *    [品牌与门店经营画像]（6 维固定顺序，门店覆写品牌）> [企业与门店偏好规范] > [当前用户工作偏好]；
 * 3) 历史非标准 PROFILE 扁平记录平滑归入 [企业与门店偏好规范] 继续生效（BR-07）。
 */
export function formatMemorySlotSummary(
  rows: readonly TenantAgentMemoryRow[],
  options?: { readonly currentAgentCode?: string; readonly tokenBudget?: number },
): string | undefined {
  const tokenBudget = options?.tokenBudget ?? AGENT_MEMORY_TOKEN_BUDGET;
  const currentAgentCode = options?.currentAgentCode;
  const active = rows.filter(
    (r) =>
      r.enabled &&
      !r.deletedAt &&
      r.category !== 'PROGRESSIVE_TRUST' &&
      (!r.agentCode || !currentAgentCode || r.agentCode === currentAgentCode),
  );
  if (active.length === 0) return undefined;

  const brandProfileMap = new Map<string, string>();
  const storeProfileMap = new Map<string, string>();
  const teamRules: TenantAgentMemoryRow[] = [];
  const personalRules: TenantAgentMemoryRow[] = [];

  for (const r of active) {
    if (r.scope === 'USER') {
      personalRules.push(r);
    } else if (r.category === 'PROFILE' && PROFILE_KEY_SET.has(r.memoryKey) && !r.agentCode) {
      const val = r.content.trim();
      if (!val) continue;
      if (r.scope === 'STORE') storeProfileMap.set(r.memoryKey, val);
      else brandProfileMap.set(r.memoryKey, val);
    } else {
      teamRules.push(r);
    }
  }

  teamRules.sort(compareTeamMemoryRows);
  personalRules.sort(compareUserMemoryRows);

  const outputLines: string[] = [];
  let usedTokens = 0;

  const appendSection = (header: string, candidateLines: readonly string[]): void => {
    if (candidateLines.length === 0) return;
    const headerCost = estimateLineTokens(header);
    const firstLineCost = estimateLineTokens(candidateLines[0]!);
    if (usedTokens + headerCost + firstLineCost > tokenBudget) return;

    outputLines.push(header);
    usedTokens += headerCost;
    for (const line of candidateLines) {
      const cost = estimateLineTokens(line);
      if (usedTokens + cost > tokenBudget) break;
      outputLines.push(line);
      usedTokens += cost;
    }
  };

  // 段 1：[品牌与门店经营画像]（最高优先保底，6 维固定顺序，STORE 覆盖 TENANT）
  const profileLines: string[] = [];
  for (const key of BUSINESS_PROFILE_KEYS) {
    const meta = BUSINESS_PROFILE_META[key];
    const storeVal = storeProfileMap.get(meta.memoryKey);
    const brandVal = brandProfileMap.get(meta.memoryKey);
    const effective = storeVal ?? brandVal;
    if (!effective) continue;
    profileLines.push(`- ${meta.label}：${effective}`);
  }
  appendSection('[品牌与门店经营画像]', profileLines);

  // 段 2：[企业与门店偏好规范]（TONE/TABOO/HABIT + 历史非标准 PROFILE）
  const teamLines = teamRules
    .map((item) => {
      const content = item.content.trim();
      if (!content) return null;
      const scopeLabel = item.scope === 'STORE' ? '门店' : '品牌';
      return `- [${scopeLabel}/${item.category}] ${content}`;
    })
    .filter((v): v is string => v !== null);
  appendSection('[企业与门店偏好规范]', teamLines);

  // 段 3：[当前用户工作偏好]（scope=USER，物理隔离到发起人）
  const personalLines = personalRules
    .map((item) => {
      const content = item.content.trim();
      return content ? `- ${content}` : null;
    })
    .filter((v): v is string => v !== null);
  appendSection('[当前用户工作偏好]', personalLines);

  return outputLines.length > 0 ? outputLines.join('\n') : undefined;
}

/** 生产级 L3 双层记忆注入适配器（自动透传发起人 userId 与当前 storeId） */
export function createDbMemorySlotAdapter(deps: {
  readonly db: LingShuDb;
  readonly tokenBudget?: number;
}): MemorySlotPort {
  return {
    async buildMemorySummary(ctx, agentCode) {
      const rows = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        tenantAgentMemoryRepository.listForPromptInjection(
          tx,
          ctx.tenantId,
          ctx.storeId ?? null,
          ctx.userId ?? null,
        ),
      );
      return formatMemorySlotSummary(rows, {
        currentAgentCode: agentCode,
        tokenBudget: deps.tokenBudget ?? AGENT_MEMORY_TOKEN_BUDGET,
      });
    },
  };
}
