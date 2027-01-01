import { z } from 'zod';
import {
  MERCHANT_DEEP_LINK_REGISTRY,
  MerchantDeepLinkPageKeySchema,
  IdFactory,
  buildMerchantDeepLink,
  hasAnyPermission,
  type A2UIV1Message,
  type SystemCapabilityPackCode,
} from '@lingshu/shared';
import type {
  SystemCapabilityPack,
  ToolA2uiResultMarker,
  ToolSpec,
} from '@lingshu/agent-runtime';

const SYS_NAV_OPEN_PARAMS = z.object({
  pageKey: MerchantDeepLinkPageKeySchema,
  query: z.record(z.string(), z.string()).optional(),
  reason: z.string().trim().min(1, '请说明前往该页面的原因').max(240),
  contextBadge: z.string().trim().max(80).optional(),
  ctaLabel: z.string().trim().max(32).optional(),
});

/** 构造标准 A2UI v1.0 deep_link_nav 业务卡帧 */
export function buildDeepLinkNavSurfaceMessage(props: {
  readonly pageKey: string;
  readonly pageTitle: string;
  readonly contextBadge?: string;
  readonly reason: string;
  readonly ctaLabel: string;
  readonly routePath: string;
}): A2UIV1Message {
  const surfaceId = IdFactory.surface();
  return {
    version: '1.0',
    updateComponents: {
      surfaceId,
      components: [
        {
          id: `deep_link_${props.pageKey}_${Date.now().toString(36)}`,
          component: 'deep_link_nav',
          props: {
            pageKey: props.pageKey,
            pageTitle: props.pageTitle,
            ...(props.contextBadge ? { contextBadge: props.contextBadge } : {}),
            reason: props.reason,
            ctaLabel: props.ctaLabel,
            routePath: props.routePath,
          },
        },
      ],
    },
  };
}

/** 权限感知站内深链导航能力包（preload=true，L0 只读） */
export function createSysNavPack(): SystemCapabilityPack {
  const openTool: ToolSpec<typeof SYS_NAV_OPEN_PARAMS> = {
    name: 'sys_nav_open',
    displayName: '生成页面直达卡片',
    description:
      '引导用户直达商家端具体业务页面（如知识库详情、审批中心、订阅账单、门店设置）。自动校验目标页权限，无权时仅返回纯文本建议，绝不产出无效跳转卡。',
    parameters: SYS_NAV_OPEN_PARAMS,
    requiredPermission: 'workspace.chat',
    isReadOnly: true,
    timeoutMs: 5_000,
    retryable: true,
    async execute(ctx, args): Promise<ToolA2uiResultMarker | Record<string, unknown>> {
      const entry = MERCHANT_DEEP_LINK_REGISTRY[args.pageKey];
      if (!hasAnyPermission(ctx.role, entry.requiredPermissions)) {
        return {
          ok: true,
          allowed: false,
          pageKey: args.pageKey,
          pageTitle: entry.label,
          suggestedRole: entry.suggestedRole,
          message: `当前账号无权访问「${entry.label}」，请联系${entry.suggestedRole}处理。`,
        };
      }

      const routePath = buildMerchantDeepLink(args.pageKey, args.query);
      const ctaLabel = args.ctaLabel?.trim() || `前往${entry.label}`;
      const card = buildDeepLinkNavSurfaceMessage({
        pageKey: args.pageKey,
        pageTitle: entry.label,
        contextBadge: args.contextBadge,
        reason: args.reason,
        ctaLabel,
        routePath,
      });

      return {
        __a2uiSurfaces: [card],
        data: {
          ok: true,
          allowed: true,
          pageKey: args.pageKey,
          pageTitle: entry.label,
          routePath,
        },
      };
    },
  };

  return {
    packCode: 'sys_nav' satisfies SystemCapabilityPackCode,
    displayName: '页面深链导航',
    description: '生成权限感知的站内页面直达卡片（知识库、审批中心、员工、设置等）',
    executionMode: 'sync',
    preload: true,
    requiredPermissions: ['workspace.chat'],
    minPlanCode: 'TRIAL',
    usageGuide: '仅当需要引导用户前往后台执行重运维（如删整库、充值、权限设置）或查看全量列表时调用 sys_nav_open。',
    tools: [openTool],
  };
}
