import { redactInviteSecretsInText, AGENT_KERNEL_INVARIANTS, type Logger, type SessionId, type TenantContext } from '@lingshu/shared';
import { agentSessionRepository, withTenantTransaction, type LingShuDb } from '@lingshu/db';
import type { ModelRuntimeClient } from '@lingshu/model-runtime';
import type { AgentHarnessPlugin } from '../core/plugin.js';
import { invokeUtilityChat } from './model-runtime.adapter.js';

/** 首条消息立即清洗截断生成初始占位标题（≤24字） */
export function buildImmediateSessionTitle(firstUserMessage: string): string {
  const cleaned = redactInviteSecretsInText(firstUserMessage)
    .replace(/\s+/g, ' ')
    .replace(/[#>*`[\]()]/g, '')
    .trim();
  if (!cleaned) return '新对话';
  if (cleaned.length <= AGENT_KERNEL_INVARIANTS.IMMEDIATE_TITLE_MAX_CHARS) {
    return cleaned;
  }
  return cleaned.slice(0, AGENT_KERNEL_INVARIANTS.IMMEDIATE_TITLE_MAX_CHARS);
}

/** 异步语义标题提炼（不阻塞 done 帧、失败静默兜底） */
export function scheduleAsyncSemanticTitle(deps: {
  readonly db: LingShuDb;
  readonly modelRuntime: ModelRuntimeClient;
  readonly ctx: TenantContext;
  readonly sessionId: SessionId;
  readonly userText: string;
  readonly assistantText: string;
  readonly logger: Logger;
}): void {
  void (async () => {
    try {
      const res = await invokeUtilityChat(deps.modelRuntime, deps.ctx, {
        idempotencyKey: `agent_title:${deps.sessionId}`,
        messages: [
          {
            role: 'system',
            content: '请根据以下对话首轮内容提炼一个 8 到 16 个汉字的简洁业务标题，只输出标题本身，不要引号和标点。',
          },
          {
            role: 'user',
            content: `用户：${redactInviteSecretsInText(deps.userText).slice(0, 300)}\n助手：${redactInviteSecretsInText(deps.assistantText).slice(0, 300)}`,
          },
        ],
        maxOutputTokens: 32,
        temperature: 0.2,
      });
      const candidate = redactInviteSecretsInText(res.text).replace(/["'“”‘’\n\r]/g, '').trim().slice(0, 24);
      if (candidate.length >= 2) {
        await withTenantTransaction(deps.db, deps.ctx.tenantId, (tx) =>
          agentSessionRepository.updateGeneratedTitleIfTruncated(tx, deps.ctx.tenantId, deps.sessionId, candidate),
        );
      }
    } catch (err) {
      deps.logger.warn(
        { err, traceId: deps.ctx.traceId, tenantId: deps.ctx.tenantId, sessionId: deps.sessionId },
        '异步语义标题生成失败（已静默保留截断占位标题）',
      );
    }
  })();
}

/** 首轮异步语义标题标准插件（接入 AgentHarnessPlugin.afterRun） */
export function createAsyncTitlePlugin(deps: {
  readonly db: LingShuDb;
  readonly modelRuntime: ModelRuntimeClient;
  readonly logger: Logger;
}): AgentHarnessPlugin {
  return {
    name: 'async-semantic-title',
    async afterRun(pluginCtx, result) {
      // 961：首轮入队/抢占已写入 turn/state_changed，按历史是否存在对话消息判断首轮，而非 loadedEventCount === 0
      const hasPriorMessage = pluginCtx.events
        .slice(0, pluginCtx.loadedEventCount)
        .some((evt) => evt.type === 'user/message' || evt.type === 'assistant/message');
      if (result.status === 'COMPLETED' && !hasPriorMessage && result.finalText) {
        scheduleAsyncSemanticTitle({
          db: deps.db,
          modelRuntime: deps.modelRuntime,
          ctx: pluginCtx.scope.tenantContext,
          sessionId: pluginCtx.input.sessionId,
          userText: pluginCtx.input.userText,
          assistantText: result.finalText,
          logger: deps.logger,
        });
      }
    },
  };
}
