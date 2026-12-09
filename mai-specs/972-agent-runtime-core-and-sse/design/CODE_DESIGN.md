# 972（W2-5a）供评审代码设计附录（CODE_DESIGN）

> 所属技术方案：[TECH_DESIGN.md](./TECH_DESIGN.md) | Feature：972 | 代码基线：`main@422fbf5`
>
> **验证状态说明**：本文全部代码片段均为**设计示意（未写入生产源码、未执行编译/运行）**，用于评审模块职责、契约签名、并发原子性、多租户不变量与失败恢复边界。外围样板（常规 DTO Zod 映射、Express/Fastify 样板注册、测试夹具）已省略。

---

## 1. `packages/shared`：共享契约与三层参数钳制

**拟新增/修改文件**：
- 修改 `packages/shared/src/ids.ts`：新增 `AgentRunId`（`arun_*`）与 `IdFactory.agentRun()`
- 修改 `packages/shared/src/realtime.ts`：增量扩展 `thinking.delta`、`compliance.annotate` 与 `done` 负载
- 修改 `packages/shared/src/tenant.ts`：新增 `TenantEntitlements.cloudConcurrencyLimit` 与 `RedisKeys.agent*`
- 新增 `packages/shared/src/agent.ts`：Agent 全量枚举与三层参数钳制纯函数

```ts
// [设计示意] packages/shared/src/agent.ts（拟新增）
import { z } from 'zod';

export const AGENT_SESSION_STATUSES = ['ACTIVE', 'ARCHIVED'] as const;
export const AgentSessionStatusSchema = z.enum(AGENT_SESSION_STATUSES);
export type AgentSessionStatus = z.infer<typeof AgentSessionStatusSchema>;

export const AGENT_SESSION_VISIBILITIES = ['PRIVATE', 'STORE_SHARED', 'TENANT_SHARED'] as const;
export const AgentSessionVisibilitySchema = z.enum(AGENT_SESSION_VISIBILITIES);
export type AgentSessionVisibility = z.infer<typeof AgentSessionVisibilitySchema>;

export const AGENT_SPAWN_SOURCES = [
  'USER_CHAT',
  'HEADLESS_API',
  'HANDOFF',
  'SCHEDULED_JOB',
  'SUBAGENT',
] as const;
export const AgentSpawnSourceSchema = z.enum(AGENT_SPAWN_SOURCES);
export type AgentSpawnSource = z.infer<typeof AgentSpawnSourceSchema>;

export const SESSION_QUEUE_POLICIES = ['QUEUE_COALESCE', 'DEBOUNCE_COALESCE', 'REJECT'] as const;
export const SessionQueuePolicySchema = z.enum(SESSION_QUEUE_POLICIES);
export type SessionQueuePolicy = z.infer<typeof SessionQueuePolicySchema>;

export const AGENT_THINKING_MODES = ['AUTO', 'DEEP'] as const;
export const AgentThinkingModeSchema = z.enum(AGENT_THINKING_MODES);
export type AgentThinkingMode = z.infer<typeof AgentThinkingModeSchema>;

export const AGENT_OUTPUT_COMPLIANCE_MODES = ['POST_AUDIT_ANNOTATE', 'BUFFER_BEFORE_SEND'] as const;
export const AgentOutputComplianceModeSchema = z.enum(AGENT_OUTPUT_COMPLIANCE_MODES);
export type AgentOutputComplianceMode = z.infer<typeof AgentOutputComplianceModeSchema>;

export const AGENT_RUN_STATUSES = ['RUNNING', 'COMPLETED', 'ABORTED', 'FAILED'] as const;
export const AgentRunStatusSchema = z.enum(AGENT_RUN_STATUSES);
export type AgentRunStatus = z.infer<typeof AgentRunStatusSchema>;

export const AGENT_TURN_END_REASONS = [
  'COMPLETED',
  'USER_ABORTED',
  'BUDGET_EXCEEDED',
  'MAX_STEPS_EXCEEDED',
  'LOOP_DETECTED',
  'TOOL_FAILURE_CIRCUIT_OPEN',
  'MODEL_ERROR',
  'TIMEOUT',
  'INTERNAL_ERROR',
  'HITL_SUSPENDED', // 预留给 W2-5b（971）激活
] as const;
export const AgentTurnEndReasonSchema = z.enum(AGENT_TURN_END_REASONS);
export type AgentTurnEndReason = z.infer<typeof AgentTurnEndReasonSchema>;

export const AGENT_ABORT_TIMINGS = ['BEFORE_FIRST_TOKEN', 'DURING_STREAMING', 'DURING_TOOL'] as const;
export const AgentAbortTimingSchema = z.enum(AGENT_ABORT_TIMINGS);
export type AgentAbortTiming = z.infer<typeof AgentAbortTimingSchema>;

/** 第一层：系统内核硬钉死常量（禁止外部配置覆盖） */
export const AGENT_KERNEL_INVARIANTS = {
  SESSION_LOCK_TTL_MS: 30_000,
  SESSION_LOCK_RENEW_INTERVAL_MS: 10_000,
  SESSION_QUEUE_MAX_LENGTH: 5,
  CANCEL_KEY_TTL_SECONDS: 300,
  DEFAULT_CONCURRENCY_FALLBACK: 2,
  IMMEDIATE_TITLE_MAX_CHARS: 24,
} as const;

/** 第三层：Agent Harness 声明式配置 + 系统硬天花板 */
export const AGENT_HARNESS_CEILINGS = {
  maxSteps: { default: 12, min: 1, max: 30 },
  maxRunCredits: { default: 500, min: 1, max: 5_000 },
  maxRunDurationMs: { default: 300_000, min: 10_000, max: 600_000 },
  consecutiveToolFailureLimit: { default: 3, min: 1, max: 5 },
  repeatToolCallThreshold: { default: 3, min: 2, max: 5 },
  toolTimeoutMs: { default: 10_000, min: 1_000, max: 60_000 },
  debounceMs: { default: 0, min: 0, max: 10_000 },
} as const;

export interface HarnessRunPolicyInput {
  readonly maxSteps?: number;
  readonly maxRunCredits?: number;
  readonly maxRunDurationMs?: number;
  readonly consecutiveToolFailureLimit?: number;
  readonly repeatToolCallThreshold?: number;
  readonly sessionQueuePolicy?: SessionQueuePolicy;
  readonly debounceMs?: number;
  readonly outputComplianceMode?: AgentOutputComplianceMode;
  readonly thinkingMode?: AgentThinkingMode;
}

export interface ResolvedHarnessRunPolicy {
  readonly maxSteps: number;
  readonly maxRunCredits: number;
  readonly maxRunDurationMs: number;
  readonly consecutiveToolFailureLimit: number;
  readonly repeatToolCallThreshold: number;
  readonly sessionQueuePolicy: SessionQueuePolicy;
  readonly debounceMs: number;
  readonly outputComplianceMode: AgentOutputComplianceMode;
  readonly thinkingMode: AgentThinkingMode;
}

function clampInt(val: number | undefined, spec: { default: number; min: number; max: number }): number {
  if (val === undefined || !Number.isFinite(val)) return spec.default;
  return Math.min(spec.max, Math.max(spec.min, Math.trunc(val)));
}

/** 统一钳制函数：任何 Preset / 通道传参均受系统硬天花板保护，杜绝配错拖垮系统 */
export function resolveHarnessRunPolicy(input: HarnessRunPolicyInput = {}): ResolvedHarnessRunPolicy {
  return {
    maxSteps: clampInt(input.maxSteps, AGENT_HARNESS_CEILINGS.maxSteps),
    maxRunCredits: clampInt(input.maxRunCredits, AGENT_HARNESS_CEILINGS.maxRunCredits),
    maxRunDurationMs: clampInt(input.maxRunDurationMs, AGENT_HARNESS_CEILINGS.maxRunDurationMs),
    consecutiveToolFailureLimit: clampInt(
      input.consecutiveToolFailureLimit,
      AGENT_HARNESS_CEILINGS.consecutiveToolFailureLimit,
    ),
    repeatToolCallThreshold: clampInt(
      input.repeatToolCallThreshold,
      AGENT_HARNESS_CEILINGS.repeatToolCallThreshold,
    ),
    sessionQueuePolicy: input.sessionQueuePolicy ?? 'QUEUE_COALESCE',
    debounceMs: clampInt(input.debounceMs, AGENT_HARNESS_CEILINGS.debounceMs),
    outputComplianceMode: input.outputComplianceMode ?? 'POST_AUDIT_ANNOTATE',
    thinkingMode: input.thinkingMode ?? 'AUTO',
  };
}
```

```ts
// [设计示意] packages/shared/src/realtime.ts（拟增量扩展）
export type SseEventType =
  | 'step.update'
  | 'thinking.delta'
  | 'text.delta'
  | 'a2ui.surface'
  | 'compliance.annotate'
  | 'done'
  | 'error';

export interface ComplianceAnnotationItem {
  /** 相对本轮拼接后纯文本的 UTF-16 起始偏移（含） */
  readonly start: number;
  /** 相对本轮拼接后纯文本的 UTF-16 结束偏移（不含） */
  readonly end: number;
  readonly matchedText: string;
  readonly severity: 'WARN' | 'BLOCK';
  readonly suggestedReplacement?: string;
  readonly reason?: string;
}

export interface SseDonePayload {
  readonly runId?: string;
  readonly turnEndReason?: AgentTurnEndReason;
  readonly usagePoints?: number;
  /** 同会话排队合并原地拉起下一轮时下发，供前端无缝续订下一条流 */
  readonly nextRunId?: string;
}
```

**Review 关注点**：
- `resolveHarnessRunPolicy` 是否把所有可配置项都做了整数截断与上下界钳制？
- `SseDonePayload` 全部字段保持可选以兼容 980/既有单测，新增字段是否完整覆盖 `AC-04` 与 `nextRunId` 续订需求？

### 1.2 `@lingshu/model-runtime` 多步工具回传扩展（F-01）与 993 COS 服务端直读扩展（F-04）

**拟修改文件**：
- `packages/model-runtime/src/types.ts`、`packages/model-runtime/src/protocols/{vercel-driver,openai-compat-driver}.ts`
- `packages/core-domains/src/infra/storage/{storage-provider.port,tencent-cos.adapter}.ts`、`packages/core-domains/src/file/file-query.port.ts`

```ts
// [设计示意] packages/model-runtime/src/types.ts（增量扩展 ChatMessage）
export interface ChatMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: string | readonly ChatContentPart[];
  readonly cacheable?: boolean;
  readonly toolCallId?: string;
  /** F-01：assistant 历史消息中回传上一轮模型发出的工具调用列表 */
  readonly toolCalls?: readonly ChatToolCall[];
  /** F-01：tool 结果消息关联的工具名（避免 vercel-driver 硬编码 'tool'） */
  readonly toolName?: string;
}

// vercel-driver.ts toCoreMessages 映射要点：
// - role === 'assistant' 且 toolCalls?.length > 0：
//   构造 content 数组：[...(文本部分), ...toolCalls.map(tc => ({ type: 'tool-call', toolCallId: tc.toolCallId, toolName: tc.toolName, input: tc.args }))]
// - role === 'tool'：
//   { role: 'tool', content: [{ type: 'tool-result', toolCallId: msg.toolCallId ?? '', toolName: msg.toolName ?? 'tool', output: { type: 'text', value: textContent } }] }
// openai-compat-driver.ts serializeMessages 映射要点：
// - role === 'assistant' 且 toolCalls?.length > 0：
//   附加 tool_calls: toolCalls.map(tc => ({ id: tc.toolCallId, type: 'function', function: { name: tc.toolName, arguments: JSON.stringify(tc.args) } }))
// - role === 'tool'：
//   附加 tool_call_id: msg.toolCallId, name: msg.toolName
```

```ts
// [设计示意] packages/core-domains/src/infra/storage/storage-provider.port.ts & file-query.port.ts（F-04）
// 1. StorageProviderPort 新增服务端直读方法（生产适配器使用 COS V5 签名直调 GET /{objectKey}）：
export interface StorageProviderPort {
  // ...既有 presignUpload / putObjectStream / headObject / presignDownload / deleteObject
  getObjectBuffer(objectKey: string): Promise<Buffer>;
}

// 2. FileQueryPort 新增带租户隔离与 CONFIRMED 强校验的服务端直读方法：
export interface FileQueryPort {
  // ...既有 getConfirmedFile / getSignedReadUrl / getSignedReadUrlPlatform / markFileDeleted
  getObjectBuffer(
    tenantId: TenantId,
    fileId: FileId,
  ): Promise<{ readonly buffer: Buffer; readonly mimeType: string; readonly originalFileName: string }>;
}
```

---

## 2. `packages/db`：Schema 与强租户仓储

**拟新增文件**：
- `packages/db/src/schema/agent.ts`
- `packages/db/migrations/0017_agent_runtime_core.sql`（零物理外键、全中文 `COMMENT ON TABLE/COLUMN`、`ENABLE/FORCE ROW LEVEL SECURITY`）
- `packages/db/src/repositories/agent-session.repo.ts`
- `packages/db/src/repositories/agent-run.repo.ts`

```ts
// [设计示意] packages/db/src/repositories/agent-session.repo.ts（核心签名与乐观归档更新）
import { and, desc, eq, isNull, lt, or, sql } from 'drizzle-orm';
import type {
  AgentSessionStatus,
  AgentSessionVisibility,
  FileId,
  SessionId,
  StoreId,
  TenantId,
  UserId,
} from '@lingshu/shared';
import { createTenantScope } from '../tenant-scope.js';
import type { TenantTx } from '../transaction.js';
import { agentSessions } from '../schema/agent.js';

export interface AgentSessionRepo {
  create(tx: TenantTx, tenantId: TenantId, input: CreateAgentSessionRow): Promise<AgentSessionRow>;
  findById(tx: TenantTx, tenantId: TenantId, sessionId: SessionId): Promise<AgentSessionRow | null>;
  listVisible(
    tx: TenantTx,
    tenantId: TenantId,
    filter: {
      readonly userId: UserId;
      readonly role: 'tenant_owner' | 'store_manager' | 'store_operator';
      readonly storeId?: StoreId;
      readonly status?: AgentSessionStatus;
      readonly cursor?: { readonly lastActiveAt: Date; readonly id: SessionId };
      readonly limit: number;
    },
  ): Promise<AgentSessionRow[]>;
  /**
   * 乐观版本更新 COS 归档指针：
   * 仅当 archive_version === expectedVersion 时推进，彻底防止失锁旧 Worker 乱序覆盖新归档
   */
  advanceArchivePointer(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly sessionId: SessionId;
      readonly expectedVersion: number;
      readonly archiveFileId: FileId;
      readonly eventCount: number;
      readonly lastRunId: string;
    },
  ): Promise<boolean>;
  /** 仅当仍为截断占位标题时更新异步语义标题，绝不覆盖用户手动重命名 */
  updateGeneratedTitleIfTruncated(
    tx: TenantTx,
    tenantId: TenantId,
    sessionId: SessionId,
    title: string,
  ): Promise<boolean>;
  updateArchiveStatus(tx: TenantTx, tenantId: TenantId, sessionId: SessionId): Promise<boolean>;
  softDelete(tx: TenantTx, tenantId: TenantId, sessionId: SessionId): Promise<boolean>;
}
```

**可见性过滤不变量（`listVisible` 与单条鉴权复用同一纯函数）**：
- `tenant_owner`：可读全租户未删除会话（含其他成员的 `PRIVATE` 只读审计）；写操作仅限本人创建的 `PRIVATE`、任意 `STORE_SHARED` 与 `TENANT_SHARED`。
- `store_manager` / `store_operator`：仅可见 `(visibility = 'PRIVATE' AND created_by = userId)` OR `(visibility = 'STORE_SHARED' AND store_id = ctx.storeId)` OR `(visibility = 'TENANT_SHARED')`。

**Review 关注点**：
- 所有方法签名首参 `tx: TenantTx` + 必填 `tenantId: TenantId`，是否 100% 通过 `pnpm check:constraints`（T1/T2 规则）？
- `advanceArchivePointer` 乐观版本号校验是否彻底杜绝双 Worker 乱序覆盖？

### 2.2 `SessionHeader` / `SessionEvent` 与 COS `.jsonl.zst` 归档结构

严格对齐 `@deepseek-ai/dsh-session`（Format v4），单次归档写入 993 COS `agent/session_archive` 的 `.jsonl.zst` 解压后为逐行 JSONL：

```ts
// [设计示意] packages/dsh-plugins/src/persistence/session-archive-codec.ts（F-08：异步 Zstd 不阻塞事件循环）
import { promisify } from 'node:util';
import { zstdCompress, zstdDecompress } from 'node:zlib';
import type { SessionEvent, SessionHeader, SessionLogOffset } from '@deepseek-ai/dsh-session';

const zstdCompressAsync = promisify(zstdCompress);
const zstdDecompressAsync = promisify(zstdDecompress);

/** 第 1 行：归档头信封（独立于可重放事件日志） */
export interface SessionArchiveHeaderLine {
  readonly kind: 'header';
  readonly header: SessionHeader; // version: 4, id, createdAt, isSeeded, parentSession?, origin?, agentPreset?
  readonly inheritedEventCount: SessionLogOffset;
}

/** 第 2..N 行：DSH 标准 SessionEvent（seq 严格从 0 单调连续递增） */
export type SessionArchiveEventLine = SessionEvent;
// 核心字段结构（来自 @deepseek-ai/dsh-session）：
// {
//   type: 'user/message' | 'assistant/message' | 'tool/call' | 'tool/result'
//       | 'turn/start' | 'turn/end' | 'step/start' | 'step/end'
//       | 'compaction/start' | 'compaction/summary' | 'compaction/end'
//       | 'session/title' | 'session/end-seed'
//       | 'plugin:lingshu/compliance-annotate' | 'plugin:lingshu/handoff-seed',
//   seq: number,          // 单调递增事件序号（0-based）
//   time: number,         // Unix 毫秒时间戳
//   data: unknown,        // 按 type 判别联合的强类型载荷
//   ignorable?: true,     // 灵枢自定义 plugin:* 事件强制置 true，保证上游 reader 向前兼容
//   // 仅 SurfaceEventType（system/developer/user/assistant/tool/result）携带：
//   surfaceOp?: 'append' | { op: 'replace'; startSeq: number; endSeq: number },
//   sourceEventSeqs?: number[],
// }

export async function encodeSessionArchiveZstd(
  header: SessionHeader,
  inheritedEventCount: SessionLogOffset,
  events: readonly SessionEvent[],
): Promise<Buffer> {
  const lines = [
    JSON.stringify({ kind: 'header', header, inheritedEventCount } satisfies SessionArchiveHeaderLine),
    ...events.map((evt) => JSON.stringify(evt)),
  ];
  return zstdCompressAsync(Buffer.from(`${lines.join('\n')}\n`, 'utf8'));
}

export async function decodeSessionArchiveZstd(compressed: Buffer): Promise<{
  readonly header: SessionHeader;
  readonly inheritedEventCount: SessionLogOffset;
  readonly events: readonly SessionEvent[];
}> {
  const raw = (await zstdDecompressAsync(compressed)).toString('utf8').trim();
  const [first, ...rest] = raw.split('\n');
  const parsedHeader = JSON.parse(first!) as SessionArchiveHeaderLine;
  const events = rest.filter(Boolean).map((line) => JSON.parse(line) as SessionEvent);
  return {
    header: parsedHeader.header,
    inheritedEventCount: parsedHeader.inheritedEventCount,
    events,
  };
}
```

---

## 3. Redis Lua 原子并发与排队合并闭环

**拟新增文件**：`packages/dsh-plugins/src/coordination/redis-agent-coordinator.ts`（同时被 `apps/api` 与 `apps/agent-worker` 复用，避免跨 `apps/*` 互引）

```lua
-- [设计示意] LUA_ACQUIRE_OR_ENQUEUE（F-06：QUEUED 分支支持 idempotencyKey 原子去重）
-- KEYS[1] = ls:{tenantId}:agent:sess_active:{sessionId}
-- KEYS[2] = ls:{tenantId}:agent:sess_queue:{sessionId}
-- KEYS[3] = ls:{tenantId}:idem:agent_msg:{idempotencyKey}
-- ARGV[1] = candidateRunId
-- ARGV[2] = lockTtlMs (30000)
-- ARGV[3] = policy ('QUEUE_COALESCE' | 'DEBOUNCE_COALESCE' | 'REJECT')
-- ARGV[4] = maxQueueLen (5)
-- ARGV[5] = queuedPayloadJson
-- ARGV[6] = idempTtlMs (600000)
-- 返回: { 'DISPATCH', runId } | { 'QUEUED', activeRunId, queuePos } | { 'QUEUED_DUPLICATE', activeRunId, queueLen } | { 'BUSY', activeRunId } | { 'QUEUE_FULL', activeRunId }
local active = redis.call('GET', KEYS[1])
if not active then
  redis.call('SET', KEYS[1], ARGV[1], 'PX', tonumber(ARGV[2]))
  return { 'DISPATCH', ARGV[1] }
end

if ARGV[3] == 'REJECT' then
  return { 'BUSY', active }
end

-- 弱网重试去重：同一 idempotencyKey 已在队列中则直接返回幂等回执，不重复 RPUSH
local dedupOk = redis.call('SET', KEYS[3], active, 'PX', tonumber(ARGV[6]), 'NX')
if not dedupOk then
  local curLen = redis.call('LLEN', KEYS[2])
  return { 'QUEUED_DUPLICATE', active, tostring(curLen) }
end

local qlen = redis.call('LLEN', KEYS[2])
if qlen >= tonumber(ARGV[4]) then
  redis.call('DEL', KEYS[3])
  return { 'QUEUE_FULL', active }
end

local newLen = redis.call('RPUSH', KEYS[2], ARGV[5])
redis.call('PEXPIRE', KEYS[2], 600000) -- 10 分钟队列兜底过期
return { 'QUEUED', active, tostring(newLen) }
```

```lua
-- [设计示意] LUA_FINISH_OR_DEQUEUE（彻底封死「查队列 + 释锁」收尾竞态）
-- KEYS[1] = ls:{tenantId}:agent:sess_active:{sessionId}
-- KEYS[2] = ls:{tenantId}:agent:sess_queue:{sessionId}
-- ARGV[1] = currentRunId
-- ARGV[2] = nextRunId
-- ARGV[3] = lockTtlMs (30000)
-- ARGV[4] = skipDequeue ('1' 表示主动 Abort，清空队列并直接释锁)
-- 返回: { 'LOCK_MISMATCH' } | { 'RELEASED' } | { 'COALESCE_NEXT', nextRunId, msg1, msg2, ... }
local active = redis.call('GET', KEYS[1])
if active ~= ARGV[1] then
  return { 'LOCK_MISMATCH' }
end

if ARGV[4] == '1' then
  redis.call('DEL', KEYS[2])
  redis.call('DEL', KEYS[1])
  return { 'RELEASED' }
end

local qlen = redis.call('LLEN', KEYS[2])
if qlen > 0 then
  local items = redis.call('LRANGE', KEYS[2], 0, -1)
  redis.call('DEL', KEYS[2])
  -- 写锁从未释放，原子原地交接给 nextRunId
  redis.call('SET', KEYS[1], ARGV[2], 'PX', tonumber(ARGV[3]))
  local res = { 'COALESCE_NEXT', ARGV[2] }
  for i = 1, #items do
    res[#res + 1] = items[i]
  end
  return res
end

redis.call('DEL', KEYS[1])
return { 'RELEASED' }
```

```lua
-- [设计示意] LUA_ACQUIRE_CONCURRENCY（租户级 ZSET 并发槽 + 僵尸槽自动清理）
-- KEYS[1] = ls:{tenantId}:agent:conc
-- ARGV[1] = runId
-- ARGV[2] = nowMs
-- ARGV[3] = leaseMs (30000)
-- ARGV[4] = limit (entitlements.cloudConcurrencyLimit)
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', tonumber(ARGV[2]))
local current = redis.call('ZCARD', KEYS[1])
if current >= tonumber(ARGV[4]) then
  return 0
end
redis.call('ZADD', KEYS[1], tonumber(ARGV[2]) + tonumber(ARGV[3]), ARGV[1])
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[3]) * 4)
return 1
```

```lua
-- [设计示意] LUA_SWAP_CONCURRENCY（Coalesce 原地切换 runId，不额外占槽且防插队）
-- KEYS[1] = ls:{tenantId}:agent:conc
-- ARGV[1] = oldRunId
-- ARGV[2] = nextRunId
-- ARGV[3] = expiresAtMs
redis.call('ZREM', KEYS[1], ARGV[1])
redis.call('ZADD', KEYS[1], tonumber(ARGV[3]), ARGV[2])
return 1
```

```ts
// [设计示意] packages/dsh-plugins/src/coordination/coalesce.ts（F-02：排队消息契约与合并纯函数）
export interface QueuedMessagePayload {
  readonly idempotencyKey: string;
  readonly triggeredBy: UserId;
  readonly traceId: TraceId;
  readonly content: string;
  readonly fileIds: readonly FileId[];
  readonly thinkingMode: AgentThinkingMode;
  readonly enqueuedAtIso: string;
}

export interface CoalescedRunInput {
  readonly idempotencyKey: string;
  readonly triggeredBy: UserId;
  readonly traceId: TraceId;
  readonly content: string;
  readonly fileIds: readonly FileId[];
  readonly thinkingMode: AgentThinkingMode;
  readonly coalescedMessageCount: number;
}

/** 确定性合并 1~5 条排队消息：文本按序换行拼接、fileIds 去重保序、任一 DEEP 取 DEEP、triggeredBy 取末条 */
export function coalesceQueuedMessages(
  prevRunId: AgentRunId,
  nextRunId: AgentRunId,
  items: readonly QueuedMessagePayload[],
): CoalescedRunInput {
  const last = items[items.length - 1]!;
  const seenFiles = new Set<FileId>();
  const mergedFileIds: FileId[] = [];
  let thinkingMode: AgentThinkingMode = 'AUTO';

  for (const item of items) {
    if (item.thinkingMode === 'DEEP') thinkingMode = 'DEEP';
    for (const fid of item.fileIds) {
      if (!seenFiles.has(fid)) {
        seenFiles.add(fid);
        mergedFileIds.push(fid);
      }
    }
  }

  return {
    idempotencyKey: `coalesce:${prevRunId}:${nextRunId}`,
    triggeredBy: last.triggeredBy,
    traceId: last.traceId,
    content: items.map((i) => i.content.trim()).filter(Boolean).join('\n'),
    fileIds: mergedFileIds,
    thinkingMode,
    coalescedMessageCount: items.length,
  };
}
```

**Review 关注点**：
- **COALESCE_NEXT 强顺序不变量（F-02）**：必须严格按 `LUA_FINISH_OR_DEQUEUE` → `LUA_SWAP_CONCURRENCY` → **先 `INSERT agent_runs(nextRunId, RUNNING, coalesced_message_count=N)` 并向 `stream:{nextRunId}` 写入首帧 `step.update`** → **最后向原 Run `XADD done { nextRunId }`**，确保客户端收到 `nextRunId` 立即订阅 SSE 时绝不出现 `404 AGENT_RUN_NOT_FOUND`。
- 若 API 在 `LUA_ACQUIRE_OR_ENQUEUE` 返回 `DISPATCH` 后、`LUA_ACQUIRE_CONCURRENCY` 却超限（返回 0）：API **必须**立刻调用 `LUA_FINISH_OR_DEQUEUE(..., skipDequeue='1')` 回滚 `sess_active` 锁，防止空锁残留 30 秒！
- 若并发时主动 Abort 与收尾同时发生：`POST /cancel` 先 `DEL sess_queue` + `SET cancel:{runId}` + `PUBLISH`，Worker 在收尾检测到 `isUserAborted` 时传 `skipDequeue='1'`，确保绝不会拉起被取消前排队的旧消息。

---

## 4. `packages/dsh-plugins`：DSH 插件与执行内核

### 4.1 5 层 Cache-Friendly 上下文装配器（不变量：前 3 层字节级稳定）

```ts
// [设计示意] packages/dsh-plugins/src/context/five-layer-assembler.ts
import type { ChatContentPart, ChatMessage, ChatToolDefinition } from '@lingshu/model-runtime';

export interface FiveLayerAssembleInput {
  /** 层 1：平台安全与 A2UI 输出协议底线（静态常量） */
  readonly platformBaselinePrompt: string;
  /** 层 2：员工 Preset 人设 + 工具目录 + Skill 摘要（W2-5b 注入，按名称稳定排序） */
  readonly presetPrompt: string;
  readonly toolDefinitions: readonly ChatToolDefinition[];
  readonly skillCatalogSummary?: string;
  /** 层 3：租户/门店静态画像 + L3 偏好记忆快照（W2-5b 注入） */
  readonly tenantProfileSummary: string;
  readonly memorySlotSummary?: string;
  /** 层 4：历史消息与 Compaction 滚动摘要 */
  readonly historyMessages: readonly ChatMessage[];
  /** 层 5：本轮瞬时尾注（东八区时间、门店上下文、文档附件指针）与用户多模态输入 */
  readonly shanghaiNowIso: string;
  readonly storeRuntimeHint?: string;
  readonly documentAttachments: readonly { fileId: string; fileName: string; mimeType: string }[];
  readonly userText: string;
  readonly userImages: readonly { imageUrl: string; mimeType: string }[];
}

export function assembleFiveLayerMessages(input: FiveLayerAssembleInput): {
  readonly messages: readonly ChatMessage[];
  /** F-07：按工具名 ASCII 字典序稳定排序后的工具清单，直接传给 979 chat.stream */
  readonly sortedTools: readonly ChatToolDefinition[];
  /** 包含前 3 层文本 + sortedTools 规范化摘要的稳定前缀哈希（供 AC-06 缓存不变式验证） */
  readonly stablePrefixHash: string;
} {
  // 严格保证前 3 层不含任何时间戳、traceId、runId 或随机数，且工具按名称 ASCII 字典序稳定排序
  const sortedTools = [...input.toolDefinitions].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const canonicalToolDigest = JSON.stringify(
    sortedTools.map((t) => ({ name: t.name, description: t.description.trim() })),
  );

  const layer1 = input.platformBaselinePrompt.trim();
  const layer2Parts = [input.presetPrompt.trim()];
  if (input.skillCatalogSummary) layer2Parts.push(input.skillCatalogSummary.trim());
  const layer2 = layer2Parts.join('\n\n');
  const layer3Parts = [input.tenantProfileSummary.trim()];
  if (input.memorySlotSummary) layer3Parts.push(input.memorySlotSummary.trim());
  const layer3 = layer3Parts.join('\n\n');

  const stableSystemContent = [layer1, layer2, layer3].filter(Boolean).join('\n\n---\n\n');
  const layer5TailNote = [
    `[当前上下文时间(Asia/Shanghai)] ${input.shanghaiNowIso}`,
    input.storeRuntimeHint ? `[当前门店] ${input.storeRuntimeHint}` : null,
    input.documentAttachments.length > 0
      ? `[本轮引用文档] ${input.documentAttachments.map((d) => `${d.fileName}(fileId=${d.fileId}, type=${d.mimeType})`).join('; ')}`
      : null,
  ]
    .filter(Boolean)
    .join('\n');

  const userParts: ChatContentPart[] = [
    { type: 'text', text: `${layer5TailNote}\n\n${input.userText}` },
    ...input.userImages.map((img) => ({
      type: 'image' as const,
      imageUrl: img.imageUrl,
      mimeType: img.mimeType,
    })),
  ];

  return {
    messages: [
      // 标记 cacheable: true，透传 979 Prompt Cache
      { role: 'system', content: stableSystemContent, cacheable: true },
      ...input.historyMessages,
      { role: 'user', content: userParts.length === 1 ? userParts[0]!.text : userParts },
    ],
    sortedTools,
    stablePrefixHash: sha256Hex(`${stableSystemContent}\n\n[TOOLS]\n${canonicalToolDigest}`),
  };
}
```

### 4.2 双通道输出管线与 `compliance.annotate` 精确偏移计算

```ts
// [设计示意] packages/dsh-plugins/src/output/dual-channel-output.ts
import {
  createA2UIMixedStreamParser,
  type AgentOutputComplianceMode,
  type ComplianceAnnotationItem,
  type TenantContext,
} from '@lingshu/shared';
import type { ComplianceGuardService } from '@lingshu/compliance';

export interface StreamEmitter {
  emitThinking(delta: string): Promise<void>;
  emitText(delta: string): Promise<void>;
  emitA2ui(message: unknown): Promise<void>;
  emitComplianceAnnotate(annotations: readonly ComplianceAnnotationItem[]): Promise<void>;
}

/**
 * 统一封装 A2UI 交错解析与双通道合规策略：
 * - POST_AUDIT_ANNOTATE（商家端默认）：零阻塞实时推流，结束后对 accumulatedPlainText 跑毫秒级 DFA，
 *   以 UTF-16 start/end 下标下发 compliance.annotate；
 * - BUFFER_BEFORE_SEND（私域/无头）：整条缓冲，命中 BLOCK 自动静默改写并二次 DFA 复检后才输出。
 */
export function createDualChannelOutputPipeline(deps: {
  readonly ctx: TenantContext;
  readonly mode: AgentOutputComplianceMode;
  readonly complianceGuard: ComplianceGuardService;
  readonly emitter: StreamEmitter;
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
        // 坏 JSONL 仅单块降级为纯文本摘要，不中断流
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
      await processChunks(parser.push(rawDelta));
    },
    async finalize(): Promise<{ finalPlainText: string; annotations: ComplianceAnnotationItem[] }> {
      await processChunks(parser.flush());
      if (!accumulatedPlainText) return { finalPlainText: '', annotations: [] };

      if (deps.mode === 'POST_AUDIT_ANNOTATE') {
        const check = await deps.complianceGuard.checkFields(deps.ctx, { text: accumulatedPlainText });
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
        return { finalPlainText: accumulatedPlainText, annotations };
      }

      // BUFFER_BEFORE_SEND（F-03）：私域/无头通道，BLOCK 必须静默改写且二次 DFA 复检 passed===true 后才投递
      const check = await deps.complianceGuard.checkFields(deps.ctx, { text: accumulatedPlainText });
      let safeText = accumulatedPlainText;
      if (check.decision === 'BLOCK') {
        const rewritten = await deps.complianceGuard.rewriteFields(deps.ctx, {
          text: accumulatedPlainText,
          mode: 'auto',
        });
        if (!rewritten.passed || !rewritten.rewrittenText) {
          // 二次 DFA 复检仍未通过：严禁放行违禁原文（BR-07），降级为固定安全兜底文案并记脱敏审计日志
          safeText = '抱歉，当前回复触发内容合规拦截，已为您拦截原始内容，请调整表述后重试。';
        } else {
          safeText = rewritten.rewrittenText;
        }
      }
      await deps.emitter.emitText(safeText);
      return { finalPlainText: safeText, annotations: [] };
    },
  };
}
```

### 4.3 `harness-guard` 四重实时熔断与 `abortTiming` 追踪

```ts
// [设计示意] packages/dsh-plugins/src/plugins/harness-guard.ts
import type { AgentAbortTiming, AgentTurnEndReason, ResolvedHarnessRunPolicy } from '@lingshu/shared';

export type RunExecutionPhase = 'BEFORE_FIRST_TOKEN' | 'DURING_STREAMING' | 'DURING_TOOL';

export class HarnessGuardTracker {
  private stepCount = 0;
  private consumedCredits = 0;
  private wastedCredits = 0;
  private consecutiveToolFailures = 0;
  private lastToolSignature: string | null = null;
  private repeatToolCount = 0;
  private phase: RunExecutionPhase = 'BEFORE_FIRST_TOKEN';

  constructor(private readonly policy: ResolvedHarnessRunPolicy) {}

  markFirstToken(): void {
    if (this.phase === 'BEFORE_FIRST_TOKEN') this.phase = 'DURING_STREAMING';
  }
  enterToolPhase(): void {
    this.phase = 'DURING_TOOL';
  }
  enterStreamingPhase(): void {
    this.phase = 'DURING_STREAMING';
  }
  currentAbortTiming(): AgentAbortTiming {
    return this.phase;
  }

  /** 每步 LLM 推理前调用，触线直接返回熔断原因 */
  checkBeforeStep(): AgentTurnEndReason | null {
    if (this.stepCount >= this.policy.maxSteps) return 'MAX_STEPS_EXCEEDED';
    if (this.consumedCredits >= this.policy.maxRunCredits) return 'BUDGET_EXCEEDED';
    this.stepCount += 1;
    return null;
  }

  recordStepCredits(points: number, isWasted = false): void {
    this.consumedCredits += points;
    if (isWasted) this.wastedCredits += points;
  }

  /** 每次工具调用前检测重复死循环；返回 LOOP_DETECTED 时立即终止 */
  checkAndRecordToolCall(toolName: string, canonicalArgsHash: string): AgentTurnEndReason | null {
    const sig = `${toolName}:${canonicalArgsHash}`;
    if (sig === this.lastToolSignature) {
      this.repeatToolCount += 1;
    } else {
      this.lastToolSignature = sig;
      this.repeatToolCount = 1;
    }
    return this.repeatToolCount >= this.policy.repeatToolCallThreshold ? 'LOOP_DETECTED' : null;
  }

  /** 每次工具执行后更新连续失败熔断器 */
  recordToolOutcome(ok: boolean): AgentTurnEndReason | null {
    if (ok) {
      this.consecutiveToolFailures = 0;
      return null;
    }
    this.consecutiveToolFailures += 1;
    return this.consecutiveToolFailures >= this.policy.consecutiveToolFailureLimit
      ? 'TOOL_FAILURE_CIRCUIT_OPEN'
      : null;
  }

  summary() {
    const wastedRatioBps =
      this.consumedCredits > 0 ? Math.min(10_000, Math.round((this.wastedCredits * 10_000) / this.consumedCredits)) : 0;
    return {
      stepCount: this.stepCount,
      consumedCredits: this.consumedCredits,
      wastedCredits: this.wastedCredits,
      wastedCreditRatioBps: wastedRatioBps,
    };
  }
}
```

### 4.4 无头唤醒端口与 W2-5b / W2-6 扩展挂点

```ts
// [设计示意] packages/dsh-plugins/src/ports/extension-ports.ts
import type {
  AgentRunId,
  AgentSessionVisibility,
  AgentSpawnSource,
  AgentTurnEndReason,
  FileId,
  HandoffId,
  HandoffPacket,
  HarnessRunPolicyInput,
  SessionId,
  TenantContext,
  TraceId,
} from '@lingshu/shared';

/** 无头后台唤醒端口（供 W2-6 Handoff、未来企微私域通道、job-worker 复用） */
export interface AgentSessionLauncherPort {
  launchHeadless(input: {
    readonly ctx: TenantContext;
    readonly sessionId?: SessionId;
    readonly agentCode?: string;
    readonly userMessage: string;
    readonly fileIds?: readonly FileId[];
    readonly visibilityScope?: AgentSessionVisibility;
    readonly spawnSource: AgentSpawnSource;
    readonly lineage?: {
      readonly parentSessionId?: SessionId;
      readonly rootSessionId?: SessionId;
      readonly rootTraceId?: TraceId;
      readonly handoffId?: HandoffId;
      readonly leadId?: string;
      readonly inheritedEventCount?: number;
    };
    readonly handoffPacket?: HandoffPacket;
    readonly policy?: HarnessRunPolicyInput;
  }): Promise<{
    readonly sessionId: SessionId;
    readonly runId: AgentRunId;
    readonly turnEndReason: AgentTurnEndReason;
    readonly finalText: string;
    readonly consumedCredits: number;
  }>;
}

/** 预留给 W2-5b（971）与 W2-6 的标准 Seam 挂点（W2-5a 默认提供 Noop/Default 实现） */
export interface HitlGatePort {
  evaluateBeforeTool(ctx: TenantContext, toolName: string, args: unknown): Promise<'ALLOW' | 'SUSPEND_HITL' | 'DENY'>;
}
export interface PresetResolverPort {
  resolve(ctx: TenantContext, agentCode: string): Promise<{ prompt: string; allowedTools: readonly string[] }>;
}
export interface SkillCatalogPort {
  buildCatalogSummary(ctx: TenantContext, agentCode: string): Promise<string | undefined>;
}
export interface MemorySlotPort {
  buildMemorySummary(ctx: TenantContext, agentCode: string): Promise<string | undefined>;
}
export interface McpToolProvider {
  listTools(ctx: TenantContext): Promise<readonly { name: string; description: string; inputSchema: unknown }[]>;
  invokeTool(ctx: TenantContext, name: string, args: unknown, signal: AbortSignal): Promise<unknown>;
}
export interface SandboxExecutorPort {
  execute(ctx: TenantContext, req: { language: string; code: string; timeoutMs: number }, signal: AbortSignal): Promise<unknown>;
}
```

---

## 5. `apps/api` SSE 网关与 `apps/agent-worker` 宿主

### 5.1 跨实例 SSE ↔ Redis Stream 续流与 Disconnect 分流

```ts
// [设计示意] apps/api/src/modules/agent/agent-sse.gateway.ts
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { AppError, RedisKeys, SseEvent, type AgentRunId, type TenantId } from '@lingshu/shared';

const STREAM_ID_RE = /^(0-0|\d+-\d+)$/;

export async function streamRunFromRedis(deps: {
  readonly blockingRedis: Redis; // 独立阻塞连接，严禁复用 general 单例
  readonly req: FastifyRequest;
  readonly reply: FastifyReply;
  readonly tenantId: TenantId;
  readonly runId: AgentRunId;
  /** F-06：路由层在 hijack 前从 PG agent_runs 校验租户与可见性后传入的当前运行状态 */
  readonly runStatus: AgentRunStatus;
  readonly lastEventId?: string;
  readonly onClientUnexpectedDisconnect: () => Promise<void>;
}): Promise<void> {
  const streamKey = RedisKeys.agentRunStream(deps.tenantId, deps.runId);

  if (deps.lastEventId && !STREAM_ID_RE.test(deps.lastEventId)) {
    throw AppError.validation({ lastEventId: ['非法的 Last-Event-ID 格式'] });
  }

  // 1. F-06 过期判定（在 reply.hijack() 前执行）：
  //    - 若 Stream 已不存在且（Run 已终态 或 客户端携带 Last-Event-ID 续流）→ 立返 410，绝不陷入无限 XREAD BLOCK
  //    - 若 Stream 存在且最早留存帧 ID > lastEventId（已被 MAXLEN 裁剪）→ 立返 410
  const oldest = await deps.blockingRedis.xrange(streamKey, '-', '+', 'COUNT', 1);
  const streamMissing = oldest.length === 0;
  const cursorTrimmed = !streamMissing && deps.lastEventId && compareRedisStreamId(oldest[0]![0], deps.lastEventId) > 0;
  if ((streamMissing && (deps.runStatus !== 'RUNNING' || Boolean(deps.lastEventId))) || cursorTrimmed) {
    throw AppError.of({
      code: 'AGENT_STREAM_EXPIRED',
      httpStatus: 410,
      message: '流式会话已过期或早期帧已裁剪，请刷新拉取完整历史快照',
    });
  }

  deps.reply.hijack();
  deps.reply.raw.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });

  let closed = false;
  let reachedTerminal = false;
  deps.req.raw.on('close', () => {
    closed = true;
    // 仅在未收到 done/error 终态帧时判定为客户端意外断连，绝不发送 Cancel 信号
    if (!reachedTerminal) {
      void deps.onClientUnexpectedDisconnect();
    }
  });

  let cursor = deps.lastEventId ?? '0-0';
  try {
    while (!closed && !reachedTerminal) {
      const res = await deps.blockingRedis.xread('COUNT', 50, 'BLOCK', 15_000, 'STREAMS', streamKey, cursor);
      if (closed) break;
      if (!res) {
        deps.reply.raw.write(': keepalive\n\n');
        continue;
      }
      const [, entries] = res[0]!;
      for (const [id, fields] of entries) {
        cursor = id;
        const evt = parseRedisStreamEntry(id, fields);
        deps.reply.raw.write(SseEvent.format(evt));
        if (evt.event === 'done' || evt.event === 'error') {
          reachedTerminal = true;
          break;
        }
      }
    }
  } finally {
    if (!deps.reply.raw.writableEnded) deps.reply.raw.end();
  }
}
```

### 5.2 `apps/agent-worker` 优雅停机与在途 Run 排空

```ts
// [设计示意] apps/agent-worker/src/worker-app.ts（停机与过载核心骨架）
export function createInFlightRegistry(maxInFlight: number) {
  let draining = false;
  const activeRuns = new Map<string, { abort: () => void; done: Promise<void> }>();

  return {
    isDraining(): boolean {
      return draining;
    },
    canAccept(): boolean {
      return !draining && activeRuns.size < maxInFlight;
    },
    register(runId: string, abort: () => void, done: Promise<void>): void {
      activeRuns.set(runId, { abort, done });
      void done.finally(() => activeRuns.delete(runId));
    },
    async beginGracefulDrain(graceMs: number): Promise<void> {
      draining = true; // 立即令 /readyz 返回 503，摘除内网 LB 新流量
      if (activeRuns.size === 0) return;
      const allDone = Promise.allSettled([...activeRuns.values()].map((r) => r.done));
      const timeout = new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), graceMs));
      const winner = await Promise.race([allDone.then(() => 'drained' as const), timeout]);
      if (winner === 'timeout') {
        // 超出宽限：触发全部在途 Run 内部中止以保全检查点并释放写锁与并发槽
        for (const r of activeRuns.values()) r.abort();
        await Promise.allSettled([...activeRuns.values()].map((r) => r.done));
      }
    },
  };
}
```

**Review 关注点**：
- **F-02 `draining` 停机期 `COALESCE_NEXT` 防丢消息**：当 `inFlightRegistry.isDraining() === true` 且 `LUA_FINISH_OR_DEQUEUE` 返回 `COALESCE_NEXT` 时，本 Worker 完成 `LUA_SWAP_CONCURRENCY` + `INSERT agent_runs(nextRunId)` + `XADD stream:{nextRunId} step.update` 后，严禁原地执行下一轮，改为通过内网 LB `POST /internal/runs/dispatch`（`alreadyLocked: true`）转派健康 Worker；转派成功再向原 Run 发 `done { nextRunId }`；若转派失败（全集群停机），将原队列项 `LPUSH` 回填 `sess_queue`（TTL 600s）、释放锁/槽并标记 `nextRunId` 失败，原 Run 发无 `nextRunId` 的 `done`。
- **F-05 `apps/api/src/plugins/auth-guard.ts` 套餐并发上限透传**：在 `requireMerchantAuth` 中从已计算的 `quota = resolveTenantQuota(identity.tenant.entitlementsSnapshot)` 直接透传 `cloudConcurrencyLimit: quota.cloudConcurrencyLimit` 至 `req.tenantContext.entitlements`，确保高档套餐并发权益真实生效。
- Worker 每次向 `streamKey` 执行 `XADD` 或 Watchdog 心跳时均需顺带 `EXPIRE streamKey 900`（运行期滑动续期），确保长程任务永不中途过期；仅在写入 `done`/`error` 后停止续期，正式进入 15 分钟重连倒计时。
- `streamRunFromRedis` 在发生 `410 AGENT_STREAM_EXPIRED` 校验（含首次订阅已过期终态 Run 与 `XRANGE` 裁剪检测）时发生在 `reply.hijack()` 之前，确保能返回标准 JSON `ApiResult` 错误而非半截 SSE 流。
- `blockingRedis` 连接生命周期由路由 `finally` 归还/关闭，避免泄漏连接；若客户端关闭连接时 `xread` 正处于 15s `BLOCK` 中，可在 `close` 回调中主动 `disconnect()` 该独立阻塞连接立即唤醒退出循环。
