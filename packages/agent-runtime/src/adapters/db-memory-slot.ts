import {
  tenantAgentMemoryRepository,
  withTenantTransaction,
  type LingShuDb,
  type TenantAgentMemoryRow,
} from '@lingshu/db';
import { AGENT_MEMORY_TOKEN_BUDGET } from '@lingshu/shared';
import type { MemorySlotPort } from '../ports/extension-ports.js';

/**
 * L3 偏好记忆静态快照裁剪纯函数（保障层 3 Prompt Cache 字节级稳定）：
 * - 混合模型：agentCode=NULL 全员工共享 / 非空限定单员工；
 * - 确定性排序：当前门店(STORE) > 品牌级(TENANT) -> 员工专属 > 全局共享 -> weight 降序 -> id 升序；
 * - 严禁混入时间戳或动态衰减分值，严格裁剪至 tokenBudget（默认 1000 Tokens）。
 */
export function formatMemorySlotSummary(
  rows: readonly TenantAgentMemoryRow[],
  options?: { readonly currentAgentCode?: string; readonly tokenBudget?: number },
): string | undefined {
  const tokenBudget = options?.tokenBudget ?? AGENT_MEMORY_TOKEN_BUDGET;
  const currentAgentCode = options?.currentAgentCode;
  const eligible = rows
    .filter(
      (r) =>
        r.enabled &&
        !r.deletedAt &&
        r.category !== 'PROGRESSIVE_TRUST' &&
        (!r.agentCode || !currentAgentCode || r.agentCode === currentAgentCode),
    )
    .sort((a, b) => {
      const scopeRankA = a.scope === 'STORE' ? 0 : 1;
      const scopeRankB = b.scope === 'STORE' ? 0 : 1;
      if (scopeRankA !== scopeRankB) return scopeRankA - scopeRankB;
      const agentRankA = a.agentCode ? 0 : 1;
      const agentRankB = b.agentCode ? 0 : 1;
      if (agentRankA !== agentRankB) return agentRankA - agentRankB;
      if (a.weight !== b.weight) return b.weight - a.weight;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

  if (eligible.length === 0) return undefined;

  const lines: string[] = ['[企业与门店偏好记忆]'];
  let usedTokens = Math.ceil(lines[0]!.length / 2);

  for (const item of eligible) {
    const scopeLabel = item.scope === 'STORE' ? '门店' : '品牌';
    const line = `- [${scopeLabel}/${item.category}] ${item.content.trim()}`;
    const lineTokens = Math.ceil(line.length / 2);
    if (usedTokens + lineTokens > tokenBudget) break;
    lines.push(line);
    usedTokens += lineTokens;
  }

  return lines.length > 1 ? lines.join('\n') : undefined;
}

/** 生产级 L3 偏好记忆注入适配器 */
export function createDbMemorySlotAdapter(deps: {
  readonly db: LingShuDb;
  readonly tokenBudget?: number;
}): MemorySlotPort {
  return {
    async buildMemorySummary(ctx, agentCode) {
      const rows = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        tenantAgentMemoryRepository.listForPromptInjection(tx, ctx.tenantId, ctx.storeId ?? null),
      );
      return formatMemorySlotSummary(rows, {
        currentAgentCode: agentCode,
        tokenBudget: deps.tokenBudget ?? AGENT_MEMORY_TOKEN_BUDGET,
      });
    },
  };
}
