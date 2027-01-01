import { z } from 'zod';
import {
  AppError,
  buildMerchantDeepLink,
  hasPermission,
  IdFactory,
  ViralContentFormatSchema,
  ViralPlatformSchema,
  ViralTaskIdSchema,
  type A2UIV1Message,
  type SystemCapabilityPackCode,
  type TenantContext,
  type ViralDraftId,
  type ViralPlatform,
  type ViralTaskId,
} from '@lingshu/shared';
import type { SystemCapabilityPack, ToolA2uiResultMarker, ToolSpec } from '@lingshu/agent-runtime';

export interface SysViralPackDeps {
  readonly feedAndDeconstruct?: (
    ctx: TenantContext,
    input: { readonly referenceLink?: string; readonly referenceText?: string },
  ) => Promise<{ readonly id: string; readonly title: string; readonly hookType?: string; readonly highlights?: readonly string[] }>;
  readonly generateDrafts?: (
    ctx: TenantContext,
    input: {
      readonly taskId: ViralTaskId;
      readonly platforms: readonly ViralPlatform[];
      readonly formats: readonly ('IMAGE_NOTE' | 'LIGHT_VIDEO' | 'SPOKEN_SCRIPT')[];
    },
  ) => Promise<{
    readonly taskId: string;
    readonly drafts: ReadonlyArray<{
      readonly id: ViralDraftId;
      readonly version: number;
      readonly platform: ViralPlatform;
      readonly contentFormat: 'IMAGE_NOTE' | 'LIGHT_VIDEO' | 'SPOKEN_SCRIPT';
      readonly title: string;
      readonly bodyText: string;
      readonly complianceStatus: 'PASS' | 'WARNING' | 'BLOCKED';
      readonly diffCheckStatus: 'PASS' | 'BLOCKED';
    }>;
  }>;
  readonly submitOrPublish?: (
    ctx: TenantContext,
    input: { readonly taskId: ViralTaskId },
  ) => Promise<{
    readonly mode: 'APPROVAL_REQUESTED' | 'PUBLISHED_ENQUEUED';
    readonly summaryText: string;
    readonly items: ReadonlyArray<{
      readonly publishItemId: string;
      readonly platform: ViralPlatform;
      readonly platformLabel: string;
      readonly accountDisplayName: string;
      readonly status: string;
    }>;
  }>;
  readonly queryRadar?: (
    ctx: TenantContext,
  ) => Promise<ReadonlyArray<{ readonly id: string; readonly title: string; readonly isHighPotential: boolean }>>;
  readonly queryRoi?: (
    ctx: TenantContext,
  ) => Promise<{ readonly publishedCount: number; readonly totalExposure: number }>;
}

const PLATFORM_LABEL: Record<string, string> = {
  douyin: '抖音',
  xiaohongshu: '小红书',
  wechat_channels: '视频号',
};

/** Feature 931 总管家 sys_viral 系统能力包（5 工具，接入真实服务并产出标准 A2UI Surface 载荷） */
export function createSysViralPack(deps: SysViralPackDeps = {}): SystemCapabilityPack {
  const feedTool: ToolSpec = {
    name: 'viral_feed_and_deconstruct',
    description: '投喂爆款作品链接或口播文本进行结构化基因拆解并输出爆款拆解卡。',
    parameters: z.object({
      referenceLink: z.string().trim().max(1000).optional(),
      referenceText: z.string().trim().max(5000).optional(),
    }),
    requiredPermission: 'content.generate',
    isReadOnly: false,
    meterKey: null,
    billingOwnership: 'DOWNSTREAM_SERVICE',
    async execute(ctx, args) {
      if (!deps.feedAndDeconstruct) {
        throw AppError.of({
          code: 'VIRAL_SERVICE_UNAVAILABLE',
          httpStatus: 503,
          message: '追爆拆解服务暂未就绪，请稍后重试',
        });
      }
      const parsed = args as { referenceLink?: string; referenceText?: string };
      const task = await deps.feedAndDeconstruct(ctx, parsed);
      const viralCenterPath = buildMerchantDeepLink('viral_center');
      const surface: A2UIV1Message = {
        version: '1.0',
        updateComponents: {
          surfaceId: IdFactory.surface(),
          components: [
            {
              id: `viral_deconstruct_${task.id}`,
              component: 'viral_deconstruct_card',
              props: {
                taskId: task.id,
                title: task.title,
                sourceLabel: parsed.referenceLink ? '手动链接' : '口播文本',
                hookType: task.hookType ?? '痛点反差钩子',
                recommendedFormat: 'LIGHT_VIDEO',
                highlights:
                  task.highlights && task.highlights.length > 0
                    ? [...task.highlights]
                    : ['前 3 秒抛出痛点反差', '中段展示门店实拍证据'],
                viralCenterPath,
                resolvedState: 'ACTIVE',
              },
            },
          ],
        },
      };
      return {
        __a2uiSurfaces: [surface],
        data: {
          ok: true,
          output: `已完成爆款结构拆解：${task.title}，可直接在下方卡片一键生成本品牌差异化内容。`,
          taskId: task.id,
          viralCenterPath,
        },
      } satisfies ToolA2uiResultMarker;
    },
  };

  const generateTool: ToolSpec = {
    name: 'viral_generate_drafts',
    description: '按拆解基因融合品牌知识库与实拍素材库生成多平台差异化草稿。',
    parameters: z.object({
      taskId: ViralTaskIdSchema,
      platforms: z.array(ViralPlatformSchema).min(1).max(5),
      formats: z.array(ViralContentFormatSchema).min(1).max(3),
    }),
    requiredPermission: 'content.generate',
    isReadOnly: false,
    meterKey: null,
    billingOwnership: 'DOWNSTREAM_SERVICE',
    async execute(ctx, args) {
      if (!deps.generateDrafts) {
        throw AppError.of({
          code: 'VIRAL_SERVICE_UNAVAILABLE',
          httpStatus: 503,
          message: '追爆草稿生成服务暂未就绪，请稍后重试',
        });
      }
      const parsed = args as {
        taskId: ViralTaskId;
        platforms: ViralPlatform[];
        formats: ('IMAGE_NOTE' | 'LIGHT_VIDEO' | 'SPOKEN_SCRIPT')[];
      };
      const generated = await deps.generateDrafts(ctx, parsed);
      const first = generated.drafts[0];
      const data = {
        ok: true,
        output: `已为任务生成 ${generated.drafts.length} 个平台差异化草稿，支持在分镜大弹窗微调并确认发布。`,
        taskId: parsed.taskId,
        drafts: generated.drafts,
        detailPath: buildMerchantDeepLink('viral_task_detail', { taskId: parsed.taskId }),
      };
      if (!first) return data;
      const surface: A2UIV1Message = {
        version: '1.0',
        updateComponents: {
          surfaceId: IdFactory.surface(),
          components: [
            {
              id: `viral_draft_${first.id}`,
              component: 'viral_draft_card',
              props: {
                taskId: parsed.taskId,
                draftId: first.id,
                draftVersion: first.version,
                platform: first.platform,
                platformLabel: PLATFORM_LABEL[first.platform] ?? first.platform,
                contentFormat: first.contentFormat,
                title: first.title,
                summaryPreview: first.bodyText.slice(0, 120),
                complianceStatus: first.complianceStatus,
                diffCheckStatus: first.diffCheckStatus,
                storyboardThumbs: [],
                canDecide: hasPermission(ctx.role, 'content.publish'),
              },
            },
          ],
        },
      };
      return {
        __a2uiSurfaces: [surface],
        data,
      } satisfies ToolA2uiResultMarker;
    },
  };

  const publishTool: ToolSpec = {
    name: 'viral_submit_or_publish',
    description: '按角色提交追爆发布审批或发起安全矩阵发布，输出发布进度状态卡。',
    parameters: z.object({
      taskId: ViralTaskIdSchema,
    }),
    requiredPermission: 'content.publish',
    delegatable: true,
    isReadOnly: false,
    isWriteExternal: true,
    recoveryPolicy: 'MANUAL_RECONCILE',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_viral.submit_or_publish',
    async execute(ctx, args) {
      if (!deps.submitOrPublish) {
        throw AppError.of({
          code: 'VIRAL_SERVICE_UNAVAILABLE',
          httpStatus: 503,
          message: '追爆发布服务暂未就绪，请稍后重试',
        });
      }
      const parsed = args as { taskId: ViralTaskId };
      const res = await deps.submitOrPublish(ctx, parsed);
      const roiRoutePath = buildMerchantDeepLink('viral_roi');
      const data = {
        ok: true,
        output: res.summaryText,
        taskId: parsed.taskId,
        roiRoutePath,
        items: res.items,
      };
      // ViralPublishCardPropsSchema 要求 items.min(1)，无发布子项时不发非法空卡片
      if (res.items.length === 0) return data;
      const surface: A2UIV1Message = {
        version: '1.0',
        updateComponents: {
          surfaceId: IdFactory.surface(),
          components: [
            {
              id: `viral_publish_${parsed.taskId}`,
              component: 'viral_publish_card',
              props: {
                taskId: parsed.taskId,
                taskStatus: res.mode === 'APPROVAL_REQUESTED' ? 'PENDING_APPROVAL' : 'PUBLISHING',
                summaryText: res.summaryText,
                items: res.items,
                roiRoutePath,
              },
            },
          ],
        },
      };
      return {
        __a2uiSurfaces: [surface],
        data,
      } satisfies ToolA2uiResultMarker;
    },
  };

  const radarTool: ToolSpec = {
    name: 'viral_query_radar',
    description: '查询本店今日爆款雷达高潜推荐条目（发现列表 0 积分）。',
    parameters: z.object({}),
    requiredPermission: 'workspace.chat',
    isReadOnly: true,
    async execute(ctx) {
      const items = deps.queryRadar ? await deps.queryRadar(ctx) : [];
      return {
        ok: true,
        output:
          items.length > 0
            ? `当前雷达共 ${items.length} 条推荐，其中高潜 ${items.filter((i) => i.isHighPotential).length} 条。`
            : '当前雷达暂无新增高潜推荐，可在追爆中心配置行业词或对标账号。',
        items,
        viralCenterPath: buildMerchantDeepLink('viral_center'),
      };
    },
  };

  const roiTool: ToolSpec = {
    name: 'viral_query_roi',
    description: '查询追爆已发作品的互动与线索转化 ROI 概览。',
    parameters: z.object({}),
    requiredPermission: 'lead.view',
    isReadOnly: true,
    async execute(ctx) {
      const roi = deps.queryRoi ? await deps.queryRoi(ctx) : { publishedCount: 0, totalExposure: 0 };
      return {
        ok: true,
        output: `当前已发布追爆作品 ${roi.publishedCount} 条，累计曝光/播放 ${roi.totalExposure}。`,
        ...roi,
        roiRoutePath: buildMerchantDeepLink('viral_roi'),
      };
    },
  };

  return {
    packCode: 'sys_viral' satisfies SystemCapabilityPackCode,
    displayName: '一键追爆内容工厂',
    description: '支持爆款链接/口播拆解、差异化内容生成、爆款雷达查询与作品效果复盘。',
    executionMode: 'sync',
    preload: false,
    requiredPermissions: ['workspace.chat', 'content.generate'],
    minPlanCode: 'TRIAL',
    usageGuide:
      '1. 投喂爆款链接或口播文调用 viral_feed_and_deconstruct；\n' +
      '2. 生成多平台差异化草稿调用 viral_generate_drafts；\n' +
      '3. 提交审批或矩阵发布调用 viral_submit_or_publish；\n' +
      '4. 查询今日雷达与作品 ROI 调用 viral_query_radar / viral_query_roi。',
    tools: [feedTool, generateTool, publishTool, radarTool, roiTool],
  };
}
