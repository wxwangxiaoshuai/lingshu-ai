import type { DesktopActionDriver, DesktopDriverContext } from './types.js';
import type { GeoProbeDriverOutput } from './geo-probe-base.driver.js';
import { geoProbeDoubaoDriver } from './geo-probe-doubao.driver.js';
import { geoProbeDeepSeekDriver } from './geo-probe-deepseek.driver.js';
import { geoProbeYuanbaoDriver } from './geo-probe-yuanbao.driver.js';

export type GeoBatchEngine = 'DOUBAO' | 'DEEPSEEK' | 'YUANBAO';

export interface GeoProbeBatchArgs {
  readonly keyword: string;
  readonly engines: readonly GeoBatchEngine[];
  /** 可选：测试注入单引擎超时（默认 45s） */
  readonly singleEngineTimeoutMs?: number;
}

export interface GeoProbeBatchItem extends GeoProbeDriverOutput {
  readonly evidenceFileId?: string;
  readonly errorZh?: string;
}

export interface GeoProbeBatchOutput {
  readonly keyword: string;
  readonly items: readonly GeoProbeBatchItem[];
}

const DEFAULT_SINGLE_ENGINE_TIMEOUT_MS = 45_000;

const ENGINE_LABELS: Readonly<Record<GeoBatchEngine, string>> = {
  DOUBAO: '豆包',
  DEEPSEEK: 'DeepSeek',
  YUANBAO: '腾讯元宝',
};

/** 包装单引擎执行：支持 45s 独立超时，遇 NEED_HUMAN 人工接管期间暂停计时 */
export async function executeWithPausableTimeout<T>(
  ctx: DesktopDriverContext,
  timeoutMs: number,
  run: (wrappedCtx: DesktopDriverContext) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(ctx.signal.reason);
  ctx.signal.addEventListener('abort', onParentAbort, { once: true });

  let remainingMs = timeoutMs;
  let startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | null = setTimeout(
    () => controller.abort(new Error('ENGINE_SUB_TIMEOUT')),
    remainingMs,
  );

  const pauseTimer = () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
    remainingMs = Math.max(1_000, remainingMs - (Date.now() - startedAt));
  };

  const resumeTimer = () => {
    if (controller.signal.aborted || timer) return;
    startedAt = Date.now();
    timer = setTimeout(() => controller.abort(new Error('ENGINE_SUB_TIMEOUT')), remainingMs);
  };

  const wrappedCtx: DesktopDriverContext = {
    ...ctx,
    signal: controller.signal,
    async requestHumanTakeover(reason, hint) {
      pauseTimer();
      try {
        return await ctx.requestHumanTakeover(reason, hint);
      } finally {
        resumeTimer();
      }
    },
  };

  try {
    return await run(wrappedCtx);
  } finally {
    if (timer) clearTimeout(timer);
    ctx.signal.removeEventListener('abort', onParentAbort);
  }
}

/** 925 单任务聚合多引擎 GEO 探针驱动（geo.probe.batch，最多 3 引擎顺序执行） */
export const geoProbeBatchDriver: DesktopActionDriver<GeoProbeBatchArgs, GeoProbeBatchOutput> = {
  actionCode: 'geo.probe.batch',
  scope: 'BROWSER_SLOT',

  async execute(ctx, args) {
    const engines = args.engines.slice(0, 3);
    const timeoutMs = args.singleEngineTimeoutMs ?? DEFAULT_SINGLE_ENGINE_TIMEOUT_MS;
    const items: GeoProbeBatchItem[] = [];
    const allEvidenceIds: string[] = [];

    for (let i = 0; i < engines.length; i += 1) {
      if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
      const engine = engines[i]!;
      const driver =
        engine === 'DOUBAO'
          ? geoProbeDoubaoDriver
          : engine === 'DEEPSEEK'
            ? geoProbeDeepSeekDriver
            : geoProbeYuanbaoDriver;

      await ctx.reportProgress('RUNNING', `正在实测 ${ENGINE_LABELS[engine]}（${i + 1}/${engines.length}）`);
      try {
        // 切换引擎前重置页面状态，避免上一引擎弹窗或路由残留
        if (i > 0 && ctx.page) {
          await ctx.page.goto('about:blank', { timeout: 5_000 }).catch(() => {});
        }
        const res = await executeWithPausableTimeout(ctx, timeoutMs, (subCtx) =>
          driver.execute(subCtx, { keyword: args.keyword }),
        );
        const fileId = res.evidenceFileIds[0];
        if (fileId) allEvidenceIds.push(fileId);
        items.push({ ...res.data, ...(fileId ? { evidenceFileId: fileId } : {}) });
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        items.push({
          engine,
          keyword: args.keyword,
          answerSummary: '',
          citedDomains: [],
          citedUrls: [],
          errorZh: /TAKEOVER_/.test(msg)
            ? '人工验证未完成，已跳过该引擎'
            : '该引擎响应超时或页面异常，请稍后重试',
        });
      }
    }

    return {
      summary: `已完成 ${engines.length} 个 AI 引擎实测：${args.keyword}`,
      data: { keyword: args.keyword, items },
      evidenceFileIds: allEvidenceIds,
    };
  },
};
