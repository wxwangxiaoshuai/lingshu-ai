import {capturePublicationCode} from './publication-media.js';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import { chromium } from 'playwright-core';
import type { DesktopDriverRegistry } from '../drivers/registry.js';
import { DEFAULT_MAX_EVIDENCE_BYTES } from '../drivers/screenshot-compressor.js';
import type { DesktopBrowserPageLike, ScreenshotCompressor } from '../drivers/types.js';

export interface ActiveExecutionState {
  readonly executionId: string;
  readonly slotId: string;
  readonly actionCode: string;
  readonly taskTitle: string;
  status: 'RUNNING' | 'NEED_HUMAN';
  stepLabel: string;
  humanHint?: string;
  readonly controller: AbortController;
}

export interface SlotManagerDeps {
  readonly profilesRootDir: string;
  readonly apiBaseUrl: string;
  readonly getAuthHeader: () => string | null;
  readonly registry: DesktopDriverRegistry;
  readonly compressScreenshot: ScreenshotCompressor;
  readonly onProgress: (payload: {
    readonly executionId: string;
    readonly stage: 'RUNNING' | 'NEED_HUMAN';
    readonly stepLabel: string;
    readonly humanReason?: string;
    readonly humanVerifyMedia?:import('@lingshu/shared').HumanVerifyMediaPayload;
    readonly slotId?: string;
  }) => void;
  readonly onResult: (payload: {
    readonly executionId: string;
    readonly status: 'COMPLETED' | 'FAILED';
    readonly output?: string;
    readonly errorCode?: string;
    readonly evidenceRefs?: Record<string, unknown>;
  }) => void;
  readonly onStateChanged?: () => void;
  readonly onSlotHealthDetected?: (slotId: string, health: 'READY' | 'LOGIN_EXPIRED') => void;
  /** 仅用于无头单测注入浏览器上下文与下载桩，生产环境不传 */
  readonly launchPageOverride?: (slotId: string) => Promise<{ readonly page: DesktopBrowserPageLike; readonly close: () => Promise<void> }>;
  readonly downloadTempFileOverride?: (executionId: string, fileId: string, execTempDir: string) => Promise<string>;
}

const PLATFORM_START_URLS: Record<string, string> = {
  zhihu: 'https://www.zhihu.com/signin',
  baijiahao: 'https://baijiahao.baidu.com/builder/author/register/index',
  wechat_mp: 'https://mp.weixin.qq.com',
  toutiao: 'https://mp.toutiao.com/auth/page/login',
  xiaohongshu: 'https://creator.xiaohongshu.com/login',
  sohu: 'https://mp.sohu.com/mpfe/v3/login',
  douyin: 'https://creator.douyin.com',
  dianping: 'https://www.dianping.com',
  generic: 'https://example.com',
};

const PLATFORM_HOME_URLS: Record<string, string> = {
  zhihu: 'https://www.zhihu.com',
  baijiahao: 'https://baijiahao.baidu.com',
  wechat_mp: 'https://mp.weixin.qq.com',
  toutiao: 'https://mp.toutiao.com',
  xiaohongshu: 'https://creator.xiaohongshu.com',
  sohu: 'https://mp.sohu.com',
  douyin: 'https://creator.douyin.com',
  dianping: 'https://www.dianping.com',
  generic: 'https://example.com',
};

/** 仅在本机检测平台登录态 Cookie 是否存在（布尔判定，绝不读取/上传任何 Cookie 原值） */
async function detectPlatformLoggedIn(ctx: BrowserContext, platform: string): Promise<boolean> {
  if (platform === 'generic') return true;
  try {
    const cookies = await ctx.cookies();
    const names = new Set(cookies.map((c) => c.name));
    if (platform === 'zhihu') {
      return names.has('z_c0');
    }
    if (platform === 'xiaohongshu') {
      return names.has('web_session') || names.has('a1');
    }
    if (platform === 'douyin') {
      return names.has('sessionid') || names.has('sessionid_ss');
    }
    if (platform === 'dianping') {
      return names.has('dper') || names.has('ll') || names.has('_lxsdk_cuid');
    }
    if (platform === 'wechat_mp') {
      return names.has('slave_sid') || names.has('bizuin');
    }
    return cookies.length > 0;
  } catch {
    return false;
  }
}

const MAX_INTERCEPTED_JSON_BYTES = 2 * 1024 * 1024;

function adaptPlaywrightPage(page: Page): DesktopBrowserPageLike {
  return {
    goto: (url, opts) => page.goto(url, opts),
    waitForLoadState: (state) => page.waitForLoadState(state),
    waitForURL: (matcher, opts) => page.waitForURL(matcher, opts),
    title: () => page.title(),
    url: () => page.url(),
    evaluate: (fn) => page.evaluate(fn),
    screenshot: (opts) => page.screenshot(opts),
    close: () => page.close(),
    fill: (selector, value) => page.fill(selector, value),
    click: (selector) => page.click(selector),
    setInputFiles: (selector, files) => page.setInputFiles(selector, files),
    locatorCount: (selector) => page.locator(selector).count(),
    content: () => page.content(),
    waitForTimeout: (ms) => page.waitForTimeout(ms),
    scrollBy: (deltaY) => page.evaluate((dy) => window.scrollBy(0, dy), deltaY),
    onResponse: (handler) => {
      const listener = (res: import('playwright-core').Response) => {
        const headers = res.headers();
        const contentType = headers['content-type'] ?? '';
        if (!/json/i.test(contentType)) return;
        const contentLength = Number(headers['content-length'] ?? '0');
        if (Number.isFinite(contentLength) && contentLength > MAX_INTERCEPTED_JSON_BYTES) return;
        void Promise.resolve(
          handler({
            url: res.url(),
            status: res.status(),
            contentType,
            async json() {
              const buf = await res.body();
              if (buf.byteLength > MAX_INTERCEPTED_JSON_BYTES) {
                throw new Error('JSON_RESPONSE_TOO_LARGE');
              }
              return JSON.parse(buf.toString('utf8'));
            },
          }),
        ).catch(() => {});
      };
      page.on('response', listener);
      return () => {
        page.off('response', listener);
      };
    },
  };
}

/**
 * 本地指纹浏览器槽位管理器：
 * - 每个 slotId 对应独立 userDataDir，凭据/Cookie 严格留存本机；
 * - 进程内单槽位互斥队列 + AbortController 即时中止 + 人工接管等待器；
 * - 内置 993 存证上传闭环（presign -> PUT COS -> confirm）。
 */
export function createDesktopSlotManager(deps: SlotManagerDeps) {
  const slotLocks = new Map<string, Promise<void>>();
  const loginContexts = new Map<string, BrowserContext>();
  const activeExecutions = new Map<string, ActiveExecutionState>();
  const publicationCodes = new Map<string, () => Promise<void>>();
  const takeoverWaiters = new Map<string, (decision: 'RESUMED' | 'ABORTED' | 'TIMEOUT') => void>();

  // 933：本地 24h 幂等去重（初始化同步加载至内存 Map，写入异步落盘，保持 acceptDispatch 同步签名）
  const inFlightKeys = new Set<string>();
  const idempotencyCachePath = path.join(deps.profilesRootDir, 'idempotency-cache.json');
  interface CachedIdempotencyResult {
    readonly expiresAt: number;
    readonly result: {
      readonly status: 'COMPLETED' | 'FAILED';
      readonly output?: string;
      readonly errorCode?: string;
      readonly evidenceRefs?: Record<string, unknown>;
    };
  }
  const idempotencyMap = new Map<string, CachedIdempotencyResult>();
  try {
    if (fsSync.existsSync(idempotencyCachePath)) {
      const raw = JSON.parse(fsSync.readFileSync(idempotencyCachePath, 'utf8')) as Record<string, CachedIdempotencyResult>;
      const now = Date.now();
      for (const [k, v] of Object.entries(raw)) {
        if (v && typeof v.expiresAt === 'number' && v.expiresAt > now) {
          idempotencyMap.set(k, v);
        }
      }
    }
  } catch {
    // 缓存文件损坏时忽略，自动重建
  }

  function recordCompletedIdempotency(
    key: string,
    result: CachedIdempotencyResult['result'],
    ttlMs = 24 * 3600_000,
  ): void {
    const now = Date.now();
    idempotencyMap.set(key, { expiresAt: now + ttlMs, result });
    // 清理已过期条目并异步落盘
    const snapshot: Record<string, CachedIdempotencyResult> = {};
    for (const [k, v] of idempotencyMap.entries()) {
      if (v.expiresAt > now) snapshot[k] = v;
      else idempotencyMap.delete(k);
    }
    void fs
      .mkdir(deps.profilesRootDir, { recursive: true })
      .then(() => fs.writeFile(idempotencyCachePath, JSON.stringify(snapshot), 'utf8'))
      .catch(() => {});
  }

  async function downloadAuthorizedFileToDir(
    executionId: string,
    fileId: string,
    execTempDir: string,
  ): Promise<string> {
    if (deps.downloadTempFileOverride) {
      return deps.downloadTempFileOverride(executionId, fileId, execTempDir);
    }
    const authHeader = deps.getAuthHeader();
    if (!authHeader) throw new Error('DESKTOP_UNAUTHENTICATED');
    const presignRes = await fetch(
      `${deps.apiBaseUrl}/api/v1/public/desktop/executions/${encodeURIComponent(executionId)}/files/${encodeURIComponent(fileId)}/presign-download`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: authHeader },
      },
    );
    if (!presignRes.ok) throw new Error(`TEMP_FILE_PRESIGN_FAILED_${presignRes.status}`);
    const body = (await presignRes.json()) as {
      data?: { downloadUrl?: string; mimeType?: string; originalFileName?: string };
    };
    const downloadUrl = body.data?.downloadUrl;
    if (!downloadUrl) throw new Error('TEMP_FILE_MISSING_DOWNLOAD_URL');

    const fileRes = await fetch(downloadUrl);
    if (!fileRes.ok) throw new Error(`TEMP_FILE_DOWNLOAD_FAILED_${fileRes.status}`);
    const arrBuf = await fileRes.arrayBuffer();
    const safeName = (body.data?.originalFileName ?? `${fileId}.png`).replace(/[^a-zA-Z0-9._-]/g, '_');
    const localPath = path.join(execTempDir, `${fileId.replace(/[^a-zA-Z0-9_-]/g, '_')}_${safeName}`);
    await fs.writeFile(localPath, Buffer.from(arrBuf));
    return localPath;
  }

  function assertSafeSlotId(slotId: string): string {
    // 严格限制为单段字母/数字/下划线/短横线，杜绝 ..、/、\ 路径穿越，同时兼容历史 slot_* 与 dslot_* 标识
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(slotId)) {
      throw new Error('DESKTOP_INVALID_SLOT_ID');
    }
    const rootResolved = path.resolve(deps.profilesRootDir);
    const targetResolved = path.resolve(rootResolved, slotId);
    if (targetResolved !== rootResolved && !targetResolved.startsWith(`${rootResolved}${path.sep}`)) {
      throw new Error('DESKTOP_SLOT_PATH_TRAVERSAL');
    }
    return targetResolved;
  }

  async function launchSlotContext(slotId: string, headless: boolean): Promise<BrowserContext> {
    const userDataDir = assertSafeSlotId(slotId);
    await fs.mkdir(userDataDir, { recursive: true });
    for (const channel of ['chrome', 'msedge', undefined] as const) {
      try {
        return await chromium.launchPersistentContext(userDataDir, {
          headless,
          ...(channel ? { channel } : {}),
          viewport: { width: 1280, height: 800 },
        });
      } catch {
        // 依次降级定位本机 Chrome -> Edge -> Playwright Chromium
      }
    }
    throw new Error('DESKTOP_BROWSER_LAUNCH_FAILED');
  }

  async function uploadEvidence(executionId: string, label: string, pngBuffer: Buffer) {
    const authHeader = deps.getAuthHeader();
    if (!authHeader) throw new Error('DESKTOP_UNAUTHENTICATED');
    const compressed = await deps.compressScreenshot(pngBuffer, DEFAULT_MAX_EVIDENCE_BYTES);
    const ext = compressed.mimeType === 'image/png' ? 'png' : 'jpg';
    const fileName = `${label}_${Date.now()}.${ext}`;

    const presignRes = await fetch(`${deps.apiBaseUrl}/api/v1/public/desktop/evidence/presign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: authHeader },
      body: JSON.stringify({
        executionId,
        fileName,
        mimeType: compressed.mimeType,
        declaredSizeBytes: compressed.buffer.byteLength,
        idempotencyKey: `${label}:${Date.now()}`,
      }),
    });
    if (!presignRes.ok) throw new Error(`EVIDENCE_PRESIGN_FAILED_${presignRes.status}`);
    const presignBody = (await presignRes.json()) as {
      data?: { fileId: string; uploadUrl?: string; headers?: Record<string, string> };
    };
    const fileId = presignBody.data?.fileId;
    if (!fileId) throw new Error('EVIDENCE_PRESIGN_MISSING_FILE_ID');

    if (presignBody.data?.uploadUrl) {
      const putRes = await fetch(presignBody.data.uploadUrl, {
        method: 'PUT',
        headers: {
          'Content-Type': compressed.mimeType,
          ...(presignBody.data.headers ?? {}),
        },
        body: new Uint8Array(compressed.buffer),
      });
      if (!putRes.ok) throw new Error(`EVIDENCE_UPLOAD_PUT_FAILED_${putRes.status}`);
    }

    const confirmRes = await fetch(`${deps.apiBaseUrl}/api/v1/public/desktop/evidence/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: authHeader },
      body: JSON.stringify({ executionId, fileId }),
    });
    if (!confirmRes.ok) throw new Error(`EVIDENCE_CONFIRM_FAILED_${confirmRes.status}`);

    return { fileId, mimeType: compressed.mimeType, bytes: compressed.buffer.byteLength };
  }

  return {
    listActiveExecutions(): ReadonlyArray<{
      readonly executionId: string;
      readonly slotId: string;
      readonly actionCode: string;
      readonly taskTitle: string;
      readonly status: 'RUNNING' | 'NEED_HUMAN';
      readonly stepLabel: string;
      readonly humanHint?: string;
    }> {
      return [...activeExecutions.values()].map((e) => ({
        executionId: e.executionId,
        slotId: e.slotId,
        actionCode: e.actionCode,
        taskTitle: e.taskTitle,
        status: e.status,
        stepLabel: e.stepLabel,
        humanHint: e.humanHint,
      }));
    },

    getExecutionStatus(executionId: string): 'RUNNING' | 'NOT_FOUND' {
      return activeExecutions.has(executionId) ? 'RUNNING' : 'NOT_FOUND';
    },

    /** 商家主动打开某槽位窗口进行首次登录或续期，复用意图窗口并实时检测登录态回写 READY */
    async openSlotForLogin(slotId: string, platform = 'zhihu'): Promise<void> {
      assertSafeSlotId(slotId);
      if (slotLocks.has(slotId)) {
        throw new Error('该账号槽位正在执行自动化任务，请等待完成后再打开登录窗口');
      }
      const existingCtx = loginContexts.get(slotId);
      if (existingCtx) {
        const pages = existingCtx.pages();
        const existingPage = pages[0] ?? (await existingCtx.newPage());
        await existingPage.bringToFront().catch(() => {});
        const loggedIn = await detectPlatformLoggedIn(existingCtx, platform);
        const targetUrl = loggedIn
          ? (PLATFORM_HOME_URLS[platform] ?? 'https://www.zhihu.com')
          : (PLATFORM_START_URLS[platform] ?? 'https://www.zhihu.com/signin');
        if (!existingPage.url() || existingPage.url() === 'about:blank') {
          await existingPage.goto(targetUrl, { waitUntil: 'commit', timeout: 60_000 }).catch(() => {});
        }
        return;
      }

      const ctx = await launchSlotContext(slotId, false);
      loginContexts.set(slotId, ctx);

      const alreadyLoggedIn = await detectPlatformLoggedIn(ctx, platform);
      const targetUrl = alreadyLoggedIn
        ? (PLATFORM_HOME_URLS[platform] ?? 'https://www.zhihu.com')
        : (PLATFORM_START_URLS[platform] ?? 'https://www.zhihu.com/signin');

      const page = ctx.pages()[0] ?? (await ctx.newPage());
      await page.bringToFront().catch(() => {});
      try {
        await page.goto(targetUrl, { waitUntil: 'commit', timeout: 60_000 });
      } catch {
        // 首次启动窗口偶发首标签页卡 about:blank 时，新开标签页重试导航
        const retryPage = await ctx.newPage();
        await retryPage.goto(targetUrl, { waitUntil: 'commit', timeout: 60_000 }).catch(() => {});
      }

      let lastHealth: 'READY' | 'LOGIN_EXPIRED' | null = null;
      const checkOnce = async () => {
        const loggedIn = await detectPlatformLoggedIn(ctx, platform);
        const nextHealth = loggedIn ? 'READY' : 'LOGIN_EXPIRED';
        if (nextHealth !== lastHealth) {
          lastHealth = nextHealth;
          deps.onSlotHealthDetected?.(slotId, nextHealth);
        }
      };

      await checkOnce();
      const pollTimer = setInterval(() => {
        void checkOnce();
      }, 2_000);

      ctx.on('close', () => {
        clearInterval(pollTimer);
        loginContexts.delete(slotId);
      });
    },

    /** 提交端侧任务：同槽位进程内严格串行，支持即时 ack 与异步执行回传 */
    acceptDispatch(input: {
      readonly executionId: string;
      readonly idempotencyKey: string;
      readonly slotId: string;
      readonly actionCode: string;
      readonly taskTitle: string;
      readonly args: Record<string, unknown>;
    }): { readonly accepted: boolean; readonly errorCode?: string; readonly errorMessage?: string } {
      const driver = deps.registry.get(input.actionCode);
      if (!driver) {
        return { accepted: false, errorCode: 'DESKTOP_DRIVER_NOT_FOUND', errorMessage: `未注册动作驱动：${input.actionCode}` };
      }
      try {
        assertSafeSlotId(input.slotId);
      } catch {
        return { accepted: false, errorCode: 'DESKTOP_INVALID_SLOT_ID', errorMessage: `非法槽位标识：${input.slotId}` };
      }
      if (loginContexts.has(input.slotId)) {
        return {
          accepted: false,
          errorCode: 'DESKTOP_SLOT_LOGIN_OPEN',
          errorMessage: '该账号槽位正处于登录窗口中，请关闭登录窗口后重试',
        };
      }

      // 933：同步本地 24h 幂等重放与在途去重（绝不 throw，保持同步签名）
      const cached = idempotencyMap.get(input.idempotencyKey);
      if (cached && cached.expiresAt > Date.now()) {
        queueMicrotask(() => {
          deps.onResult({ ...cached.result, executionId: input.executionId });
        });
        return { accepted: true };
      }
      if (inFlightKeys.has(input.idempotencyKey)) {
        return {
          accepted: false,
          errorCode: 'DESKTOP_EXECUTION_DUPLICATE_IN_FLIGHT',
          errorMessage: '相同幂等键任务正在执行中',
        };
      }
      if (slotLocks.has(input.slotId)) {
        return { accepted: false, errorCode: 'DESKTOP_SLOT_BUSY', errorMessage: '本机该账号槽位正在执行其他任务' };
      }

      inFlightKeys.add(input.idempotencyKey);
      const safeExecId = input.executionId.replace(/[^a-zA-Z0-9_-]/g, '_');
      const execTempDir = path.join(os.tmpdir(), `lingshu-exec-${safeExecId}`);

      const controller = new AbortController();
      const state: ActiveExecutionState = {
        executionId: input.executionId,
        slotId: input.slotId,
        actionCode: input.actionCode,
        taskTitle: input.taskTitle,
        status: 'RUNNING',
        stepLabel: '正在启动本地浏览器槽位',
        controller,
      };
      activeExecutions.set(input.executionId, state);
      deps.onStateChanged?.();

      const runPromise = (async () => {
        let context: BrowserContext | undefined;
        let closeOverride: (() => Promise<void>) | undefined;
        try {
          await fs.mkdir(execTempDir, { recursive: true });
          let page: DesktopBrowserPageLike;
          let rawPage: Page | undefined;
          if (deps.launchPageOverride) {
            const launched = await deps.launchPageOverride(input.slotId);
            page = launched.page;
            closeOverride = launched.close;
          } else {
            context = await launchSlotContext(input.slotId, false);
            rawPage = await context.newPage();
            page = adaptPlaywrightPage(rawPage);
          }

          const out = await driver.execute(
            {
              executionId: input.executionId,
              idempotencyKey: input.idempotencyKey,
              slotId: input.slotId,
              signal: controller.signal,
              page,
              downloadTempFile: (fileId) => downloadAuthorizedFileToDir(input.executionId, fileId, execTempDir),
              async preSubmitCheck(publishItemId: string) {
                const auth = deps.getAuthHeader();
                if (!auth) return { allowed: false, reason: 'DEVICE_AUTH_MISSING' };
                const res = await fetch(`${deps.apiBaseUrl}/api/v1/public/desktop/viral/pre-submit-check`, {
                  method: 'POST',
                  headers: {
                    'content-type': 'application/json',
                    authorization: auth,
                  },
                  body: JSON.stringify({
                    desktopExecutionId: input.executionId,
                    publishItemId,
                  }),
                  signal: AbortSignal.timeout(10_000),
                });
                if (!res.ok) return { allowed: false, reason: `HTTP_${res.status}` };
                const json = (await res.json()) as { data?: { allowed?: boolean; reason?: string } };
                return {
                  allowed: json.data?.allowed === true,
                  reason: json.data?.reason,
                };
              },
              async reportProgress(stage: 'RUNNING' | 'NEED_HUMAN', stepLabel: string) {
                state.status = stage;
                state.stepLabel = stepLabel;
                deps.onProgress({ executionId: input.executionId, stage, stepLabel, slotId: input.slotId.startsWith("dslot_")?input.slotId:undefined });
                deps.onStateChanged?.();
              },
              async requestHumanTakeover(reason: 'LOGIN_EXPIRED' | 'CAPTCHA_REQUIRED' | 'SMS_REQUIRED', hint: string) {
                state.status = 'NEED_HUMAN';
                state.stepLabel = '等待本机人工验证';
                state.humanHint = hint;
                deps.onProgress({
                  executionId: input.executionId,
                  stage: 'NEED_HUMAN',
                  stepLabel: state.stepLabel,
                  humanReason: reason,
                  slotId: input.slotId.startsWith("dslot_")?input.slotId:undefined,
                });
                deps.onStateChanged?.();
                if(rawPage && input.actionCode==='wechat_mp.article'&&reason==='CAPTCHA_REQUIRED'&&hint.includes('发布验证')){
                  const refresh=async()=>{
                    try{
                      const media=await capturePublicationCode(rawPage!,input.executionId,deps.apiBaseUrl,deps.getAuthHeader());
                      if(media&&state.status==='NEED_HUMAN'&&publicationCodes.get(input.executionId)===refresh)
                        deps.onProgress({executionId:input.executionId,stage:'NEED_HUMAN',stepLabel:'请管理员扫码确认本次群发',humanVerifyMedia:media,slotId:input.slotId.startsWith("dslot_") ? input.slotId : undefined});
                    }catch{state.humanHint='请在本机浏览器完成管理员验证';}
                  };
                  publicationCodes.set(input.executionId,refresh);
                  void refresh();
                }
                // R2-P1-3：931 追爆动作人工接管放宽至 15 分钟，其余保持 10 分钟
                const isViralAction =
                  input.actionCode === 'douyin.video' ||
                  input.actionCode === 'wechat_channels.video' ||
                  input.actionCode.startsWith('viral.');
                const takeoverTimeoutMs = isViralAction ? 15 * 60_000 : 10 * 60_000;
                return new Promise<'RESUMED' | 'ABORTED' | 'TIMEOUT'>((resolve) => {
                  const timer = setTimeout(() => {
                    takeoverWaiters.delete(input.executionId);
                    resolve('TIMEOUT');
                  }, takeoverTimeoutMs);
                  takeoverWaiters.set(input.executionId, (decision) => {
                    publicationCodes.delete(input.executionId);
                    clearTimeout(timer);
                    takeoverWaiters.delete(input.executionId);
                    if (decision === 'RESUMED') {
                      state.status = 'RUNNING';
                      state.humanHint = undefined;
                      deps.onProgress({
                        executionId: input.executionId,
                        stage: 'RUNNING',
                        stepLabel: '人工验证已完成，恢复执行',
                        slotId: input.slotId.startsWith("dslot_")?input.slotId:undefined,
                      });
                    }
                    deps.onStateChanged?.();
                    resolve(decision);
                  });
                });
              },
              async captureAndUploadEvidence(label: string) {
                const png = await page.screenshot({ fullPage: true, type: 'png' });
                return uploadEvidence(input.executionId, label, png);
              },
            },
            input.args,
          );

          const completedResult = {
            status: 'COMPLETED' as const,
            output: JSON.stringify({ summary: out.summary, data: out.data }),
            evidenceRefs: {
              fileIds: out.evidenceFileIds,
              evidenceFileId: out.evidenceFileIds[0],
            },
          };
          // *.backfill_url 回查驱动不写 24h 本地去重缓存（TC-07 边界 C）
          if (!input.actionCode.endsWith('.backfill_url')) {
            recordCompletedIdempotency(input.idempotencyKey, completedResult);
          }
          deps.onResult({
            executionId: input.executionId,
            ...completedResult,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : '本机执行异常';
          deps.onResult({
            executionId: input.executionId,
            status: 'FAILED',
            output: msg,
            errorCode: msg.startsWith('DESKTOP_') || msg.startsWith('WEB_PROBE_') ? msg : 'DESKTOP_EXECUTION_FAILED',
          });
        } finally {
          inFlightKeys.delete(input.idempotencyKey);
          publicationCodes.delete(input.executionId);
          takeoverWaiters.delete(input.executionId);
          activeExecutions.delete(input.executionId);
          slotLocks.delete(input.slotId);
          if (closeOverride) await closeOverride().catch(() => {});
          if (context) await context.close().catch(() => {});
          // 顶层 finally 无条件物理清空本任务临时目录，确保零残留（TC-10）
          await fs.rm(execTempDir, { recursive: true, force: true }).catch(() => {});
          deps.onStateChanged?.();
        }
      })();

      slotLocks.set(input.slotId, runPromise);
      return { accepted: true };
    },

    refreshPublicationCode(id:string){void publicationCodes.get(id)?.()},
    cancelExecution(executionId: string): boolean {
      const exec = activeExecutions.get(executionId);
      if (!exec) return false;
      const waiter = takeoverWaiters.get(executionId);
      if (waiter) waiter('ABORTED');
      exec.controller.abort();
      return true;
    },

    /** 解绑或退出时中止全部在途任务并关闭所有已打开的登录浏览器窗口（D-09） */
    abortAllAndCloseLoginContexts(): void {
      for (const [execId, exec] of activeExecutions.entries()) {
        const waiter = takeoverWaiters.get(execId);
        if (waiter) waiter('ABORTED');
        exec.controller.abort();
      }
      for (const ctx of loginContexts.values()) {
        void ctx.close().catch(() => {});
      }
      loginContexts.clear();
    },

    resolveHumanTakeover(executionId: string, decision: 'RESUMED' | 'ABORTED'): boolean {
      const waiter = takeoverWaiters.get(executionId);
      if (!waiter) return false;
      waiter(decision);
      return true;
    },
  };
}

export type DesktopSlotManager = ReturnType<typeof createDesktopSlotManager>;
