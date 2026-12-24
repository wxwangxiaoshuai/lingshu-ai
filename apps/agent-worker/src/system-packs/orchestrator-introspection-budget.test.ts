import { describe, expect, it } from 'vitest';
import {
  AgentToolGovernanceRegistry,
  DEFAULT_PLATFORM_BASELINE_PROMPT,
  formatStaticIntrospectionSection,
  MAX_STATIC_INTROSPECTION_CHARS,
  registerSystemPackGovernanceSpecs,
  SYS_TEAM_CHANGE_ROLE_ARGS_SCHEMA,
  SYS_TEAM_CREATE_INVITE_ARGS_SCHEMA,
  SYS_TEAM_CREATE_MEMBER_DIRECT_ARGS_SCHEMA,
} from '@lingshu/agent-runtime';
import type { LingShuDb } from '@lingshu/db';
import type { TenantContext, TenantId, TraceId, UserId } from '@lingshu/shared';
import { assembleWorkerSystemPacks } from './index.js';
import { createSysGeoPack } from './sys-geo.pack.js';

function createTestPackRegistry() {
  return assembleWorkerSystemPacks({
    db: {} as LingShuDb,
    assetVersion: 'v1' as never,
    webSearchProvider: {} as never,
    webFetchImpl: (() => Promise.resolve(new Response())) as unknown as typeof fetch,
    handsDispatcher: {} as never,
    modelRuntime: {} as never,
    desktopDispatcher: {} as never,
    complianceGuard: {} as never,
  });
}

describe('全量真实 17 个系统能力包静态自省预算与 FR-12 提示词/路由契约验证', () => {
  it('真实装配全部系统能力包后经 pruneForContext 生成的 catalogSummaryLines 拼接后不超过 MAX_STATIC_INTROSPECTION_CHARS 且无截断', () => {
    const { registry } = createTestPackRegistry();

    const allPacks = registry.listAllPacks();
    expect(allPacks.length).toBe(17);

    const ctx: TenantContext = {
      tenantId: 'ten_budget_test' as TenantId,
      userId: 'usr_owner_1' as UserId,
      role: 'tenant_owner',
      traceId: 'trc_budget_1' as TraceId,
    };
    const pruned = registry.pruneForContext(ctx, 'ENTERPRISE');

    const worstCaseTeamRoster = Array.from(
      { length: 10 },
      (_, idx) => `官方专项数字员工_${idx + 1}(TEMP_HIRE_REQUIRED)`,
    );
    const text = formatStaticIntrospectionSection(
      {
        roleLabel: '企业主（老板）',
        permissionSummary: '全企业经营、门店与团队治理权限',
        storeTopology: 'MULTI_STORE',
        currentStoreName: '华东区旗舰体验中心超长名称测试门店'.repeat(3).slice(0, 64),
        planCode: 'ENTERPRISE',
        teamRosterLines: worstCaseTeamRoster,
      },
      pruned.catalogSummaryLines,
    );

    expect(text.length).toBeLessThanOrEqual(MAX_STATIC_INTROSPECTION_CHARS);
    expect(text).not.toContain('上下文已按预算截断');
    // 确认尾部关键能力包全部完整保留
    for (const packCode of ['sys_geo', 'sys_viral', 'sys_wecom', 'open_web', 'open_media', 'open_desktop']) {
      expect(text).toContain(packCode);
    }
    // FR-12：静态自省包含交互准则且目录准确区分加入申请与通用审批
    expect(text).toContain('[总管家交互准则]');
    expect(text).toContain('sys_team_list_join_requests');
    expect(text).toContain('当前角色不能生成邀请链接，请联系老板处理');
    expect(text).toContain('严禁输出内部 ID');
    expect(text).toContain('加入申请');
  });

  it('FR-12：角色枚举包含中文同义词描述、平台底线提示禁内部 ID 且直出审批卡、GEO 消除草稿+发布双层审批', () => {
    for (const schema of [
      SYS_TEAM_CREATE_INVITE_ARGS_SCHEMA,
      SYS_TEAM_CREATE_MEMBER_DIRECT_ARGS_SCHEMA,
      SYS_TEAM_CHANGE_ROLE_ARGS_SCHEMA,
    ]) {
      const roleDesc = schema.shape.role.description ?? '';
      expect(roleDesc).toContain('运营专员');
      expect(roleDesc).toContain('运营决策');
      expect(roleDesc).toContain('店长');
    }

    expect(DEFAULT_PLATFORM_BASELINE_PROMPT).toContain('严禁输出内部 ID');
    expect(DEFAULT_PLATFORM_BASELINE_PROMPT).toContain('不要先发文字二次追问确认');

    const { registry } = createTestPackRegistry();
    const teamPack = registry.getPack('sys_store_team')!;
    const approvalPack = registry.getPack('sys_approval')!;
    expect(teamPack.description).toContain('加入申请');
    expect(approvalPack.description).toContain('sys_store_team');

    // GEO：草稿 L1_AUTO，发布 L2_INLINE_CONFIRM 硬红线，消除双层审批
    const geoPack = createSysGeoPack({
      anchorService: {} as never,
      syndicateService: {} as never,
    });
    const draftAnchor = geoPack.tools.find((t) => t.name === 'geo_draft_anchor_page')!;
    const publishAnchor = geoPack.tools.find((t) => t.name === 'geo_publish_anchor')!;
    expect(draftAnchor.hitlLevel).toBe('L1_AUTO');
    expect(publishAnchor.hitlLevel).toBe('L2_INLINE_CONFIRM');

    const govRegistry = new AgentToolGovernanceRegistry();
    registerSystemPackGovernanceSpecs(govRegistry);
    expect(govRegistry.getSpec('geo_draft_anchor_page')?.hitlLevel).toBe('L1_AUTO');
    expect(govRegistry.getSpec('geo_publish_anchor')?.hitlLevel).toBe('L2_INLINE_CONFIRM');
    expect(govRegistry.getSpec('geo_publish_anchor')?.isHardRedline).toBe(true);
  });
});
