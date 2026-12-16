import { z } from 'zod';
import type { ComplianceGuardService } from '@lingshu/compliance';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import type { KbSearchPort } from '@lingshu/kb';
import type { AgentKbPolicy, KbBizScopeCategory, KbId } from '@lingshu/shared';
import type { ToolSpec } from '../core/types.js';
import { createSkillLoadTool, type DbSkillCatalogAdapter } from './db-skill-catalog.js';
import { createReadAttachmentTool, type ReadAttachmentParseCachePort } from './read-attachment.tool.js';

/** 员工运行期生效的知识库检索作用域（P0-3 / D3） */
export type EffectiveKbSearchScope =
  | { readonly mode: 'NONE' }
  | { readonly mode: 'ALL' }
  | { readonly mode: 'EXPLICIT_IDS'; readonly kbIds: readonly string[] }
  | {
      readonly mode: 'SCOPED';
      readonly bizScopes: readonly KbBizScopeCategory[];
      readonly platformKbIds: readonly string[];
    };

/** 解析单员工本轮生效的知识库检索边界：总管家恒 ALL；租户精准绑定优先；否则回退平台 kbPolicy */
export function resolveEffectiveKbSearchScope(
  kbPolicy: AgentKbPolicy,
  boundKbIds: readonly string[],
  isOrchestrator: boolean,
): EffectiveKbSearchScope {
  if (isOrchestrator) return { mode: 'ALL' };
  if (boundKbIds.length > 0) return { mode: 'EXPLICIT_IDS', kbIds: boundKbIds };
  if (kbPolicy.mode === 'NONE') return { mode: 'NONE' };
  if (kbPolicy.mode === 'ALL') return { mode: 'ALL' };
  return {
    mode: 'SCOPED',
    bizScopes: kbPolicy.recommendedBizScopes,
    platformKbIds: kbPolicy.recommendedPlatformKbIds,
  };
}

/** 按当前员工作用域构造 kb_search 工具（模型参数无法绕过或放大已锁定的检索范围） */
export function createScopedKbSearchTool(
  kbPort: KbSearchPort,
  scope: Exclude<EffectiveKbSearchScope, { readonly mode: 'NONE' }> = { mode: 'ALL' },
): ToolSpec {
  return {
    name: 'kb_search',
    description: '检索当前企业或门店的知识库文档与业务规则，返回最相关的知识片段、文档溯源 ID 与内嵌图引用。',
    parameters: z.object({
      query: z.string().trim().min(1, '检索词不能为空').max(500),
      topK: z.number().int().min(1).max(10).optional().default(5),
      includePlatformShared: z.boolean().optional().default(true),
    }),
    requiredPermission: 'workspace.chat',
    timeoutMs: 15_000,
    retryable: true,
    async execute(ctx, args) {
      const res = await kbPort.search(ctx, {
        query: args.query,
        storeId: ctx.storeId,
        topK: args.topK,
        includePlatformShared: args.includePlatformShared,
        callerSource: 'agent_chat',
        ...(scope.mode === 'EXPLICIT_IDS'
          ? { kbIds: scope.kbIds as readonly KbId[] }
          : scope.mode === 'SCOPED'
            ? {
                bizScopes: scope.bizScopes,
                recommendedPlatformKbIds: scope.platformKbIds as readonly KbId[],
              }
            : {}),
      });
      // H-10：完整透出文档/分块溯源与内嵌图引用字段
      return {
        ok: true,
        hitCount: res.hits.length,
        hits: res.hits.map((h) => ({
          documentId: h.documentId,
          chunkId: h.parentChunkId,
          matchedChildChunkId: h.matchedChildChunkId,
          documentTitle: h.documentTitle,
          score: h.score,
          content: h.content,
          ...(h.pageNo !== undefined ? { pageNo: h.pageNo } : {}),
          ...(h.sectionPath.length > 0 ? { sectionPath: h.sectionPath } : {}),
          ...(h.attachments.length > 0 ? { attachments: h.attachments } : {}),
        })),
      };
    },
  };
}

/** 构造灵枢内置生产工具集：kb_search（含溯源）、compliance_check、compliance_rewrite、read_attachment、skill_load */
export function createBuiltinAgentTools(deps: {
  readonly kbSearchPort?: KbSearchPort;
  readonly complianceGuard: ComplianceGuardService;
  readonly fileQueryPort?: FileQueryPort;
  readonly fileParseCachePort?: ReadAttachmentParseCachePort;
  readonly skillCatalog?: DbSkillCatalogAdapter;
}): ToolSpec[] {
  const tools: ToolSpec[] = [];

  if (deps.kbSearchPort) {
    tools.push(createScopedKbSearchTool(deps.kbSearchPort, { mode: 'ALL' }));
  }

  if (deps.fileQueryPort) {
    tools.push(createReadAttachmentTool(deps.fileQueryPort, deps.fileParseCachePort));
  }

  if (deps.skillCatalog) {
    tools.push(createSkillLoadTool(deps.skillCatalog));
  }

  tools.push(createConnectorLoadTool());

  tools.push({
    name: 'compliance_check',
    description: '对拟发布的营销文案或客服话术执行广告法与平台合规敏感词检测，返回风险级别与命中词定位。',
    parameters: z.object({
      text: z.string().trim().min(1, '待检测文本不能为空').max(10_000),
    }),
    requiredPermission: 'workspace.chat',
    timeoutMs: 8_000,
    retryable: true,
    async execute(ctx, args) {
      const res = await deps.complianceGuard.checkFields(ctx, { channel: 'GENERAL', text: args.text });
      const hits = res.fields.flatMap((f) => f.hits);
      return {
        ok: true,
        decision: res.decision,
        hitCount: hits.length,
        hits: hits.map((h) => ({
          matchedText: h.matchedText,
          severity: h.severity,
          category: h.category,
          suggestedReplacement: h.suggestedReplacement ?? undefined,
        })),
      };
    },
  });

  tools.push({
    name: 'compliance_rewrite',
    description: '对命中违禁词或敏感风险的文案执行自动合规改写与二次复检，返回安全可用版本。',
    parameters: z.object({
      text: z.string().trim().min(1, '待改写文本不能为空').max(10_000),
    }),
    requiredPermission: 'workspace.chat',
    timeoutMs: 15_000,
    retryable: true,
    async execute(ctx, args) {
      const res = await deps.complianceGuard.rewriteFields(ctx, {
        channel: 'GENERAL',
        text: args.text,
        mode: 'auto',
      });
      return {
        ok: true,
        passed: res.passed,
        decision: res.decision,
        rewrittenText: res.passed ? res.rewrittenText : null,
        remainingHitCount: res.remainingFields.reduce((acc, f) => acc + f.hits.length, 0),
      };
    },
  });

  return tools;
}

/** 内置按需连接器展开元工具：connector_load（BR-09 / FR-10，由 step-loop-tools 接管挂载至本轮 runToolSession） */
export function createConnectorLoadTool(): ToolSpec {
  return {
    name: 'connector_load',
    description:
      '按需展开指定连接器（connectorId 或 slug）的工具定义，展开后下一步即可直接调用其外部工具。请先从层 3 可用外部连接器目录中选择目标。',
    parameters: z.object({
      connectorIds: z.array(z.string().trim().min(1)).min(1, '至少指定 1 个连接器 ID 或 slug').max(10),
    }),
    requiredPermission: 'workspace.chat',
    timeoutMs: 8_000,
    retryable: true,
    async execute(_ctx, args) {
      return {
        ok: true,
        connectorIds: args.connectorIds,
      };
    },
  };
}

/** 内置多员工协同委派元工具：delegate_to_agent（仅在 threadDepth < 2 时挂载，实际派发由 Worker DelegationDispatchPort 接管） */
export function createDelegateToAgentTool(dispatch?: (args: Pick<Parameters<import('../ports/delegation-handoff.port.js').DelegationDispatchPort['dispatchBatch']>[1], 'mode' | 'tasks'>) => Promise<unknown>): ToolSpec {
  return {
    name: 'delegate_to_agent',
    description:
      '将复合任务拆分为最多 5 个子任务并行委派给不同数字员工协同执行。同一批次统一使用 SYNC_WAIT（等待全齐后汇总）或 ASYNC_DELEGATE（后台异步完成后汇总）。',
    parameters: z.object({
      mode: z.enum(['SYNC_WAIT', 'ASYNC_DELEGATE']).default('SYNC_WAIT'),
      tasks: z
        .array(
          z.object({
            toAgentCode: z.string().trim().min(2).max(64),
            goal: z.string().trim().min(1).max(400),
            contextSummary: z.string().trim().min(1).max(1500),
            requestedMaxCredits: z.number().int().min(1).max(2000).optional(),
          }),
        )
        .min(1)
        .max(5),
    }),
    requiredPermission: 'workspace.chat',
    timeoutMs: 15_000,
    retryable: false,
    async execute(_ctx, args) {
      if (!dispatch) throw new Error('当前会话未启用协同执行');
      return dispatch(args);
    },
  };
}

/** 内置跨会话 9 态防环业务事件交接工具：handoff_to_agent（支持线索移交/异常升级/跨会话交接） */
export function createHandoffToAgentTool(dispatch?: (args: Omit<import('../ports/delegation-handoff.port.js').InitiateHandoffToolInput, 'sourceSessionId' | 'sourceThreadId' | 'sourceTurnId' | 'fromAgentCode' | 'idempotencyKey'>) => Promise<unknown>): ToolSpec {
  return {
    name: 'handoff_to_agent',
    description:
      '将当前业务线索或跨职责事项通过 4 段式脱敏交接包移交给目标数字员工的新独立会话（自动执行防环、最大 5 跳与权限门禁校验）。',
    parameters: z.object({
      toAgentCode: z.string().trim().min(2).max(64),
      handoffType: z.enum(['DELEGATION', 'LEAD_TRANSFER', 'ESCALATION', 'RESULT_RETURN']).default('LEAD_TRANSFER'),
      goal: z.string().trim().min(1).max(400),
      factsSummary: z.string().trim().min(1).max(1500),
      constraints: z.array(z.string().trim().min(1).max(200)).max(20).optional().default([]),
      expectedDeliverable: z.string().trim().min(1).max(300),
      refs: z.record(z.string(), z.unknown()).optional(),
    }),
    requiredPermission: 'workspace.chat',
    timeoutMs: 15_000,
    retryable: false,
    async execute(_ctx, args) {
      if (!dispatch) throw new Error('当前会话未启用协同执行');
      return dispatch(args);
    },
  };
}
