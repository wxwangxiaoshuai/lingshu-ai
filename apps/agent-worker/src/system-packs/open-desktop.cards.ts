import {
  A2UI_PROTOCOL_VERSION,
  IdFactory,
  isSafeExternalHttpUrl,
  type A2UIV1Message,
  type ContentInspectCardProps,
  type ContentIntelPlatform,
  type DesktopExecutionCardProps,
  type GeoRealtimeProbeCardProps,
  type PublicContentIntelCardProps,
} from '@lingshu/shared';

export const DESKTOP_INTEL_COPY = {
  DEGRADED_OPEN_WEB:
    '以上为公开网页检索参考，不含抖音/小红书站内真实赞藏与评论。绑定门店电脑桌面端即可直抓站内真爆款（0 额外工具费）。',
  SAFETY_HINT: '本机真实环境 · 只读低频护航 · 0 额外工具费',
  OPEN_WEB_UNAVAILABLE:
    '当前环境暂未开启公开联网检索。绑定门店电脑桌面端后，可直接通过本机抓取抖音/小红书/知乎站内真实爆款。',
  GEO_OFFLINE:
    'AI 搜店真机实测需要在线桌面端模拟真实提问，当前暂无在线电脑。您可以绑定并开启桌面端，或先使用云端快检评估曝光情况。',
} as const;

export function buildDesktopExecutionCard(props: DesktopExecutionCardProps): A2UIV1Message {
  return {
    version: A2UI_PROTOCOL_VERSION,
    updateComponents: {
      surfaceId: IdFactory.surface(),
      components: [
        {
          id: 'desktop_exec_root',
          component: 'desktop_execution',
          props: props as unknown as Record<string, unknown>,
        },
      ],
    },
  };
}

export function buildPublicContentIntelCardMessage(
  props: PublicContentIntelCardProps,
): A2UIV1Message {
  return {
    version: A2UI_PROTOCOL_VERSION,
    updateComponents: {
      surfaceId: IdFactory.surface(),
      rootComponentId: 'public_content_intel_root',
      components: [
        {
          id: 'public_content_intel_root',
          component: 'public_content_intel_card',
          props: props as unknown as Record<string, unknown>,
        },
      ],
    },
  };
}

export function buildContentInspectCardMessage(props: ContentInspectCardProps): A2UIV1Message {
  return {
    version: A2UI_PROTOCOL_VERSION,
    updateComponents: {
      surfaceId: IdFactory.surface(),
      rootComponentId: 'content_inspect_root',
      components: [
        {
          id: 'content_inspect_root',
          component: 'content_inspect_card',
          props: props as unknown as Record<string, unknown>,
        },
      ],
    },
  };
}

export function buildGeoRealtimeProbeCardMessage(
  props: GeoRealtimeProbeCardProps,
): A2UIV1Message {
  return {
    version: A2UI_PROTOCOL_VERSION,
    updateComponents: {
      surfaceId: IdFactory.surface(),
      rootComponentId: 'geo_realtime_probe_root',
      components: [
        {
          id: 'geo_realtime_probe_root',
          component: 'geo_realtime_probe_card',
          props: props as unknown as Record<string, unknown>,
        },
      ],
    },
  };
}

function matchDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/** 根据作品 URL 识别所属内容情报平台（仅支持抖音/小红书/知乎，严格域名后缀匹配以防域名欺骗） */
export function detectContentIntelPlatformFromUrl(rawUrl: string): ContentIntelPlatform | null {
  if (!isSafeExternalHttpUrl(rawUrl)) return null;
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (matchDomain(host, 'douyin.com') || matchDomain(host, 'iesdouyin.com')) return 'douyin';
    if (matchDomain(host, 'xiaohongshu.com') || matchDomain(host, 'xhslink.com')) return 'xiaohongshu';
    if (matchDomain(host, 'zhihu.com')) return 'zhihu';
    return null;
  } catch {
    return null;
  }
}

/** 统一解包 desktop_executions.resultJson（兼容新版 resultJson.data 与旧版 output JSON 信封） */
export function extractDesktopExecutionData(
  resultJson: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  if (!resultJson) return null;
  if (resultJson.data && typeof resultJson.data === 'object') {
    return resultJson.data as Record<string, unknown>;
  }
  if (typeof resultJson.output === 'string' && resultJson.output.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(resultJson.output) as { data?: unknown };
      if (parsed && typeof parsed.data === 'object' && parsed.data !== null) {
        return parsed.data as Record<string, unknown>;
      }
      return parsed as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  return null;
}
