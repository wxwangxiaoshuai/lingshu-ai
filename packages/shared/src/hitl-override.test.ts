import { describe, expect, it } from 'vitest';
import { A2UI_BUSINESS_COMPONENT_SCHEMAS } from './a2ui-catalog.js';
import {
  HitlActionOverrideKeySchema,
  isValidHitlActionOverrideKey,
  resolveHitlActionOverride,
} from './hitl-override.js';

describe('HitlActionOverrideKeySchema & resolveHitlActionOverride', () => {
  it('校验合法与非法通配动作键', () => {
    expect(isValidHitlActionOverrideKey('agent.handoff')).toBe(true);
    expect(isValidHitlActionOverrideKey('connector.write.*')).toBe(true);
    expect(isValidHitlActionOverrideKey('connector.conn_abc123.*')).toBe(true);
    expect(isValidHitlActionOverrideKey('connector.conn_abc123.send_msg')).toBe(true);

    expect(isValidHitlActionOverrideKey('*')).toBe(false);
    expect(isValidHitlActionOverrideKey('connector.*')).toBe(false);
    expect(isValidHitlActionOverrideKey('connector.*.write')).toBe(false);
    expect(isValidHitlActionOverrideKey('connector.conn_1.*.*')).toBe(false);
    expect(isValidHitlActionOverrideKey('UPPER.case')).toBe(false);
    expect(HitlActionOverrideKeySchema.safeParse('connector.*.send').success).toBe(false);
  });

  it('按 精确 > 连接器通配 > 类别通配 > 工具默认 解析优先级', () => {
    const overrides = {
      'connector.write.*': 'L2_INLINE_CONFIRM' as const,
      'connector.conn_crm.*': 'L3_STRONG_APPROVAL' as const,
      'connector.conn_crm.create_lead': 'L1_AUTO' as const,
    };

    expect(
      resolveHitlActionOverride('connector.conn_crm.create_lead', overrides, {
        defaultLevel: 'L2_INLINE_CONFIRM',
        isExternalWrite: true,
      }),
    ).toEqual({
      level: 'L1_AUTO',
      matchSource: 'EXACT',
      matchedKey: 'connector.conn_crm.create_lead',
    });

    expect(
      resolveHitlActionOverride('connector.conn_crm.update_lead', overrides, {
        defaultLevel: 'L2_INLINE_CONFIRM',
        isExternalWrite: true,
      }),
    ).toEqual({
      level: 'L3_STRONG_APPROVAL',
      matchSource: 'CONNECTOR_WILDCARD',
      matchedKey: 'connector.conn_crm.*',
    });

    expect(
      resolveHitlActionOverride('connector.conn_erp.create_order', overrides, {
        defaultLevel: 'L1_AUTO',
        isExternalWrite: true,
      }),
    ).toEqual({
      level: 'L2_INLINE_CONFIRM',
      matchSource: 'CATEGORY_WILDCARD',
      matchedKey: 'connector.write.*',
    });

    // 只读连接器工具不命中 connector.write.*
    expect(
      resolveHitlActionOverride('connector.conn_erp.list_orders', overrides, {
        defaultLevel: 'L1_AUTO',
        isExternalWrite: false,
      }),
    ).toEqual({
      level: 'L1_AUTO',
      matchSource: 'TOOL_DEFAULT',
      matchedKey: null,
    });
  });

  it('硬红线门禁不允许被覆写降级，但允许保持或升级', () => {
    const overrides = {
      'connector.conn_pay.refund': 'L1_AUTO' as const,
    };
    expect(
      resolveHitlActionOverride('connector.conn_pay.refund', overrides, {
        defaultLevel: 'L3_STRONG_APPROVAL',
        isExternalWrite: true,
        isHardRedline: true,
      }),
    ).toEqual({
      level: 'L3_STRONG_APPROVAL',
      matchSource: 'TOOL_DEFAULT',
      matchedKey: null,
    });
  });

  it('hitl_approval 严格 A2UI Schema 支持可选 hitlMatchSource 与 hitlMatchedKey', () => {
    const valid = A2UI_BUSINESS_COMPONENT_SCHEMAS.hitl_approval.safeParse({
      approvalId: 'hitl_01',
      level: 'L2_INLINE_CONFIRM',
      title: '外部写入确认',
      summary: '准备向外部系统写入记录',
      hitlMatchSource: 'CONNECTOR_WILDCARD',
      hitlMatchedKey: 'connector.conn_crm.*',
    });
    expect(valid.success).toBe(true);

    // 兼容未传新字段的旧审批卡
    const legacy = A2UI_BUSINESS_COMPONENT_SCHEMAS.hitl_approval.safeParse({
      approvalId: 'hitl_02',
      level: 'L3_STRONG_APPROVAL',
      title: '敏感操作',
      summary: '需要强审批',
    });
    expect(legacy.success).toBe(true);
  });
});
