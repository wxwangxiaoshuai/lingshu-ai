import {
  createA2UIMixedStreamParser,
  type A2UIV1Message,
  type AgentOutputComplianceMode,
  type ComplianceAnnotationItem,
  type Logger,
  type TenantContext,
} from '@lingshu/shared';
import type { ComplianceGuardService } from '@lingshu/compliance';

export const COMPLIANCE_SAFE_FALLBACK_TEXT =
  '抱歉，当前回复触发内容合规拦截，已为您拦截原始内容，请调整表述后重试。';

export interface StreamEmitter {
  emitThinking(delta: string): Promise<void>;
  emitText(delta: string): Promise<void>;
  emitA2ui(message: A2UIV1Message): Promise<void>;
  emitComplianceAnnotate(annotations: readonly ComplianceAnnotationItem[]): Promise<void>;
}

/**
 * 统一封装 A2UI 交错解析与双通道输出合规策略（F-03）：
 * - POST_AUDIT_ANNOTATE（商家端默认）：零阻塞实时推流，结束后对 accumulatedPlainText 跑毫秒级 DFA，
 *   以 UTF-16 start/end 下标下发 compliance.annotate；
 * - BUFFER_BEFORE_SEND（私域/无头）：整条缓冲，命中 BLOCK 自动静默改写并二次 DFA 复检，
 *   强制校验 rewritten.passed === true 后才输出，否则降级固定安全兜底文案并记脱敏审计。
 */
export function createDualChannelOutputPipeline(deps: {
  readonly ctx: TenantContext;
  readonly mode: AgentOutputComplianceMode;
  readonly complianceGuard: ComplianceGuardService;
  readonly emitter: StreamEmitter;
  readonly logger?: Logger;
}) {
  const parser = createA2UIMixedStreamParser({ allowServerBusinessCatalog: true });
  let accumulatedPlainText = '';

  async function processChunks(chunks: ReturnType<typeof parser.push>): Promise<void> {
    for (const c of chunks) {
      if (c.kind === 'text.delta') {
        accumulatedPlainText += c.delta;
        if (deps.mode === 'POST_AUDIT_ANNOTATE') {
          await deps.emitter.emitText(c.delta);
        }
      } else if (c.kind === 'a2ui.surface') {
        await deps.emitter.emitA2ui(c.message);
      } else if (c.kind === 'a2ui.degraded') {
        const fallback = `\n${c.fallbackText}\n`;
        accumulatedPlainText += fallback;
        if (deps.mode === 'POST_AUDIT_ANNOTATE') {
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

    async finalize(): Promise<{
      readonly finalPlainText: string;
      readonly annotations: readonly ComplianceAnnotationItem[];
      readonly complianceFallbackApplied: boolean;
    }> {
      await processChunks(parser.flush());
      if (!accumulatedPlainText) {
        return { finalPlainText: '', annotations: [], complianceFallbackApplied: false };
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
        return { finalPlainText: accumulatedPlainText, annotations, complianceFallbackApplied: false };
      }

      // BUFFER_BEFORE_SEND（F-03 红线）：绝不放行未通过二次 DFA 复检的 BLOCK 原文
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
      return { finalPlainText: safeText, annotations: [], complianceFallbackApplied: fallbackApplied };
    },
  };
}
