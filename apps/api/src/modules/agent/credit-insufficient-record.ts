import { buildImmediateSessionTitle, type RedisAgentCoordinator } from '@lingshu/agent-runtime';
import {
  agentSessionRepository,
  agentThreadRepository,
  agentTurnRepository,
  withTenantTransaction,
  type AgentSessionRow,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';
import {
  AppError,
  IdFactory,
  type A2UIV1Message,
  type AgentThreadId,
  type FileId,
  type Logger,
  type SessionId,
  type TenantContext,
} from '@lingshu/shared';

interface BlockedSendInput {
  readonly content: string;
  readonly threadId?: AgentThreadId;
  readonly fileIds?: readonly FileId[];
  readonly clientRequestId: string;
}

interface BlockedSendDeps {
  readonly db: LingShuDb;
  readonly coordinator: RedisAgentCoordinator;
  readonly logger: Logger;
  readonly ctx: TenantContext;
  readonly session: AgentSessionRow;
  readonly sessionId: SessionId;
  readonly input: BlockedSendInput;
}

interface BlockedReceiptSpec {
  readonly assistantText: string;
  readonly assistantSurfaces?: readonly A2UIV1Message[];
  readonly errorCode: string;
  readonly executionOptions?: Record<string, unknown>;
}

/** 把「没开始执行」的原因写进助手回复，避免历史只剩一句接口报错 */
export function blockedAssistantText(message: string): string {
  const base = message.trim().replace(/。$/, '');
  return `${base}。这条消息已保留，但没有开始执行。`;
}

/** 受理前中断：落用户原话与原因后仍抛出原错误，且不唤醒执行器 */
export async function persistFailureThenThrow(deps: BlockedSendDeps, error: AppError): Promise<never> {
  await leaveBlockedReceipt(deps, {
    assistantText: blockedAssistantText(error.message),
    errorCode: error.code,
  }).catch((err: unknown) => {
    deps.logger.error({ err, tenantId: deps.ctx.tenantId, sessionId: deps.sessionId, code: error.code }, '中断回执落库失败');
  });
  throw error;
}

/** 积分预检失败后留下充值卡片，且不唤醒执行器 */
export async function rememberCreditInsufficientExchange(
  deps: BlockedSendDeps & { readonly availablePoints: number },
): Promise<void> {
  const availablePoints = Math.max(0, Math.trunc(deps.availablePoints));
  await leaveBlockedReceipt(deps, {
    assistantText: '',
    assistantSurfaces: buildCreditInsufficientSurfaces(availablePoints),
    errorCode: 'BILLING_INSUFFICIENT_CREDITS',
    executionOptions: { creditBlocked: true },
  });
}

/** 在已有租户事务内写入中断回执（调用方负责提交，禁止在此后再抛错导致回滚） */
export async function writeBlockedReceipt(
  tx: TenantTx,
  deps: BlockedSendDeps,
  spec: BlockedReceiptSpec,
): Promise<number | null> {
  const content = deps.input.content;
  const fileIds = deps.input.fileIds ?? [];
  if (content.trim().length === 0 && fileIds.length === 0) return null;
  return writeReceipt(tx, deps, content, fileIds, spec);
}

async function leaveBlockedReceipt(deps: BlockedSendDeps, spec: BlockedReceiptSpec): Promise<void> {
  const committedSeq = await withTenantTransaction(deps.db, deps.ctx.tenantId, (tx) =>
    writeBlockedReceipt(tx, deps, spec),
  );
  if (committedSeq !== null) {
    await deps.coordinator.publishSessionCommitted(deps.ctx.tenantId, deps.sessionId, committedSeq).catch(() => {});
  }
}

async function writeReceipt(
  tx: TenantTx,
  deps: BlockedSendDeps,
  content: string,
  fileIds: readonly FileId[],
  spec: BlockedReceiptSpec,
): Promise<number | null> {
  const titleSource = content.trim() || '附件对话';
  if (deps.session.title === '新对话' && deps.session.titleSource === 'TRUNCATED') {
    await agentSessionRepository.updateImmediateTitleIfDefault(
      tx,
      deps.ctx.tenantId,
      deps.sessionId,
      buildImmediateSessionTitle(titleSource),
    );
  }
  const thread = deps.input.threadId
    ? await agentThreadRepository.lockByIdForUpdate(tx, deps.ctx.tenantId, deps.input.threadId, deps.sessionId)
    : await agentThreadRepository.lockOrCreatePrimaryForUpdate(tx, deps.ctx.tenantId, {
        sessionId: deps.sessionId,
        agentCode: deps.session.agentCode,
        presetVersion: deps.session.presetVersion,
      });
  if (!thread) return null;
  return agentTurnRepository.recordCreditBlockedExchange(tx, deps.ctx.tenantId, {
    sessionId: deps.sessionId,
    thread,
    triggeredBy: deps.ctx.userId,
    actorRole: deps.ctx.role,
    storeId: deps.ctx.storeId ?? null,
    traceId: deps.ctx.traceId,
    clientRequestId: deps.input.clientRequestId,
    content,
    fileIds,
    executionOptions: spec.executionOptions ?? { blocked: true },
    errorCode: spec.errorCode,
    userPayload: { text: content, ...(fileIds.length > 0 ? { fileIds } : {}) },
    assistantPayload: {
      text: spec.assistantText,
      ...(spec.assistantSurfaces && spec.assistantSurfaces.length > 0
        ? { a2uiSurfaces: [...spec.assistantSurfaces] }
        : {}),
    },
  });
}

function buildCreditInsufficientSurfaces(availablePoints: number): A2UIV1Message[] {
  const surfaceId = IdFactory.surface();
  return [
    {
      version: '1.0',
      createSurface: {
        surfaceId,
        catalogId: 'lingshu.business',
        catalogVersion: '1.0',
        title: '算力积分不足',
      },
    },
    {
      version: '1.0',
      updateComponents: {
        surfaceId,
        rootComponentId: 'ci_root',
        components: [
          {
            id: 'ci_root',
            component: 'credit_insufficient',
            props: { requiredPoints: 0, availablePoints },
          },
        ],
      },
    },
  ];
}
