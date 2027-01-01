import { validateArgsAgainstJsonSchema } from '@lingshu/capability-hub';
import type { ComplianceGuardService } from '@lingshu/compliance';
import type { HitlApprovalRow } from '@lingshu/db';
import type { AgentToolGovernanceRegistry } from '@lingshu/agent-runtime';
import {
  AppError,
  type ComplianceChannel,
  type HitlEditDiff,
  type TenantContext,
} from '@lingshu/shared';
import { computeArgsDiff } from './agent-hitl.helpers.js';

interface LeaseCheckpointLike {
  checkpoint(mode: 'local' | 'remote'): Promise<void>;
}

/** 校验 APPROVED_WITH_EDITS 行内改稿参数、防记忆作用域提权、执行 980 合规复检并计算 Diff */
export async function validateAndCheckEditedArgs(
  deps: {
    readonly complianceGuard: ComplianceGuardService;
    readonly toolGovernanceRegistry: AgentToolGovernanceRegistry;
  },
  ctx: TenantContext,
  approval: HitlApprovalRow,
  cpRef: Record<string, unknown> | null,
  editedArgs: Record<string, unknown> | undefined,
  lease: LeaseCheckpointLike,
): Promise<{
  readonly normalizedEditedArgs: Record<string, unknown>;
  readonly editDiff: HitlEditDiff;
  readonly editDistanceBps: number;
}> {
  if (
    approval.toolName === 'sys_wecom_prepare_wakeup' ||
    approval.toolName === 'sys_wecom_prepare_moments' ||
    approval.toolName === 'sys_wecom_create_group_join_way'
  ) {
    throw AppError.of({
      code: 'HITL_EDIT_NOT_SUPPORTED',
      httpStatus: 422,
      message:
        approval.toolName === 'sys_wecom_create_group_join_way'
          ? '企微客户群活码确认单不支持行内改参，请直接批准或拒绝。'
          : '企微群发与朋友圈草稿不支持在审批流直接改参，请点击「查看详情」在弹窗内微调后再批准。',
    });
  }

  let validatedEditedArgs: Record<string, unknown>;
  let textToCheck: string;
  let channel: ComplianceChannel = 'GENERAL';
  let rawArgsForValidation: Record<string, unknown> = (editedArgs ?? {}) as Record<string, unknown>;

  // R3-P1-6：客户群群发确认单仅允许改 contentText，按 originalArgs 补齐其余结构参数防破坏范围/素材契约
  if (approval.toolName === 'sys_wecom_draft_group_broadcast') {
    const orig = (approval.originalArgs ?? {}) as Record<string, unknown>;
    const nextContent =
      typeof rawArgsForValidation.contentText === 'string' ? rawArgsForValidation.contentText.trim() : '';
    if (!nextContent) {
      throw AppError.validation({ contentText: ['群发正文不能为空'] }, '改稿参数不符合工具契约');
    }
    rawArgsForValidation = { ...orig, contentText: nextContent };
  }

  if (typeof cpRef?.connectorId === 'string') {
    // P0-1：动态连接器工具使用 checkpointRef.rawJsonSchema 校验，免查静态 toolGovernanceRegistry
    const rawSchema = (cpRef.rawJsonSchema as Record<string, unknown> | undefined) ?? {
      type: 'object',
      properties: {},
    };
    const res = validateArgsAgainstJsonSchema(rawSchema, rawArgsForValidation);
    if (!res.ok) {
      throw AppError.validation({ editedArgs: res.issues }, '改稿参数不符合连接器工具契约');
    }
    validatedEditedArgs = res.data;
    textToCheck = JSON.stringify(res.data);
  } else {
    const toolSpec = deps.toolGovernanceRegistry.requireSpec(approval.toolName);
    const parsed = toolSpec.parameters.safeParse(rawArgsForValidation);
    if (!parsed.success) {
      const fieldErrors: Record<string, string[]> = {};
      for (const issue of parsed.error.issues) {
        const k = issue.path.join('.') || 'editedArgs';
        fieldErrors[k] = [...(fieldErrors[k] ?? []), issue.message];
      }
      throw AppError.validation(fieldErrors, '改稿参数不符合工具契约');
    }
    validatedEditedArgs = parsed.data as Record<string, unknown>;
    // F-02：当 APPROVED_WITH_EDITS 涉及记忆作用域时，按裁决人 ctx 强校验 editedArgs.scope / storeId 防提权篡改
    if (cpRef?.memoryScope === 'TENANT' || cpRef?.memoryScope === 'STORE') {
      const editedScope = validatedEditedArgs.scope;
      const editedStoreId = typeof validatedEditedArgs.storeId === 'string' ? validatedEditedArgs.storeId : null;
      if (editedScope === 'TENANT' && ctx.role !== 'tenant_owner') {
        throw AppError.forbidden('仅企业老板可将经营画像/规范写入品牌通用作用域');
      }
      if (
        editedScope === 'STORE' &&
        ctx.role !== 'tenant_owner' &&
        (!editedStoreId || editedStoreId !== ctx.storeId)
      ) {
        throw AppError.forbidden('店长仅可将经营画像/规范写入所属门店作用域');
      }
    }
    textToCheck = toolSpec.extractComplianceText
      ? toolSpec.extractComplianceText(parsed.data)
      : JSON.stringify(parsed.data);
    const cpChannel = cpRef?.complianceChannel as ComplianceChannel | undefined;
    channel = cpChannel ?? toolSpec.complianceChannel ?? 'GENERAL';
  }

  await lease.checkpoint('remote');
  const check = await deps.complianceGuard.checkFields(ctx, { channel, text: textToCheck });
  if (check.decision === 'BLOCK') {
    throw AppError.of({
      code: 'COMPLIANCE_BLOCKED',
      httpStatus: 422,
      message: '改稿内容命中合规红线，请修改后重新提交',
      meta: { hits: check.fields.flatMap((f) => f.hits) },
    });
  }

  const diff = computeArgsDiff((approval.originalArgs ?? {}) as Record<string, unknown>, validatedEditedArgs);
  return {
    normalizedEditedArgs: validatedEditedArgs,
    editDiff: { changes: [...diff.changes] },
    editDistanceBps: diff.editDistanceBps,
  };
}
