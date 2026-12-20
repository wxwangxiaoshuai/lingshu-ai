import type { DesktopActionDriver } from './types.js';

export interface WebProbeArgs {
  readonly url: string;
}

export interface WebProbeOutput {
  readonly url: string;
  readonly title: string;
  readonly textExcerpt: string;
}

const MAX_EXCERPT_CHARS = 4_000;

/** 校验目标探测 URL：仅允许公网 http/https，拦截 file://、loopback、link-local 与私有网段（防 SSRF/本地读取） */
export function assertSafeProbeUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('WEB_PROBE_INVALID_URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('WEB_PROBE_UNSAFE_PROTOCOL');
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^::ffff:/i.test(host) ||
    /^fc00:|^fd[0-9a-f]{2}:|^fe80:/i.test(host)
  ) {
    throw new Error('WEB_PROBE_PRIVATE_HOST_BLOCKED');
  }
  return parsed.toString();
}

/** 标杆 Driver 1：通用网页探测与全页存证（web.probe） */
export const webProbeDriver: DesktopActionDriver<WebProbeArgs, WebProbeOutput> = {
  actionCode: 'web.probe',
  scope: 'BROWSER_SLOT',

  async execute(ctx, args) {
    if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
    const safeUrl = assertSafeProbeUrl(args.url);
    const page = ctx.page;
    if (!page) throw new Error('WEB_PROBE_MISSING_PAGE');
    const onAbort = () => {
      void page.close().catch(() => {});
    };
    ctx.signal.addEventListener('abort', onAbort, { once: true });

    try {
      await ctx.reportProgress('RUNNING', '正在打开目标网页');
      await page.goto(safeUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
      // 重定向落点复检，防 302 跳转至内网/回环地址
      assertSafeProbeUrl(page.url());

      await ctx.reportProgress('RUNNING', '正在提取页面标题与正文摘要');
      const title = (await page.title()).trim();
      const rawText = await page.evaluate(() => {
        const doc = (globalThis as { document?: { body?: { innerText?: string } } }).document;
        return doc?.body?.innerText ?? '';
      });
      const textExcerpt = rawText.trim().slice(0, MAX_EXCERPT_CHARS);

      const evidence = await ctx.captureAndUploadEvidence('web_probe');
      return {
        summary: `已探测网页「${title || safeUrl}」并完成全页存证`,
        data: { url: page.url(), title, textExcerpt },
        evidenceFileIds: [evidence.fileId],
      };
    } finally {
      ctx.signal.removeEventListener('abort', onAbort);
    }
  },
};
