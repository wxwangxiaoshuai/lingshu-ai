import { createHash } from 'node:crypto';
import {
  agentPresetRepository,
  withPlatformAdminTransaction,
  type AgentPresetRow,
  type LingShuDb,
} from '@lingshu/db';
import {
  AppError,
  DEFAULT_AGENT_CONNECTOR_POLICY,
  DEFAULT_AGENT_KB_POLICY,
  PLATFORM_TENANT_ID,
  type TenantId,
} from '@lingshu/shared';
import type { PresetResolverPort, ResolvedAgentPreset } from '../ports/extension-ports.js';

/** 确定性灰度分桶：同一租户对同一员工始终落入固定桶 0..99 */
export function computeCanaryBucket(tenantId: TenantId, agentCode: string): number {
  const digest = createHash('sha256').update(`${tenantId}:${agentCode}`, 'utf8').digest();
  return digest.readUInt32BE(0) % 100;
}

/** 为新建会话选择数字员工版本号（白名单/确定性分桶命中灰度则选 canaryVersion，否则选 publishedVersion） */
export function selectPresetVersionForNewSession(
  preset: Pick<AgentPresetRow, 'agentCode' | 'publishedVersion' | 'canaryVersion' | 'canaryPercent' | 'canaryTenantIds'>,
  tenantId: TenantId,
): number {
  if (preset.canaryVersion !== null) {
    const whitelist = Array.isArray(preset.canaryTenantIds) ? preset.canaryTenantIds : [];
    if (whitelist.includes(tenantId) || computeCanaryBucket(tenantId, preset.agentCode) < preset.canaryPercent) {
      return preset.canaryVersion;
    }
  }
  if (preset.publishedVersion === null) {
    throw AppError.of({
      code: 'AGENT_PRESET_VERSION_NOT_FOUND',
      httpStatus: 404,
      message: `数字员工 ${preset.agentCode} 尚无已发布版本`,
    });
  }
  return preset.publishedVersion;
}

/** 生产级 DB Preset 解析适配器（100% 数据驱动 + 老会话 pinnedVersion 代际保留） */
export function createDbPresetResolverAdapter(deps: { readonly db: LingShuDb }): PresetResolverPort {
  return {
    async exists(_ctx, agentCode) {
      return withPlatformAdminTransaction(deps.db, async (tx) => {
        const preset = await agentPresetRepository.findByCodePlatform(tx, agentCode);
        return Boolean(preset && preset.status === 'ACTIVE' && preset.publishedVersion !== null);
      });
    },

    async resolve(ctx, agentCode, opts): Promise<ResolvedAgentPreset> {
      return withPlatformAdminTransaction(deps.db, async (tx) => {
        const isPlatformPinnedTest =
          ctx.tenantId === PLATFORM_TENANT_ID && opts?.pinnedVersion !== undefined;
        const preset = await agentPresetRepository.findByCodePlatform(tx, agentCode);
        if (!preset || (!isPlatformPinnedTest && preset.status !== 'ACTIVE')) {
          throw AppError.of({
            code: 'AGENT_PRESET_INVALID',
            httpStatus: 404,
            message: `数字员工 ${agentCode} 不存在或已停用`,
          });
        }

        const targetVersion = opts?.pinnedVersion ?? selectPresetVersionForNewSession(preset, ctx.tenantId);
        let verRow = await agentPresetRepository.findVersionPlatform(tx, agentCode, targetVersion);
        // 商业租户老会话允许回退 publishedVersion；平台试跑禁止静默回退（AC-09）
        if (
          !verRow &&
          !isPlatformPinnedTest &&
          opts?.pinnedVersion !== undefined &&
          preset.publishedVersion !== null
        ) {
          verRow = await agentPresetRepository.findVersionPlatform(tx, agentCode, preset.publishedVersion);
        }
        if (!verRow) {
          throw AppError.of({
            code: 'AGENT_PRESET_VERSION_NOT_FOUND',
            httpStatus: 404,
            message: `数字员工 ${agentCode} 版本 v${targetVersion} 不存在或已被删除`,
          });
        }

        return {
          agentCode: preset.agentCode,
          presetVersion: verRow.version,
          interactionMode: preset.interactionMode,
          prompt: verRow.systemPrompt,
          modelProfileKey: verRow.modelProfileKey || 'chat.standard',
          allowedTools: Array.isArray(verRow.allowedTools) ? verRow.allowedTools : [],
          connectorPolicy: verRow.connectorPolicy ?? DEFAULT_AGENT_CONNECTOR_POLICY,
          kbPolicy: verRow.kbPolicy ?? DEFAULT_AGENT_KB_POLICY,
          delegateTargetCodes: Array.isArray(verRow.delegateTargetCodes) ? verRow.delegateTargetCodes : null,
          handoffTargetCodes: Array.isArray(verRow.handoffTargetCodes) ? verRow.handoffTargetCodes : null,
          boundSkillCodes: verRow.boundSkillCodes ?? null,
          harnessPolicy: verRow.harnessPolicy ?? {},
          hitlActionOverrides: verRow.hitlActionOverrides ?? {},
        };
      });
    },
  };
}
