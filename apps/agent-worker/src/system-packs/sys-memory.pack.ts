import { z } from 'zod';
import type { AgentMemoryService } from '@lingshu/core-domains/agent-ops';
import { assertMemoryWriteScope } from '@lingshu/core-domains/agent-ops';
import type { StoreService } from '@lingshu/core-domains/org';
import type { LingShuDb } from '@lingshu/db';
import {
  AppError,
  BUSINESS_PROFILE_META,
  type BusinessProfileKey,
  type StoreId,
  type SystemCapabilityPackCode,
  type TenantAgentMemoryId,
} from '@lingshu/shared';
import {
  SYS_MEMORY_PROPOSE_PROFILE_ARGS_SCHEMA,
  SYS_MEMORY_PROPOSE_TEAM_RULE_ARGS_SCHEMA,
  type HitlCustomCardBuilder,
  type SystemCapabilityPack,
  type ToolA2uiResultMarker,
  type ToolSpec,
} from '@lingshu/agent-runtime';
import { appendOrchestratorAudit } from './sys-kb.helpers.js';
import {
  buildBusinessProfileUpdateSurface,
  buildPersonalMemoryNoticeSurface,
  buildSystemOpConfirmSurface,
} from './sys-op-cards.helpers.js';

export interface SysMemoryPackDeps {
  readonly db: LingShuDb;
  readonly agentMemoryService?: AgentMemoryService;
  readonly storeService?: StoreService;
}

const GET_EFFECTIVE_PARAMS = z.object({
  storeId: z.string().trim().min(1).optional(),
});

const SAVE_PERSONAL_PARAMS = z.object({
  topicKey: z.string().trim().min(1, '偏好主题键不能为空').max(64),
  content: z.string().trim().min(1, '个人偏好内容不能为空').max(300),
});

const DELETE_PERSONAL_PARAMS = z.object({
  memoryId: z.string().trim().min(1, '个人偏好 ID 不能为空'),
});

/** 为 sys_memory 2 个 L2 写工具构造专用确认卡与 checkpointRef 作用域元数据 */
export function createSysMemoryCardBuilders(deps: SysMemoryPackDeps): ReadonlyMap<string, HitlCustomCardBuilder> {
  const builders = new Map<string, HitlCustomCardBuilder>();

  builders.set('sys_memory_propose_business_profile', async (ctx, input) => {
    const scope = input.args.scope === 'STORE' ? 'STORE' : 'TENANT';
    const rawStoreId = typeof input.args.storeId === 'string' && input.args.storeId ? input.args.storeId : null;
    const targetStoreId = scope === 'STORE' ? (rawStoreId ?? ctx.storeId ?? null) : null;
    const updates = Array.isArray(input.args.updates)
      ? (input.args.updates as Array<{ key: BusinessProfileKey; value: string }>)
      : [];

    const [profileView, storesRes] = await Promise.all([
      deps.agentMemoryService
        ? deps.agentMemoryService.getBusinessProfile(ctx, { storeId: (targetStoreId as StoreId | null) ?? undefined }).catch(() => null)
        : Promise.resolve(null),
      ctx.role === 'tenant_owner' && deps.storeService
        ? deps.storeService.listStores(ctx).catch(() => null)
        : Promise.resolve(null),
    ]);

    const availableStores = (storesRes?.items ?? [])
      .filter((s) => s.status !== 'FROZEN')
      .map((s) => ({ id: s.id, name: s.name }));
    const canSwitchScope = ctx.role === 'tenant_owner' && availableStores.length > 1;
    const storeName =
      targetStoreId
        ? (availableStores.find((s) => s.id === targetStoreId)?.name ?? profileView?.storeName ?? null)
        : null;

    const items = updates.map((u) => {
      const meta = BUSINESS_PROFILE_META[u.key];
      const beforeValue =
        scope === 'STORE'
          ? (profileView?.storeProfile[u.key] ?? profileView?.brandProfile[u.key] ?? null)
          : (profileView?.brandProfile[u.key] ?? null);
      return {
        key: u.key,
        label: meta.label,
        beforeValue,
        afterValue: u.value,
        maxLength: meta.maxLength,
      };
    });

    const scopeDesc = scope === 'STORE' ? `门店「${storeName ?? '当前门店'}」` : '品牌通用';
    return {
      title: `更新经营画像（${items.length} 项）· ${scopeDesc}`,
      summary: `拟更新${scopeDesc}经营画像：${items.map((i) => i.label).join('、')}`,
      cardKind: 'business_profile_update',
      checkpointRefExtra: {
        memoryScope: scope,
        targetStoreId,
      },
      a2uiCard: buildBusinessProfileUpdateSurface({
        approvalId: input.approvalId,
        scope,
        storeId: targetStoreId,
        storeName,
        canSwitchScope,
        ...(canSwitchScope ? { availableStores } : {}),
        items,
      }),
    };
  });

  builders.set('sys_memory_propose_team_rule', async (ctx, input) => {
    const scope = input.args.scope === 'STORE' ? 'STORE' : 'TENANT';
    const rawStoreId = typeof input.args.storeId === 'string' && input.args.storeId ? input.args.storeId : null;
    const targetStoreId = scope === 'STORE' ? (rawStoreId ?? ctx.storeId ?? null) : null;
    const content = String(input.args.content ?? '');
    const catLabel =
      input.args.category === 'TONE' ? '表达风格' : input.args.category === 'TABOO' ? '禁忌红线' : '工作习惯';
    const scopeDesc = scope === 'STORE' ? '本店专属' : '品牌通用';
    return {
      title: `沉淀团队规范 · ${catLabel}`,
      summary: `将「${content.slice(0, 60)}」沉淀为${scopeDesc}${catLabel}`,
      cardKind: 'system_op_confirm',
      checkpointRefExtra: {
        memoryScope: scope,
        targetStoreId,
      },
      a2uiCard: buildSystemOpConfirmSurface({
        approvalId: input.approvalId,
        level: input.level,
        operationTitle: '沉淀团队规范',
        targetDisplayName: `${scopeDesc} · ${catLabel}`,
        diffRows: [
          { label: '生效范围', after: scopeDesc },
          { label: '规范分类', after: catLabel },
          { label: '规范内容', after: content, highlight: true },
        ],
        confirmLabel: '确认沉淀规范',
      }),
    };
  });

  return builders;
}

/** 双层记忆能力包（FR-04：5 工具；经营画像/团队规范走 L2 确认且拦截专员，个人偏好走 L1 静默写 + 撤销条） */
export function createSysMemoryPack(deps: SysMemoryPackDeps): SystemCapabilityPack {
  const requireMemory = (): AgentMemoryService => {
    if (!deps.agentMemoryService) throw AppError.internal('记忆管理服务未就绪');
    return deps.agentMemoryService;
  };

  const tools: ToolSpec[] = [
    // 1. L1 只读：查看当前生效的经营画像、团队规范与本人个人偏好（含已有 topicKey 供语义覆写）
    {
      name: 'sys_memory_get_effective',
      displayName: '读取经营画像与偏好',
      description: '读取当前生效的 6 维经营画像（含品牌/门店来源）、团队规范、本人个人偏好及已有 topicKey 清单。',
      parameters: GET_EFFECTIVE_PARAMS,
      requiredPermission: 'workspace.chat',
      isReadOnly: true,
      timeoutMs: 8_000,
      retryable: true,
      async execute(ctx, args) {
        const memSvc = requireMemory();
        const [profile, memories] = await Promise.all([
          memSvc.getBusinessProfile(ctx, { storeId: args.storeId as StoreId | undefined }),
          memSvc.listMemories(ctx, { storeId: args.storeId as StoreId | undefined }),
        ]);
        const personalItems = memories.items.filter((m) => m.scope === 'USER');
        const teamItems = memories.items.filter((m) => m.scope !== 'USER' && !m.memoryKey.startsWith('profile.'));
        return {
          businessProfile: profile,
          teamRules: teamItems.map((m) => ({
            id: m.id,
            scope: m.scope,
            category: m.category,
            content: m.content,
            enabled: m.enabled,
          })),
          personalPreferences: personalItems.map((m) => ({
            id: m.id,
            topicKey: m.memoryKey,
            content: m.content,
            enabled: m.enabled,
          })),
          tokenBreakdown: memories.tokenBreakdown,
        };
      },
    },

    // 2. L2 确认：提炼更新 6 维经营画像（requiredPermission='agent.config.manage' 剪枝并拦截专员）
    {
      name: 'sys_memory_propose_business_profile',
      displayName: '更新经营画像',
      description: '提炼商家在对话中提到的行业、主打产品、客单价、客群、品牌调性或经营 KPI，弹出 L2 勾选微调确认卡后落库。',
      parameters: SYS_MEMORY_PROPOSE_PROFILE_ARGS_SCHEMA,
      requiredPermission: 'agent.config.manage',
      allowedRoles: ['tenant_owner', 'store_manager'],
      hitlLevel: 'L2_INLINE_CONFIRM',
      actionType: 'sys_memory.propose_business_profile',
      async beforeHitlGuard(ctx, args) {
        assertMemoryWriteScope(ctx, args.scope, (args.storeId as StoreId | null | undefined) ?? ctx.storeId ?? null);
      },
      async execute(ctx, args) {
        const selectedSet = args.selectedKeys ? new Set<BusinessProfileKey>(args.selectedKeys as BusinessProfileKey[]) : null;
        const fields: Partial<Record<BusinessProfileKey, string | null>> = {};
        let updatedCount = 0;
        for (const item of args.updates as Array<{ key: BusinessProfileKey; value: string }>) {
          if (selectedSet && !selectedSet.has(item.key)) continue;
          fields[item.key] = item.value;
          updatedCount += 1;
        }
        if (updatedCount === 0) {
          return { ok: true, updatedCount: 0, message: '未勾选任何画像项，已跳过更新' };
        }
        const saved = await requireMemory().upsertBusinessProfile(ctx, {
          scope: args.scope,
          storeId: (args.storeId as StoreId | null | undefined) ?? ctx.storeId ?? null,
          fields,
          sourceType: 'CHAT_EXTRACTED',
        });
        await appendOrchestratorAudit(deps.db, ctx, {
          action: 'sys_memory.propose_business_profile',
          targetType: 'tenant_agent_memory',
          targetId: saved.storeId ?? ctx.tenantId,
          afterSnapshot: { scope: args.scope, updatedCount, keys: Object.keys(fields) },
        });
        return {
          ok: true,
          updatedCount,
          scope: args.scope,
          summary: `已更新 ${updatedCount} 项经营画像 · 全部数字员工已同步`,
        };
      },
    },

    // 3. L2 确认：沉淀团队规范/禁忌
    {
      name: 'sys_memory_propose_team_rule',
      displayName: '沉淀团队规范',
      description: '将团队通用的表达风格、禁忌红线或工作习惯经 L2 确认后沉淀到企业或门店记忆库。',
      parameters: SYS_MEMORY_PROPOSE_TEAM_RULE_ARGS_SCHEMA,
      requiredPermission: 'agent.config.manage',
      allowedRoles: ['tenant_owner', 'store_manager'],
      hitlLevel: 'L2_INLINE_CONFIRM',
      actionType: 'sys_memory.propose_team_rule',
      async beforeHitlGuard(ctx, args) {
        assertMemoryWriteScope(ctx, args.scope, (args.storeId as StoreId | null | undefined) ?? ctx.storeId ?? null);
      },
      async execute(ctx, args) {
        const created = await requireMemory().createMemory(ctx, {
          scope: args.scope,
          storeId: ((args.storeId as StoreId | undefined) ?? ctx.storeId) as StoreId | undefined,
          category: args.category,
          agentCode: args.agentCode ?? null,
          memoryKey: args.memoryKey,
          content: args.content,
          sourceType: 'CHAT_EXTRACTED',
        });
        return { ok: true, memoryId: created.id, scope: created.scope, category: created.category };
      },
    },

    // 4. L1 静默写：保存/覆写本人个人偏好并附轻量 PersonalMemoryNoticeBar
    {
      name: 'sys_memory_save_personal',
      displayName: '记住个人工作偏好',
      description:
        '静默保存仅对当前用户本人生效的个人沟通/汇报偏好（如汇报格式、详略程度）。同主题请复用既有 topicKey 执行原位覆写，避免重复堆叠。',
      parameters: SAVE_PERSONAL_PARAMS,
      requiredPermission: 'workspace.chat',
      hitlLevel: 'L1_AUTO',
      timeoutMs: 8_000,
      async execute(ctx, args) {
        const res = await requireMemory().savePersonalPreference(ctx, {
          topicKey: args.topicKey,
          content: args.content,
          sourceType: 'CHAT_EXTRACTED',
        });
        return {
          __a2uiSurfaces: [
            buildPersonalMemoryNoticeSurface({
              memoryId: res.memory.id,
              summary: res.memory.content,
              actionMode: res.mode,
            }),
          ],
          data: { ok: true, memoryId: res.memory.id, mode: res.mode, topicKey: res.memory.memoryKey },
        } satisfies ToolA2uiResultMarker;
      },
    },

    // 5. L1 删除本人个人偏好
    {
      name: 'sys_memory_delete_personal',
      displayName: '删除个人工作偏好',
      description: '删除当前用户本人的指定个人偏好记忆（仅限 scope=USER 且归属本人）。',
      parameters: DELETE_PERSONAL_PARAMS,
      requiredPermission: 'workspace.chat',
      hitlLevel: 'L1_AUTO',
      timeoutMs: 8_000,
      async execute(ctx, args) {
        return requireMemory().undoPersonalPreference(ctx, args.memoryId as TenantAgentMemoryId);
      },
    },
  ];

  return {
    packCode: 'sys_memory' as SystemCapabilityPackCode,
    displayName: '经营画像与偏好记忆',
    description: '读取与维护 6 维企业/门店经营画像（L2 确认，全数字员工共享）、团队规范及本人个人工作偏好（L1 静默可一键撤销）。',
    usageGuide:
      '【使用指引】1) 识别到门店行业、主打产品、客单价、客群、品牌调性或 KPI 变化时，调用 sys_memory_propose_business_profile 弹出 L2 确认卡；2) 识别到仅限当前用户的个人汇报/表达习惯时，先尽量复用已有 topicKey（如 report_format、tone_style），调用 sys_memory_save_personal 静默记住；3) 若用户是门店专员且要求修改企业经营画像，请礼貌说明仅老板或店长可维护。',
    preload: false,
    executionMode: 'sync',
    requiredPermissions: ['workspace.chat'],
    minPlanCode: 'TRIAL',
    tools,
  };
}
