import type { SelectedAssetResolverPort } from '@lingshu/agent-runtime';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import { findAssetsByIds, withTenantTransaction, type LingShuDb } from '@lingshu/db';
import type { AssetId, FileId, Logger } from '@lingshu/shared';

const MEDIA_TYPE_LABELS: Readonly<Record<string, string>> = {
  IMAGE: '图片',
  VIDEO: '视频',
  AUDIO: '音频',
};

const SHOT_ROLE_LABELS: Readonly<Record<string, string>> = {
  HOOK: '吸睛开场',
  PAIN_POINT: '痛点直击',
  DEMO: '产品演示',
  PROOF: '效果背书',
  CTA: '行动引导',
  GENERAL: '通用素材',
};

function truncateSnippet(raw: string | null | undefined, maxChars: number): string | null {
  const cleaned = raw?.replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars)}…` : cleaned;
}

function formatDurationSeconds(durationMs: number | null | undefined): string | null {
  if (!durationMs || durationMs <= 0) return null;
  return `${Math.max(1, Math.round(durationMs / 1000))}秒`;
}

/**
 * Worker 侧直选企业素材解析适配器（920）：
 * 1. 单次批量 IN 查询实时复核租户、门店归属、ACTIVE 状态与非 BLOCKED 合规态；
 * 2. 将全部已选素材格式化为结构化上下文清单，明确指示可直接传 assetId 给 sys_assets/sys_wecom/sys_viral/sys_geo；
 * 3. 若当前员工支持视觉能力，按勾选顺序取最多前 maxVisionImages 张 IMAGE 素材直通视觉输入（单张失败平滑降级）。
 */
export function createSelectedAssetResolverAdapter(deps: {
  readonly db: LingShuDb;
  readonly fileQueryPort: FileQueryPort;
  readonly logger: Logger;
}): SelectedAssetResolverPort {
  return {
    async resolve({ ctx, assetIds, supportsVision, maxVisionImages }) {
      const uniqueIds = [...new Set(assetIds)];
      if (uniqueIds.length === 0) {
        return { contextBlock: null, visionImages: [] };
      }

      const rows = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        findAssetsByIds(tx, ctx.tenantId, uniqueIds),
      );
      const byId = new Map(rows.map((r) => [r.id as AssetId, r]));

      const lines: string[] = [
        '【用户本轮直选的企业素材库资产】',
        '以下素材已由商家在工作台直接勾选，调用 sys_assets / sys_wecom / sys_viral / sys_geo 等工具时可直接引用对应 assetId，无需重复搜索确认：',
      ];
      const visionCandidates: { readonly assetId: AssetId; readonly fileId: FileId; readonly mimeType: string }[] = [];

      for (const [idx, aid] of uniqueIds.entries()) {
        const row = byId.get(aid);
        const outOfStore = Boolean(
          row && ctx.storeId && row.scope === 'STORE_ONLY' && row.storeId !== ctx.storeId,
        );
        if (!row || outOfStore || row.status !== 'ACTIVE') {
          lines.push(`${idx + 1}. [已失效] assetId=${aid}（执行前已被删除或无权访问，请勿使用该素材）`);
          continue;
        }
        if (row.light === 'BLOCKED') {
          lines.push(`${idx + 1}. [已合规下线] assetId=${aid}（因合规风险已下线，严禁使用或外发）`);
          continue;
        }

        const typeLabel = MEDIA_TYPE_LABELS[row.mediaType] ?? row.mediaType;
        const shotLabel = SHOT_ROLE_LABELS[row.shotRole] ?? row.shotRole;
        const allTags = [...new Set([...(row.tags ?? []), ...(row.semanticTags ?? [])])].slice(0, 8);
        const parts: string[] = [
          `${idx + 1}. 「${row.title}」`,
          `assetId=${aid}`,
          `类型=${typeLabel}`,
          `镜头角色=${shotLabel}`,
        ];
        if (row.aspectRatio) parts.push(`比例=${row.aspectRatio}`);
        const dur = formatDurationSeconds(row.durationMs);
        if (dur) parts.push(`时长=${dur}`);
        if (allTags.length > 0) parts.push(`标签=${allTags.join('、')}`);
        if (row.light === 'WARNING') {
          parts.push('【合规提醒：该素材含需留意项，对外发布前请核对措辞与画面合规性】');
        }
        const summary = truncateSnippet(row.aiSummary ?? row.description, 160);
        if (summary) parts.push(`摘要=${summary}`);
        const ocr = truncateSnippet(row.ocrText, 120);
        if (ocr) parts.push(`画面文字=${ocr}`);
        const transcript = truncateSnippet(row.transcript, 140);
        if (transcript) parts.push(`口播转写=${transcript}`);

        lines.push(parts.join(' | '));

        if (supportsVision && row.mediaType === 'IMAGE' && visionCandidates.length < maxVisionImages) {
          visionCandidates.push({
            assetId: aid,
            fileId: row.fileId as FileId,
            mimeType: row.mimeType || 'image/jpeg',
          });
        }
      }

      const visionImages: { readonly imageUrl: string; readonly mimeType: string }[] = [];
      if (visionCandidates.length > 0) {
        const signedResults = await Promise.all(
          visionCandidates.map(async (cand) => {
            try {
              const signed = await deps.fileQueryPort.getSignedReadUrl(ctx.tenantId, cand.fileId, 300, ctx);
              return { imageUrl: signed.url, mimeType: cand.mimeType };
            } catch (err) {
              deps.logger.warn(
                { err, tenantId: ctx.tenantId, assetId: cand.assetId, traceId: ctx.traceId },
                '直选企业图片素材生成视觉签名 URL 失败，已平滑降级为元数据上下文',
              );
              return null;
            }
          }),
        );
        for (const item of signedResults) {
          if (item) visionImages.push(item);
        }
      }

      return {
        contextBlock: lines.join('\n'),
        visionImages,
      };
    },
  };
}
