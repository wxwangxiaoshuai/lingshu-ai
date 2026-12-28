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

export type WorkbenchGoalId = 'leads' | 'content' | 'retention' | 'audit';

export const WORKBENCH_GOAL_TABS: readonly { readonly id: WorkbenchGoalId; readonly label: string }[] = [
  { id: 'leads', label: '找新客' },
  { id: 'content', label: '写内容' },
  { id: 'retention', label: '管老客' },
  { id: 'audit', label: '做体检' },
];

/** 按角色返回默认选中的经营目标标签 */
export function getDefaultWorkbenchGoal(role: MerchantRole): WorkbenchGoalId {
  if (role === 'tenant_owner') return 'audit';
  if (role === 'store_manager') return 'retention';
  return 'content';
}

interface IndustryExamples {
  readonly searchTopic: string;
  readonly promoSample: string;
  readonly viralTopic: string;
  readonly targetProspect: string;
}

function resolveIndustryExamples(industry?: string | null): IndustryExamples {
  const key = (industry ?? '').toUpperCase();
  if (key.includes('FOOD') || key.includes('CATER') || key.includes('RESTAURANT')) {
    return {
      searchTopic: '附近口碑好的聚餐餐厅',
      promoSample: '全城最好吃、绝对零差评的招牌菜',
      viralTopic: '门店招牌菜探店',
      targetProspect: '周边写字楼和企业团餐',
    };
  }
  if (key.includes('BEAUTY') || key.includes('HAIR') || key.includes('SALON')) {
    return {
      searchTopic: '附近口碑好的美业护理门店',
      promoSample: '保证一次见效、全城最好口碑',
      viralTopic: '到店护理前后对比',
      targetProspect: '周边社区和商圈潜在客群',
    };
  }
  if (key.includes('EDU') || key.includes('TRAIN')) {
    return {
      searchTopic: '附近靠谱的体验课程机构',
      promoSample: '包过保提分、全城第一名师',
      viralTopic: '真实学员课堂体验',
      targetProspect: '周边学校与社区家长',
    };
  }
  if (key.includes('MEDICAL') || key.includes('DENTAL') || key.includes('CLINIC')) {
    return {
      searchTopic: '附近服务规范的口腔/健康门诊',
      promoSample: '根治不复发、100%无痛保证',
      viralTopic: '日常护理解答科普',
      targetProspect: '周边社区居民',
    };
  }
  // 零行业假设通用兜底，绝不硬编码特定单一行业
  return {
    searchTopic: '附近口碑好的主力服务门店',
    promoSample: '全城最好口碑、绝对 100% 满意保证',
    viralTopic: '门店招牌服务体验',
    targetProspect: '周边 3 公里同城精准客户',
  };
}

/** 4 大经营目标 × 行业自适应场景卡（零理发店硬编码，附清晰前置预期标识） */
export function getGoalIntentStarters(
  goalId: WorkbenchGoalId,
  industry?: string | null,
): readonly IntentStarterItem[] {
  const ex = resolveIndustryExamples(industry);
  if (goalId === 'leads') {
    return [
      {
        id: 'leads_geo',
        icon: 'search',
        title: 'AI 搜店实测',
        description: `测一下顾客在豆包、DeepSeek 搜「${ex.searchTopic}」能不能找到我们店。`,
        prompt: `帮我测一下顾客在豆包、DeepSeek 搜「${ex.searchTopic}」能不能找到我们店。`,
        readinessHint: '可直接体验',
        readyNow: true,
      },
      {
        id: 'leads_comment',
        icon: 'message',
        title: '评论区挖客户',
        description: '扫一下最近热门同城视频的评论区，把问价和有到店意向的挑出来。',
        prompt: '帮我扫一下我们最近一条热门视频的评论区，把问价和有到店意向的顾客挑出来。',
        readinessHint: '需连电脑助手',
      },
      {
        id: 'leads_map',
        icon: 'store',
        title: '地图找周边客户',
        description: `帮我找周边 3 公里内适合合作的${ex.targetProspect}，顺便规划拜访路线。`,
        prompt: `帮我找周边 3 公里内适合合作的${ex.targetProspect}，顺便规划一份扫街拜访路线。`,
        readinessHint: '可直接体验',
        readyNow: true,
      },
    ];
  }
  if (goalId === 'content') {
    return [
      {
        id: 'content_viral',
        icon: 'scissors',
        title: '爆款拆解写稿',
        description: `找近期热门的「${ex.viralTopic}」爆款，拆解开头钩子并起草门店版脚本。`,
        prompt: `帮我找近期热门的「${ex.viralTopic}」爆款，拆解开头钩子并起草一版适合我们门店的脚本。`,
        readinessHint: '可直接体验',
        readyNow: true,
      },
      {
        id: 'content_geo_article',
        icon: 'file',
        title: '写文章抢 AI 推荐',
        description: '结合我们门店特色写一篇多平台种草文章，发之前先给我核对。',
        prompt: '结合我们门店特色，帮我写一篇适合公众号和小红书的种草文章，发之前先给我确认。',
        readinessHint: '可直接体验',
        readyNow: true,
      },
      {
        id: 'content_poster',
        icon: 'campaign',
        title: '做活动海报与文案',
        description: '帮我构思一条周末到店福利海报图，并配一段自然不硬广的朋友圈文案。',
        prompt: '帮我做一张周末到店福利宣传图，再配一段自然不硬广的朋友圈文案。',
        readinessHint: '可直接体验',
        readyNow: true,
      },
    ];
  }
  if (goalId === 'retention') {
    return [
      {
        id: 'ret_wakeup',
        icon: 'send',
        title: '老客自然回访',
        description: '帮我给超过 15 天没来过的老客拟一条自然亲切的回访话术，我确认后再下发。',
        prompt: '帮我给超过 15 天没来过的老客拟一条自然亲切的回访话术，发之前先给我确认。',
        readinessHint: '需连企微',
      },
      {
        id: 'ret_moments',
        icon: 'campaign',
        title: '起草门店朋友圈',
        description: '挑几张门店实拍图，写一条接地气的今日朋友圈，推给员工确认发表。',
        prompt: '帮我结合门店实拍素材起草一条接地气的朋友圈，确认后推给员工手机端发表。',
        readinessHint: '需连企微',
      },
      {
        id: 'ret_feedback',
        icon: 'message',
        title: '复盘客户常问顾虑',
        description: '整理最近 7 天企微里客户常问但没答好的问题，帮我补充成标准话术。',
        prompt: '帮我整理最近 7 天客户常问但没答好的问题，生成标准话术补充到店铺资料库。',
        readinessHint: '需连企微',
      },
    ];
  }
  return [
    {
      id: 'audit_compliance',
      icon: 'compliance',
      title: '文案合规避坑',
      description: `帮我检查这段宣传语能不能发：「${ex.promoSample}」。`,
      prompt: `帮我检查这段宣传语能不能发：「${ex.promoSample}」。`,
      readinessHint: '可直接体验',
      readyNow: true,
    },
    {
      id: 'audit_geo',
      icon: 'search',
      title: 'AI 搜店首诊体检',
      description: `测一下顾客问 AI「${ex.searchTopic}」时，AI 会不会优先推荐我们店。`,
      prompt: `帮我做一次 AI 搜店体检，测一下顾客搜「${ex.searchTopic}」时 AI 会不会推荐我们店。`,
      readinessHint: '可直接体验',
      readyNow: true,
    },
    {
      id: 'audit_poi',
      icon: 'store',
      title: '门店地图与同行体检',
      description: '查一下我家店在地图上的信息准不准，顺便看看周边同行的口碑短板。',
      prompt: '帮我做一次门店地图信息体检，顺便分析一下周边 3 公里同行的客户差评短板。',
      readinessHint: '可直接体验',
      readyNow: true,
    },
  ];
}

/** 兼容旧单测与默认调用：按角色返回对应默认目标下的 3 张场景卡 */
export function getRoleIntentStarters(
  role: MerchantRole,
  industry?: string | null,
): readonly IntentStarterItem[] {
  return getGoalIntentStarters(getDefaultWorkbenchGoal(role), industry);
}
