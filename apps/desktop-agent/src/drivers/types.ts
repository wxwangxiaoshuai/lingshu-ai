export type DesktopActionScope = 'BROWSER_SLOT' | 'DEVICE_LOCAL';

export type ScreenshotCompressor = (
  pngBuffer: Buffer,
  maxBytes: number,
) => Promise<{ readonly buffer: Buffer; readonly mimeType: 'image/png' | 'image/jpeg' }>;

/** 最小化页面交互接口（与 playwright-core Page 结构兼容，便于无头单测注入替身） */
export interface DesktopBrowserPageLike {
  goto(url: string, opts?: { waitUntil?: 'domcontentloaded' | 'load' | 'networkidle'; timeout?: number }): Promise<unknown>;
  waitForLoadState?(state?: 'domcontentloaded' | 'load' | 'networkidle'): Promise<void>;
  waitForURL?(matcher: RegExp, opts?: { timeout?: number }): Promise<void>;
  title(): Promise<string>;
  url(): string;
  evaluate<T>(fn: () => T): Promise<T>;
  screenshot(opts?: { fullPage?: boolean; type?: 'png' | 'jpeg' }): Promise<Buffer>;
  close(): Promise<void>;
  fill?(selector: string, value: string): Promise<void>;
  click?(selector: string): Promise<void>;
  setInputFiles?(selector: string, files: string | string[]): Promise<void>;
  locatorCount?(selector: string): Promise<number>;
  content?(): Promise<string>;
}

export interface DesktopDriverContext {
  readonly executionId: string;
  readonly idempotencyKey: string;
  readonly slotId?: string;
  readonly signal: AbortSignal;
  readonly page?: DesktopBrowserPageLike;
  reportProgress(stage: 'RUNNING' | 'NEED_HUMAN', stepLabel: string): Promise<void>;
  /** 检测到登录过期/滑块/短信验证时调用：弹出窗口、上报 NEED_HUMAN 并挂起等待运营点击「继续」或超时 */
  requestHumanTakeover(
    reason: 'LOGIN_EXPIRED' | 'CAPTCHA_REQUIRED' | 'SMS_REQUIRED',
    hint: string,
  ): Promise<'RESUMED' | 'ABORTED' | 'TIMEOUT'>;
  /** 全页截图并完成 993 存证上传闭环（presign -> PUT COS -> confirmUpload） */
  captureAndUploadEvidence(label: string): Promise<{
    readonly fileId: string;
    readonly mimeType: 'image/png' | 'image/jpeg';
    readonly bytes: number;
  }>;
  /** 可选：下载已授权云端图片至本机临时目录供图文发布插图使用，调用方须在 finally 中清理 */
  downloadTempFile?(fileId: string): Promise<string>;
}

export interface DesktopActionDriver<
  TArgs = Record<string, unknown>,
  TOutput = Record<string, unknown>,
> {
  readonly actionCode: string;
  readonly scope: DesktopActionScope;
  execute(
    ctx: DesktopDriverContext,
    args: TArgs,
  ): Promise<{
    readonly summary: string;
    readonly data: TOutput;
    readonly evidenceFileIds: readonly string[];
  }>;
}
