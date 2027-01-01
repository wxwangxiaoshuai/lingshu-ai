import { z } from 'zod';
import { isWithinLegalReachWindow } from '@lingshu/compliance';
import type { ComplianceMerchantService } from '@lingshu/core-domains/compliance';
import type { LingShuDb } from '@lingshu/db';
import {
  AppError,
  type ComplianceWordId,
  type FileId,
  type SystemCapabilityPackCode,
  type SystemOpConfirmDiffRow,
} from '@lingshu/shared';
import {
  SYS_COMPLIANCE_BATCH_ADD_BLACKLIST_ARGS_SCHEMA,
  SYS_COMPLIANCE_SUBMIT_WHITELIST_ARGS_SCHEMA,
  SYS_COMPLIANCE_UPDATE_OR_DELETE_BLACKLIST_ARGS_SCHEMA,
  SYS_COMPLIANCE_UPDATE_REACH_POLICY_ARGS_SCHEMA,
  type HitlCustomCardBuilder,
  type SystemCapabilityPack,
  type ToolSpec,
} from '@lingshu/agent-runtime';
import { appendOrchestratorAudit } from './sys-kb.helpers.js';
import { buildSystemOpConfirmSurface, formatMinuteOfDay } from './sys-op-cards.helpers.js';

export interface SysCompliancePackDeps {
  readonly db: LingShuDb;
  readonly complianceMerchantService?: ComplianceMerchantService;
}

const LIST_ENTRIES_PARAMS = z.object({
  layer: z.enum(['TENANT_BLACKLIST', 'TENANT_WHITELIST']).optional(),
  keyword: z.string().trim().max(64).optional(),
  page: z.number().int().min(1).optional().default(1),
  pageSize: z.number().int().min(1).max(100).optional().default(50),
});

const EMPTY_PARAMS = z.object({});

const CHECK_TEXT_PARAMS = z.object({
  text: z.string().trim().min(1, '待检文案不能为空').max(10_000),
  channel: z.enum(['GENERAL', 'XIAOHONGSHU', 'DOUYIN', 'WECHAT_MOMENTS', 'WECHAT_DM']).optional().default('GENERAL'),
});

/** 为 sys_compliance 4 个 L2 写工具构造可读确认卡与审批摘要 */
export function createSysComplianceCardBuilders(
  deps: SysCompliancePackDeps,
): ReadonlyMap<string, HitlCustomCardBuilder> {
  const builders = new Map<string, HitlCustomCardBuilder>();

  builders.set('sys_compliance_batch_add_blacklist', async (ctx, input) => {
    const words = Array.isArray(input.args.words) ? (input.args.words as string[]) : [];
    const preview = deps.complianceMerchantService
      ? await deps.complianceMerchantService.previewBatchBlacklistEntries(ctx, words).catch(() => null)
      : null;
    const netCount = preview?.netNewWords.length ?? words.length;
    const skippedCount = preview?.skippedDuplicates.length ?? 0;
    const previewList = (preview?.netNewWords.map((w) => w.word) ?? words).slice(0, 10).join('、');
    const summaryText =
      skippedCount > 0
        ? `将新增 ${netCount} 词 · 已自动跳过 ${skippedCount} 个重复词`
        : `将新增 ${netCount} 个企业禁用词`;
    const diffRows: SystemOpConfirmDiffRow[] = [
      { label: '待新增词数', after: summaryText, highlight: true },
      { label: '词条预览', after: previewList + (netCount > 10 ? ' 等' : '') },
      { label: '拦截级别', after: input.args.severity === 'WARN' ? '温和提醒（WARN）' : '严格拦截（BLOCK）' },
    ];
    return {
      title: `批量新增企业禁用词（${netCount} 词）`,
      summary: `${summaryText}：${previewList}`,
      cardKind: 'system_op_confirm',
      a2uiCard: buildSystemOpConfirmSurface({
        approvalId: input.approvalId,
        level: input.level,
        operationTitle: '批量新增企业禁用词',
        targetDisplayName: `${netCount} 个禁用词`,
        diffRows,
        confirmLabel: `确认新增 ${netCount} 个禁用词`,
      }),
    };
  });

  builders.set('sys_compliance_update_or_delete_blacklist', async (ctx, input) => {
    const isDelete = input.args.operation === 'DELETE';
    const entryId = typeof input.args.entryId === 'string' ? input.args.entryId : '';
    const existing =
      entryId && deps.complianceMerchantService
        ? await deps.complianceMerchantService
            .listEntries(ctx, { page: 1, pageSize: 100, layer: 'TENANT_BLACKLIST' })
            .then((res) => res.items.find((item) => item.id === entryId) ?? null)
            .catch(() => null)
        : null;
    const wordDisplay =
      typeof input.args.word === 'string' && input.args.word.trim()
        ? input.args.word.trim()
        : existing?.word ?? '';
    const severityVal = typeof input.args.severity === 'string' ? input.args.severity : undefined;
    const replacementVal =
      typeof input.args.suggestedReplacement === 'string' && input.args.suggestedReplacement.trim()
        ? input.args.suggestedReplacement.trim()
        : undefined;
    const diffRows: SystemOpConfirmDiffRow[] = [
      { label: '操作类型', after: isDelete ? '删除企业禁用词' : '更新禁用词配置', highlight: true },
      ...(wordDisplay ? [{ label: '目标词条', after: wordDisplay, highlight: true }] : []),
      ...(severityVal
        ? [{ label: '拦截级别', after: severityVal === 'WARN' ? '温和提醒（WARN）' : '严格拦截（BLOCK）' }]
        : []),
      ...(replacementVal ? [{ label: '建议替换词', after: replacementVal }] : []),
      ...(typeof input.args.isActive === 'boolean'
        ? [{ label: '启用状态', after: input.args.isActive ? '启用' : '停用' }]
        : []),
    ];
    return {
      title: isDelete
        ? `删除企业禁用词${wordDisplay ? ` · ${wordDisplay}` : ''}`
        : `修改企业禁用词${wordDisplay ? ` · ${wordDisplay}` : ''}`,
      summary: isDelete
        ? `删除企业黑名单禁用词${wordDisplay ? `「${wordDisplay}」` : ''}并刷新合规快照`
        : `更新企业黑名单禁用词${wordDisplay ? `「${wordDisplay}」` : ''}配置`,
      cardKind: 'system_op_confirm',
      a2uiCard: buildSystemOpConfirmSurface({
        approvalId: input.approvalId,
        level: input.level,
        operationTitle: isDelete ? '删除企业禁用词' : '修改企业禁用词',
        ...(wordDisplay ? { targetDisplayName: wordDisplay } : {}),
        diffRows,
        confirmLabel: isDelete ? '确认删除词条' : '确认保存修改',
        confirmTone: isDelete ? 'danger' : 'primary',
      }),
    };
  });

  builders.set('sys_compliance_update_reach_policy', async (ctx, input) => {
    const current = deps.complianceMerchantService
      ? await deps.complianceMerchantService.getPolicy(ctx).catch(() => null)
      : null;
    const prevRange = current
      ? `${formatMinuteOfDay(current.reachStartMinute)}–${formatMinuteOfDay(current.reachEndMinute)}`
      : '默认时段';
    const nextRange = `${formatMinuteOfDay(Number(input.args.reachStartMinute))}–${formatMinuteOfDay(Number(input.args.reachEndMinute))}`;
    return {
      title: `修改触达时段 · ${nextRange}`,
      summary: `将东八区私域触达时段由 ${prevRange} 调整为 ${nextRange}`,
      cardKind: 'system_op_confirm',
      a2uiCard: buildSystemOpConfirmSurface({
        approvalId: input.approvalId,
        level: input.level,
        operationTitle: '修改触达时段策略',
        targetDisplayName: nextRange,
        diffRows: [{ label: '东八区触达时段', before: prevRange, after: nextRange, highlight: true }],
        confirmLabel: '确认更新触达时段',
      }),
    };
  });

  builders.set('sys_compliance_submit_whitelist', async (_ctx, input) => {
    const word = String(input.args.word ?? '');
    const note = String(input.args.qualificationNote ?? '');
    return {
      title: `提交企业白名单 · ${word}`,
      summary: `凭资质图片与说明申请豁免平台词「${word}」`,
      cardKind: 'system_op_confirm',
      a2uiCard: buildSystemOpConfirmSurface({
        approvalId: input.approvalId,
        level: input.level,
        operationTitle: '提交企业持证白名单',
        targetDisplayName: word,
        diffRows: [
          { label: '申请豁免词', after: word, highlight: true },
          { label: '资质说明', after: note },
          { label: '资质凭证', after: '已附带对话图片（确认后自动转存为合规资质档案）' },
        ],
        confirmLabel: '确认提交白名单',
      }),
    };
  });

  return builders;
}

/** 合规词库与触达时段能力包（FR-03：8 工具，含批量去重配额预检与聊图受控转存） */
export function createSysCompliancePack(deps: SysCompliancePackDeps): SystemCapabilityPack {
  const requireCompliance = (): ComplianceMerchantService => {
    if (!deps.complianceMerchantService) throw AppError.internal('合规服务未就绪');
    return deps.complianceMerchantService;
  };

  const tools: ToolSpec[] = [
    // ── L1 只读与检测（4 个） ─────────────────────────────────────────────────
    {
      name: 'sys_compliance_list_entries',
      displayName: '查询企业合规词库',
      description: '查询本企业的自定义黑名单（禁用词）与持证白名单列表。',
      parameters: LIST_ENTRIES_PARAMS,
      requiredPermission: 'compliance.manage',
      isReadOnly: true,
      timeoutMs: 8_000,
      retryable: true,
      async execute(ctx, args) {
        return requireCompliance().listEntries(ctx, args);
      },
    },
    {
      name: 'sys_compliance_list_whitelistable',
      displayName: '查询平台可豁免词',
      description: '查询平台允许企业凭资质证明申请白名单豁免的词条清单。',
      parameters: EMPTY_PARAMS,
      requiredPermission: 'compliance.manage',
      isReadOnly: true,
      timeoutMs: 8_000,
      retryable: true,
      async execute(ctx) {
        const items = await requireCompliance().listWhitelistableWords(ctx);
        return { items };
      },
    },
    {
      name: 'sys_compliance_get_policy',
      displayName: '查询触达时段策略',
      description: '查询当前企业的东八区私域触达起止时段与法定边界。',
      parameters: EMPTY_PARAMS,
      requiredPermission: 'compliance.manage',
      isReadOnly: true,
      timeoutMs: 8_000,
      retryable: true,
      async execute(ctx) {
        const policy = await requireCompliance().getPolicy(ctx);
        return {
          ...policy,
          displayRange: `${formatMinuteOfDay(policy.reachStartMinute)}–${formatMinuteOfDay(policy.reachEndMinute)}`,
        };
      },
    },
    {
      name: 'sys_compliance_check_text',
      displayName: '执行文案合规检测',
      description: '按广告法、平台规则与本企业黑/白名单对文案执行即时合规检测并返回命中说明。',
      parameters: CHECK_TEXT_PARAMS,
      requiredPermission: 'compliance.manage',
      isReadOnly: true,
      timeoutMs: 10_000,
      retryable: true,
      async execute(ctx, args) {
        return requireCompliance().check(ctx, { text: args.text, channel: args.channel });
      },
    },

    // ── L2 确认写（4 个） ─────────────────────────────────────────────────────
    {
      name: 'sys_compliance_batch_add_blacklist',
      displayName: '批量新增企业禁用词',
      description: '单次批量添加 1~50 个企业黑名单禁用词（L2 需确认，前置归一化去重与配额校验）。',
      parameters: SYS_COMPLIANCE_BATCH_ADD_BLACKLIST_ARGS_SCHEMA,
      requiredPermission: 'compliance.manage',
      hitlLevel: 'L2_INLINE_CONFIRM',
      actionType: 'sys_compliance.batch_add_blacklist',
      async beforeHitlGuard(ctx, args) {
        const preview = await requireCompliance().previewBatchBlacklistEntries(ctx, args.words);
        if (preview.netNewWords.length === 0) {
          throw AppError.conflict('输入的禁用词均已存在于企业黑名单中，无需重复添加');
        }
        if (preview.existingCount + preview.netNewWords.length > preview.maxLimit) {
          const remaining = Math.max(0, preview.maxLimit - preview.existingCount);
          throw AppError.of({
            code: 'COMPLIANCE_QUOTA_EXCEEDED',
            httpStatus: 422,
            message: `企业黑名单剩余配额不足（剩余 ${remaining} 席，本次待新增 ${preview.netNewWords.length} 词）`,
          });
        }
      },
      async execute(ctx, args) {
        const res = await requireCompliance().batchCreateBlacklistEntries(ctx, {
          words: args.words,
          severity: args.severity,
          note: args.note,
        });
        await appendOrchestratorAudit(deps.db, ctx, {
          action: 'sys_compliance.batch_add_blacklist',
          targetType: 'compliance_word_entry',
          targetId: ctx.tenantId,
          afterSnapshot: { createdCount: res.createdCount, skippedCount: res.skippedDuplicates.length },
        });
        return { ok: true, ...res };
      },
    },
    {
      name: 'sys_compliance_update_or_delete_blacklist',
      displayName: '维护单条企业禁用词',
      description: '更新或删除单条企业黑名单禁用词（L2 需确认）。',
      parameters: SYS_COMPLIANCE_UPDATE_OR_DELETE_BLACKLIST_ARGS_SCHEMA,
      requiredPermission: 'compliance.manage',
      hitlLevel: 'L2_INLINE_CONFIRM',
      actionType: 'sys_compliance.update_or_delete_blacklist',
      async execute(ctx, args) {
        const svc = requireCompliance();
        const entryId = args.entryId as ComplianceWordId;
        if (args.operation === 'DELETE') {
          await svc.deleteEntry(ctx, entryId);
          return { ok: true, operation: 'DELETE', entryId };
        }
        const updated = await svc.updateEntry(ctx, entryId, {
          severity: args.severity,
          isActive: args.isActive,
          suggestedReplacement: args.suggestedReplacement,
        });
        return { ok: true, operation: 'UPDATE', entry: updated };
      },
    },
    {
      name: 'sys_compliance_update_reach_policy',
      displayName: '修改触达时段策略',
      description: '修改东八区私域触达时段（L2 需确认，须位于法定边界 08:00–21:00 内）。',
      parameters: SYS_COMPLIANCE_UPDATE_REACH_POLICY_ARGS_SCHEMA,
      requiredPermission: 'compliance.manage',
      hitlLevel: 'L2_INLINE_CONFIRM',
      actionType: 'sys_compliance.update_reach_policy',
      async beforeHitlGuard(_ctx, args) {
        if (!isWithinLegalReachWindow(args.reachStartMinute, args.reachEndMinute)) {
          throw AppError.of({
            code: 'COMPLIANCE_POLICY_OUT_OF_RANGE',
            httpStatus: 422,
            message: '触达时段必须严格位于法定边界东八区 08:00–21:00 内且开始时间早于结束时间',
          });
        }
      },
      async execute(ctx, args) {
        const saved = await requireCompliance().updatePolicy(ctx, args);
        return {
          ok: true,
          reachStartMinute: saved.reachStartMinute,
          reachEndMinute: saved.reachEndMinute,
          displayRange: `${formatMinuteOfDay(saved.reachStartMinute)}–${formatMinuteOfDay(saved.reachEndMinute)}`,
        };
      },
    },
    {
      name: 'sys_compliance_submit_whitelist',
      displayName: '提交企业持证白名单',
      description: '凭对话附带的资质图片与资质说明提交企业持证白名单（L2 需确认，服务端受控转存为合规资质文件）。',
      parameters: SYS_COMPLIANCE_SUBMIT_WHITELIST_ARGS_SCHEMA,
      requiredPermission: 'compliance.manage',
      hitlLevel: 'L2_INLINE_CONFIRM',
      actionType: 'sys_compliance.submit_whitelist',
      async beforeHitlGuard(ctx, args) {
        const compSvc = requireCompliance();
        const whitelistable = await compSvc.listWhitelistableWords(ctx);
        const normalizedTarget = args.word.trim().toLowerCase();
        const hit = whitelistable.some(
          (w) => w.word.toLowerCase() === normalizedTarget || w.normalizedWord.toLowerCase() === normalizedTarget,
        );
        if (!hit) {
          throw AppError.of({
            code: 'COMPLIANCE_WHITELIST_NOT_ALLOWED',
            httpStatus: 422,
            message: `「${args.word}」不在平台可持证豁免清单中，无法申请白名单`,
          });
        }
        // 前置校验聊天资质图片归属、CONFIRMED 状态、chat_attachment 场景、MIME 与大小，避免先弹确认卡再报错
        await compSvc.validateWhitelistChatAttachment(ctx, args.chatFileId as FileId);
      },
      async execute(ctx, args) {
        const created = await requireCompliance().createWhitelistFromChatAttachment(ctx, {
          word: args.word,
          qualificationNote: args.qualificationNote,
          chatFileId: args.chatFileId as FileId,
          idempotencyKey: `wl_${ctx.tenantId}_${args.chatFileId}_${args.word.trim()}`,
          expiresAt: args.expiresAt,
        });
        return { ok: true, entryId: created.id, word: created.word };
      },
    },
  ];

  return {
    packCode: 'sys_compliance' as SystemCapabilityPackCode,
    displayName: '合规词库与触达策略',
    description: '查询/检测文案合规性，维护企业黑名单禁用词、东八区触达时段，以及凭对话资质图片提交企业白名单。',
    usageGuide:
      '【重要红线】申请企业白名单必须同时具备：① 目标词属于平台可豁免词（先调 sys_compliance_list_whitelistable 核对）；② 资质说明（qualificationNote）；③ 当前消息已上传资质图片（chatFileId）。若用户未上传资质图，请礼貌提示上传资质图片或调用 sys_nav_open(pageKey="settings_compliance") 引导前往合规设置页。',
    preload: false,
    executionMode: 'sync',
    requiredPermissions: ['compliance.manage'],
    minPlanCode: 'TRIAL',
    tools,
  };
}
