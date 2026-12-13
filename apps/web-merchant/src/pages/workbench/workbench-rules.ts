import type { AgentSessionVisibility, StoreId, TenantAgentMemoryScope } from '@lingshu/shared';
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

const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const DOC_MIMES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/csv',
  'text/markdown',
  'text/plain',
]);
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_DOC_BYTES = 20 * 1024 * 1024;
export const MAX_CHAT_ATTACHMENTS = 10;

/** 前端多模态附件即时校验（不消耗预签名请求） */
export function validateChatAttachmentFile(
  file: Pick<File, 'name' | 'type' | 'size'>,
  currentCount: number,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  if (currentCount >= MAX_CHAT_ATTACHMENTS) {
    return { ok: false, reason: `单条消息最多上传 ${MAX_CHAT_ATTACHMENTS} 个附件` };
  }
  if (IMAGE_MIMES.has(file.type)) {
    return file.size <= MAX_IMAGE_BYTES
      ? { ok: true }
      : { ok: false, reason: `图片「${file.name}」超过 10MB 限制` };
  }
  if (DOC_MIMES.has(file.type)) {
    return file.size <= MAX_DOC_BYTES
      ? { ok: true }
      : { ok: false, reason: `文档「${file.name}」超过 20MB 限制` };
  }
  return { ok: false, reason: `不支持的文件格式「${file.name}」，仅支持图片与常见办公文档` };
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

/** 工作台首屏问候（对齐 workbench.html：你好，称呼） */
export function getWorkbenchGreeting(userName?: string): string {
  const name = userName?.trim();
  return name ? `你好，${name}` : '你好';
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

/** 角色自适应可编辑结构化意图启动器（每项均绑定与文案语义对应的图标） */
export function getRoleIntentStarters(role: MerchantRole): readonly IntentStarterItem[] {
  if (role === 'tenant_owner') {
    return [
      {
        id: 'owner_campaign',
        icon: 'campaign',
        title: '周末怎么吸引',
        emphasis: '顾客到店？',
        description: '策划到店引流活动，并给出图文笔记与合规建议',
        prompt: '帮我策划本周末的到店引流活动，输出一套小红书图文笔记文案和合规自检建议。',
      },
      {
        id: 'owner_brief',
        icon: 'analytics',
        title: '这周的客户',
        emphasis: '都从哪来？',
        description: '复盘各渠道获客与内容转化',
        prompt: '请帮我复盘本周各渠道的获客与内容转化表现，给出下周最值得优先推进的 3 项动作。',
      },
      {
        id: 'owner_compliance',
        icon: 'compliance',
        title: '这段文案',
        emphasis: '有违规风险吗？',
        description: '检查广告法与平台违规并给出改写',
        prompt: '请帮我检查下面这段推广文案是否存在广告法或平台违规风险，并给出合规改写建议。',
      },
    ];
  }
  if (role === 'store_manager') {
    return [
      {
        id: 'mgr_xhs',
        icon: 'note',
        title: '帮本店写一篇',
        emphasis: '小红书种草？',
        description: '突出门店特色体验、真实口碑与合规表达',
        prompt: '请为本店写一篇小红书种草图文笔记，包含吸引点击的标题、正文结构和标签建议。',
      },
      {
        id: 'mgr_leads',
        icon: 'leads',
        title: '高意向客户',
        emphasis: '怎么跟进？',
        description: '针对比价、观望与预约改期客户生成自然回复模板',
        prompt: '帮我准备 3 套门店高意向客户的私信跟进话术，覆盖询问价格、犹豫观望和预约到店场景。',
      },
      {
        id: 'mgr_script',
        icon: 'video',
        title: '30 秒探店',
        emphasis: '脚本怎么拍？',
        description: '包含黄金 3 秒开场、镜头分镜与合规口播词',
        prompt: '帮我写一份 30 秒的门店探店短视频脚本，包含开场钩子、分镜画面和口播文案。',
      },
    ];
  }
  return [
    {
      id: 'op_reply',
      icon: 'reply',
      title: '这条回复',
      emphasis: '怎样更自然？',
      description: '兼顾亲切语气、引导到店与平台合规要求',
      prompt: '请帮我润色以下客户咨询回复，要求语气亲切自然且不触发平台违规：\n',
    },
    {
      id: 'op_copy',
      icon: 'note',
      title: '今天的朋友圈',
      emphasis: '写哪三条？',
      description: '配图建议 + 3 条不同风格的短文案',
      prompt: '请帮我写 3 条适合今天发布的门店朋友圈种草短文案，并给出配图建议。',
    },
    {
      id: 'op_check',
      icon: 'compliance',
      title: '发出去之前',
      emphasis: '先做合规自检？',
      description: '快速排查违禁词并替换安全表述',
      prompt: '请帮我检查以下待发布文案的合规风险，并直接标出需要修改的地方：\n',
    },
  ];
}
