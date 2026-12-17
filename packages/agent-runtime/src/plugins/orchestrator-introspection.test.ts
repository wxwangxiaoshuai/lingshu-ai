import { describe, expect, it } from 'vitest';
import {
  MAX_STATIC_INTROSPECTION_CHARS,
  assembleFiveLayerMessages,
  formatDynamicPulseTailHint,
  formatKbRosterPromptSection,
  formatStaticIntrospectionSection,
  intersectKbSearchScope,
} from '../index.js';

describe('动静分离全局自省与 Prompt Cache 稳定性', () => {
  it('动态经营脉搏变化不影响 stablePrefixHash（NFR-01 / D2）', () => {
    const base = {
      platformBaselinePrompt: '平台底线',
      presetPrompt: '总管家提示词',
      toolDefinitions: [],
      tenantProfileSummary: '租户画像',
      extraSystemSections: ['静态全局自省'],
      historyMessages: [],
      shanghaiNowIso: '2026-12-17T10:00:00+08:00',
      documentAttachments: [],
      userText: '帮我看下今天经营情况',
      userImages: [],
    };

    const run1 = assembleFiveLayerMessages({
      ...base,
      dynamicTailHints: [
        formatDynamicPulseTailHint({ pendingApprovalCount: 2, failedKbDocCount: 1, creditHealthLabel: '充足' })!,
      ],
    });
    const run2 = assembleFiveLayerMessages({
      ...base,
      dynamicTailHints: [
        formatDynamicPulseTailHint({ pendingApprovalCount: 9, failedKbDocCount: 4, creditHealthLabel: '偏低' })!,
      ],
    });

    expect(run1.stablePrefixHash).toBe(run2.stablePrefixHash);
    expect(String(run1.messages[run1.messages.length - 1]?.content)).toContain('待审批 2 条');
    expect(String(run2.messages[run2.messages.length - 1]?.content)).toContain('待审批 9 条');
  });

  it('静态自省文本严格受字符预算上限保护（≤ 800 Token）', () => {
    const longTeam = Array.from({ length: 80 }, (_, idx) => `数字员工_${idx}(INCLUDED)`);
    const text = formatStaticIntrospectionSection(
      {
        roleLabel: '老板',
        permissionSummary: '全租户管理',
        storeTopology: 'SINGLE_STORE',
        planCode: 'PRO',
        teamRosterLines: longTeam,
      },
      ['- [sys_overview] 全域只读'],
    );
    expect(text.length).toBeLessThanOrEqual(MAX_STATIC_INTROSPECTION_CHARS);
    expect(text).toContain('上下文已按预算截断');
  });
});

describe('intersectKbSearchScope 受控收窄与 F-02 跨库越权防护', () => {
  it('SCOPED 仅授权平台库（bizScopes=[]）时，显式请求租户私有库 kbId 严格返回 empty=true', () => {
    const res = intersectKbSearchScope(
      { mode: 'SCOPED', bizScopes: [], platformKbIds: ['kb_plat_1'] },
      ['kb_tenant_secret'],
      undefined,
    );
    expect(res.empty).toBe(true);
  });

  it('SCOPED 仅授权平台库时，显式请求已授权平台库 kbId 精确截断', () => {
    const res = intersectKbSearchScope(
      { mode: 'SCOPED', bizScopes: [], platformKbIds: ['kb_plat_1', 'kb_plat_2'] },
      ['kb_plat_1', 'kb_tenant_secret'],
      undefined,
    );
    expect(res).toEqual({
      empty: false,
      kbIds: ['kb_plat_1'],
      bizScopes: [],
      platformKbIds: ['kb_plat_1'],
    });
  });

  it('EXPLICIT_IDS 请求未授权 kbId 绝不回退全库，直接返回 empty=true', () => {
    const res = intersectKbSearchScope(
      { mode: 'EXPLICIT_IDS', kbIds: ['kb_a', 'kb_b'] },
      ['kb_secret'],
      undefined,
    );
    expect(res.empty).toBe(true);
  });

  it('formatKbRosterPromptSection 截断上限 10 条并区分总管家可写标注', () => {
    const items = Array.from({ length: 12 }, (_, i) => ({
      id: `kb_${i}`,
      name: `知识库 ${i}`,
      bizScope: 'service_faq' as const,
      description: '测试简介',
      docCount: i,
      scope: 'TENANT_GLOBAL' as const,
      storeId: null,
      canWrite: i % 2 === 0,
    }));
    const section = formatKbRosterPromptSection(items, 12, true)!;
    expect(section).toContain('[可写]');
    expect(section).toContain('[只读]');
    expect(section).toContain('共 12 个可见知识库');
    expect(section).not.toContain('kb_11');
  });
});
