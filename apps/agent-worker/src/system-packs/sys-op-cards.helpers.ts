import {
  IdFactory,
  SurfaceIdSchema,
  type A2UIV1Message,
  type BusinessProfileUpdateCardProps,
  type PersonalMemoryNoticeBarProps,
  type SystemOpConfirmCardProps,
  type SystemOpConfirmDiffRow,
} from '@lingshu/shared';

/** 将分钟数（0~1440）格式化为 HH:mm 东八区可读文案 */
export function formatMinuteOfDay(minute: number): string {
  const clamped = Math.max(0, Math.min(1440, Math.trunc(minute)));
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
  const mm = String(clamped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

/** 构造 system_op_confirm 确认态 A2UI 卡片（UI-01 CONFIRM 模式） */
export function buildSystemOpConfirmSurface(input: {
  readonly approvalId: string;
  readonly level: 'L2_INLINE_CONFIRM' | 'L3_STRONG_APPROVAL';
  readonly operationTitle: string;
  readonly targetDisplayName?: string;
  readonly diffRows?: readonly SystemOpConfirmDiffRow[];
  readonly riskNotice?: string;
  readonly affectedNames?: readonly string[];
  readonly confirmLabel: string;
  readonly confirmTone?: 'primary' | 'danger';
  readonly allowProgressiveTrust?: boolean;
}): A2UIV1Message {
  const props: SystemOpConfirmCardProps = {
    mode: 'CONFIRM',
    approvalId: input.approvalId,
    level: input.level,
    operationTitle: input.operationTitle,
    ...(input.targetDisplayName ? { targetDisplayName: input.targetDisplayName } : {}),
    ...(input.diffRows && input.diffRows.length > 0 ? { diffRows: [...input.diffRows] } : {}),
    ...(input.riskNotice ? { riskNotice: input.riskNotice } : {}),
    ...(input.affectedNames && input.affectedNames.length > 0 ? { affectedNames: [...input.affectedNames] } : {}),
    confirmLabel: input.confirmLabel,
    confirmTone: input.confirmTone ?? (input.level === 'L3_STRONG_APPROVAL' ? 'danger' : 'primary'),
    // BR-03：L3 强审批严禁展示渐进授权降级复选框
    allowProgressiveTrust: input.level === 'L3_STRONG_APPROVAL' ? false : Boolean(input.allowProgressiveTrust),
  };
  return {
    version: '1.0',
    updateComponents: {
      surfaceId: IdFactory.surface(),
      components: [
        {
          id: `sys_op_${input.approvalId}`,
          component: 'system_op_confirm',
          props,
        },
      ],
    },
  };
}

/** 构造 system_op_confirm 执行回执态 A2UI 卡片（UI-01 RECEIPT 模式，经 ToolA2uiResultMarker 持久化） */
export function buildSystemOpReceiptSurface(input: {
  readonly surfaceId?: string;
  readonly approvalId?: string;
  readonly operationTitle: string;
  readonly targetDisplayName?: string;
  readonly receiptSummary?: string;
  readonly inviteId?: string;
  readonly copyableLink?: string;
  readonly copyableLinkLabel?: string;
  readonly degradedNotice?: string;
  readonly fallbackRoutePath?: string;
  readonly fallbackRouteLabel?: string;
}): A2UIV1Message {
  const surfaceId = input.surfaceId ? SurfaceIdSchema.parse(input.surfaceId) : IdFactory.surface();
  const props: SystemOpConfirmCardProps = {
    mode: 'RECEIPT',
    ...(input.approvalId ? { approvalId: input.approvalId } : {}),
    operationTitle: input.operationTitle,
    ...(input.targetDisplayName ? { targetDisplayName: input.targetDisplayName } : {}),
    ...(input.receiptSummary ? { receiptSummary: input.receiptSummary } : {}),
    ...(input.inviteId ? { inviteId: input.inviteId } : {}),
    ...(input.copyableLink ? { copyableLink: input.copyableLink } : {}),
    ...(input.copyableLinkLabel ? { copyableLinkLabel: input.copyableLinkLabel } : {}),
    ...(input.degradedNotice ? { degradedNotice: input.degradedNotice } : {}),
    ...(input.fallbackRoutePath ? { fallbackRoutePath: input.fallbackRoutePath } : {}),
    ...(input.fallbackRouteLabel ? { fallbackRouteLabel: input.fallbackRouteLabel } : {}),
  };
  return {
    version: '1.0',
    updateComponents: {
      surfaceId,
      components: [
        {
          id: `sys_receipt_${surfaceId}`,
          component: 'system_op_confirm',
          props,
        },
      ],
    },
  };
}

/** 构造 business_profile_update L2 确认更新卡片（UI-02） */
export function buildBusinessProfileUpdateSurface(props: BusinessProfileUpdateCardProps): A2UIV1Message {
  return {
    version: '1.0',
    updateComponents: {
      surfaceId: IdFactory.surface(),
      components: [
        {
          id: `biz_profile_${props.approvalId}`,
          component: 'business_profile_update',
          props,
        },
      ],
    },
  };
}

/** 构造 personal_memory_notice 轻提示条（UI-03，经 ToolA2uiResultMarker 输出） */
export function buildPersonalMemoryNoticeSurface(props: PersonalMemoryNoticeBarProps): A2UIV1Message {
  const surfaceId = IdFactory.surface();
  return {
    version: '1.0',
    updateComponents: {
      surfaceId,
      components: [
        {
          id: `personal_mem_${props.memoryId}`,
          component: 'personal_memory_notice',
          props,
        },
      ],
    },
  };
}
