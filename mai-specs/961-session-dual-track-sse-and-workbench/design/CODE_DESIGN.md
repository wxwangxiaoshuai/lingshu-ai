# Feature 961 供评审的代码设计（CODE_DESIGN）

> 关联主方案：[TECH_DESIGN.md](TECH_DESIGN.md) | 性质：设计示意与关键契约骨架（未写入生产源码，未运行测试）

---

## 1. 双轨 SSE 协议与共享 DTO（`packages/shared`）

**对应文件**：
- 修改 `packages/shared/src/tenant.ts`（`RedisKeys`）
- 修改 `packages/shared/src/realtime.ts`（`SseEvent`）
- 修改 `packages/shared/src/agent.ts` & `packages/shared/src/agent-durable.ts`
- 修改 `packages/shared/src/a2ui-catalog.ts`（`ManualReconcileCardPropsSchema` 增加单卡 `canDecide?: boolean`）

```ts
// packages/shared/src/tenant.ts（RedisKeys 变更示意）
export const RedisKeys = {
  // [DELETE] agentRunStream / agentRunStreamNotify
  /** Session 级事实事件提交唤醒频道（载荷：String(lastSeq)） */
  agentSessionCommittedChannel(tenantId: TenantId, sessionId: SessionId): string {
    return RedisKeys.tenant(tenantId, 'agent', `session:${sessionId}:committed`);
  },
  /** Session 级流式预览广播频道（纯内存广播，不写 PG，不带 seq） */
  agentSessionLiveChannel(tenantId: TenantId, sessionId: SessionId): string {
    return RedisKeys.tenant(tenantId, 'agent', `session:${sessionId}:live`);
  },
};
```

```ts
// packages/shared/src/realtime.ts（双轨 SSE 协议骨架）
/** 事实轨事件（必带 PG seq 作为 SSE id） */
export type CommittedSseEventType =
  | 'snapshot.reset'
  | 'message.committed'
  | 'a2ui.surface'
  | 'turn.state'
  | 'card.state'
  | 'compliance.annotate'
  | 'error';

/** 预览轨事件（纯内存流式增量，严禁输出 SSE id 行） */
export type PreviewSseEventType = 'thinking.delta' | 'text.delta' | 'tool.progress';

export type SseEventType = CommittedSseEventType | PreviewSseEventType;

export interface SessionLivePreviewFrame {
  readonly event: PreviewSseEventType;
  readonly turnId: AgentTurnId;
  readonly runId: AgentRunId;
  readonly data:
    | { readonly delta: string }
    | { readonly step: string; readonly status: 'running' | 'done'; readonly summary?: string };
}

export const SseEvent = {
  /** 序列化事实轨帧（带 id: <seq>） */
  formatCommitted(seq: number, event: CommittedSseEventType, data: unknown): string {
    return `id: ${seq}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  },
  /** 序列化预览轨帧（严禁输出 id: 行，防止污染 Last-Event-ID 游标） */
  formatPreview(frame: SessionLivePreviewFrame): string {
    return `event: ${frame.event}\ndata: ${JSON.stringify({ turnId: frame.turnId, runId: frame.runId, ...frame.data })}\n\n`;
  },
} as const;
```

```ts
// packages/shared/src/agent-durable.ts（新增视图 DTO 与常量）
export const AGENT_SSE_INVARIANTS = {
  SNAPSHOT_GAP_THRESHOLD: 200,
  DEFAULT_SNAPSHOT_MESSAGE_LIMIT: 50,
  HISTORY_PAGE_DEFAULT_LIMIT: 30,
  HISTORY_PAGE_MAX_LIMIT: 50,
  KEEPALIVE_INTERVAL_MS: 15_000,
  DEFAULT_MAX_CONNECTIONS: 1_000,
} as const;

export interface ActiveTurnViewDto {
  readonly turnId: AgentTurnId;
  readonly threadId: AgentThreadId;
  readonly status: AgentTurnStatus;
  readonly waitKind: WaitKind | null;
  readonly deadlineAt: string | null;
  readonly pendingSteersCount: number;
  readonly errorCode?: string | null;
}

export interface QueuedTurnViewDto {
  readonly turnId: AgentTurnId;
  readonly threadId: AgentThreadId;
  readonly queueOrder: number;
  readonly text: string;
  readonly fileCount: number;
  readonly fileIds: readonly FileId[];
  readonly editable: boolean;
  readonly createdAt: string;
}

export interface SessionSnapshotPayload {
  readonly sessionId: SessionId;
  readonly primaryThreadId: AgentThreadId | null;
  readonly snapshotSeq: number;
  readonly oldestSeq: number | null;
  readonly hasEarlier: boolean;
  readonly messages: readonly ProjectedSessionMessage[];
  readonly activeTurn: ActiveTurnViewDto | null;
  readonly queuedTurns: readonly QueuedTurnViewDto[];
  readonly hasPendingApproval: boolean;
}
```

```ts
// packages/shared/src/a2ui-catalog.ts（P0-2：单卡权限字段）
export const ManualReconcileCardPropsSchema = z
  .object({
    entryId: AgentLedgerEntryIdSchema,
    turnId: AgentTurnIdSchema,
    toolDisplayName: z.string().min(1).max(80),
    summary: z.string().min(1).max(500),
    heldCreditPoints: z.number().int().nonnegative().optional(),
    deadlineAt: z.string().datetime(),
    personalOnly: z.boolean(),
    /** 由后端按当前请求用户与 turn.triggeredBy 精确计算后注入，前端严禁用全局审批 canDecide 替代 */
    canDecide: z.boolean().optional(),
    resolvedState: z
      .object({
        decision: z.enum(['CONFIRMED_DONE', 'RETRY', 'ABORT', 'EXPIRED']),
        decidedByName: z.string().max(64).optional(),
        decidedAt: z.string().datetime(),
        note: z.string().max(500).optional(),
      })
      .optional(),
  })
  .strict();
```

**Review 关注点**：
- 确认 `formatPreview` 绝对不输出 `id:` 行，避免断线后客户端误把预览帧当成重连游标。
- 确认 `AgentSessionDetailDto` 中彻底删除 `activeRunId`，改为继承/内嵌 `SessionSnapshotPayload` 字段。

---

## 2. 共享 Hub 与 Session 双轨 SSE 网关（`apps/api`）

**对应文件**：
- 修改 `apps/api/src/modules/agent/agent-sse-hub.ts`
- 重写 `apps/api/src/modules/agent/agent-sse.gateway.ts`

```ts
// apps/api/src/modules/agent/agent-sse-hub.ts（升级接口骨架）
export interface AgentSseStreamHub {
  readonly maxConnections: number;
  activeConnectionCount(): number;
  acquireConnection(): () => void;
  /** 事实轨唤醒订阅（带 pendingWake 防竞态） */
  subscribeChannel(channel: string): Promise<SseChannelSubscription>;
  /** 预览轨载荷订阅（共享同一条进程级 Pub/Sub 连接，透传原始 JSON 字符串） */
  subscribeChannelPayload(
    channel: string,
    onPayload: (payload: string) => void,
  ): Promise<() => Promise<void>>;
  close(): Promise<void>;
}
```

```ts
// apps/api/src/modules/agent/agent-sse.gateway.ts（核心双轨流程骨架）
const POSITIVE_INT_RE = /^\d+$/;

export async function streamSessionDualTrack(deps: {
  readonly hub: AgentSseStreamHub;
  readonly req: FastifyRequest;
  readonly reply: FastifyReply;
  readonly tenantId: TenantId;
  readonly sessionId: SessionId;
  readonly lastEventIdRaw?: string;
  readonly loadLastEventSeq: () => Promise<number>;
  readonly loadSnapshot: () => Promise<SessionSnapshotPayload>;
  /** P2-2：按原始 PG 行最大 seq 返回 nextCursor 与 hasMore，与过滤后的外发帧解耦 */
  readonly loadEventsAfterSeq: (
    afterSeq: number,
    limit: number,
  ) => Promise<{
    readonly frames: readonly CommittedSseFrame[];
    readonly nextCursor: number;
    readonly hasMore: boolean;
  }>;
  readonly keepaliveIntervalMs?: number;
}): Promise<void> {
  // 1. 校验 Last-Event-ID 必须为非负整数
  let lastSeq: number | null = null;
  if (deps.lastEventIdRaw !== undefined && deps.lastEventIdRaw !== '') {
    if (!POSITIVE_INT_RE.test(deps.lastEventIdRaw)) {
      throw AppError.validation({ lastEventId: ['非法的 Last-Event-ID，必须为非负整数 seq'] });
    }
    lastSeq = Number(deps.lastEventIdRaw);
  }

  // 2. 申请连接槽（超 1000 抛 503 AGENT_SSE_CAPACITY_EXCEEDED，尚未 hijack 可正常返 JSON 错误）
  const releaseConn = deps.hub.acquireConnection();
  const committedChannel = RedisKeys.agentSessionCommittedChannel(deps.tenantId, deps.sessionId);
  const liveChannel = RedisKeys.agentSessionLiveChannel(deps.tenantId, deps.sessionId);

  let closed = false;
  let liveReady = false;
  const disconnectCtrl = new AbortController();

  try {
    // 3. 先订阅双频道，再读 PG（消除追平窗口漏帧竞态）
    const committedSub = await deps.hub.subscribeChannel(committedChannel);
    let unsubscribeLive: (() => Promise<void>) | null = null;
    try {
      unsubscribeLive = await deps.hub.subscribeChannelPayload(liveChannel, (raw) => {
        // 追平/快照完成前严禁输出预览帧，避免乱序插入 snapshot.reset 之前
        if (!liveReady || closed || deps.reply.raw.writableEnded) return;
        try {
          const frame = JSON.parse(raw) as SessionLivePreviewFrame;
          deps.reply.raw.write(SseEvent.formatPreview(frame));
        } catch {
          // 忽略畸形预览帧，不影响事实轨
        }
      });

      deps.reply.hijack();
      deps.reply.raw.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });
      deps.req.raw.on('close', () => {
        closed = true;
        disconnectCtrl.abort();
      });

      // 4. 判定首帧走 snapshot.reset 还是 PG seq 精确补齐
      const highWaterSeq = await deps.loadLastEventSeq();
      let cursor = 0;

      if (
        lastSeq === null ||
        highWaterSeq - lastSeq > AGENT_SSE_INVARIANTS.SNAPSHOT_GAP_THRESHOLD
      ) {
        const snapshot = await deps.loadSnapshot();
        if (closed) return;
        deps.reply.raw.write(SseEvent.formatCommitted(snapshot.snapshotSeq, 'snapshot.reset', snapshot));
        cursor = snapshot.snapshotSeq;
      } else {
        cursor = lastSeq;
      }

      // 5. 首次追平 cursor 之后的新提交事实，完成后开启预览轨透传
      cursor = await flushCommittedFromPg(deps, cursor, () => closed);
      liveReady = true;

      // 6. 稳态双轨循环：唤醒读 PG + 15s keepalive 与兜底扫 PG
      const keepaliveMs = deps.keepaliveIntervalMs ?? AGENT_SSE_INVARIANTS.KEEPALIVE_INTERVAL_MS;
      while (!closed) {
        const reason = await committedSub.wait(keepaliveMs, disconnectCtrl.signal);
        if (reason === 'aborted' || closed) break;
        if (reason === 'timeout') {
          deps.reply.raw.write(': keepalive\n\n');
        }
        // 无论是 :committed 唤醒还是 15s 兜底，都按 seq > cursor 单调推进
        cursor = await flushCommittedFromPg(deps, cursor, () => closed);
      }
    } finally {
      liveReady = false;
      await unsubscribeLive?.().catch(() => {});
      await committedSub.unsubscribe().catch(() => {});
      if (!deps.reply.raw.writableEnded) deps.reply.raw.end();
    }
  } finally {
    releaseConn();
  }
}

async function flushCommittedFromPg(
  deps: {
    readonly reply: FastifyReply;
    readonly loadEventsAfterSeq: (
      afterSeq: number,
      limit: number,
    ) => Promise<{
      readonly frames: readonly CommittedSseFrame[];
      readonly nextCursor: number;
      readonly hasMore: boolean;
    }>;
  },
  initialCursor: number,
  isClosed: () => boolean,
): Promise<number> {
  let cursor = initialCursor;
  while (!isClosed()) {
    const { frames, nextCursor, hasMore } = await deps.loadEventsAfterSeq(cursor, 50);
    for (const item of frames) {
      if (isClosed()) break;
      if (item.seq <= cursor) continue; // 防御性单调递增守卫
      deps.reply.raw.write(SseEvent.formatCommitted(item.seq, item.event, item.data));
    }
    // 按原始 PG 行最大 seq 单调推进，避免整批均为内部忽略事件时提前中断
    if (nextCursor > cursor) {
      cursor = nextCursor;
    } else if (!hasMore) {
      break;
    }
    if (!hasMore) break;
  }
  return cursor;
}
```

**Review 关注点**：
- `subscribeChannelPayload` 失败时，`try/finally` 是否保证 `committedSub.unsubscribe()` 与 `releaseConn()` 均被释放（不会泄漏连接槽）。
- `flushCommittedFromPg` 每次批读 50 条，防止大积压单次占用过多内存。

---

## 3. PG 窗口分页与共享快照投影（`packages/db` & `apps/api`）

**对应文件**：
- 修改 `packages/db/src/repositories/agent-event.repo.ts`
- 修改 `packages/agent-runtime/src/core/session-format.ts`（`projectDisplayMessages` 升级）
- 新增 `apps/api/src/modules/agent/agent-session-snapshot.service.ts`

```ts
// packages/db/src/repositories/agent-event.repo.ts（新增窗口分页方法骨架）
const DISPLAY_MESSAGE_EVENT_TYPES = new Set(['user/message', 'assistant/message']);

/**
 * 截断并反转为正序后，弹出头部位于第一条展示消息之前的所有附属事件
 * （如紧跟第 N+1 条旧消息的 plugin:lingshu/compliance-annotate、hitl-suspended、auth-suspended、a2ui/surface），
 * 防止当前页首条成为无主孤立事件，并使 oldestSeq 严格对齐首条展示消息的 seq。
 */
function trimLeadingOrphanEvents(chronological: AgentEventRow[]): AgentEventRow[] {
  const firstDisplayIdx = chronological.findIndex((row) => DISPLAY_MESSAGE_EVENT_TYPES.has(row.eventType));
  if (firstDisplayIdx <= 0) return chronological;
  return chronological.slice(firstDisplayIdx);
}

export async function listRecentWindowBySession(
  tx: TenantTx,
  tenantId: TenantId,
  sessionId: SessionId,
  opts: { readonly beforeSeq?: number; readonly messageLimit: number },
): Promise<{
  readonly events: AgentEventRow[];
  readonly hasEarlier: boolean;
  readonly oldestSeq: number | null;
}> {
  const scope = createTenantScope(tx, tenantId);
  const targetMessages = Math.max(1, Math.min(50, opts.messageLimit));
  const batchSize = Math.max(100, targetMessages * 3);

  const collectedDesc: AgentEventRow[] = [];
  let upperSeq = opts.beforeSeq;
  let displayMsgCount = 0;
  let reachedBeginning = false;

  while (displayMsgCount <= targetMessages) {
    const rows = await scope
      .selectFrom(
        agentEvents,
        eq(agentEvents.sessionId, sessionId),
        ...(upperSeq !== undefined ? [lt(agentEvents.seq, upperSeq)] : []),
      )
      .orderBy(desc(agentEvents.seq))
      .limit(batchSize);

    if (rows.length === 0) {
      reachedBeginning = true;
      break;
    }

    for (const row of rows) {
      if (DISPLAY_MESSAGE_EVENT_TYPES.has(row.eventType)) {
        displayMsgCount += 1;
        if (displayMsgCount > targetMessages) {
          // 已找到第 targetMessages + 1 条更早消息，说明 hasEarlier = true，截断并弹出头部无主附属事件
          const trimmed = trimLeadingOrphanEvents(collectedDesc.reverse());
          return {
            events: trimmed,
            hasEarlier: true,
            oldestSeq: trimmed[0]?.seq ?? null,
          };
        }
      }
      collectedDesc.push(row);
    }

    upperSeq = rows[rows.length - 1]!.seq;
    if (rows.length < batchSize) {
      reachedBeginning = true;
      break;
    }
  }

  const chronological = collectedDesc.reverse();
  return {
    events: chronological,
    hasEarlier: !reachedBeginning,
    oldestSeq: chronological[0]?.seq ?? null,
  };
}
```

```ts
// packages/agent-runtime/src/core/session-format.ts（P0-1：支持 a2ui/surface 投影与 manual_reconcile 同卡覆盖去重）
function extractReconcileComponentId(frame: A2UIV1Message): string | null {
  if (!('updateComponents' in frame)) return null;
  const comp = frame.updateComponents.components.find((c) => c.component === 'manual_reconcile');
  return comp?.id ?? null; // 形如 reconcile_${entryId}
}

function upsertSurfaceIntoMessages(
  messages: ProjectedSessionMessage[],
  card: A2UIV1Message,
  evt: LingshuSessionEvent,
): void {
  const reconcileCompId = extractReconcileComponentId(card);
  if (reconcileCompId) {
    // 裁决或超时会生成新 surfaceId 的 manual_reconcile 卡：按 reconcile_${entryId} 原位覆盖旧卡，防刷新双卡
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const surfaces = messages[i]!.a2uiSurfaces;
      if (!surfaces) continue;
      const hitIdx = surfaces.findIndex((s) => extractReconcileComponentId(s) === reconcileCompId);
      if (hitIdx >= 0) {
        const nextSurfaces = [...surfaces];
        nextSurfaces[hitIdx] = card;
        messages[i] = { ...messages[i]!, a2uiSurfaces: nextSurfaces };
        return;
      }
    }
  }
  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
  if (lastAssistant) {
    const idx = messages.indexOf(lastAssistant);
    messages[idx] = { ...lastAssistant, a2uiSurfaces: [...(lastAssistant.a2uiSurfaces ?? []), card] };
  } else {
    messages.push({
      seq: evt.seq,
      role: 'assistant',
      content: '',
      a2uiSurfaces: [card],
      createdAt: new Date(evt.time).toISOString(),
    });
  }
}
```

**Review 关注点**：
- `a2ui/surface`、`plugin:lingshu/compliance-annotate`、`plugin:lingshu/hitl-suspended`、`plugin:lingshu/auth-suspended` 总是在其所属 `assistant/message` 之后（更大 `seq`）写入；`trimLeadingOrphanEvents` 弹出头部早于窗口首条展示消息的附属事件，并把 `oldestSeq` 对齐至首条展示消息，确保上翻 `beforeSeq = oldestSeq` 时这些附属事件与所属消息完整加载，零孤立事件。
- `projectDisplayMessages` 新增 `evt.type === 'a2ui/surface'` 分支并调用 `upsertSurfaceIntoMessages`，既保证 `manual_reconcile` 在刷新/回放时正常渲染，又防止裁决/超时追加新 `surfaceId` 时出现双卡。
- `mergeReplayCardStates` 扩展对 `manual_reconcile` 的终态与权限合并：
  1. 优先读取 `agent_ledger_entries.resultJson.reconcileDecision`（兼顾最新 `card/state_updated`）与 `reconcileDecidedBy`（批量映射 `userNames`）还原 `resolvedState`，解决 `RETRY` 后账本 `status` 复归 `DISPATCHED`/`COMPLETED` 无法区分及操作人姓名丢失问题；
  2. 结合对应 Turn 的 `triggeredBy` 与当前请求 `ctx` 写入单卡 `canDecide`（`personalOnly === true` 时仅 `ctx.userId === turn.triggeredBy` 为 `true`）。

---

## 4. `@lingshu/ui` 三组件骨架（`packages/ui/src/ai/`）

**对应文件**：
- 修改 `packages/ui/src/ai/liquid-action-button.tsx`（升级 `directApiHandlers` 透传 `{ idempotencyKey }`）
- 新增 `packages/ui/src/ai/manual-reconcile-card.tsx`
- 新增 `packages/ui/src/ai/workbench-turn-control-bar.tsx`
- 新增 `packages/ui/src/ai/workbench-queue-strip.tsx`

```ts
// packages/ui/src/ai/liquid-action-button.tsx（P0-3：DIRECT_API 透传 idempotencyKey，向后兼容既有 1 参 handler）
export interface LiquidDirectApiMeta {
  readonly idempotencyKey?: string;
}

export interface LiquidActionHostAdapter {
  // ...
  readonly directApiHandlers?: Readonly<
    Partial<Record<A2UIDirectApiKey, (payload: Record<string, unknown>, meta?: LiquidDirectApiMeta) => Promise<unknown>>>
  >;
  // [CLEAN] 移除 onHitlDecide 返回值中的 resumeRunId
  readonly onHitlDecide?: (
    input: Extract<LiquidActionSpec, { kind: 'HITL_DECISION' }>,
  ) => Promise<{ readonly preferenceCreatedId?: string | null }>;
}

// case 'DIRECT_API':
//   return handler(action.payload, { idempotencyKey: action.idempotencyKey });
```

```tsx
// packages/ui/src/ai/manual-reconcile-card.tsx（核心交互与防漂移骨架）
export function ManualReconcileCard(props: ManualReconcileCardProps & {
  /** 由 BusinessCardHost 注入的 ctx.dispatch，确保经过 spec.allowedActionKinds 护栏 */
  readonly onDispatch: (action: LiquidActionSpec) => Promise<unknown>;
  readonly readonlyMode?: boolean;
}) {
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState('');
  const [externalRef, setExternalRef] = useState('');
  const [abortDialogOpen, setAbortDialogOpen] = useState(false);
  const [submitting, setSubmitting] = useState<ReconcileDecision | null>(null);
  const [localResolved, setLocalResolved] = useState<ManualReconcileCardProps['resolvedState']>(undefined);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const effectiveResolved = props.resolvedState ?? localResolved;
  if (effectiveResolved) {
    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedSummary={
          <span>
            {props.toolDisplayName} · {RECONCILE_DECISION_LABELS[effectiveResolved.decision]}
            {effectiveResolved.decidedByName ? ` · ${effectiveResolved.decidedByName}` : ''}
          </span>
        }
      />
    );
  }

  // P0-2：优先以单卡 props.canDecide（由后端按 turn.triggeredBy 与当前用户精确计算）为准
  const lockedByPermission = (props.personalOnly && props.canDecide === false) || props.readonlyMode === true;

  async function submitDecision(decision: ReconcileDecision) {
    setSubmitting(decision);
    setErrorMsg(null);
    try {
      await props.onDispatch({
        kind: 'DIRECT_API',
        handlerKey: 'turn.reconcile_decide',
        idempotencyKey: `reconcile_${props.entryId}_${decision}`,
        payload: {
          turnId: props.turnId,
          entryId: props.entryId,
          decision,
          ...(note.trim() ? { note: note.trim() } : {}),
          ...(externalRef.trim() ? { externalRef: externalRef.trim() } : {}),
        },
      });
      setLocalResolved({ decision, decidedAt: new Date().toISOString(), ...(note.trim() ? { note: note.trim() } : {}) });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '提交核实结果失败，请稍后重试');
    } finally {
      setSubmitting(null);
      setAbortDialogOpen(false);
    }
  }

  return (
    <>
      <LiquidSurfaceFrame
        state="interactive"
        title={props.toolDisplayName}
        headerExtra={
          <div className="flex items-center gap-2">
            <StatusBadge tone="orange">需人工核实</StatusBadge>
            <span className="font-mono text-caption text-content-subtle tabular-nums">
              截止 {formatShortDeadline(props.deadlineAt)}
            </span>
          </div>
        }
        footerActions={
          lockedByPermission ? (
            <span className="text-caption text-content-muted">仅发起人本人可核实</span>
          ) : (
            <>
              <Button variant="danger" size="sm" disabled={submitting !== null} onClick={() => setAbortDialogOpen(true)}>
                放弃任务
              </Button>
              <Button variant="secondary" size="sm" loading={submitting === 'RETRY'} disabled={submitting !== null} onClick={() => void submitDecision('RETRY')}>
                未生效，重试
              </Button>
              <Button variant="primary" size="sm" loading={submitting === 'CONFIRMED_DONE'} disabled={submitting !== null} onClick={() => void submitDecision('CONFIRMED_DONE')}>
                确认已生效
              </Button>
            </>
          )
        }
      >
        {/* 主体摘要 + 冻结积分（heldCreditPoints > 0） + 折叠备注 Input/Textarea + 原位 errorMsg */}
      </LiquidSurfaceFrame>

      <AlertDialog
        open={abortDialogOpen}
        onOpenChange={setAbortDialogOpen}
        title="确认放弃本次任务？"
        description={`放弃后将终止当前执行步骤，并退还已冻结的 ${props.heldCreditPoints ?? 0} 点积分（若无冻结则不涉及退还）。该操作不可撤销。`}
        confirmLabel="确认放弃任务"
        confirmVariant="danger"
        loading={submitting === 'ABORT'}
        onConfirm={() => void submitDecision('ABORT')}
      />
    </>
  );
}
```

**Review 关注点**：
- `ManualReconcileCard` 内零 `fetch` / `apiClient`（满足 U8），通过 `BusinessCardHost` 注入的 `onDispatch`（即 `ctx.dispatch`）走 `DIRECT_API: turn.reconcile_decide`，完整经过 `spec.allowedActionKinds` 护栏，且 `LiquidActionProvider` 将 `idempotencyKey` 透传给宿主 handler。
- 仅「放弃任务」触发居中 `AlertDialog`（零 `Drawer`，满足 U7），另两项单步提交；状态徽标使用合法色阶 `tone="orange"`。
- `WorkbenchTurnControlBar` 与 `WorkbenchQueueStrip` 全部使用 `@lingshu/ui` 原语（`Button`、`Input`、`StatusBadge`）与语义色 Token，零硬编码色值、零紫色。

---

## 5. Session SSE 客户端与工作台状态机（`apps/web-merchant`）

**对应文件**：
- 重写 `apps/web-merchant/src/api/sse-stream.ts`
- 修改 `apps/web-merchant/src/pages/workbench/useWorkbenchController.ts`

```ts
// apps/web-merchant/src/api/sse-stream.ts（Session 级双轨 SSE 客户端骨架）
const RECONNECT_DELAYS_MS = [800, 1500, 2500, 5000] as const;
const MAX_RECONNECT_ATTEMPTS = 6;

export interface SessionSseOptions {
  readonly sessionId: SessionId;
  readonly initialLastEventSeq?: number;
  readonly signal: AbortSignal;
  readonly onCommittedEvent: (seq: number, type: CommittedSseEventType, data: unknown) => void;
  readonly onPreviewEvent: (type: PreviewSseEventType, data: unknown) => void;
  readonly onReconnecting?: (attempt: number) => void;
  readonly onReconnected?: () => void;
  readonly onFatalError: (err: { readonly code: string; readonly message: string; readonly httpStatus?: number }) => void;
}

export async function consumeAgentSessionSse(opts: SessionSseOptions): Promise<void> {
  let lastEventSeq = opts.initialLastEventSeq ?? null;
  let attempt = 0;

  while (!opts.signal.aborted) {
    try {
      const headers = new Headers({ Accept: 'text/event-stream' });
      const storeId = readMerchantStoreId();
      if (storeId) headers.set('X-Store-Id', storeId);
      if (lastEventSeq !== null) headers.set('Last-Event-ID', String(lastEventSeq));

      const res = await fetch(`/api/v1/merchant/agent/sessions/${encodeURIComponent(opts.sessionId)}/stream`, {
        method: 'GET',
        credentials: 'include',
        headers,
        signal: opts.signal,
      });

      if (res.status === 401 || res.status === 403 || res.status === 404) {
        opts.onFatalError({
          code: `HTTP_${res.status}`,
          message: res.status === 401 ? '登录状态已失效，请重新登录' : '会话不存在或无权访问',
          httpStatus: res.status,
        });
        return;
      }
      if (!res.ok || !res.body) {
        throw new Error(`SSE_HTTP_${res.status}`);
      }

      if (attempt > 0) {
        attempt = 0;
        opts.onReconnected?.();
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (!opts.signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';

        for (const rawFrame of frames) {
          const parsed = parseSseFrame(rawFrame);
          if (!parsed) continue;
          // 预览轨无 id：绝不更新 lastEventSeq
          if (!parsed.id) {
            opts.onPreviewEvent(parsed.type as PreviewSseEventType, parsed.data);
            continue;
          }
          const seq = Number(parsed.id);
          if (Number.isInteger(seq) && seq >= 0) {
            lastEventSeq = Math.max(lastEventSeq ?? 0, seq);
            opts.onCommittedEvent(seq, parsed.type as CommittedSseEventType, parsed.data);
          }
        }
      }
      if (opts.signal.aborted) return;
      throw new Error('SSE_EOF');
    } catch {
      if (opts.signal.aborted) return;
      attempt += 1;
      if (attempt > MAX_RECONNECT_ATTEMPTS) {
        opts.onFatalError({ code: 'SSE_RECONNECT_EXHAUSTED', message: '连接中断，请重新连接' });
        return;
      }
      opts.onReconnecting?.(attempt);
      const delay = RECONNECT_DELAYS_MS[Math.min(attempt - 1, RECONNECT_DELAYS_MS.length - 1)]!;
      await sleepWithAbort(delay, opts.signal);
    }
  }
}
```

**Review 关注点**：
- `useWorkbenchController` 内维护 `lastCommittedSeqRef`：任何 `seq <= lastCommittedSeqRef.current` 的事实事件直接忽略（除 `snapshot.reset` 重置游标为 `snapshotSeq`），确保双端与重连绝不出现重复消息。
- 收到 `message.committed` 时，若 `msg.role === 'assistant'`，立即清空 `streaming` 的 `content` / `thinking` / `steps` 预览缓冲，消除预览转正瞬间的双重渲染闪烁。
- 切店（`currentStoreId` 变更）或切换 `sessionId` 时，`useEffect` cleanup 立即 `abort()` 旧连接并清空 `streaming`、`lastCommittedSeqRef`，杜绝跨店/跨会话串流（BR-07）。

---

## 6. `agent.utility` 策略与 963/962 底座缺陷闭环（D7 / D8）

**对应文件**：
- 修改 `packages/shared/src/model-runtime.ts`（新增 `SYSTEM_ROUTING_PROFILE_KEYS.AGENT_UTILITY = 'agent.utility'`）
- 修改 `packages/db/src/seeds/model-runtime.seed.ts`（幂等 Seed 第 15 条系统策略 `agent.utility`，`routingMode: 'fixed'`、`requiredCapabilities: ['chat']`、`thinkingPolicy: 'off'`）
- 修改 `packages/agent-runtime/src/adapters/model-async-hands.adapter.ts` & `packages/agent-runtime/src/core/step-loop-tools.ts`
- 修改 `packages/agent-runtime/src/core/step-loop.ts`、`compaction.ts`、`adapters/model-runtime.adapter.ts`、`adapters/async-title.ts`
- 修改 `apps/agent-worker/src/server.ts` & `apps/agent-worker/src/worker-app.ts`
- 修改 `apps/job-worker/src/handlers/agent-hands-completion.handler.ts` & `apps/api/src/modules/agent/hands-webhook.routes.ts`

```ts
// 1. model-async-hands.adapter.ts：修复 TRANSFERRING 映射 + 模态超时对齐 + Speech/全参数透传
function mapModelJobStatusToHandsStatus(status: string): HandsExecutionStatus {
  switch (status) {
    case 'QUEUED':
    case 'PENDING':
      return 'ACCEPTED';
    case 'RUNNING':
    case 'TRANSFERRING': // 修复：补齐成品转存态，删除不存在的 POLLING
      return 'RUNNING';
    case 'SUCCEEDED':
      return 'COMPLETED';
    case 'CANCELLED':
      return 'CANCELLED';
    default:
      return 'FAILED';
  }
}

const HANDS_TIMEOUT_BY_MEDIA_KIND: Record<string, number> = {
  video: 1_800_000, // 对齐 model-runtime media.video_gen 30 分钟上限
  asr: 1_800_000,   // 对齐 model-runtime speech.asr 30 分钟上限
  image: 900_000,
  tts: 900_000,
};
```

```ts
// 2. compaction.ts & async-title.ts：优先 agent.utility，空链自动回退 chat.default(fast + 关思考)
async function invokeUtilityChat(
  modelRuntime: ModelRuntimeClient,
  ctx: TenantContext,
  req: Omit<ChatInvokeRequest, 'target' | 'enableThinking'>,
) {
  try {
    return await modelRuntime.chat.invoke(ctx, {
      ...req,
      target: { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.AGENT_UTILITY },
      enableThinking: false,
    });
  } catch (err) {
    // 若运营尚未给 agent.utility 绑定模型链，平滑降级到 chat.default 快链且强制关思考
    if (!isUnconfiguredProfileError(err)) throw err;
    return modelRuntime.chat.invoke(ctx, {
      ...req,
      target: { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.CHAT_DEFAULT, complexityHint: 'fast' },
      enableThinking: false,
    });
  }
}
```

```ts
// 3. agent-worker/server.ts & worker-app.ts：补全合规 LLM 端口、releaseHold 与异步媒资端口
// - createModelRuntime({ ..., asyncQueuePort, fileResolver, mediaStoragePort, webhookBaseUrl })
// - complianceGuard = createComplianceGuardService({
//     snapshotCache,
//     rewritePort: createModelRuntimeRewriteAdapter(modelRuntime.client),
//     semanticReviewPort: createModelRuntimeSemanticReviewAdapter(modelRuntime.client),
//     logger,
//   })
// - createModelRecoveryAdapter({
//     db: dbHandle.db,
//     logger,
//     releaseHold: async (ctx, holdId) => { await deps.meteringService.releaseHold(ctx, holdId); },
//   })
```

```ts
// 4. agent-hands-completion.handler.ts：补发 turn/state_changed + :committed + 累加 consumedCredits
// 在 signalTurn 同事务内：
// - 若 res.shouldPublishWake && res.turnId && res.sessionId：
//   1) 追加 ignorable: true 的 turn/state_changed 事件，事务提交后发布 :committed；
//   2) 若 doneEvent.chargedPoints > 0 且存在关联 runId，原子累加 agent_runs.consumed_credits。
```

**Review 关注点**：
- `agent.utility` 仅通过幂等 Seed 写入，零 DDL 迁移；且空链自动回退 `chat.default(fast, enableThinking: false)`，保证升级零停机、不破坏既有测试与开发环境。
- `step-loop.ts` 在 `thinkingMode !== 'DEEP'` 时显式传 `enableThinking: false`；956 上线三态 `thinkingPolicy` 时可无缝平滑升级。
- `agent-worker` 补齐合规 LLM 端口时，确认适配器从共享/可复用位置引入，避免 `apps/*` 间直接互引（遵守宪章硬约束 #1）。
