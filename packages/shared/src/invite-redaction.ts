import type { A2UIV1Message } from './a2ui.js';
import type { ProjectedSessionMessage } from './agent.js';
import type { UserRole } from './enums.js';
import type { TeamInviteId } from './ids.js';
import { hasPermission } from './permissions.js';

/** COPY-06：无权操作人看到的邀请回执脱敏文案 */
export const INVITE_SECRET_MASK_COPY = '邀请链接仅对有权限的操作人可见';

const INVITE_PATH_RE = /(?:https?:\/\/[^\s"'<>]+)?\/invite\/[A-Za-z0-9_-]{6,}/g;
const INVITE_TOKEN_FIELD_RE = /"(?:token|invitePath|copyableLink)"\s*:\s*"[^"]*"/g;
const INVITE_LINK_CAPTURE_RE = /\/invite\/([A-Za-z0-9_-]{6,})/;
const MAX_STREAM_PENDING_CHARS = 256;

/** 无昵称成员展示名脱敏格式化：严禁回落未脱敏明文手机号 */
export function formatMemberDisplayName(displayName: string | null | undefined, mobile: string): string {
  if (displayName?.trim()) return displayName.trim();
  return mobile.length >= 7 ? `${mobile.slice(0, 3)}****${mobile.slice(-4)}` : '企业成员';
}

/** 判定当前读者是否具备复制团队邀请链接的实时权限（BR-04） */
export function canCopyInviteLink(viewer: { readonly role: UserRole }): boolean {
  return hasPermission(viewer.role, 'team.manage');
}

/** 从链接文本中提取 /invite/{token} 的 token 段 */
export function extractInviteTokenFromLink(link: string): string | null {
  const match = INVITE_LINK_CAPTURE_RE.exec(link);
  return match?.[1] ?? null;
}

/** 从历史 WAL 回执卡片中提取可能遗留的邀请 token 集合 */
export function extractInviteTokensFromSurface(surface: A2UIV1Message): string[] {
  if (!('updateComponents' in surface)) return [];
  const tokens: string[] = [];
  for (const comp of surface.updateComponents.components) {
    if (comp.component !== 'system_op_confirm') continue;
    const link = typeof comp.props['copyableLink'] === 'string' ? comp.props['copyableLink'] : '';
    const token = extractInviteTokenFromLink(link);
    if (token) tokens.push(token);
  }
  return tokens;
}

/** 文本级邀请凭证剥离：替换 /invite/{token}、JSON 敏感字段及本会话已知裸 token */
export function redactInviteSecretsInText(
  text: string,
  sessionTokens: readonly string[] = [],
): string {
  if (!text) return text;
  let next = text
    .replace(INVITE_PATH_RE, INVITE_SECRET_MASK_COPY)
    .replace(/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g, INVITE_SECRET_MASK_COPY)
    .replace(INVITE_TOKEN_FIELD_RE, '"token":""');
  for (const token of sessionTokens) {
    if (token && token.length >= 8 && next.includes(token)) {
      next = next.split(token).join('');
    }
  }
  return next;
}

function isInviteReceiptComponent(comp: { readonly component: string; readonly props: Record<string, unknown> }): boolean {
  if (comp.component !== 'system_op_confirm') return false;
  if (comp.props['mode'] !== 'RECEIPT') return false;
  if (typeof comp.props['inviteId'] === 'string' && comp.props['inviteId'].startsWith('inv_')) return true;
  if (typeof comp.props['copyableLink'] === 'string' && comp.props['copyableLink'].includes('/invite/')) return true;
  return false;
}

/**
 * 读者出口投影单张 A2UI 卡片：
 * - 非邀请回执卡原样返回；
 * - 无 team.manage 权限读者：移除 copyableLink / inviteId / copyableLinkLabel 并写入 COPY-06；
 * - 有 team.manage 权限读者：去除明文 copyableLink，新回执保留 inviteId，历史 WAL 回执按 token 映射回填 inviteId。
 */
export function projectInviteSurface(
  viewer: { readonly role: UserRole },
  surface: A2UIV1Message,
  tokenToInviteId?: ReadonlyMap<string, TeamInviteId>,
): A2UIV1Message {
  if (!('updateComponents' in surface)) return surface;
  let changed = false;
  const nextComponents = surface.updateComponents.components.map((comp) => {
    const props = comp.props as Record<string, unknown>;
    if (!isInviteReceiptComponent({ component: comp.component, props })) {
      return comp;
    }
    changed = true;
    const {
      copyableLink,
      copyableLinkLabel,
      inviteId,
      receiptSummary,
      degradedNotice,
      ...rest
    } = props;
    const safeSummary =
      typeof receiptSummary === 'string' ? redactInviteSecretsInText(receiptSummary) : undefined;
    const safeNotice =
      typeof degradedNotice === 'string' ? redactInviteSecretsInText(degradedNotice) : undefined;

    if (!canCopyInviteLink(viewer)) {
      return {
        ...comp,
        props: {
          ...rest,
          receiptSummary: safeSummary ? `${safeSummary}（${INVITE_SECRET_MASK_COPY}）` : INVITE_SECRET_MASK_COPY,
          ...(safeNotice ? { degradedNotice: safeNotice } : {}),
        },
      };
    }

    // 有权读者：优先保留已有 inviteId；历史 WAL 仅含 copyableLink 时尝试反查 inviteId
    let resolvedInviteId =
      typeof inviteId === 'string' && inviteId.startsWith('inv_') ? inviteId : undefined;
    if (!resolvedInviteId && typeof copyableLink === 'string' && tokenToInviteId) {
      const token = extractInviteTokenFromLink(copyableLink);
      if (token) resolvedInviteId = tokenToInviteId.get(token);
    }

    return {
      ...comp,
      props: {
        ...rest,
        ...(safeSummary ? { receiptSummary: safeSummary } : {}),
        ...(safeNotice ? { degradedNotice: safeNotice } : {}),
        ...(resolvedInviteId
          ? {
              inviteId: resolvedInviteId,
              copyableLinkLabel: typeof copyableLinkLabel === 'string' ? copyableLinkLabel : '复制邀请链接',
            }
          : {}),
      },
    };
  });

  if (!changed) return surface;
  return {
    ...surface,
    updateComponents: {
      ...surface.updateComponents,
      components: nextComponents,
    },
  };
}

/** 读者出口投影单条消息（覆盖正文、thinking、tool 行及 A2UI 卡片） */
export function projectInviteSecretsForReader(
  viewer: { readonly role: UserRole },
  message: ProjectedSessionMessage,
  sessionTokens: readonly string[] = [],
  tokenToInviteId?: ReadonlyMap<string, TeamInviteId>,
): ProjectedSessionMessage {
  const nextContent = redactInviteSecretsInText(message.content, sessionTokens);
  const { thinking: _privateThinking, ...visible } = message;
  const nextSurfaces = message.a2uiSurfaces?.map((surface) =>
    projectInviteSurface(viewer, surface, tokenToInviteId),
  );
  return {
    ...visible,
    content: nextContent,
    ...(message.toolCalls ? { toolCalls: message.toolCalls.map(({ toolCallId, toolName, succeeded }) =>
      ({ toolCallId, toolName, succeeded, args: {} })) } : {}),
    ...(nextSurfaces ? { a2uiSurfaces: nextSurfaces } : {}),
  };
}

/**
 * 预览轨（text.delta / thinking.delta）跨帧累积脱敏器：
 * - 对已闭合的 /invite/{token}、完整 URL、JSON 敏感字段和本会话已知 token 剥离后写出；
 * - 帧尾保留尚未闭合的潜在前缀（单连接上限 256 字符），超过 256 字符仍无法判定时不向浏览器写出；
 * - 关流或轮次结束时调用 discardPending() 丢弃未脱敏尾巴。
 */
export function createStreamingInviteRedactor(getTokens: () => readonly string[]) {
  let pending = '';
  let overflow = false;

  function findHoldbackStart(text: string, tokens: readonly string[]): number {
    // 1. 检查尾部是否可能是不完整的 /invite/... 或 http(s)://.../invite/... 或敏感 JSON 键

    let earliestHold = text.length;
    const markerPatterns = [
      // 刷新凭证列表之前也要保护跨帧的裸凭证和未闭合字段名。
      /(?:^|(?<=[^A-Za-z0-9_-]))[A-Za-z0-9_-]{1,43}$/,
      /"[a-zA-Z]{0,12}$/,
      /https?:\/\/[^\s"'<>]*$/,
      /\/invi(?:t(?:e(?:\/[A-Za-z0-9_-]*)?)?)?$/,
      /\/inv$/,
      /\/in$/,
      /\/i$/,
      /\/$/,
      /"(?:token|invitePath|copyableLink)"?\s*:?\s*"?[^"]*$/,
    ];
    for (const re of markerPatterns) {
      const m = re.exec(text);
      if (m) {
        earliestHold = Math.min(earliestHold, m.index);
      }
    }

    // 2. 检查尾部是否匹配任意已知 token 的非空前缀（至少保留最后 maxTokenLen-1 字符校验）
    for (const token of tokens) {
      if (!token || token.length < 8) continue;
      const maxCheck = Math.min(token.length, text.length);
      for (let len = maxCheck; len >= 1; len -= 1) {
        if (text.endsWith(token.slice(0, len))) {
          earliestHold = Math.min(earliestHold, text.length - len);
          break;
        }
      }
    }
    return earliestHold;
  }

  return {
    push(delta: string): string {
      if (!delta) return '';
      const tokens = getTokens();
      // 必须在原文定位边界，提前替换半个链接会让下一帧尾段泄漏。
      if (overflow) {
        const boundary = delta.search(/[\s"'<>]/);
        if (boundary < 0) return '';
        delta = delta.slice(boundary);
        overflow = false;
      }
      const combined = pending + delta;
      const holdAt = findHoldbackStart(combined, tokens);
      const safeOut = redactInviteSecretsInText(combined.slice(0, holdAt), tokens);
      const rest = combined.slice(holdAt);
      // 单连接残留上限 256 字符：超过仍无法判定时丢弃尾巴，绝不将未脱敏内容发给浏览器
      if (rest.length > MAX_STREAM_PENDING_CHARS) {
        pending = '';
        overflow = true;
        return safeOut + INVITE_SECRET_MASK_COPY;
      }
      pending = rest;
      return safeOut;
    },
    discardPending(): void {
      overflow = false;
      pending = '';
    },
  };
}
