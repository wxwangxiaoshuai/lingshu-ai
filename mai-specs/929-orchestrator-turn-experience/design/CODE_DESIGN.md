# 929 供评审的代码设计

> 返回主文：[TECH_DESIGN.md](./TECH_DESIGN.md)。以下均为**拟议代码 / 设计示意**，未写入生产源码，未执行测试。

## 1. 入队与 Worker 执行门店（D1）

现有：入队写请求 `ctx.storeId`；Worker 先用 `users.store_id` 装 ctx，之后才加载 session。  
拟议：会话门店是「当前门店」真源。Worker **必须先读 session/turn，再装** `TenantContext`。

```ts
// 设计示意 · agent.service.ts 入队
if (session.storeId && ctx.storeId && session.storeId !== ctx.storeId) {
  throw AppError.of({
    code: 'STORE_CONTEXT_MISMATCH',
    httpStatus: 409,
    message: '该对话属于其他门店，切换后可打开',
  });
}
const executionStoreId = (session.storeId as StoreId | null) ?? ctx.storeId ?? null;

// 设计示意 · turn-poller.ts executeClaimedTurn
const liveUser = await withTenantTransaction(deps.db, tenantId, (tx) =>
  userRepository.findById(tx, tenantId, turn.triggeredBy as UserId),
);
const liveRole = (liveUser?.role as UserRole) ?? (turn.actorRole as UserRole);

// 必须先于组装 TenantContext：现网在 turn-poller.ts:348 才读 session，不能沿用该顺序
const session = await withTenantTransaction(deps.db, tenantId, (tx) =>
  agentSessionRepository.findById(tx, tenantId, sessionId),
);
const executionStoreId = (turn.storeId as StoreId | null)
  ?? (session?.storeId as StoreId | null)
  ?? null;
// 仅当本轮绑定了门店时校验本租户归属与未冻结；允许企业全局/主动托管/无门店历史会话继续执行，绝不回落 users.store_id
if (executionStoreId) {
  const storeOk = await checkStoreExecutable(deps, tenantId, executionStoreId);
  if (!storeOk) {
    // 复用 turn-poller.ts:261-305 的 fencing 早退收口路径，严禁抛入通用 catch 落成 SYS_INTERNAL_ERROR 或引用未落库 runId
    const storeFailSeq = await withTenantTransaction(deps.db, tenantId, async (tx) => {
      const ok = await agentTurnRepository.assertFencingToken(tx, tenantId, { turnId, fencingToken, workerId });
      if (!ok) return null;
      await agentTurnRepository.transitionStatusFenced(tx, tenantId, {
        turnId,
        fencingToken,
        targetStatus: 'FAILED',
        errorCode: 'STORE_FROZEN',
      });
      await agentThreadRepository.updateActiveTurn(tx, tenantId, threadId, null);
      // 若为 proactiveRoutineRun，同步调用 deps.proactiveRoutineExecutor.finalizeCustomRoutineTurnInTx(..., { succeeded: false, errorMessage: 'STORE_FROZEN' })
      return appendTurnStateInTx(tx, tenantId, sessionId, threadId, turnId, null, {
        turnId,
        threadId,
        status: 'FAILED',
        errorCode: 'STORE_FROZEN',
      });
    });
    await notifyCommitted(tenantId, sessionId, storeFailSeq);
    return;
  }
}
const ctx: TenantContext = {
  traceId: turn.traceId as TraceId,
  tenantId,
  ...(executionStoreId ? { storeId: executionStoreId } : {}),
  userId: turn.triggeredBy as UserId,
  role: liveRole,
};
```

审查问题：企业全局视角、主动托管会话或无门店历史会话 `executionStoreId` 为 `null` 时放行，由门店级写工具（如邀请创建）自身校验必填门店；绑定门店已被冻结时本轮直接失败，绝不回落 `users.store_id`。后文创建 run 时可复用已加载的 session，禁止再按旧顺序先装 ctx。

## 2. HITL 审批门店（覆盖全部 14 个门店级工具）

现有：`packages/agent-runtime/src/adapters/db-hitl-gate.ts` 写死 `storeId: input.ctx.storeId ?? null`。  
拟议：统一按 `checkpointRefExtra.targetStoreId` → `rawArgs.storeId`（仅门店级工具）→ `input.ctx.storeId ?? null` 解析，覆盖全部 14 个门店级 HITL 工具。

```ts
// 设计示意 · db-hitl-gate.ts
const STORE_TARGETED_HITL_TOOLS = new Set([
  'sys_store_update', 'sys_store_restore', 'sys_store_freeze',
  'sys_team_create_invite', 'sys_team_create_member_direct', 'sys_team_update_member',
  'sys_kb_create_kb', 'sys_memory_propose_business_profile', 'sys_memory_propose_team_rule',
  'sys_routine_propose_create', 'sys_lead_create', 'geo_draft_anchor_page',
  'sys_wecom_prepare_channel_code', 'sys_wecom_prepare_handback',
]);

function resolveHitlStoreId(
  toolName: string,
  rawArgs: Record<string, unknown>,
  ctxStoreId: StoreId | undefined,
  extra?: Record<string, unknown>,
): StoreId | null {
  if (typeof extra?.targetStoreId === 'string') return extra.targetStoreId as StoreId;
  if (STORE_TARGETED_HITL_TOOLS.has(toolName) && typeof rawArgs.storeId === 'string') {
    return rawArgs.storeId as StoreId;
  }
  return ctxStoreId ?? null;
}

// 设计示意 · db-hitl-gate.ts 渐进授权跨店拦截（须在 findProgressiveTrust 之前）
const prelimTargetStoreId = resolveHitlStoreId(input.toolName, rawArgs, input.ctx.storeId);
const isCrossStoreTarget =
  prelimTargetStoreId !== null &&
  input.ctx.storeId !== undefined &&
  prelimTargetStoreId !== input.ctx.storeId;
// BR-01：跨店点名禁止渐进授权降级，必须弹出审批卡由用户显式确认
const trustRow =
  isPlatformTest || isCrossStoreTarget
    ? null
    : await tenantAgentMemoryRepository.findProgressiveTrust(tx, input.ctx.tenantId, {
        storeId: prelimTargetStoreId,
        agentCode: input.agentCode,
        actionType,
      });

// 设计示意 · sys-wecom.pack.ts sys_wecom_prepare_handback 补齐 beforeHitlGuard 与 checkpointRefExtra
// beforeHitlGuard：校验会话存在、本租户门店归属、且当前非 AI_HOSTED（已托管直接拦截，不建审批单）
// customCardBuilder 返回值补齐：
return {
  title: '交回 AI 自动托管',
  summary: reasonSummary,
  cardKind: 'wecom_ops_confirm',
  checkpointRefExtra: sess?.storeId ? { targetStoreId: sess.storeId } : undefined,
  a2uiCard: { /* 标准 version:'1.0' + updateComponents */ },
};
```

审查问题：老板在总店窗口批准二店邀请时，现有 `evaluateCanDecideApproval` 已对 `tenant_owner` 跳过门店比较，保持不变。

## 3. 邀请创建、期限与幂等（D2、D3、D9）

```ts
// 设计示意 · sys-store-team.pack.ts
// execute 第 4 参数已有 approvedHitlContext.approvalId，不向 TenantContext 新增字段
async execute(ctx, args, _signal, execCtx) {
const days = args.expiresInDays ?? 7;
const res = await requireInvite().createInvite(ctx, {
  storeId: args.storeId as StoreId,
  role: args.role,
  expiresInHours: days * 24,
  idempotencyKey: execCtx?.approvedHitlContext?.approvalId ?? execCtx?.executionId,
});
return {
  // 确定性 surfaceId（sfc_inv_${inviteId}），保证恢复路径 surfaceAlreadyPersisted 幂等去重命中
  // 卡片 props 仅写 inviteId，不落明文 copyableLink，由 DIRECT_API(team.copy_invite_link) 点击时实时拉取
  __a2uiSurfaces: [buildInviteReceiptSurface(res.invite)],
  data: {
    ok: true,
    inviteId: res.invite.id,
    storeName: res.invite.storeName,
    roleLabel: res.invite.roleLabel,
    expiresAt: res.invite.expiresAt,
  },
};
}

// 设计示意 · invite.service.ts
async function readInviteByKey(tenantId: TenantId, key: string) {
  const existing = await deps.teamStore.findInviteByIdempotencyKey(tenantId, key);
  if (!existing) return null;
  const dto = toInviteDto(existing); // 实体无 invitePath，路径由 token 生成
  return { invite: dto, invitePath: dto.invitePath };
}

if (input.idempotencyKey) {
  const replay = await readInviteByKey(ctx.tenantId, input.idempotencyKey);
  if (replay) return replay;
}
try {
  // 现有插入逻辑，写入 idempotency_key；插入在 store 自己的事务内
} catch (err) {
  // 必须等插入事务回滚后再回读，避免 25P02；复用现有 PG 23505 判定
  if (input.idempotencyKey && isPgUniqueViolation(err)) {
    const raced = await readInviteByKey(ctx.tenantId, input.idempotencyKey);
    if (raced) return raced;
  }
  throw err;
}

// 设计示意 · sys_team_list_invites
const { items } = await requireInvite().listInvites(ctx);
return {
  items: items.map(({ token: _token, invitePath: _path, ...safe }) => safe),
};
```

`team_invites` 新增可空列 `idempotency_key`，唯一索引 `(tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL`。总管家路径：有审批单用 `approvalId`，否则用 `executionId`。设置页 REST 不传该键。

审查问题：设置页 REST 仍返回完整 `invitePath`，本需求不改设置页；工作台出口必须脱敏。同键重放必须返回原邀请，不能再 `randomBytes` 一次。先查后插不够，唯一冲突后必须回读。自动放行没有 `approvalId`，仍须幂等。

## 4. 读者出口脱敏（D3、D8）

```ts
// 设计示意 · 快照 / 历史 / SSE / 模型上下文共用
const INVITE_PATH_RE = /(?:https?:\/\/[^\s]+)?\/invite\/[A-Za-z0-9_-]+/g;
const INVITE_TOKEN_FIELD_RE = /"(?:token|invitePath|copyableLink)"\s*:\s*"[^"]+"/g;
const COPY_06 = '邀请链接仅对有权限的操作人可见';

export function canCopyInviteLink(viewer: { role: UserRole }): boolean {
  return hasPermission(viewer.role, 'team.manage');
}

export function redactInviteSecretsInText(
  text: string,
  sessionTokens: readonly string[] = [],
): string {
  let next = text.replace(INVITE_PATH_RE, COPY_06).replace(INVITE_TOKEN_FIELD_RE, '"token":""');
  for (const token of sessionTokens) {
    if (token) next = next.split(token).join('');
  }
  return next;
}

export function projectInviteSecretsForReader(
  viewer: { role: UserRole },
  message: ProjectedSessionMessage,
  sessionTokens: readonly string[] = [],
): ProjectedSessionMessage {
  const next = {
    ...message,
    content: redactInviteSecretsInText(message.content, sessionTokens),
    thinking: message.thinking ? redactInviteSecretsInText(message.thinking, sessionTokens) : message.thinking,
  };
  if (!next.a2uiSurfaces?.length) return next;
  next.a2uiSurfaces = next.a2uiSurfaces.map((surface) =>
    projectInviteSurface(viewer, surface),
  );
  return next;
}

export function projectInviteSurface(
  viewer: { role: UserRole },
  surface: A2UIV1Message,
  tokenToInviteId?: ReadonlyMap<string, TeamInviteId>,
): A2UIV1Message {
  if (!surfaceHasInviteReceipt(surface)) return surface;
  if (!canCopyInviteLink(viewer)) {
    return maskInviteLink(surface); // 去掉 copyableLink、inviteId 与复制动作，写入 COPY-06
  }
  // 具备 team.manage：新回执卡已有 inviteId 且无明文链接；历史 WAL 回执卡去掉 copyableLink 并替换为 inviteId
  return stripCopyableLinkAndAttachInviteId(surface, tokenToInviteId);
}

export function stripInviteSecretsForModel(
  message: CoreChatMessage,
  sessionTokens: readonly string[] = [],
): CoreChatMessage {
  if (message.role !== 'tool' && message.role !== 'assistant') return message;
  return { ...message, content: redactInviteSecretsInText(message.content, sessionTokens) };
}
```

调用点：

- `projectWindowMessages` 在 spill 还原、`projectDisplayMessages`、`mergeReplayCardStates` 之后，对每条消息调用 `projectInviteSecretsForReader`。GET 详情、历史上翻、SSE `snapshot.reset` 共用。
- `mapDurableEventToSseFrames` 产出的 `message.committed`（含 `role:'tool'`）与 `a2ui.surface` 同样投影。SSE 每批复验与投影都按 `userId` 重读实时角色和账号状态。
- 现网 `merchant-agent.routes.ts` 的 `verifyAccess`、`loadSnapshot`、`loadEventsAfterSeq` 都把建连 `ctx` 传给会话服务。拟议先按 `userId` 重读实时用户，再构造读者上下文。门店保留建连时已解析的窗口门店：

```ts
// 设计示意 · merchant-agent.routes.ts
async function liveReaderCtx(): Promise<TenantContext | null> {
  const liveUser = await loadLiveUser(ctx.tenantId, ctx.userId);
  if (!liveUser || liveUser.status !== 'ACTIVE') return null;
  return { ...ctx, role: liveUser.role }; // 不覆盖 ctx.storeId
}

verifyAccess: async () => {
  if (req.reverifyAuth && !(await req.reverifyAuth())) return false;
  const liveCtx = await liveReaderCtx();
  if (!liveCtx) return false;
  await deps.agentService.requireReadableSession(liveCtx, sessionId);
  return true;
},
loadSnapshot: async () => {
  const liveCtx = await liveReaderCtx();
  if (!liveCtx) throw AppError.forbidden('您无权查看该会话');
  return deps.agentService.getSessionSnapshot(liveCtx, sessionId);
},
loadEventsAfterSeq: async (afterSeq, limit) => {
  const liveCtx = await liveReaderCtx();
  if (!liveCtx) throw AppError.forbidden('您无权查看该会话');
  return deps.agentService.loadCommittedFramesAfterSeq(liveCtx, sessionId, afterSeq, limit);
},
```
- 预览轨在 `agent-sse.gateway.ts` 按连接累积 `text.delta` / `thinking.delta`。对已闭合的路径和会话 token 剥离后再写出；帧尾保留未闭合前缀，单连接残留上限 256 字符。残留超限仍无法判定则不写出该尾巴。关流时丢弃未脱敏尾巴。
- 预览连接在放行 `liveReady` 前收集本会话 WAL 回执 / 邀请记录中的 token；事实轨出现新邀请回执后刷新集合。`text.delta` 与 `thinking.delta` 共用同一累积器。
- `projectHistoryWithSeqs` 产出模型上下文时调用 `stripInviteSecretsForModel(message, sessionTokens)`。当轮 `loopMessages.push` 工具结果前同样传入本会话 token。会话 token 从该会话 WAL 回执收集。
- compaction 生成摘要前，对 `olderTranscript` 做同样的路径与 token 剥离。恢复路径注入 `compactionSummaryText` 前先 `redactInviteSecretsInText(text, sessionTokens)`。spill 还原给模型或 `read_attachment` 前同样剥路径与 token。
- 新写入的 `tool/result` 与正常路径保持同一无凭证 `data` 形状；历史 WAL 不改写。

审查问题：同企业另一位老板打开共享会话时可以复制回执卡，但其正文/复制仍不得带路径。运营即使是会话读者也不能复制。授权读者的完整链接只出现在回执卡 props。网络响应还要扫 JSON `token` 字段，不能只扫 `/invite/`。

## 5. 失权后回收本地复制与 `DIRECT_API` 合规复制（D3、D8）

现网 SSE 关流只 abort，客户端把 EOF 当成断线并重连；只有新请求才返回 401/403/404。
严格遵守 `a2ui-patterns.md` §5.1「`LOCAL_UI` 零网络请求」铁律，邀请回执复制升级为白名单 `DIRECT_API`（`team.copy_invite_link`），不新增商家 HTTP 路径，也不依赖 50 条消息窗口的 `getSessionDetail` 查卡。

```ts
// 设计示意 · packages/shared/src/a2ui-actions.ts
export const A2UI_DIRECT_API_KEYS = [
  // ...既有键
  'team.copy_invite_link',
] as const;

// 设计示意 · packages/shared/src/a2ui-catalog.ts SystemOpConfirmCardPropsSchema
inviteId: TeamInviteIdSchema.optional(),

// 设计示意 · packages/ui/src/ai/system-op-confirm-card.tsx（RECEIPT 模式）
// 邀请回执使用 DIRECT_API，绝不在 LOCAL_UI 中发起网络请求；未注册 handler 的宿主天然失败关闭
{inviteId ? (
  <LiquidActionButton
    label={copyableLinkLabel}
    variant="primary"
    action={{ kind: 'DIRECT_API', handlerKey: 'team.copy_invite_link', payload: { inviteId } }}
  />
) : fullLink ? (
  <LiquidActionButton
    label={copyableLinkLabel}
    variant="primary"
    action={{ kind: 'LOCAL_UI', op: 'copy', payload: fullLink }}
  />
) : null}

// 设计示意 · apps/web-merchant/src/pages/workbench/useWorkbenchController.ts
// 1. DIRECT_API handler：不查 50 条快照消息窗口（任意历史翻页可用），复用现有受 team.manage 保护的 GET /team/invites
directApiHandlers: {
  'team.copy_invite_link': async (payload) => {
    const inviteId = typeof payload?.inviteId === 'string' ? payload.inviteId : '';
    const sessionId = activeSessionIdRef.current;
    if (!inviteId) return { ok: false, message: '邀请记录不可用' };
    // 若在会话中，先做会话可读性校验（仅判 HTTP 200，不扫描 50 条消息窗口）
    if (sessionId) {
      try {
        await merchantAgentApi.getSessionDetail(sessionId);
      } catch {
        stripLocalInviteCopy();
        return { ok: false, message: '当前无权复制该邀请链接' };
      }
    }
    // 复用现有 GET /api/v1/merchant/team/invites（后端实时鉴权 team.manage，无需新增 HTTP 路径）
    try {
      const { items } = await merchantTeamApi.listInvites();
      const target = items.find((item) => item.id === inviteId);
      if (!target?.invitePath) {
        return { ok: false, message: '邀请链接已失效或不存在' };
      }
      const fullUrl = resolveShareableUrl(target.invitePath);
      await navigator.clipboard.writeText(fullUrl);
      return { ok: true };
    } catch {
      stripLocalInviteCopy();
      return { ok: false, message: '当前角色无权复制邀请链接' };
    }
  },
}

// 2. SSE 失权与重连保护
onReconnecting: () => {
  disableLocalInviteCopy(); // 关流或开始重连时立即禁用复制，避免重连窗口继续复制
},
onFatalError: (err) => {
  clearPreviewBuffers();
  if (activeSessionIdRef.current !== sessionId) return;
  setConnectionStatus('disconnected');
  if (err.httpStatus === 401 || err.httpStatus === 403 || err.httpStatus === 404) {
    stripLocalInviteCopy(); // 去掉 inviteId / copyableLink 与复制按钮
    toast.error(err.message);
    return; // 会话已不可读，不再拉快照
  }
}

// 设计示意 · updateSession 可见性变更成功后
// 现网 hub 无 publish；committed 订阅忽略载荷，publish 任意唤醒即可
await deps.redis.publish(
  RedisKeys.agentSessionCommittedChannel(ctx.tenantId, sessionId),
  'access.reverify',
);
// streamSessionDualTrack 被唤醒后走上面的 live verifyAccess，失败则 closeRevoked
```

审查问题：邀请复制走 `DIRECT_API` 后，`LOCAL_UI` 严格保持零网络请求；客户端内存与卡片 props 不再持有明文链接；老板在超过 50 条消息的历史页点击复制仍可命中 `GET /team/invites`；撤共享或降权后即使旧窗不刷新，点击复制也会因会话 403 或 `team.manage` 403 失败关闭；审批详情与画廊未注册 `team.copy_invite_link` handler 天然失败关闭。

## 6. 审批恢复：实时角色、交付判定与补发 A2UI（D4、D9）

现有：decide 经 `signalTurn` 把账本标为 `COMPLETED`；恢复对 `appliedAtEventSeq IS NULL` 的条目再次 `executeTool`；恢复用信号里的 `decidedByRole`；成功只提交 `tool/result`。

```ts
// 设计示意 · turn-recovery.ts
if (entry.appliedAtEventSeq !== null) continue; // 已交付，跳过
// 禁止：if (entry.status === 'COMPLETED') skip executeTool
// COMPLETED 只表示裁决已写入，批准后的首次执行仍要走下面

if (loaded.compactionSummaryText) {
  loopMessages.push({
    role: 'assistant',
    content: `[历史对话压缩摘要]\n${redactInviteSecretsInText(loaded.compactionSummaryText, sessionTokens)}`,
  });
}

// 设计示意 · turn-recovery-signals.ts 批准后执行
const decidedBy = res['decidedBy'] as UserId;
// loadLiveUser 由 Worker 注入已有 userRepository.findById，runtime 不反向依赖 API/Worker
const liveDecider = await deps.loadLiveUser(tenantId, decidedBy);
if (!liveDecider || liveDecider.status !== 'ACTIVE') {
  await commitFailedToolResult(entry, 'APPROVER_UNAVAILABLE');
  return { kind: 'APPLIED' };
}
// 写入实时角色后，由 executeTool 按该工具 requiredPermission / allowedRoles 校验
// 仅邀请工具会因失去 team.manage 失败；店长批准其有权裁决的非邀请 HITL 不得被误杀
const endorsedCtx: TenantContext = { ...ctx, userId: decidedBy, role: liveDecider.role };
const outcome = await toolPlane.executeTool({
  ctx: endorsedCtx,
  approvedHitlContext: { approvalId: String(res['approvalId'] ?? ''), decidedBy, decidedByRole: liveDecider.role },
  executionId: entryId,
});
const events: NewDurableEvent[] = [
  buildToolResultEvent(entry, outcome.ok, outcome.output, outcome.spillFileId),
];
if (outcome.ok && outcome.emittedA2uiCards?.length) {
  for (const card of outcome.emittedA2uiCards) {
    if (await surfaceAlreadyPersisted(sessionId, extractSurfaceId(card))) continue;
    events.push({
      type: 'a2ui/surface',
      payload: { message: card },
      ignorable: true,
    });
  }
}
await commitWithEvent(events, outcome.ok ? 'COMPLETED' : 'FAILED');
```

审查问题：重复恢复是否会追加两张回执。提交前按已落库 `surfaceId` 去重。邀请创建靠 §3 幂等键，不靠「COMPLETED 不再执行」。不得把全部 HITL 恢复都卡在 `team.manage`。

## 7. decide 回执、同轮 QUEUED 与断流核对

```ts
// 设计示意 · agent-hitl.service.ts 同键重放
if (approval.decisionIdempotencyKey === input.idempotencyKey) {
  const turn = approval.turnId
    ? await agentTurnRepository.findById(tx, ctx.tenantId, approval.turnId)
    : null;
  return {
    approvalId: approval.id,
    status: approval.status,
    turnId: (approval.turnId as AgentTurnId | null) ?? null,
    turnStatus: turn?.status ?? null,
    signalApplied: false,
    approval,
    idempotentHit: true,
  };
}

// 设计示意 · useWorkbenchController.ts
const res = await merchantAgentApi.decideApproval(...);
if (res.turnStatus) applyLocalTurnStatus(res.turnId, res.turnStatus);
await refreshSessionDetail();
return { preferenceCreatedId: res.preferenceCreatedId ?? null };
// 409 / idempotentHit：只 refreshSessionDetail，不再次 decide

// 设计示意 · workbench-sse-reducer.ts
if (payload.status === 'QUEUED' && prev.activeTurn?.turnId === payload.turnId) {
  nextActive = { ...prev.activeTurn, status: 'QUEUED', waitKind: null };
}

// 设计示意 · sse-stream.ts
// 看门狗：使用每连接独立 AbortController + AbortSignal.any([externalSignal, watchdogController.signal])
// 确保超时时能直接打断挂起的 reader.read()；收到任意字节（含 ": keepalive" 注释）即重置 30s 计时器
// 超过 2 × KEEPALIVE_INTERVAL_MS（30s）仍无字节 → watchdogController.abort() 视为连接失活
// 阈值不得等于 15s keepalive：网关写心跳前还要复验，写后还要扫 PG
// parseSseFrame 会丢弃注释行，不能只在业务帧后续期
// 重连失败 → 只读 GET 一次已投影快照
// onFatalError 若为 401/403/404 → 只回收本地复制，不再拉快照
// 禁止：活动轮次 8 秒无业务帧就拉快照；禁止把阈值写成 15s
```

审查问题：QUEUED 是否还应留在 `activeTurn`。本设计保留 activeTurn，避免控制条误判为空闲。健康待审批 3 分钟期间，GET 快照次数应为 0。

## 8. 审核模态过滤与 KB 拆批（D5）

```ts
// 设计示意
export type ModerationNeed = 'text' | 'image' | 'text_image' | 'file';

export function resolveModerationNeed(items: readonly ModerationItem[]): ModerationNeed {
  const types = new Set(items.map((i) => i.type));
  if (types.has('file')) return 'file';
  if (types.has('text') && types.has('image')) return 'text_image';
  if (types.has('image')) return 'image';
  return 'text';
}

export function resolveCandidateModalities(candidate: ResolvedModelCandidate): readonly string[] {
  const builtIn = findBuiltInGuardrailService(candidate.provider.protocol, candidate.providerModelId);
  if (builtIn) return builtIn.modalities;
  const parsed = ModerationModelConfigSchema.safeParse(candidate.configJson ?? {});
  if (!parsed.success || !parsed.data.supportedModalities?.length) {
    throw AppError.of({ code: 'MODERATION_MODALITY_UNKNOWN', httpStatus: 503, message: '审核模型模态未配置' });
  }
  return parsed.data.supportedModalities;
}

export function candidateSupportsNeed(mods: readonly string[], need: ModerationNeed): boolean {
  if (need === 'text') return mods.length === 1 && mods[0] === 'text';
  if (need === 'image') return mods.length === 1 && mods[0] === 'image';
  if (need === 'text_image') return mods.includes('text') && mods.includes('image') && !mods.includes('file');
  return mods.includes('file');
}

// 设计示意 · ModerationCheckRequest 新增可选标记
readonly inputModerationOnly?: boolean;

// 设计示意 · KB 入库 / 切片改正文
await deps.modelRuntime.moderation.check(ctx, {
  target: { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.SAFETY_MODERATION },
  idempotencyKey,
  items,
  billingContext,
  inputModerationOnly: true, // 禁止用 parentBizKey 或调用栈猜测
});

// 设计示意 · createModerationCapability.check
const need = resolveModerationNeed(resolvedItems);
const inputOnly = req.inputModerationOnly === true;
await executeModalityWithGovernance(deps, {
  ...params,
  candidateFilter: (candidates) =>
    candidates.filter((c) => {
      const builtIn = findBuiltInGuardrailService(c.provider.protocol, c.providerModelId);
      // 仅 KB 入库 / 切片改正文排除 output；playground 与媒资复检不过滤 direction
      if (inputOnly && builtIn?.direction === 'output') return false;
      return candidateSupportsNeed(resolveCandidateModalities(c), need);
    }),
});

// 设计示意 · executeModalityWithGovernance（注意现网第 293 行 plan 为 const，须改为 let）
let plan = await resolveModalityCandidatePlan(...);
const candidates = params.candidateFilter
  ? params.candidateFilter(plan.candidates)
  : plan.candidates;
if (candidates.length === 0) {
  throw AppError.of({
    code: 'MODERATION_NO_CANDIDATE',
    httpStatus: 503,
    retryable: false,
    message: '没有可用的同模态审核模型',
  });
}
// 必须发生在估价与 acquireOrThrow 之前，并写回后续全部消费点
plan = { ...plan, candidates, totalTimeoutMs: candidates[0]!.mergedParams.totalTimeoutMs };
const firstEst = params.estimateForMode('LLM_TOKEN', candidates[0]!);
const lease = await deps.rateLimiter.acquireOrThrow({
  /* leaseTtlMs 使用过滤后的 plan.totalTimeoutMs */
});
let lastCandidate = candidates[0]!;
const deadlineMs = Date.now() + plan.totalTimeoutMs;
for (let idx = 0; idx < candidates.length; idx++) {
  const candidate = candidates[idx]!;
  // 原 attempt 循环
}
```

现网管道会按 `target.profile` 再次解析完整 `fixedChainJson`，所以只在 `check()` 里过滤、仍把原 profile 交给管道，过滤不会生效。过滤后必须替换估价、超时、`lastCandidate` 和 attempt 循环所用列表，并在占租约前完成。`candidateFilter` 仅审核传入；embedding / OCR / speech 不传该钩子，选模语义不变。禁止改走 `mode:'model'`。过滤后为空则 Fail-Close。`VALIDATION_FAILED` 视为本候选不可用，但不得因此跳到不同模态。

KB 拆批示意：

```ts
const TEXT_WINDOW = 2000;
function splitByChars(text: string, size: number): string[] {
  const chars = [...text]; // 与护栏 [...content].length 同一计数
  const windows: string[] = [];
  for (let i = 0; i < chars.length; i += size) windows.push(chars.slice(i, i + size).join(''));
  return windows;
}

for (const draft of drafts) {
  const text = draft.content.trim();
  const images = draft.assets ?? [];
  const derivedImageDesc = draft.chunkType === 'IMAGE_DESC';
  if (derivedImageDesc) {
    // 纯图片资料或文档内嵌图：原图走图片审核，VLM/标题派生文本另走文字审核
    for (const img of images) imageItems.push({ type: 'image', cosFileId: img.storageFileId });
    if (text) {
      for (const [windowIndex, window] of splitByChars(text, TEXT_WINDOW).entries()) {
        textWindows.push({ type: 'text', text: window, windowIndex });
      }
    }
  } else if (text && images.length === 0) {
    for (const [windowIndex, window] of splitByChars(text, TEXT_WINDOW).entries()) {
      textWindows.push({ type: 'text', text: window, windowIndex });
    }
  } else if (!text && images.length > 0) {
    for (const img of images) imageItems.push({ type: 'image', cosFileId: img.storageFileId });
  } else if (text && images.length > 0) {
    // 仅用户提交的带图问答走图文联合
    for (const window of splitByChars(text, TEXT_WINDOW)) {
      for (const img of images) {
        mixedPairs.push([
          { type: 'text', text: window },
          { type: 'image', cosFileId: img.storageFileId },
        ]);
      }
    }
  }
}
// 文字窗口与图片条目都逐条 moderation.check，避免 16 条塞进同一次 30s 超时
// mixedPairs 每次只送一对，串行送审，不做跨条目并发
// 单条问答最坏：回答 10000 字 × 附件 10 张 ≈ 6×10 次联合调用
// QA_SET 最多 500 条；带图最坏 500×6×10 = 30,000 次，RPM 180 下限约 167 分钟
// 入库版本锁（kb-ingest.pipeline.ts）与并发槽 acquireKbIngestSlot（kb-ingest-concurrency.ts:52）
// 共用常量 KB_INGEST_MAX_DURATION_MS = 14_400_000（4 小时）同步提升
// 超 RPM 时等到下一分钟窗口再重试该条，单次上限 65s，同一文档可多次等待
// 单次等待后仍 429、锁/槽续期失败或将超 4 小时上限 → 整篇 Fail-Close
// 沿用 safety.moderation 超时；入库与切片改正文 Hold 都按 60s 心跳续期
// 幂等键：kb_mod:{documentId}:v{version}:t{windowIndex}:b{batch}
// 切片改正文幂等键：无图 kb_chunk_mod:{chunkId}:{editSeq}:t{windowIndex}；带图 kb_chunk_mod:{chunkId}:{editSeq}:t{windowIndex}:i{imgIndex}
```

切片改正文（`updateChunk`）须查询该切片关联的 `kb_chunk_assets`：无图按 `splitByChars(nextContent, 2000)` 逐窗口纯文字审核；有图按窗口 × 图片逐对图文联合审核（`inputModerationOnly: true`），禁止 `slice(0, 4000)`，并补 Hold 心跳。因 `updateChunk` 为同步 HTTP 接口，遇 `MODEL_RATE_LIMITED`（429）不做 65s 长等待，立即快速失败返回可读 429（“审核通道繁忙，请稍后重试”），不留下半更新。管理端 playground 先 trim，再按 `[...text].length > 2000` 返回可读超长错误。媒资复检逐条键：`mod:{job.id}:{outputIndex}`。

审查问题：一条问答多图时是否每图都与同一段文字联合审核（本设计：是）。纯图片 `IMAGE_DESC` 不得因派生文本走联合审核。文字批与联合审核共用 2000 字上限。

## 9. 计划卡 surfaceId、全量 A2UI 协议与 12 张审批卡统一收口（D10）

```ts
// 设计示意 · plan-board-tools.ts 替换 srf_plan_
const surfaceId = SurfaceIdSchema.parse(`sfc_plan_${state.planId}`);

// 设计示意 · sys-viral.pack.ts / sys-wecom.pack.ts 统一返回标准 ToolA2uiResultMarker + A2UIV1Message
return {
  __a2uiSurfaces: [{
    version: '1.0',
    updateComponents: {
      surfaceId: SurfaceIdSchema.parse(`sfc_viral_${taskId}`),
      components: [{ id: 'root', component: 'viral_draft_card', props }],
    },
  }],
  data: summaryData,
};

// 设计示意 · open-desktop.pack.ts 移除非法 createSurface + updateComponents 双键对象
return {
  version: '1.0',
  updateComponents: {
    surfaceId,
    components: [{ id: 'desktop_exec', component: 'desktop_execution', props }],
  },
};

// 设计示意 · packages/shared/src/a2ui-catalog.ts（SSE reducer 与 snapshot replay 共用 SSOT）
export const HITL_CONVERGEABLE_CARD_COMPONENTS = new Set<A2UIBusinessComponentName>([
  'hitl_approval',
  'temp_hire_confirm',
  'kb_chunk_edit_confirm',
  'system_op_confirm',
  'business_profile_update',
  'routine_config_confirm',
  'geo_anchor_sync_card',
  'geo_publish_approval_card',
  'geo_multi_syndicate',
  'viral_draft_card',
  'wecom_code_confirm',
  'wecom_ops_confirm',
]);

// 异构 resolvedState 统一映射：geo_anchor_sync_card / geo_publish_approval_card 为字符串枚举，其余 10 卡为对象
export const HITL_STRING_RESOLVED_STATE_CARDS = new Set<A2UIBusinessComponentName>([
  'geo_anchor_sync_card',
  'geo_publish_approval_card',
]);

export function formatConvergedResolvedState(
  component: A2UIBusinessComponentName,
  resolved: HitlApprovalResolvedState,
): HitlApprovalResolvedState | HitlApprovalResolvedState['status'] {
  return HITL_STRING_RESOLVED_STATE_CARDS.has(component) ? resolved.status : resolved;
}

// 设计示意 · Schema 对齐要点（闭合 R2-01）
// 1. packages/shared/src/wecom.ts：WecomCodeConfirmCardPropsSchema / WecomOpsConfirmCardPropsSchema 补 cannotDecideReason?: string
// 2. packages/shared/src/geo.ts：GeoAnchorSyncCardPropsSchema / GeoPublishApprovalCardPropsSchema 补 cannotDecideReason?: string，
//    并补全字符串枚举缺失的 EXPIRED / CANCELLED / APPROVED_WITH_EDITS
// 3. packages/shared/src/viral.ts：ViralDraftCardPropsSchema.approvalId 放宽为 z.union([ViralApprovalIdSchema, HitlApprovalIdSchema]).optional()
// 4. packages/shared/src/a2ui-catalog.ts：temp_hire_confirm / KbChunkEditConfirmCardPropsSchema 补可选 canDecide / cannotDecideReason
// 5. packages/shared/src/agent-durable.ts：CardStateEventKind 补齐 routine_config_confirm | geo_multi_syndicate | viral_draft_card | wecom_code_confirm | wecom_ops_confirm
// 6. packages/agent-runtime/src/adapters/db-hitl-gate.ts：HitlCustomCardResult.cardKind 同步补齐 geo_* / viral_draft_card / wecom_*

// 设计示意 · workbench-sse-reducer.ts applyCardStateEvent（含 cardKind === 'hitl_approval' 超时兜底）
if (
  HITL_CONVERGEABLE_CARD_COMPONENTS.has(comp.component) &&
  !(comp.component === 'system_op_confirm' && comp.props.mode === 'RECEIPT') &&
  (payload.cardKind === comp.component || payload.cardKind === 'hitl_approval') &&
  comp.props.approvalId === payload.refId &&
  payload.resolvedState
) {
  surfaceChanged = true;
  return {
    ...comp,
    props: {
      ...comp.props,
      canDecide: false,
      resolvedState: formatConvergedResolvedState(
        comp.component,
        payload.resolvedState as HitlApprovalResolvedState,
      ),
    },
  };
}

// 设计示意 · orchestrator-introspection.plugin.ts 扩容避免截断尾部能力包
const MAX_STATIC_INTROSPECTION_CHARS = 3200;

// 设计示意 · sys-overview.pack.ts & agent-projection.helpers.ts 禁止明文手机号回落
export function formatMemberDisplayName(displayName: string | null | undefined, mobile: string): string {
  if (displayName?.trim()) return displayName.trim();
  return mobile.length >= 7 ? `${mobile.slice(0, 3)}****${mobile.slice(-4)}` : '企业成员';
}
```

`planId` 现测为 `p_abc`，拼接后满足 `sfc_` 前缀。单测必须 `validateA2UIMessage` 通过。旧 `srf_` 帧继续降级。`workbench-sse-reducer.ts` 与 `agent-session-snapshot.service.ts` 统一使用 `HITL_CONVERGEABLE_CARD_COMPONENTS`，彻底消除 7 张业务审批卡漏接。OAuth 恢复分支（`turn-recovery-signals.ts`）与 HITL 恢复分支同样落盘 `outcome.emittedA2uiCards`。

## 10. 第二批可核对规则（FR-06～FR-10）

不必写完整 JSX，实施时按下列规则落地：

- `ProjectedSessionMessage` 当前没有 `turnId`。真源是可空列 `agent_events.turn_id`。第二批扩展 `packages/shared` 的 `ProjectedSessionMessage`、`packages/agent-runtime` 的 `LingshuSessionEvent`、`packages/db` 的 `toLingshuSessionEvent`，并让 `projectDisplayMessages` 把该列写入消息。实时 `mapDurableEventToSseFrames` 当前手工组装事件且不经过 `toLingshuSessionEvent`，必须单独带出 `turnId`。实时 `a2ui.surface` 在帧数据旁带出该行 `turn_id`，不改 A2UI 卡片 schema。若 A2UI 先到，服务端 `upsertSurfaceIntoMessages` 与客户端 `applyA2uiSurfaceEvent` 合成的 assistant 消息都继承该事件 `turnId`。快照、历史上翻、实时 `message.committed` 都投影到消息。
- Feed 聚合键：`turnId`。用户消息开启一轮，后续 assistant / tool / a2ui 归入同一轮，只渲染一次管家身份。无 `turnId` 的历史消息不跨轮合并。

```ts
// 设计示意 · agent-session-snapshot.service.ts mapDurableEventToSseFrames（3 条分支统一信封）
const frameTurnId = (row.turnId as AgentTurnId | null) ?? null;
if (row.eventType === 'a2ui/surface') {
  const rawCard = (payload['message'] ?? payload['a2uiMessage'] ?? payload['a2uiCard']) as A2UIV1Message | undefined;
  if (!rawCard) return [];
  const enriched = projectInviteSurface(ctx, enrichRealtimeA2uiSurface(rawCard, ctx, session, turnTriggeredByMap), tokenToInviteId);
  return [{ seq, event: 'a2ui.surface', data: { message: enriched, turnId: frameTurnId } }];
}
if (row.eventType === 'plugin:lingshu/hitl-suspended' || row.eventType === 'plugin:lingshu/auth-suspended') {
  const rawCard = payload['a2uiCard'] as A2UIV1Message | undefined;
  if (!rawCard) return [];
  // hitl-suspended 实时分支同步按当前 liveReaderCtx 重算 canDecide/cannotDecideReason，避免共享会话运营实时见亮按钮
  const enriched = row.eventType === 'plugin:lingshu/hitl-suspended'
    ? enrichRealtimeHitlCardForReader(rawCard, ctx, approvalById, nowMs)
    : rawCard;
  return [{ seq, event: 'a2ui.surface', data: { message: enriched, turnId: frameTurnId } }];
}

// 设计示意 · workbench-sse-reducer.ts applyA2uiSurfaceEvent（兼容信封与历史裸消息）
const envelope = rawData && typeof rawData === 'object' && 'message' in rawData
  ? (rawData as { readonly message: A2UIV1Message; readonly turnId?: AgentTurnId | null })
  : { message: rawData as A2UIV1Message, turnId: null };
const card = envelope.message;
const frameTurnId = envelope.turnId ?? null;
nextMessages.push({
  seq,
  role: 'assistant',
  content: '',
  a2uiSurfaces: [card],
  createdAt: new Date().toISOString(),
  turnId: frameTurnId, // 来自实时 a2ui.surface 帧信封，不写入卡片 schema
});
```
- 步骤轨使用真实终态，禁止写死 `complete`。
- 思考块删除字数节点。
- 偏好键：`ls.workbench.prefs:{tenantId}:{userId}`。草稿键：`ls.workbench.draft:{tenantId}:{userId}:{storeId}:{sessionId|__new__}`。发送成功后恢复偏好，不把思考/联网写回 AUTO。
- `kb_citations` 字段：`documentTitle`、可选 `pageNo`、`sectionPath`、片段、状态枚举（未检索 / 零命中 / 命中未采用 / 确实引用 / 检索故障）。无权、删除、过期不给原文。点击走 `INSPECT_NAV` 居中 Modal。禁止展示 `documentId` / `chunkId`。
- 402：`requiredPoints` 缺失或 0 时不渲染「还差 0」。

## 11. 第三批可核对规则（FR-12）

- 门店、角色、期限齐全 → 直接 `sys_team_create_invite` 审批卡。
- 查询加入申请 → 只许 `sys_team_list_join_requests`。
- 店长/运营 → COPY-12，不进入多轮工具试探。
- 提示词禁止输出内部文档编号、工具标识、协议错误原文。

## 省略边界

未展开：Feed / 引用卡的完整 React 结构、localStorage 读写样板、总管家提示词全文。这些按 §10 / §11 的键、字段和工具选择落地，不改变第一批不变量。验证状态：全部待实施后用真机 PG/Redis 与浏览器验收。

---

<a id="fr16-20-code-design"></a>
## 12. 929 增量代码设计（FR-16～20，设计示意 · 待实现）

返回主文：[TECH_DESIGN.md §6](./TECH_DESIGN.md)

### 12.1 契约扩展（`packages/shared`，严格向后兼容历史快照，只增可选/不缩窄）

```ts
// 设计示意 · packages/shared/src/system-capability-pack.ts（保留 errorMessage max(300)）
export const PlanBoardStepSchema = z.object({
  stepId: z.string().min(1).max(64),
  title: z.string().min(1).max(120),
  ownerLabel: z.string().min(1).max(64),
  status: PlanStepStatusSchema,
  summary: z.string().max(300).optional(),
  errorMessage: z.string().max(300).optional(),
  // FR-18 新增可选字段：时间序与已交付摘要
  startedAtIso: z.string().max(64).optional(),
  completedAtIso: z.string().max(64).optional(),
  deliveredSummary: z.string().max(240).optional(),
}).strict();

// 设计示意 · packages/shared/src/a2ui-catalog.ts（保留 collapsedByDefault）
export const PlanBoardCardPropsSchema = z.object({
  planId: z.string().min(1).max(64),
  goal: z.string().min(1).max(200),
  steps: z.array(PlanBoardStepSchema).min(1).max(12),
  updatedAtIso: z.string().max(64).optional(),
  collapsedByDefault: z.boolean().optional(),
  // FR-18 权限门禁（默认 undefined 时由渲染层结合 readonlyMode 判定）
  canOperate: z.boolean().optional(),
  readonlyReason: z.string().max(160).optional(),
}).strict();

// 设计示意 · packages/shared/src/a2ui-catalog.ts（KbCitationItemSchema 增可选 refIndex）
// refIndex: z.number().int().min(1).max(20).optional()

// 设计示意 · packages/shared/src/a2ui-actions.ts（LIQUID_INSPECT_MODAL_KINDS 增补）
// 'plan_board_detail'

// 设计示意 · packages/shared/src/open-execution.ts（保留 isSafeExternalHttpUrl 2048 校验与 defaultExpanded）
export const WebSourceItemSchema = z.object({
  sourceKey: z.string().min(1).max(32).optional(), // 如 "web_1"，与正文 [web:1] 对齐
  title: z.string().min(1).max(200),
  url: z.string().min(1).max(2048).refine(isSafeExternalHttpUrl, '仅允许 http/https 外链'),
  siteName: z.string().max(80),
  snippet: z.string().max(400),
  publishedAt: z.string().max(40).optional(),
}).strict();

export const WebSourcesCardPropsSchema = z.object({
  querySummary: z.string().max(160).optional(),
  defaultExpanded: z.boolean().default(false),
  status: z.enum(['CITED', 'ZERO_HIT', 'SEARCH_ERROR']).optional(),
  statusMessage: z.string().max(200).optional(),
  items: z.array(WebSourceItemSchema).max(20),
}).strict();
```

### 12.2 后端引用编号对齐与零命中/故障态发卡（`packages/agent-runtime` & `apps/agent-worker`）

```ts
// 设计示意 · packages/agent-runtime/src/adapters/builtin-tools.ts（kb_search 同轮 turnState 累积全局 refIndex）
// 参照 open-web.pack.ts 的 turnState 模式，在 execCtx.turnState 维护 __kbTurnCitations 列表（按 citationKey/chunkId 去重，上限 10 条），
// 为本轮每条唯一命中分配稳定递增 refIndex (1..10)，同时返回给模型 [kb:refIndex] 与写入 kb_citations.items[i].refIndex；
// agent-session-snapshot.service.ts 的 checkAssistantCitedItem 优先匹配正文 `\[kb:${item.refIndex}\]`。

// 设计示意 · apps/agent-worker/src/system-packs/open-web.pack.ts
// 按 merged 顺序分配稳定 sourceKey (`web_${idx + 1}`) 与 `[web:${idx + 1}]`，
// 零命中或搜索抛错时同样发射受信任 web_sources 业务卡（固定 surfaceId 原位更新，保留 defaultExpanded: false）
```

### 12.3 跨轮同画布原位归并（FR-16，作用在 `turn.timeline` 实际渲染层）

```ts
// 设计示意 · apps/web-merchant/src/pages/workbench/workbench-turn-grouping.ts & workbench-timeline.ts
// 1. 跨轮归并必须在 turn.timeline（CardSlot.frames[]）层执行，而非未渲染的 turn.a2uiSurfaces：
//    按 seq 升序遍历 assistant_turn.timeline，记录每个 surfaceId 首次出现的 (turnIdx, slotIdx)；
//    后续轮出现同 surfaceId 时，将其 frames 追加到首次出现槽位的 slot.frames 末尾
//    （保留 createSurface + updateComponents + updateDataModel 完整协议序列交由 reduceA2UISurfaces 归并），
//    移除后续重复槽位并重算 hasPendingApprovalCard / pending；
//    同时在会话级执行 system_op_confirm 的 CONFIRM -> RECEIPT 跨轮替换归并。
// 2. applyA2uiSurfaceEvent 通用去重仅当新旧两帧均为 updateComponents 时原位替换，
//    若新帧为 updateDataModel 或旧帧为 createSurface 则保留原帧并追加，绝不破坏多帧协议。
```

### 12.4 离屏任务入口检测与审阅回位（FR-17，`WorkbenchMessageFeed.tsx`）

```ts
// 设计示意 · IntersectionObserver 驱动离屏待确认 / 执行中计划摘要
// - 显现加 120ms 防抖且跳过 loadingEarlier 期间；入屏、终态或切换会话 0ms 即时清除。
// - 优先级：pending_approval > active_plan。
// - 「立即审阅」复用居中 ApprovalInspectModal（裁决后 refreshSessionDetail），摘要条保留「定位」直达原卡查看专用 Diff；
// - 「查看完整计划」走 INSPECT_NAV('plan_board_detail') 居中 PlanBoardInspectModal；
// - 打开前记录 scrollContainer.scrollTop，onClose 时 requestAnimationFrame 恢复原阅读位置。
```

### 12.5 流式句内引用泡泡解析、递归内联与合规切片保偏移（FR-20）

```ts
// 设计示意 · packages/ui/src/ai/ai-markdown.tsx & compliance-highlighted-text.tsx
// 1. AiMarkdown：将 [kb:N]/[web:N] 解析下沉到叶子文本渲染，支持 **bold [kb:1]** / *em* / ~~del~~ 递归解析，
//    严格跳过围栏代码块与行内 `code`。
// 2. streaming=true 时用 TRAILING_PARTIAL_CITE_RE 剥离行尾未闭合 `[kb:` / `[web:` 尾巴，绝不闪现裸标记。
// 3. ComplianceHighlightedText：严禁在 normalizeSlices 前改写 content 长度；先按原始 UTF-16 start/end 切片，
//    再对切片后的普通段与高亮段分别解析泡泡或清洗孤立标记，保证合规高亮零偏移错位。
```

### 12.6 `PlanBoardCard` 完成态可展开（零改动 `LiquidSurfaceFrame`）

```ts
// 设计示意 · packages/ui/src/ai/plan-board-card.tsx
// state={allDone && collapsed ? 'converged' : 'interactive'}
// 折叠收敛态通过 convergedAction 提供「展开步骤」按钮切回 collapsed=false，
// 零改动 LiquidSurfaceFrame，不波及 16 张审批收敛卡；单步重试/跳过严格受 canOperate !== false && !readonlyMode 守卫。
```

**复核审查重点**：P0-1～P0-3（历史 `.strict()` 兼容、`isSafeExternalHttpUrl` 安全校验、`turn.timeline` 层归并与多帧保序）与 P1-1～P1-5（`kb_search` `turnState` 累加、`ComplianceHighlightedText` 保偏移、`'plan_board_detail'` 契约登记、离屏快审+定位兜底、输入区互斥按钮下沉 `packages/ui` 过 U4 门禁）及 P2-1～P2-3 已全部闭合。
