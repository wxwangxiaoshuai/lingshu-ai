import type { DesktopBrowserPageLike, DesktopDriverContext } from './types.js';

export interface CapturedJsonPacket {
  readonly url: string;
  readonly data: unknown;
}

const MAX_CAPTURED_PACKETS = 30;
const LOGIN_OR_CAPTCHA_RE = /请先登录|扫码登录|安全验证|拖动滑块|人机验证|captcha/i;
const STRONG_RISK_RE = /访问过于频繁|操作太频繁|账号存在异常|请求受限|已触发保护/i;

const PLATFORM_LABELS: Readonly<Record<string, string>> = {
  douyin: '抖音',
  xiaohongshu: '小红书',
  zhihu: '知乎',
  wechat_channels: '视频号',
  dianping: '大众点评',
};

export function getIntelPlatformLabel(platform: string): string {
  return PLATFORM_LABELS[platform] ?? platform;
}

/** 构造 COPY-04 强风控熔断可读中文提示（严禁暴露英文错误码） */
export function formatRiskCircuitMessage(platform: string): string {
  const label = getIntelPlatformLabel(platform);
  return `${label}当前触发访问频率保护，已立即停止采集保护账号安全，建议稍后再试或切换其他平台。`;
}

/** 将平台返回的数值或中文万字简写转为非负整数，缺失严格保留 null（绝不假装 0） */
export function parseMetricCount(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? Math.trunc(raw) : null;
  }
  if (typeof raw === 'string') {
    const cleaned = raw.trim().replace(/,/g, '');
    if (!cleaned || cleaned === '-' || cleaned === '—') return null;
    const wanMatch = /^(\d+(?:\.\d+)?)\s*[wW万]$/.exec(cleaned);
    if (wanMatch) {
      return Math.round(Number(wanMatch[1]) * 10_000);
    }
    const num = Number(cleaned);
    return Number.isFinite(num) && num >= 0 ? Math.trunc(num) : null;
  }
  return null;
}

/** 注册网络 JSON 拦截缓冲器（调用方必须在 finally 中执行 dispose() 防内存泄漏） */
export function createJsonCaptureBuffer(
  page: DesktopBrowserPageLike,
  urlMatchers: readonly RegExp[],
  maxPackets = MAX_CAPTURED_PACKETS,
): { readonly getPackets: () => readonly CapturedJsonPacket[]; readonly dispose: () => void } {
  const packets: CapturedJsonPacket[] = [];
  if (!page.onResponse) {
    return { getPackets: () => packets, dispose: () => {} };
  }
  const unsubscribe = page.onResponse(async (res) => {
    if (packets.length >= maxPackets) return;
    if (res.status < 200 || res.status >= 300) return;
    if (!/json/i.test(res.contentType)) return;
    if (!urlMatchers.some((re) => re.test(res.url))) return;
    try {
      const data = await res.json();
      packets.push({ url: res.url, data });
    } catch {
      // 非法或截断 JSON 忽略
    }
  });
  return { getPackets: () => packets, dispose: unsubscribe };
}

/**
 * 登录墙/滑块转 NEED_HUMAN（COPY-03），强风控立即返回 RISK_CIRCUIT_OPEN 停手冷却（COPY-04）
 */
export async function guardLoginOrRisk(
  ctx: DesktopDriverContext,
  page: DesktopBrowserPageLike,
  platform: string,
): Promise<'OK' | 'RISK_CIRCUIT_OPEN'> {
  const html = page.content ? await page.content() : '';
  if (STRONG_RISK_RE.test(html)) {
    return 'RISK_CIRCUIT_OPEN';
  }
  const url = page.url();
  if (/login|signin|passport/i.test(url) || LOGIN_OR_CAPTCHA_RE.test(html)) {
    const isLogin = /login|signin|passport|登录/i.test(url + html.slice(0, 2000));
    const reason = isLogin ? 'LOGIN_EXPIRED' : 'CAPTCHA_REQUIRED';
    const platformLabel = getIntelPlatformLabel(platform);
    const reasonText = isLogin ? '账号登录' : '安全验证';
    const hint = `${platformLabel}需要您在本地电脑完成${reasonText}，处理后将自动继续采集。`;
    const decision = await ctx.requestHumanTakeover(reason, hint);
    if (decision !== 'RESUMED') {
      throw new Error(`DESKTOP_TAKEOVER_${decision}`);
    }
  }
  return 'OK';
}

/** 拟人随机停顿（800~2200ms），响应 AbortSignal 立即中断 */
export async function humanPause(
  minMs: number,
  maxMs: number,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
  const delay = minMs + Math.floor(Math.random() * Math.max(1, maxMs - minMs));
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('DESKTOP_EXECUTION_ABORTED'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, delay);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
