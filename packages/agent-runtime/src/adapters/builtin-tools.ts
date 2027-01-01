import { z } from 'zod';
import type { ComplianceGuardService } from '@lingshu/compliance';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import type { KbSearchPort } from '@lingshu/kb';
import {
  KbBizScopeCategorySchema,
  OFFICIAL_INDUSTRY_KB_ID_MAP,
  SurfaceIdSchema,
  type A2UIV1Message,
  type AgentKbPolicy,
  type KbBizScopeCategory,
  type KbCitationItem,
  type KbCitationsCardProps,
  type KbId,
  type TenantIndustry,
} from '@lingshu/shared';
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

/**
 * 解析单员工本轮生效的知识库检索边界：总管家恒 ALL；租户精准绑定优先；否则回退平台 kbPolicy。
 * P0-1：SCOPED 模式下通过 O(1) 内存映射自动并入当前租户主行业官方知识包 ID，保持 intersectKbSearchScope 严苛交集不变。
 */
export function resolveEffectiveKbSearchScope(
  kbPolicy: AgentKbPolicy,
  boundKbIds: readonly string[],
  isOrchestrator: boolean,
  tenantIndustry?: string | null,
): EffectiveKbSearchScope {
  if (isOrchestrator) return { mode: 'ALL' };
  if (boundKbIds.length > 0) return { mode: 'EXPLICIT_IDS', kbIds: boundKbIds };
  if (kbPolicy.mode === 'NONE') return { mode: 'NONE' };
  if (kbPolicy.mode === 'ALL') return { mode: 'ALL' };
  const industryOfficialKbId =
    tenantIndustry && Object.hasOwn(OFFICIAL_INDUSTRY_KB_ID_MAP, tenantIndustry)
      ? OFFICIAL_INDUSTRY_KB_ID_MAP[tenantIndustry as TenantIndustry]
      : undefined;
  const mergedPlatformKbIds = industryOfficialKbId
    ? [...new Set([...kbPolicy.recommendedPlatformKbIds, industryOfficialKbId])]
    : kbPolicy.recommendedPlatformKbIds;
  return {
    mode: 'SCOPED',
    bizScopes: kbPolicy.recommendedBizScopes,
    platformKbIds: mergedPlatformKbIds,
  };
}

export type IntersectedKbScope =
  | { readonly empty: true; readonly reason: string }
  | {
      readonly empty: false;
      readonly kbIds?: readonly string[];
      readonly bizScopes?: readonly KbBizScopeCategory[];
      readonly platformKbIds?: readonly string[];
    };

/**
 * 服务端强制计算：有效检索范围 = 员工法定授权范围 ∩ 模型请求收窄范围（FR-03 / FR-C01 / F-02）。
 * 绝不允许通过模型传参放大权限；若显式请求 kbIds/bizScopes 与法定集合交集为空，返回 empty=true 直接拦截。
 */
export function intersectKbSearchScope(
  authorized: EffectiveKbSearchScope,
  requestedKbIds?: readonly string[],
  requestedBizScopes?: readonly KbBizScopeCategory[],
): IntersectedKbScope {
  if (authorized.mode === 'NONE') {
    return { empty: true, reason: '当前员工未配置知识库检索权限' };
  }

  const reqIds = requestedKbIds?.length ? [...new Set(requestedKbIds)] : undefined;
  const reqBiz = requestedBizScopes?.length ? [...new Set(requestedBizScopes)] : undefined;

  if (authorized.mode === 'ALL') {
    return {
      empty: false,
      ...(reqIds ? { kbIds: reqIds } : {}),
      ...(reqBiz ? { bizScopes: reqBiz } : {}),
    };
  }

  if (authorized.mode === 'EXPLICIT_IDS') {
    const allowedSet = new Set(authorized.kbIds);
    const effectiveIds = reqIds ? reqIds.filter((id) => allowedSet.has(id)) : authorized.kbIds;
    if (effectiveIds.length === 0) {
      return { empty: true, reason: '指定的知识库不在当前员工授权范围内' };
    }
    return {
      empty: false,
      kbIds: effectiveIds,
      ...(reqBiz ? { bizScopes: reqBiz } : {}),
    };
  }

  // mode === 'SCOPED'（按 bizScopes + platformKbIds 授权）
  const allowedBizSet = new Set(authorized.bizScopes);
  const effectiveBiz = reqBiz ? reqBiz.filter((b) => allowedBizSet.has(b)) : authorized.bizScopes;

  // F-02 修复：当有效业务域为空时，绝不可放通租户自有库；若传了 reqIds 仅允许与 platformKbIds 取交集
  if (effectiveBiz.length === 0) {
    if (authorized.platformKbIds.length === 0) {
      return { empty: true, reason: '指定的知识库业务域不在当前员工授权范围内' };
    }
    if (reqIds) {
      const allowedPlatformSet = new Set(authorized.platformKbIds);
      const effectivePlatformIds = reqIds.filter((id) => allowedPlatformSet.has(id));
      if (effectivePlatformIds.length === 0) {
        return { empty: true, reason: '指定的知识库不在当前员工授权的平台知识库范围内' };
      }
      return {
        empty: false,
        kbIds: effectivePlatformIds,
        bizScopes: [],
        platformKbIds: effectivePlatformIds,
      };
    }
    return {
      empty: false,
      bizScopes: [],
      platformKbIds: authorized.platformKbIds,
    };
  }

  return {
    empty: false,
    ...(reqIds ? { kbIds: reqIds } : {}),
    bizScopes: effectiveBiz,
    platformKbIds: authorized.platformKbIds,
  };
}

/** 构造标准 kb_citations A2UI v1.0 卡片（严禁暴露 documentId / chunkId 等内部编号） */
function buildKbCitationsSurface(
  surfaceKey: string,
  props: KbCitationsCardProps,
): A2UIV1Message {
  const safeKey = surfaceKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48) || 'turn';
  return {
    version: '1.0',
    updateComponents: {
      surfaceId: SurfaceIdSchema.parse(`sfc_kbc_${safeKey}`),
      rootComponentId: 'kb_citations_root',
      components: [
        {
          id: 'kb_citations_root',
          component: 'kb_citations',
          props,
        },
      ],
    },
  };
}

/** 按当前员工作用域构造 kb_search 工具（支持受控 kbIds/bizScopes 收窄，服务端强制交集截断） */
export function createScopedKbSearchTool(
  kbPort: KbSearchPort,
  scope: Exclude<EffectiveKbSearchScope, { readonly mode: 'NONE' }> = { mode: 'ALL' },
): ToolSpec {
  return {
    name: 'kb_search',
    description:
      '检索当前企业或门店的知识库文档与业务规则，返回最相关的知识片段、文档溯源与内嵌图引用。可按花名册传入 kbIds 或 bizScopes 精准收窄检索范围。回答引用资料时只写文档标题与章节，严禁输出内部编号。',
    parameters: z.object({
      query: z.string().trim().min(1, '检索词不能为空').max(500),
      topK: z.number().int().min(1).max(10).optional().default(5),
      includePlatformShared: z.boolean().optional().default(true),
      kbIds: z.array(z.string().trim().min(1)).max(10).optional(),
      bizScopes: z.array(KbBizScopeCategorySchema).max(10).optional(),
    }),
    requiredPermission: 'workspace.chat',
    isReadOnly: true,
    timeoutMs: 15_000,
    retryable: true,
    async execute(ctx, args, _signal, execCtx) {
      // B2-P1-04：同轮多次 kb_search 使用 executionId 隔离 surfaceId 与 citationKey，避免后一次覆盖前一次命中
      const surfaceKey = execCtx?.executionId ?? execCtx?.turnId ?? ctx.traceId;
      const querySummary = args.query.slice(0, 120);
      const intersected = intersectKbSearchScope(scope, args.kbIds, args.bizScopes);
      if (intersected.empty) {
        const surface = buildKbCitationsSurface(surfaceKey, {
          status: 'ZERO_HIT',
          querySummary,
          statusMessage: '未找到可引用的企业资料',
          items: [],
        });
        return {
          __a2uiSurfaces: [surface],
          data: {
            ok: true,
            hitCount: 0,
            hits: [],
            notice: intersected.reason,
          },
        };
      }
      try {
        const res = await kbPort.search(ctx, {
          query: args.query,
          storeId: ctx.storeId,
          topK: args.topK,
          includePlatformShared: args.includePlatformShared,
          callerSource: 'agent_chat',
          ...(intersected.kbIds ? { kbIds: intersected.kbIds as readonly KbId[] } : {}),
          ...(intersected.bizScopes !== undefined ? { bizScopes: intersected.bizScopes } : {}),
          ...(intersected.platformKbIds
            ? { recommendedPlatformKbIds: intersected.platformKbIds as readonly KbId[] }
            : {}),
        });
        const keyPrefix = surfaceKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(-12) || 'kbc';
        // FR-20：参照 open-web turnState 模式，按本轮去重累积全局递增 refIndex（1..10），避免同轮多次检索句内 [kb:N] 错位
        const TURN_KB_REF_MAP_KEY = '__kbTurnRefIndexMap';
        let refMap = execCtx?.turnState?.get(TURN_KB_REF_MAP_KEY) as Map<string, number> | undefined;
        if (!refMap) {
          refMap = new Map<string, number>();
          execCtx?.turnState?.set(TURN_KB_REF_MAP_KEY, refMap);
        }
        const resolveRefIndex = (dedupKey: string): number | undefined => {
          const existing = refMap.get(dedupKey);
          if (existing !== undefined) return existing;
          if (refMap.size >= 10) return undefined;
          const next = refMap.size + 1;
          refMap.set(dedupKey, next);
          return next;
        };
        const hitRefIndices: (number | undefined)[] = res.hits.slice(0, 10).map((h) => {
          const dedupKey = `${h.documentId}:${h.parentChunkId}`;
          return resolveRefIndex(dedupKey);
        });
        const citationItems: KbCitationItem[] = res.hits.slice(0, 10).map((h, idx) => {
          const refIndex = hitRefIndices[idx];
          return {
            citationKey: `cite_${keyPrefix}_${idx}`,
            ...(refIndex !== undefined ? { refIndex } : {}),
            documentTitle: h.documentTitle.trim().slice(0, 200) || '企业资料',
            ...(typeof h.pageNo === 'number' && h.pageNo > 0 ? { pageNo: h.pageNo } : {}),
            ...(h.sectionPath.length > 0 ? { sectionPath: h.sectionPath.slice(0, 6).map((s) => s.slice(0, 120)) } : {}),
            ...(h.content.trim() ? { snippet: h.content.trim().slice(0, 1000) } : {}),
          };
        });
        const surface = buildKbCitationsSurface(
          surfaceKey,
          citationItems.length > 0
            ? {
                status: 'CITED',
                querySummary,
                items: citationItems,
              }
            : {
                status: 'ZERO_HIT',
                querySummary,
                statusMessage: '未找到可引用的企业资料',
                items: [],
              },
        );
        // H-10 / B2-P1-04：工具结果保留 citationKey 与内部溯源字段供服务端读路径重校验权限，卡片 props 严禁暴露内部编号
        return {
          __a2uiSurfaces: [surface],
          data: {
            ok: true,
            hitCount: res.hits.length,
            conflictRule:
              '若企业自有知识（门店专属/企业自有）与官方行业参考在价格、优惠或业务规则上存在冲突，一律以企业自有知识为准。',
            hits: res.hits.map((h, idx) => {
              const refIndex = idx < 10 ? hitRefIndices[idx] : undefined;
              const sourceTierLabel =
                h.sourceTierLabel ??
                (h.scope === 'STORE_SCOPED' ? '门店专属' : h.scope === 'TENANT_GLOBAL' ? '企业自有' : '官方行业参考');
              return {
                ...(idx < 10 ? { citationKey: `cite_${keyPrefix}_${idx}` } : {}),
                ...(refIndex !== undefined ? { refIndex, citationMarker: `[kb:${refIndex}]` } : {}),
                sourceTier: h.scope,
                sourceTierLabel,
                documentId: h.documentId,
                chunkId: h.parentChunkId,
                matchedChildChunkId: h.matchedChildChunkId,
                documentTitle: h.documentTitle,
                score: h.score,
                content: h.content,
                ...(h.pageNo !== undefined ? { pageNo: h.pageNo } : {}),
                ...(h.sectionPath.length > 0 ? { sectionPath: h.sectionPath } : {}),
                ...(h.attachments.length > 0 ? { attachments: h.attachments } : {}),
              };
            }),
          },
        };
      } catch {
        const surface = buildKbCitationsSurface(surfaceKey, {
          status: 'SEARCH_ERROR',
          querySummary,
          statusMessage: '企业资料检索暂时不可用，请稍后重试',
          items: [],
        });
        return {
          __a2uiSurfaces: [surface],
          data: {
            ok: false,
            hitCount: 0,
            hits: [],
            notice: '企业资料检索暂时不可用',
          },
        };
      }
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
    isReadOnly: true,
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
    isReadOnly: true,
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
    isReadOnly: true,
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
