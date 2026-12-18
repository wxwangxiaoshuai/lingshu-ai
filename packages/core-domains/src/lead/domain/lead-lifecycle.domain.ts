import {
  AppError,
  type LeadInvalidReason,
  type LeadLostReason,
  type LeadStatus,
  type StoreId,
  type TenantContext,
} from '@lingshu/shared';

export interface MergeOutcomeDecision {
  readonly nextStatus: LeadStatus;
  readonly shouldTriggerHandoff: boolean;
  readonly recordWonRepeatInquiry: boolean;
  readonly clearCloseFields: boolean;
}

/**
 * 同身份二次触达分状态合拢决策（BR-02）：
 * - 活跃态（NEW/CONTACTING/QUALIFIED）：仅追加触点，严禁重复派发交接（防扣费与骚扰）；
 * - 终态 LOST/INVALID：自动重激活为 NEW，并按 autoHandoff 触发新一轮交接；
 * - 终态 WON：保持 WON 不重置，追加复购咨询活动提醒。
 */
export function decideMergeBehavior(
  currentStatus: LeadStatus,
  autoHandoff: boolean,
): MergeOutcomeDecision {
  if (currentStatus === 'LOST' || currentStatus === 'INVALID') {
    return {
      nextStatus: 'NEW',
      shouldTriggerHandoff: autoHandoff,
      recordWonRepeatInquiry: false,
      clearCloseFields: true,
    };
  }
  if (currentStatus === 'WON') {
    return {
      nextStatus: 'WON',
      shouldTriggerHandoff: false,
      recordWonRepeatInquiry: true,
      clearCloseFields: false,
    };
  }
  return {
    nextStatus: currentStatus,
    shouldTriggerHandoff: false,
    recordWonRepeatInquiry: false,
    clearCloseFields: false,
  };
}

/**
 * 校验状态推进、成交额追加与 LOST/INVALID 严格分域（BR-04）
 */
export function validateProgressMutation(input: {
  readonly currentStatus: LeadStatus;
  readonly targetStatus?: LeadStatus;
  readonly dealAmountDeltaCents?: number | null;
  readonly lostReason?: LeadLostReason | null;
  readonly invalidReason?: LeadInvalidReason | null;
}): void {
  const effectiveStatus = input.targetStatus ?? input.currentStatus;

  if (input.dealAmountDeltaCents != null) {
    if (!Number.isSafeInteger(input.dealAmountDeltaCents) || input.dealAmountDeltaCents <= 0) {
      throw AppError.validation({ dealAmountDeltaCents: ['成交金额必须为大于 0 的整数分'] });
    }
    if (effectiveStatus !== 'WON') {
      throw AppError.validation({
        dealAmountDeltaCents: ['仅已成交（WON）状态允许录入或追加成交金额'],
      });
    }
  }
  if (input.lostReason && effectiveStatus !== 'LOST') {
    throw AppError.validation({ lostReason: ['流失原因仅适用于已流失（LOST）状态'] });
  }
  if (input.invalidReason && effectiveStatus !== 'INVALID') {
    throw AppError.validation({ invalidReason: ['无效原因仅适用于无效流量（INVALID）状态'] });
  }
  if (input.lostReason && input.invalidReason) {
    throw AppError.validation({
      lostReason: ['流失原因与无效流量原因不可同时填写'],
    });
  }
}

/**
 * 跨 Agent 线索交接路由优先级解析（P0-3 评审铁律）：
 * 显式入参 targetAgentCode > 归因规则默认员工 > 门店路由配置 > 租户默认路由配置
 */
export function resolveTargetAgentCode(input: {
  readonly explicitTargetAgentCode?: string | null;
  readonly ruleDefaultAgentCode?: string | null;
  readonly storeDefaultAgentCode?: string | null;
  readonly tenantDefaultAgentCode?: string | null;
}): string | null {
  const candidates = [
    input.explicitTargetAgentCode,
    input.ruleDefaultAgentCode,
    input.storeDefaultAgentCode,
    input.tenantDefaultAgentCode,
  ];
  for (const code of candidates) {
    const trimmed = code?.trim();
    if (trimmed) return trimmed;
  }
  return null;
}

/**
 * 多店权限收窄辅助（BR-07）：
 * - tenant_owner / platform_admin：可看全租户（undefined）或指定门店；
 * - store_manager / store_operator：强制收窄至 ctx.storeId；请求非本门店返回 403。
 */
export function resolveScopedStoreIds(
  ctx: Pick<TenantContext, 'role' | 'storeId'>,
  requestedStoreId?: StoreId | null,
): StoreId[] | undefined {
  if (ctx.role === 'tenant_owner' || ctx.role === 'platform_admin') {
    return requestedStoreId ? [requestedStoreId] : undefined;
  }
  if (!ctx.storeId) {
    throw AppError.forbidden('当前账号未绑定门店，无法访问门店线索数据');
  }
  if (requestedStoreId && requestedStoreId !== ctx.storeId) {
    throw AppError.forbidden('无权访问其他门店的线索数据');
  }
  return [ctx.storeId];
}

/** 校验单条线索的门店访问权限 */
export function assertLeadStoreAccess(
  ctx: Pick<TenantContext, 'role' | 'storeId'>,
  leadStoreId: StoreId,
): void {
  if (ctx.role === 'tenant_owner' || ctx.role === 'platform_admin') return;
  if (!ctx.storeId || ctx.storeId !== leadStoreId) {
    throw AppError.forbidden('无权访问其他门店的线索数据');
  }
}
