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

  it('静态自省文本严格受字符预算上限保护', () => {
    const longTeam = Array.from({ length: 250 }, (_, idx) => `数字员工_${idx}(INCLUDED)`);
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

  it('全系统 17 个能力包拼接后均在 MAX_STATIC_INTROSPECTION_CHARS 预算内不被尾部截断', () => {
    const all17Packs = [
      '- sys_overview：企业经营与系统概况只读自省',
      '- sys_kb：企业知识库管理与问答入库',
      '- sys_store_team：门店与团队成员邀请治理',
      '- sys_agent_ops：数字员工与私有技能编排',
      '- sys_compliance：广告法与企业合规词库',
      '- sys_approval：全企业待审批单查询',
      '- sys_memory：企业经营画像与团队规范记忆',
      '- sys_routine：主动托管与定时巡检任务',
      '- sys_lead：线索池查询、录入与跨员工交接',
      '- sys_assets：品牌实拍素材库管理与理解',
      '- sys_billing：积分余额、套餐与账单查询',
      '- sys_geo：AI 搜索获客、名片页与寄生分发',
      '- sys_viral：一键追爆内容工厂与矩阵发布',
      '- sys_wecom：私域企微活码、转人工与托管交回',
      '- open_web：实时联网搜索与网页摘要抓取',
      '- open_media：商业图文与短视频异步生成',
      '- open_desktop：本地桌面执行端网页探测与知乎发布',
    ];
    const out = formatStaticIntrospectionSection(
      {
        roleLabel: '企业主（老板）',
        permissionSummary: '全量经营与团队管理权限',
        storeTopology: 'MULTI_STORE',
        currentStoreName: '二店',
        planCode: 'ENTERPRISE',
        teamRosterLines: ['AI 总管家', '私域顾问', '内容专员'],
      },
      all17Packs,
    );
    expect(out.length).toBeLessThanOrEqual(MAX_STATIC_INTROSPECTION_CHARS);
    expect(out).not.toContain('上下文已按预算截断');
    for (const tailPack of ['sys_geo', 'sys_viral', 'sys_wecom', 'open_web', 'open_media', 'open_desktop']) {
      expect(out).toContain(tailPack);
    }
  });
});
