import {
  createA2UIMixedStreamParser,
  type A2UIV1Message,
  type AgentOutputComplianceMode,
  type ComplianceAnnotationItem,
  type Logger,
  type TenantContext,
} from '@lingshu/shared';
import type { ComplianceGuardService } from '@lingshu/compliance';
import type { OutputPipelineInstance } from '../core/types.js';

export const COMPLIANCE_SAFE_FALLBACK_TEXT =
  '抱歉，当前回复触发内容合规拦截，已为您拦截原始内容，请调整表述后重试。';

export interface StreamEmitter {
  emitThinking(delta: string): Promise<void>;
  emitText(delta: string): Promise<void>;
  emitA2ui(message: A2UIV1Message): Promise<void>;
  emitComplianceAnnotate(annotations: readonly ComplianceAnnotationItem[]): Promise<void>;
}

/**
 * 统一封装 A2UI 交错解析与双通道输出合规策略（H-06 增强）：
 * - 同步收集纯文本 plainText 与结构化 a2uiSurfaces[]（按步快照 + 全轮聚合）；
 * - OFF：关闭对话流广告法尾帧扫描（适用于总管家等内部经营顾问角色，外发工具仍由工具侧强闸门拦截）；
 * - POST_AUDIT_ANNOTATE：零阻塞实时推流，结束后对 accumulatedPlainText 跑 DFA，
 *   UTF-16 start/end 偏移与 COS assistant/message.text 100% 一致；
 * - BUFFER_BEFORE_SEND：整条缓冲，命中 BLOCK 自动改写并二次复检，未通过降级安全兜底文案。
 */
export function createDualChannelOutputPipeline(deps: {
  readonly ctx: TenantContext;
  readonly mode: AgentOutputComplianceMode;
  readonly complianceGuard: ComplianceGuardService;
  readonly emitter: StreamEmitter;
  readonly logger?: Logger;
}): OutputPipelineInstance {
  // 原始 LLM 文本流严禁放通 lingshu.business 强事务卡与高危写域黑名单；服务端业务卡仅经工具/事件信道直接落盘
  const parser = createA2UIMixedStreamParser({ allowServerBusinessCatalog: false });
  let accumulatedPlainText = '';
  const accumulatedA2uiSurfaces: A2UIV1Message[] = [];
  let stepPlainText = '';
  let stepA2uiSurfaces: A2UIV1Message[] = [];

  async function processChunks(chunks: ReturnType<typeof parser.push>): Promise<void> {
    for (const c of chunks) {
      if (c.kind === 'text.delta') {
        accumulatedPlainText += c.delta;
        stepPlainText += c.delta;
        if (deps.mode !== 'BUFFER_BEFORE_SEND') {
          await deps.emitter.emitText(c.delta);
        }
      } else if (c.kind === 'a2ui.surface') {
        accumulatedA2uiSurfaces.push(c.message);
        stepA2uiSurfaces.push(c.message);
        await deps.emitter.emitA2ui(c.message);
      } else if (c.kind === 'a2ui.degraded') {
        const fallback = `\n${c.fallbackText}\n`;
        accumulatedPlainText += fallback;
        stepPlainText += fallback;
        if (deps.mode !== 'BUFFER_BEFORE_SEND') {
          await deps.emitter.emitText(fallback);
        }
      }
    }
  }

  return {
    async pushModelText(rawDelta: string): Promise<void> {
      if (!rawDelta) return;
      await processChunks(parser.push(rawDelta));
    },

    getAccumulatedPlainText(): string {
      return accumulatedPlainText;
    },

    getCollectedA2uiSurfaces(): readonly A2UIV1Message[] {
      return accumulatedA2uiSurfaces;
    },

    async drainStepSnapshot() {
      // 异步冲刷本步残留的缓冲片段（若有），确保所有尾帧发射完成后再返回单步快照，防止与 done 终态帧乱序
      await processChunks(parser.flush());
      const snapshot = {
        plainText: stepPlainText,
        a2uiSurfaces: stepA2uiSurfaces,
      };
      stepPlainText = '';
      stepA2uiSurfaces = [];
      return snapshot;
    },

    async finalize() {
      await processChunks(parser.flush());
      if (!accumulatedPlainText) {
        return {
          finalPlainText: '',
          a2uiSurfaces: accumulatedA2uiSurfaces,
          annotations: [],
          complianceFallbackApplied: false,
        };
      }

      if (deps.mode === 'OFF') {
        return {
          finalPlainText: accumulatedPlainText,
          a2uiSurfaces: accumulatedA2uiSurfaces,
          annotations: [],
          complianceFallbackApplied: false,
        };
      }

      if (deps.mode === 'POST_AUDIT_ANNOTATE') {
        const check = await deps.complianceGuard.checkFields(deps.ctx, {
          channel: 'GENERAL',
          text: accumulatedPlainText,
        });
        const hits = check.fields.flatMap((f) => f.hits);
        const annotations: ComplianceAnnotationItem[] = hits.map((h) => ({
          start: h.start,
          end: h.end,
          matchedText: h.matchedText,
          severity: h.severity,
          suggestedReplacement: h.suggestedReplacement ?? undefined,
          reason: h.category,
        }));
        if (annotations.length > 0) {
          await deps.emitter.emitComplianceAnnotate(annotations);
        }
        return {
          finalPlainText: accumulatedPlainText,
          a2uiSurfaces: accumulatedA2uiSurfaces,
          annotations,
          complianceFallbackApplied: false,
        };
      }

      // BUFFER_BEFORE_SEND：绝不放行未通过二次 DFA 复检的 BLOCK 原文
      const check = await deps.complianceGuard.checkFields(deps.ctx, {
        channel: 'WECHAT_PRIVATE',
        text: accumulatedPlainText,
      });
      let safeText = accumulatedPlainText;
      let fallbackApplied = false;

      if (check.decision === 'BLOCK') {
        const rewritten = await deps.complianceGuard.rewriteFields(deps.ctx, {
          channel: 'WECHAT_PRIVATE',
          text: accumulatedPlainText,
          mode: 'auto',
        });
        if (!rewritten.passed || !rewritten.rewrittenText) {
          fallbackApplied = true;
          safeText = COMPLIANCE_SAFE_FALLBACK_TEXT;
          deps.logger?.warn(
            {
              traceId: deps.ctx.traceId,
              tenantId: deps.ctx.tenantId,
              decision: rewritten.decision,
              remainingHits: rewritten.remainingFields.reduce((acc, f) => acc + f.hits.length, 0),
            },
            'BUFFER_BEFORE_SEND 自动改写二次 DFA 复检仍未通过，已降级为安全兜底文案',
          );
        } else {
          safeText = rewritten.rewrittenText;
        }
      }

      await deps.emitter.emitText(safeText);
      return {
        finalPlainText: safeText,
        a2uiSurfaces: accumulatedA2uiSurfaces,
        annotations: [],
        complianceFallbackApplied: fallbackApplied,
      };
    },
  };
}
