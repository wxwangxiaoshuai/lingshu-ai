import {
  CHAT_ATTACHMENT_MODALITY_DEFAULTS,
  MODALITY_DISPLAY_LABELS,
  validateAttachmentAgainstCapabilities,
  type AgentCapabilitiesDto,
  type AgentSessionVisibility,
  type ModalityKey,
  type StoreId,
  type TenantAgentMemoryScope,
} from '@lingshu/shared';
import type { IntentStarterItem } from '@lingshu/ui';
import type { MerchantRole } from '../../session/merchant-session';

/** 可见性选项（单多店自适应折叠，防止非老板传 TENANT_SHARED 触发 403） */
export function getSessionVisibilityOptions(input: {
  readonly role: MerchantRole;
  readonly isSingleStore: boolean;
}): readonly { readonly value: AgentSessionVisibility; readonly label: string }[] {
  if (input.isSingleStore) {
    const teamValue: AgentSessionVisibility =
      input.role === 'tenant_owner' ? 'TENANT_SHARED' : 'STORE_SHARED';
    return [
      { value: 'PRIVATE', label: '仅自己可见' },
      { value: teamValue, label: '团队共享' },
    ];
  }
  const base: { readonly value: AgentSessionVisibility; readonly label: string }[] = [
    { value: 'PRIVATE', label: '仅自己可见' },
    { value: 'STORE_SHARED', label: '本店共享' },
  ];
  if (input.role === 'tenant_owner') {
    base.push({ value: 'TENANT_SHARED', label: '全企共享' });
  }
  return base;
}

/** 偏好记忆写权限与单店默认归属作用域（对齐后端 assertMemoryWriteScope） */
export function resolveMemoryPermission(input: {
  readonly role: MerchantRole;
  readonly isSingleStore: boolean;
}): {
  readonly canCreate: boolean;
  readonly canWriteTenantScope: boolean;
  readonly canWriteStoreScope: boolean;
  readonly defaultCreateScope: TenantAgentMemoryScope;
} {
  if (input.role === 'tenant_owner') {
    return {
      canCreate: true,
      canWriteTenantScope: true,
      canWriteStoreScope: true,
      defaultCreateScope: 'TENANT',
    };
  }
  if (input.role === 'store_manager') {
    return {
      canCreate: true,
      canWriteTenantScope: false,
      canWriteStoreScope: true,
      defaultCreateScope: 'STORE',
    };
  }
  return {
    canCreate: false,
    canWriteTenantScope: false,
    canWriteStoreScope: false,
    defaultCreateScope: 'STORE',
  };
}

/** 多店顶栏切换门店防呆：当前会话属于其他门店时返回 true（切回新门店空态） */
export function shouldResetWorkbenchOnStoreSwitch(
  activeSessionStoreId: string | null | undefined,
  nextStoreId: StoreId | null,
): boolean {
  if (!activeSessionStoreId || !nextStoreId) return false;
  return activeSessionStoreId !== nextStoreId;
}

export const MAX_CHAT_ATTACHMENTS = CHAT_ATTACHMENT_MODALITY_DEFAULTS.maxAttachmentsPerMessage;

const FALLBACK_CAPABILITIES: Pick<AgentCapabilitiesDto, 'modalities'> = {
  modalities: {
    image: {
      status: 'NATIVE',
      allowedMimeTypes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.image.allowedMimeTypes,
      maxSizeBytes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.image.maxSizeBytes,
    },
    audio: { status: 'OFF', allowedMimeTypes: [], maxSizeBytes: 0 },
    video: { status: 'OFF', allowedMimeTypes: [], maxSizeBytes: 0 },
    document: {
      status: 'BRIDGE',
      allowedMimeTypes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.document.allowedMimeTypes,
      maxSizeBytes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.document.maxSizeBytes,
    },
  },
};

/** 前端多模态附件即时校验（严格依据最新能力契约，不消耗预签名请求） */
export function validateChatAttachmentFile(
  file: Pick<File, 'name' | 'type' | 'size'>,
  currentCount: number,
  capabilities?: AgentCapabilitiesDto | null,
  durationSeconds?: number,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  const maxCount = capabilities?.maxAttachmentsPerMessage ?? MAX_CHAT_ATTACHMENTS;
  if (currentCount >= maxCount) {
    return { ok: false, reason: `单条消息最多上传 ${maxCount} 个附件` };
  }
  const verdict = validateAttachmentAgainstCapabilities(
    {
      fileName: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      durationSeconds,
    },
    capabilities ?? FALLBACK_CAPABILITIES,
  );
  return verdict.ok ? { ok: true } : { ok: false, reason: verdict.reason };
}

/** 本地音视频元数据时长预检（不上传即拦截超限文件，3s 超时自动放弃不阻塞） */
export function probeBrowserMediaDuration(file: File): Promise<number | undefined> {
  if (!file.type.startsWith('audio/') && !file.type.startsWith('video/')) {
    return Promise.resolve(undefined);
  }
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return Promise.resolve(undefined);
  }
  return new Promise((resolve) => {
    const el = document.createElement(file.type.startsWith('video/') ? 'video' : 'audio');
    const url = URL.createObjectURL(file);
    let settled = false;
    const finish = (val: number | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      el.removeAttribute('src');
      resolve(val);
    };
    const timer = setTimeout(() => finish(undefined), 3000);
    el.preload = 'metadata';
    el.onloadedmetadata = () => {
      const dur = Number.isFinite(el.duration) && el.duration > 0 ? Math.ceil(el.duration) : undefined;
      finish(dur);
    };
    el.onerror = () => finish(undefined);
    el.src = url;
  });
}

/** 汇总当前数字员工支持的附件类型与降级提示（用于附件按钮 Tooltip） */
export function buildAttachmentCapabilitiesSummary(capabilities: AgentCapabilitiesDto | null): string {
  if (!capabilities) return '上传图片或文档附件';
  const supported: string[] = [];
  const degraded: string[] = [];
  for (const mod of ['image', 'audio', 'video', 'document'] as const satisfies readonly ModalityKey[]) {
    const rule = capabilities.modalities[mod];
    const label = MODALITY_DISPLAY_LABELS[mod];
    if (rule.status === 'NATIVE' || rule.status === 'BRIDGE') {
      const mb = Math.round(rule.maxSizeBytes / (1024 * 1024));
      const dur = rule.maxDurationSeconds ? `/${Math.ceil(rule.maxDurationSeconds / 60)}分钟` : '';
      supported.push(`${label}（≤${mb}MB${dur}）`);
    } else if (rule.status === 'DEGRADED') {
      degraded.push(`${label}暂时繁忙`);
    }
  }
  if (supported.length === 0) {
    return degraded.length > 0 ? degraded.join('，') : '当前数字员工暂不支持上传附件';
  }
  return degraded.length > 0
    ? `支持：${supported.join('、')}；${degraded.join('、')}`
    : `支持：${supported.join('、')}`;
}

/** 估算已启用偏好记忆的注入 Token 占用（中文 ≈ 1.5 Token，英文/数字 ≈ 0.25 Token） */
export function estimateMemoryTokens(contents: readonly string[]): number {
  let total = 0;
  for (const text of contents) {
    for (const ch of text) {
      total += ch.charCodeAt(0) > 127 ? 1.5 : 0.25;
    }
  }
  return Math.ceil(total);
}

/** 根据当前时段生成克制的动态问候语 */
export function getGreetingByHour(hour: number, userName?: string): string {
  const prefix = hour < 12 ? '上午好' : hour < 18 ? '下午好' : '晚上好';
  return userName ? `${prefix}，${userName}` : prefix;
}

/** 工作台首屏问候（对齐 steward-review：你好，称呼） */
export function getWorkbenchGreeting(userName?: string): string {
  const name = userName?.trim();
  return name ? `你好，${name}` : '你好';
}

/** 首屏角色提示，帮助老板 / 店长 / 运营识别当前意图卡口径 */
export function getWorkbenchRoleHint(role: MerchantRole): string {
  if (role === 'tenant_owner') return '老板视角';
  if (role === 'store_manager') return '店长视角';
  return '运营视角';
}

/** 会话列表相对时间：让标题相近的多条会话可互相区分 */
export function formatSessionRelativeTime(iso: string, nowMs: number = Date.now()): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return `${diffDay} 天前`;
  return new Intl.DateTimeFormat('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(ts));
}

/**
 * 会话轨道副标题：优先相对时间；多店附加门店名；
 * 单店且员工名与页头重复时不重复写员工名。
 */
export function buildSessionListSubtitle(input: {
  readonly lastActiveAt: string;
  readonly agentName?: string;
  readonly storeName?: string | null;
  readonly isSingleStore: boolean;
  readonly pageAgentLabel?: string;
  readonly nowMs?: number;
}): string {
  const parts: string[] = [];
  const relative = formatSessionRelativeTime(input.lastActiveAt, input.nowMs);
  if (relative) parts.push(relative);
  if (!input.isSingleStore && input.storeName) parts.push(input.storeName);
  const agentName = input.agentName?.trim();
  if (agentName && agentName !== input.pageAgentLabel) parts.push(agentName);
  return parts.join(' · ');
}

/** 角色自适应意图卡：点击只回填草稿，不自动挂载技能、不直接发送 */
export function getRoleIntentStarters(role: MerchantRole): readonly IntentStarterItem[] {
  if (role === 'tenant_owner') {
    return [
      {
        id: 'owner_probe',
        icon: 'search',
        title: 'AI 搜店实测',
        description: '帮我测一下顾客在豆包、DeepSeek 搜「华阳细软发烫发」能不能找到我们店。',
        prompt: '帮我测一下顾客在豆包、DeepSeek 搜「华阳细软发烫发」能不能找到我们店。',
      },
      {
        id: 'owner_invite',
        icon: 'send',
        title: '周末老客邀约',
        description: '帮我写一条自然一点的周末老客邀约，发之前先给我确认。',
        prompt: '帮我写一条自然一点的周末老客邀约，发之前先给我确认。',
      },
      {
        id: 'owner_compliance',
        icon: 'compliance',
        title: '文案合规自检',
        description: '帮我检查这段宣传语能不能发：「保证烫后完全不伤发，全城最好口碑」。',
        prompt: '帮我检查这段宣传语能不能发：「保证烫后完全不伤发，全城最好口碑」。',
      },
    ];
  }
  if (role === 'store_manager') {
    return [
      {
        id: 'mgr_invite',
        icon: 'send',
        title: '周末老客邀约',
        description: '帮我给上月烫发没回来的老客拟一条自然回访话术，我确认后再下发。',
        prompt: '帮我给上月烫发没回来的老客拟一条自然回访话术，我确认后再下发。',
      },
      {
        id: 'mgr_leads',
        icon: 'message',
        title: '评论区挖线索',
        description: '扫一下我们最近那条细软发视频的评论区，把有到店意向的挑出来。',
        prompt: '扫一下我们最近那条细软发视频的评论区，把有到店意向的挑出来。',
      },
      {
        id: 'mgr_hours',
        icon: 'store',
        title: '更新营业时间',
        description: '把总店营业时间更新为 09:00–21:00，并同步到公开名片。',
        prompt: '把总店营业时间更新为 09:00–21:00，并同步到公开名片。',
      },
    ];
  }
  return [
    {
      id: 'op_check',
      icon: 'compliance',
      title: '文案合规自检',
      description: '帮我看看这篇小红书草稿里有没有违禁词或绝对化表述。',
      prompt: '帮我看看这篇小红书草稿里有没有违禁词或绝对化表述。',
    },
    {
      id: 'op_viral',
      icon: 'scissors',
      title: '爆款拆解起草',
      description: '帮我找最近热门的细软发烫发作品，拆解开头钩子并起草门店版脚本。',
      prompt: '帮我找最近热门的细软发烫发作品，拆解开头钩子并起草门店版脚本。',
    },
    {
      id: 'op_minutes',
      icon: 'file',
      title: '整理例会待办',
      description: '从协作文档里找出本周例会纪要，帮我整理待办清单。',
      prompt: '从协作文档里找出本周例会纪要，帮我整理待办清单。',
    },
  ];
}
