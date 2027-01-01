import { describe, expect, it } from 'vitest';
import {
  AgentToolGovernanceRegistry,
  createSystemCapabilityPackRegistry,
  registerSystemPackGovernanceSpecs,
} from '@lingshu/agent-runtime';
import { OFFICIAL_INDUSTRY_SKILL_SEEDS, OFFICIAL_PRESET_SEEDS } from '@lingshu/db';
import { SYSTEM_CAPABILITY_PACK_CODES, TENANT_INDUSTRIES, type TenantContext } from '@lingshu/shared';
import { createOpenDesktopPack } from './open-desktop.pack.js';
import { createOpenMediaPack } from './open-media.pack.js';
import { createOpenWebPack } from './open-web.pack.js';
import { createSysAgentOpsPack } from './sys-agent-ops.pack.js';
import { createSysApprovalPack } from './sys-approval.pack.js';
import { createSysAssetsPack } from './sys-assets.pack.js';
import { createSysCompliancePack } from './sys-compliance.pack.js';
import { createSysGeoPack } from './sys-geo.pack.js';
import { createSysKbPack } from './sys-kb.pack.js';
import { createSysLeadPack } from './sys-lead.pack.js';
import { createSysLegalPack } from './sys-legal.pack.js';
import { createSysMapPack } from './sys-map.pack.js';
import { createSysMemoryPack } from './sys-memory.pack.js';
import { createSysNavPack } from './sys-nav.pack.js';
import { createSysOverviewPack } from './sys-overview.pack.js';
import { createSysRoutinePack } from './sys-routine.pack.js';
import { createSysStoreTeamPack } from './sys-store-team.pack.js';
import { createSysViralPack } from './sys-viral.pack.js';
import { createSysWecomPack } from './sys-wecom.pack.js';

const ownerCtx: TenantContext = {
  tenantId: 'ten_spec_test' as TenantContext['tenantId'],
  userId: 'usr_owner_test' as TenantContext['userId'],
  role: 'tenant_owner',
  traceId: 'trc_spec_test' as TenantContext['traceId'],
};

const managerCtx: TenantContext = {
  ...ownerCtx,
  userId: 'usr_mgr_test' as TenantContext['userId'],
  role: 'store_manager',
};

const operatorCtx: TenantContext = {
  ...ownerCtx,
  userId: 'usr_op_test' as TenantContext['userId'],
  role: 'store_operator',
};

function buildFullRealPackRegistry() {
  const noopDb = {} as never;
  const noopObj = {} as never;
  return createSystemCapabilityPackRegistry([
    createSysOverviewPack({ db: noopDb }),
    createSysNavPack(),
    createSysKbPack({ db: noopDb }),
    createSysApprovalPack({ db: noopDb }),
    createSysStoreTeamPack({ db: noopDb }),
    createSysAgentOpsPack({ db: noopDb }),
    createSysCompliancePack({ db: noopDb }),
    createSysMemoryPack({ db: noopDb }),
    createSysRoutinePack({ db: noopDb }),
    createSysLeadPack({ db: noopDb }),
    createSysLegalPack({ db: noopDb }),
    createSysGeoPack({}),
    createSysAssetsPack(noopObj, noopObj, noopObj),
    createSysViralPack({}),
    createSysWecomPack({ db: noopDb }),
    createSysMapPack({}),
    createOpenWebPack(noopObj),
    createOpenMediaPack(noopObj),
    createOpenDesktopPack({ dispatcher: noopObj, complianceGuard: noopObj, commentMiningService: noopObj }),
  ]);
}

describe('907 真实 18 原生能力包按岗声明式装配与强只读/子能力剪枝（AC-02 / AC-03 / AC-04 / NFR-02）', () => {
  const registry = buildFullRealPackRegistry();
  const seedByCode = new Map(OFFICIAL_PRESET_SEEDS.map((s) => [s.agentCode, s]));

  it('NFR-02: 全部 7 位专项员工的初始预载工具数均 <= 22，且所有 TOOL_ALLOWLIST 工具名均真实存在', () => {
    for (const spec of OFFICIAL_PRESET_SEEDS) {
      if (spec.agentCode === 'orchestrator') continue;
      const bindings = spec.systemPackBindings ?? [];
      expect(bindings.length).toBeGreaterThan(0);

      const view = registry.pruneForContext(ownerCtx, 'ENTERPRISE', { packBindings: bindings });
      expect(view.preloadedTools.length).toBeLessThanOrEqual(22);

      // 校验每个 TOOL_ALLOWLIST 声明的工具名都能在真实 Pack 中命中，杜绝拼错工具名
      for (const b of bindings) {
        if (b.access === 'TOOL_ALLOWLIST') {
          const pack = registry.getPack(b.packCode);
          expect(pack).toBeDefined();
          const realNames = new Set(pack!.tools.map((t) => t.name));
          for (const allowed of b.allowedToolNames ?? []) {
            expect(realNames.has(allowed)).toBe(true);
          }
        }
      }
    }
  });

  it('AC-03 / BR-05: AI 销冠教练（private_skill）仅拿到企微/线索只读工具，运营专员无法拿到企业技能写入工具，跨 Worker 恢复双桶命中且拦截越权写', () => {
    const bindings = seedByCode.get('private_skill')!.systemPackBindings!;

    const ownerView = registry.pruneForContext(ownerCtx, 'TRIAL', { packBindings: bindings });
    const ownerPreloadedNames = ownerView.preloadedTools.map((t) => t.name);
    // 企微/线索只读工具可见
    expect(ownerPreloadedNames).toContain('sys_wecom_daily_brief');
    expect(ownerPreloadedNames).toContain('sys_wecom_feedback_summary');
    expect(ownerPreloadedNames).toContain('sys_lead_list');
    expect(ownerPreloadedNames).toContain('sys_lead_roi_summary');
    // 企微/线索写工具硬隔离不可见
    expect(ownerPreloadedNames).not.toContain('sys_wecom_prepare_wakeup');
    expect(ownerPreloadedNames).not.toContain('sys_wecom_prepare_channel_code');
    expect(ownerPreloadedNames).not.toContain('sys_lead_create');
    expect(ownerPreloadedNames).not.toContain('sys_lead_progress');
    expect(ownerPreloadedNames).not.toContain('sys_lead_handoff');
    // 老板具备企业技能写工具
    expect(ownerPreloadedNames.some((n) => n.startsWith('sys_agent_'))).toBe(true);

    // 运营专员：企业技能写工具被角色权限自动剪枝
    const opView = registry.pruneForContext(operatorCtx, 'PRO', { packBindings: bindings });
    const opAllNames = [
      ...opView.preloadedTools.map((t) => t.name),
      ...[...opView.onDemandPacks.values()].flatMap((p) => p.tools.map((t) => t.name)),
    ];
    expect(opAllNames).toContain('sys_wecom_daily_brief');
    expect(opAllNames.some((n) => n.startsWith('sys_agent_'))).toBe(false);

    // 跨 Worker 双桶恢复：sys_agent_ops 默认 preload=false 但 binding.preload=true，恢复必须命中
    const agentOpsToolName = ownerPreloadedNames.find((n) => n.startsWith('sys_agent_'))!;
    const recoveredWrite = registry.resolveToolForContext(ownerCtx, 'PRO', 'sys_agent_ops', agentOpsToolName, {
      packBindings: bindings,
    });
    expect(recoveredWrite?.name).toBe(agentOpsToolName);

    // 跨 Worker 恢复二次复核：private_skill 试图恢复 sys_wecom 写工具返回 null
    const blockedWecomWrite = registry.resolveToolForContext(
      ownerCtx,
      'PRO',
      'sys_wecom',
      'sys_wecom_prepare_wakeup',
      { packBindings: bindings },
    );
    expect(blockedWecomWrite).toBeNull();
  });

  it('AC-04 / BR-01: 经营分析大脑（multi_store_brain）仅获 sys_store_list 与各业务域只读查询工具，零业务写工具', () => {
    const bindings = seedByCode.get('multi_store_brain')!.systemPackBindings!;
    const view = registry.pruneForContext(ownerCtx, 'PRO', { packBindings: bindings });
    const names = view.preloadedTools.map((t) => t.name);

    expect(names).toContain('sys_store_list');
    expect(names).toContain('sys_lead_list');
    expect(names).toContain('sys_lead_roi_summary');
    expect(names).toContain('geo_overview_query');
    expect(names).toContain('geo_roi_funnel_query');
    expect(names).toContain('viral_query_radar');
    expect(names).toContain('viral_query_roi');
    expect(names).toContain('sys_wecom_daily_brief');

    // 团队管理与各域写工具全部被剪枝
    expect(names.some((n) => n.startsWith('sys_team_'))).toBe(false);
    expect(names).not.toContain('sys_lead_create');
    expect(names).not.toContain('geo_draft_anchor_page');
    expect(names).not.toContain('viral_submit_or_publish');
    expect(names).not.toContain('sys_wecom_prepare_moments');

    // 店长（store_manager）触发经营分析大脑：sys_store_list 因限 tenant_owner 被安全剪枝，但仍保有各业务域只读工具且零写工具
    const mgrView = registry.pruneForContext(managerCtx, 'PRO', { packBindings: bindings });
    const mgrNames = mgrView.preloadedTools.map((t) => t.name);
    expect(mgrNames).not.toContain('sys_store_list');
    expect(mgrNames).toContain('sys_lead_list');
    expect(mgrNames).toContain('sys_lead_roi_summary');
    expect(mgrNames).toContain('geo_overview_query');
    expect(mgrNames).toContain('viral_query_radar');
    expect(mgrNames).toContain('sys_wecom_daily_brief');
    expect(mgrNames).not.toContain('sys_lead_create');
    expect(mgrNames).not.toContain('sys_wecom_prepare_moments');
  });

  it('AC-02: 全域拓客雷达（radar）与 GEO 专员严格遵守桌面与素材子能力白名单', () => {
    const radarView = registry.pruneForContext(ownerCtx, 'PRO', {
      packBindings: seedByCode.get('radar')!.systemPackBindings!,
    });
    const radarNames = radarView.preloadedTools.map((t) => t.name);
    expect(radarNames).toContain('desktop_comments_scan');
    expect(radarNames).not.toContain('desktop_zhihu_article');
    expect(radarNames).not.toContain('desktop_geo_probe');

    const geoView = registry.pruneForContext(ownerCtx, 'PRO', {
      packBindings: seedByCode.get('geo')!.systemPackBindings!,
    });
    const geoPreloaded = geoView.preloadedTools.map((t) => t.name);
    expect(geoPreloaded).toContain('map_poi_competitor_radar');
    expect(geoPreloaded).toContain('sys_assets_search');
    expect(geoPreloaded).not.toContain('sys_assets_sync_desktop');
  });

  it('906 AC-05 / BR-07: 全部 24 条 INDUSTRY 行业技能覆盖 8 大一级行业各 3 条，且 requiredSystemPacks 100% 为目标专项员工 systemPackBindings 真子集（零 deniedPacks）', () => {
    expect(OFFICIAL_INDUSTRY_SKILL_SEEDS).toHaveLength(24);
    const byIndustry = new Map<string, number>();
    for (const skill of OFFICIAL_INDUSTRY_SKILL_SEEDS) {
      byIndustry.set(skill.industryCode, (byIndustry.get(skill.industryCode) ?? 0) + 1);
      expect(skill.requiredSystemPacks.length).toBeGreaterThan(0);

      for (const agentCode of skill.targetAgentCodes) {
        const preset = seedByCode.get(agentCode as (typeof OFFICIAL_PRESET_SEEDS)[number]['agentCode']);
        expect(preset, `技能 ${skill.skillCode} 引用了不存在的专项员工 ${agentCode}`).toBeDefined();
        const boundPackCodes = new Set((preset!.systemPackBindings ?? []).map((b) => b.packCode));
        for (const packCode of skill.requiredSystemPacks) {
          expect(
            boundPackCodes.has(packCode),
            `技能 ${skill.skillCode} 声明的 ${packCode} 不在专项员工 ${agentCode} 的 systemPackBindings 中`,
          ).toBe(true);
        }
      }
    }
    for (const ind of TENANT_INDUSTRIES) {
      expect(byIndustry.get(ind), `一级行业 ${ind} 应恰好有 3 条行业精选技能`).toBe(3);
    }
  });

  it('防漂移门禁：registerSystemPackGovernanceSpecs 声明的 isWriteExternal 与实际 ToolSpec 100% 一致', () => {
    const govRegistry = new AgentToolGovernanceRegistry();
    registerSystemPackGovernanceSpecs(govRegistry);
    const allToolsByName = new Map<string, NonNullable<ReturnType<typeof registry.getPack>>['tools'][number]>();
    for (const packCode of SYSTEM_CAPABILITY_PACK_CODES) {
      const pack = registry.getPack(packCode);
      if (!pack) continue;
      for (const tool of pack.tools) {
        allToolsByName.set(tool.name, tool);
      }
    }
    for (const [toolName, real] of allToolsByName.entries()) {
      const gov = govRegistry.getSpec(toolName);
      if (!gov) continue;
      if (gov.isWriteExternal === true) {
        expect(
          real.isWriteExternal,
          `外部写工具 ${toolName} 在 ToolSpec 遗漏 isWriteExternal: true（会导致 Dry-Run 穿透与崩溃误重试）`,
        ).toBe(true);
        expect(
          real.recoveryPolicy,
          `外部写工具 ${toolName} 必须显式声明 recoveryPolicy`,
        ).toBeDefined();
      }
    }
    const viralPublishTool = allToolsByName.get('viral_submit_or_publish');
    expect(viralPublishTool?.requiredPermission).toBe('content.publish');
    expect(viralPublishTool?.delegatable).toBe(true);
  });
});
