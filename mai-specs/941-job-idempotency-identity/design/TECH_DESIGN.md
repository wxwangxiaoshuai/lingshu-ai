# 统一幂等键与任务身份 技术方案

> Feature：941 | 有效需求来源：[spec/PRD.md](../spec/PRD.md) | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main` @ `9c824ab`，工作区另有 942 未提交改动，本方案只对照 941 相关现有实现 | 状态：草案（按 2026-12-19 复评剩余项再修订）

[返回需求简报](../BRIEF.md)

项目未提供 `mai-specs/FEATURE_LAYOUT.json`，本文按默认路径 `design/TECH_DESIGN.md` 产出。Profile 为 standard，使用标准模板。供评审代码见同目录 [CODE_DESIGN.md](CODE_DESIGN.md)。

本修订关闭首轮和复评指出的切换静默成功、失败重跑复用已释放 Hold、重叠入库共享槽位、排空丢失原文、验收口径偏弱和门禁抓不住现有旧写法。哈希计算改放到 `@lingshu/redis`，避免 `@lingshu/shared` 引入 `node:crypto`。Hold 键纳入投递身份摘要和 `holdSeq`。版本锁复用 `createRedisLock` 并自动续期。坏信封在 Worker 的失败处理内进入 DLQ。

## 需求依据与验收

范围、规则和验收以 [PRD](../spec/PRD.md) 为准：FR-01～FR-10、BR-01～BR-17、NFR-01～NFR-06、AC-01～AC-23、DEC-01～DEC-09、REG-01～REG-07。风险 **L4**。无新增页面。工作台只改重试携带的请求身份和完整意图，不改按钮位置和现有文案。

原文落库、投递身份编码、延迟再投方式由本方案给出，对应 PRD 待确认事项中留给技术设计的三项。独立测试计划由编排者决定是否另开；本方案已把验收观察写进 §2.5。

PRD 不变量表把“切换后只认新身份”误标成 AC-13。正文 AC-13 是工作台原轮次重试。本方案按正文编号执行，切换验收对应 AC-20。

## 1. 方案概述

### 1.1 设计目标和设计原则

把追踪、业务幂等、投递去重、单次执行四类身份分开。公共队列按租户、任务类型和投递身份去重。业务效果由消费端按业务身份保证。延迟次数不得让键变长。全部现有生产者一次改完。知识库纯文本和问答重投必须能取回原文。工作台回包丢失后重发必须复用原请求身份和完整意图。

原则：

- `idempotencyKey` 继续表示业务身份，长度仍为 1～128。新增必填 `deliveryId` 表示这一次入队。
- BullMQ `jobId` 只由租户、任务名、投递身份算出，禁止再拿业务键直接当全队列身份。
- 同一业务意图的延迟、补扫使用新的投递身份；业务身份保持不变。失败重跑、手动触发、死信重放、模型轮询和 webhook 也使用新的投递身份。
- 队列因投递身份重复而忽略入队，不等于业务成功。同投递身份但业务身份或关键载荷不同，入队冲突失败。
- 知识库入库业务身份固定为该文档该目标版本。调用方自带键不再进入队列身份。
- 纯文本和问答按版本保存可重放输入。缺输入时明确失败，保留仍可用的旧版本。补齐输入必须发生在 Hold 之前。
- 入库 Hold 键为 `kb_ingest:{documentId}:v{targetVersion}:{sha256(deliveryId)前16位}:{holdSeq}`。`holdSeq` 从 1 起。`holdCredits` 若重放到非 `HELD` 单据，必须把 `holdSeq` 加一后重新冻结，禁止把 `RELEASED` 重放当成新冻结。停滞恢复不会增加 BullMQ `attempt`，所以 Hold 键不得依赖 `attempt` 变化。若 `activeHoldId` 指向该目标版本仍为 `HELD` 的单据，接管该 Hold。新建 Hold 成功后立刻写回 `activeHoldId`，并保留现有 60 秒 `renewHold`。已成功版本继续靠 `activeVersion` 短路。
- 同一文档同一目标版本同一时刻只允许一个入库执行者。版本锁复用 `createRedisLock`，锁目标为 `{ scope: 'tenant', tenantId, resource: 'kb:ingest:{documentId}:v{n}' }`，TTL 10 分钟并自动续期。锁句柄 `token` 作为 fencing 令牌。状态写库、Hold 指针、审核驳回和发布前都要 `extend()`；失败则停止后续副作用。切片写入保持在现有发布事务内。发布事务继续对知识库行 `FOR UPDATE` 并复核 `activeVersion`。并发槽成员改用本次 `jobId`。抢锁后必须再读一次 `activeVersion`。失败路径不得把已发布版本打回 `FAILED`。`executeIngestJob` 必须显式接收 `deliveryId`、`attempt`、`jobId` 和信封租户。
- 发布前先回填在途纯文本和问答原文，再排空 waiting / delayed / active / failed / DLQ。之后只认带 `deliveryId` 的新信封。Worker 不得把校验失败的业务信封回退成 Cron 模板。
- 复用 `JobEnvelopeSchema`、`JobQueuePort`、现有 `sanitizeBullMqJobId` 所在的 Redis 包、知识库 `activeVersion` 短路、工作台 `(tenant_id, thread_id, client_request_id)` 唯一索引。
- 不新增 npm 依赖，不改并发上限数字，不改入库计价公式、审核和检索排序，不改管理端队列页。

工作台改动只触及请求身份与重试载荷，不改布局、Token 或 A2UI 卡片结构。实现阶段仍须按 `web-design-guidelines` 对改动文件做离线逐行审计。

### 1.2 整体架构

```mermaid
flowchart LR
  subgraph producers [现有生产者]
    KB[知识库入库/重跑/补扫]
    PR[主动托管]
    MR[模型轮询与 webhook]
    AD[手动触发与死信重放]
  end
  subgraph sharedPkg [packages/shared]
    ENV[JobEnvelope 四类身份]
    KEY[业务键与投递身份构造]
  end
  subgraph redisPkg [packages/redis]
    REG[queue-registry 按作用域生成 jobId]
  end
  subgraph consume [消费端]
    WRK[Worker 拒绝坏信封]
    PIPE[知识库版本幂等与可重放输入]
  end
  subgraph wb [工作台]
    UI[重发复用 clientRequestId]
    API[intake 同键同意图返回原轮次]
  end
  KB --> KEY
  PR --> KEY
  MR --> KEY
  AD --> KEY
  KEY --> ENV
  ENV --> REG
  REG --> WRK
  WRK --> PIPE
  UI --> API
```

生产者先构造业务身份和本次投递身份，再交给公共入队。注册表在入队前完成长度与作用域校验。消费端不根据队列是否新建任务判断业务成败。

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| ---- | ---------- | ---------- | ------------------- | ---- |
| D1 信封新增必填 `deliveryId`，`idempotencyKey` 继续表示业务身份 | 现有字段已是业务键入口；新增字段把投递代次分开，满足 BR-01 | 全部生产者和测试夹具必须补字段 | 已决 | §2.1.3 |
| D2 `jobId = j_ + sha256(tenantId, jobName, deliveryId)` 前 32 位十六进制，函数放在 `@lingshu/redis` | BullMQ 禁止冒号；拼起来会超过 96 安全字符。`shared` 不能引入 `node:crypto` | 排障看信封字段，不看 jobId 原文 | 已决 | §2.1.3 |
| D3 延迟再投走新任务，不在 Worker 内 `moveToDelayed` | 现有 Handler 只持有 `JobQueuePort` | 每次满槽多一条完成记录 | 已决 | §2.3.2 |
| D4 首次入库用稳定投递身份；延迟、重跑、补扫用新投递身份 | 稳定身份挡住同一版本的重复点击。完成或失败记录留在保留窗口时，重跑和补扫必须能再次入队 | 补扫可能与仍在处理的任务并存，靠版本锁和消费端幂等收口 | 已决 | §2.3.3 |
| D5 可重放输入落新表 `kb_document_replay_inputs`，并启用 FORCE RLS | 按文档版本保存，覆盖 AC-08。覆盖上传不能只留主行当前原文 | 多一次迁移 | 已决 | §2.1.1 |
| D6 工作台重试复用首次 `clientRequestId` 和完整意图；快照写入 `sessionStorage` | 刷新后仍不得换新请求身份。intake 同键异参冲突 | 前端要记住完整发送快照 | 已决 | §2.3.5 |
| D7 入队在 `add` 前后都比对业务身份和完整关键载荷指纹 | 满足 BR-04。指纹覆盖规范化载荷，原文只进摘要，不进日志 | 多一次 `getJob` | 已决 | §2.1.2 |
| D8 Hold 键纳入投递身份摘要和 `holdSeq`；非 `HELD` 重放必须换键；未释放且属于该版本的 `activeHoldId` 可接管 | 现有 `holdCredits` 会重放 `RELEASED` 行。停滞恢复不增加 `attempt`，所以不能靠尝试次数换键 | 同一版本可能留下多笔 Hold 历史，有效扣费仍只一次 | 已决 | §2.3.3 |
| D9 同版本入库锁复用 `createRedisLock`，槽成员改为 `jobId` | 现有槽成员允许同成员重入。锁必须覆盖 OCR 和向量化时长 | 多一把带续期的 Redis 锁 | 已决 | §2.3.3 |
| D10 坏信封在处理器 `try` 内 Fail-Fast 并入 DLQ | 现有解析在 `try` 之外，直接抛错进不了 `moveToDlq` | 旧载荷用降级 DLQ 记录，不合成 Cron 信封 | 已决 | §2.3.6 |

减法检查：新旧 jobId 双读、通用身份注册中心、把原文写入 COS、工作台新交互、调整并发上限，删掉后 AC 仍能满足，全部不做。首次投递可以把规范化业务键直接当作 `deliveryId`；本方案仍用稳定摘要，避免业务键字符集和投递身份绑死。

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

新增表 `kb_document_replay_inputs`。当前迁移目录最大号是 `0046_credit_accounts_created_tenant_idx.sql`。941 固定使用 `0047_kb_document_replay_inputs.sql`。若实现时 0047 已被占用，再取当时最大编号加一。

| 字段 | 类型 | 含义 |
| ---- | ---- | ---- |
| `id` | text PK | 行 ID |
| `tenant_id` | text not null | 租户，逻辑外键，建 `(tenant_id, document_id)` 索引 |
| `document_id` | text not null | 文档 ID，逻辑外键 |
| `target_version` | integer not null | 目标版本 |
| `source_type` | text not null | `PLAIN_TEXT`、`QA_SET`、`FILE` 或 `IMAGE` |
| `plain_text` | text | 纯文本原文 |
| `qa_items_json` | jsonb | 问答条目 |
| `force_ocr` | boolean | 是否强制 OCR |
| `image_parse_mode` | text | 图片解析模式 |
| `created_at` | timestamptz not null | 写入时间 |

唯一约束：`(tenant_id, document_id, target_version)`。表和字段全部中文 COMMENT。禁止物理外键。迁移按 `kb_documents` 同样启用 RLS、FORCE RLS 和租户策略。

写入时机：创建、覆盖、问答提交，与文档行同一租户事务。FILE/IMAGE 也写一行，保存 `force_ocr` 和 `image_parse_mode`，正文仍从已确认文件读取。纯文本覆盖若未传 `plainText`，拒绝覆盖，不升版本。

读取时机：失败重跑、管理端重跑、漏投补扫、消费端发现载荷缺少原文或解析选项。找不到该版本输入时任务失败，文档记明确错误，已有 `activeVersion` 保持可检索。

保留：跟随文档生命周期。日志禁止打印 `plain_text` 和问答原文。

信封字段：

| 字段 | 职责 |
| ---- | ---- |
| `traceId` | 只追踪，不参与去重 |
| `tenantId` | 作用域；系统任务用 `SYSTEM` |
| `idempotencyKey` | 业务身份，1～128 |
| `deliveryId` | 投递身份，1～128 |
| `triggerSource` / `triggeredBy` / `enqueuedAt` / `payload` | 保持现语义 |

执行尝试继续用现有 `JobHandlerContext.attempt` 与 BullMQ `jobId`。

#### 2.1.2 数据流设计

```mermaid
sequenceDiagram
  participant P as 生产者
  participant R as 队列注册表
  participant Q as BullMQ
  participant W as Worker
  participant B as 业务消费端
  P->>P: 构造业务身份和投递身份
  P->>R: enqueue(envelope)
  R->>R: 校验长度与作用域
  R->>R: jobId = hash(tenant, jobName, deliveryId)
  R->>Q: getJob(jobId)
  alt 已存在且业务身份和载荷指纹相同
    R-->>P: 返回原 jobId，标记 deduplicated
  else 已存在但业务身份或载荷不同
    R-->>P: 冲突失败，不覆盖原任务
  else 不存在
    R->>Q: add(jobId, envelope)
    R->>Q: 若并发撞上已有任务，再比对一次
  end
  W->>W: 业务信封校验失败则入 DLQ
  W->>B: 按业务身份执行
  B->>B: 已完成则幂等退出
```

失败路径：

- 信封缺 `deliveryId`、超长或空键：入队前拒绝，队列不出现半成品。
- 满槽或同版本执行锁未抢到：当前任务正常完成并返回 deferred；再用同一业务身份、新投递身份、原载荷延迟入队。
- 知识库缺可重放输入：在 Hold 之前失败，旧版本保留。
- 工作台回包丢失：客户端用原 `clientRequestId` 和完整意图再提交；服务端命中原轮次则返回原回执。
- 进程重启：Redis 中的 waiting / delayed 任务仍带原业务身份；恢复后按该身份完成或进入可重跑失败态。
- 消费端发现 `payload.tenantId` 与 `envelope.tenantId` 不一致：拒绝执行。

`enqueue` 返回值增加 `deduplicated: boolean`。调用方不得把 `deduplicated=true` 写成业务已成功。

#### 2.1.3 接口设计

`packages/shared` 新增零 I/O 纯函数，不使用 `node:crypto`：

- `assertJobIdentityPart(value, field)`：trim 后长度 1～128。
- `buildKbIngestBusinessKey(documentId, targetVersion)` → `kb.ingest:{documentId}:v{n}`。
- `buildFreshDeliveryId()`：延迟、重跑、补扫、轮询、手动触发、死信重放使用。可用现有 `IdFactory.trace()`。

`packages/redis` 新增：

- `buildStableDeliveryId(tenantId, scope, businessKey)`：同一业务首次投递使用，纳入租户，内部 SHA-256。
- `buildBullMqJobId({ tenantId, jobName, deliveryId })`
- `fingerprintJobPayload(jobName, businessKey, payload)`：规范化 JSON 的 SHA-256。

`JobQueuePort.enqueue` 签名保持，返回值增加 `deduplicated`。`JobEnvelopeSchema` 增加必填 `deliveryId`。

知识库 HTTP 仍可接收可选 `idempotencyKey`，但服务端忽略它。工作台发送继续使用现有 `idempotencyKey` / `clientRequestId`。

### 2.2 配置变更

无新配置项。延迟毫秒、补扫上限 100、失败重试预算保持现状。

### 2.3 分模块详细设计

#### 2.3.1 公共契约与队列注册表

修改 `packages/shared/src/jobs.ts`、`packages/redis/src/bullmq/types.ts`、`queue-registry.ts`、`worker-host.ts`。

- 注册表不再 `sanitizeBullMqJobId(idempotencyKey)`。改为 `buildBullMqJobId`。
- `add` 前 `getJob`；`add` 后若返回的任务创建时间或信封表明它早已存在，再比对业务键和指纹。
- 手动触发：业务身份可用 `manual:{jobName}:{trace}`，投递身份每次新建。
- 死信重放：业务身份保持原信封业务键；投递身份每次新建。
- Cron 模板任务：仅当 `job.data.__scheduled === true` 时补信封，并生成 `deliveryId`。
- 入队日志记录 `traceId`、`tenantId`、`jobName`、业务身份、投递身份、是否去重。不记录载荷原文。

#### 2.3.2 延迟与并发重入

`kb-handlers.ts` 入库和重建索引满槽、主动托管 `execute.handler.ts` 并发重入：

- 业务身份保持 `ctx.envelope.idempotencyKey`。
- 投递身份改为 `buildFreshDeliveryId()`。
- 禁止拼接 `:delay:`、`_requeue_` 或时间戳。
- 延迟选项保持现有 `delayMs`。
- 延迟再投入队的 `tenantId` 必须取自信封 `ctx.envelope.tenantId`，禁止改用 `payload.tenantId`。
- 延迟再投前刷新文档 `updated_at`，降低补扫与仍在延迟中的任务重叠；重叠仍靠版本执行锁收口。
- 延迟入队成功后、当前任务返回 `deferred` 前若进程崩溃，文档保持 `QUEUED`。补扫必须能从重放表取回原文并再次投递。

#### 2.3.3 知识库生产者与消费

`enqueueIngest` 改为接收业务身份和投递身份。

| 入口 | 业务身份 | 投递身份 | 载荷 |
| ---- | -------- | -------- | ---- |
| 创建文档 / 问答 / 覆盖 | `kb.ingest:{doc}:v{target}` | 稳定投递身份 | 首次仍可带原文；同时落重放表 |
| 失败重跑 / 管理端重跑 | 同上，对应该文档 `latestVersion` | 新投递身份 | 从重放表或存储文件组装 |
| 漏投补扫 | 同上 | 新投递身份 | 同上 |
| 商家删除知识库 | `kb.cleanup:{kbId}` | 读不到上次成功状态，或上次清理失败：一律新投递身份。仅当确认上次已成功完成时才用稳定投递身份 | 现有 cleanup 载荷 |
| 平台删除知识库 | `kb.cleanup.platform:{kbId}` | 同上 | 现有 cleanup 载荷 |
| 退役索引清理 | `kb.cleanup.idx:{kbId}:below_{version}` | 同上 | 现有 cleanup 载荷 |
| 重建索引 | `kb.reindex:{reindexJobId}` | 首次稳定；满槽或失败后再投用新投递身份 | 现有 reindex 载荷。只要本次是重试或再投，读到 `FAILED` 必须先恢复为可执行态再跑，禁止直接 `return` 造成空成功。槽成员改为本次 `jobId`。同一 `reindexJobId` 同时只允许一个执行者，复用 `createRedisLock` |

消费端 `executeIngestJob`：

1. 校验 `payload.tenantId === envelope.tenantId`。
2. 若 `activeVersion >= targetVersion` 则直接退出，不 Hold、不发布。
3. 用 `createRedisLock` 抢同版本执行锁：`target={ scope:'tenant', tenantId, resource:'kb:ingest:{documentId}:v{n}' }`，`ttlMs=600_000`，`autoRenew=true`。失败则抛出与满槽相同的延迟错误。平台租户同样加版本锁。锁句柄 `token` 作为本次执行的 fencing 令牌。
4. 抢锁后重新读取文档。若此时 `activeVersion >= targetVersion`，释放锁并退出。
5. 槽成员改为本次 `jobId`，不再使用 `documentId:vN`。
6. 消费端以重放表为该版本权威输入。载荷里的原文只作对照；与重放表不一致时按 AC-19 冲突，不得按第二次载荷发布。FILE/IMAGE 从重放表补齐解析选项。
7. 仍缺失或正文为空：先 `extend()`，再将文档标为 `FAILED`，写明缺输入，不 Hold，不发布空版本。
8. Hold 选择不看文档是否 `FAILED`，也不看是否商家重跑。消费时只看 Hold 单据状态和目标版本：
   - 若 `activeHoldId` 指向仍为 `HELD` 的 Hold，且键等于切换前旧键 `kb_ingest:{documentId}:v{targetVersion}`，或以 `kb_ingest:{documentId}:v{targetVersion}:` 开头，接管它，不再新冻。覆盖上传后旧版本残留指针不得被新版本接管。
   - 平台租户继续跳过租户并发槽和租户 Hold，只加版本锁、重放输入和业务幂等。
   - 若该指针指向 `RELEASED`、`COMMITTED` 或不属于当前版本，忽略旧指针。
   - 否则使用 `kb_ingest:{documentId}:v{targetVersion}:{sha256(deliveryId)前16位}:{holdSeq}` 调用现有按页数估算的 `estimateAndHold`。`holdSeq` 从 1 起。
   - `estimateAndHold` 返回后必须再读该 Hold。若状态不是 `HELD`，把 `holdSeq` 加一后重新冻结。禁止把 `RELEASED` 重放当成新冻结。
   - 新建或接管成功后立刻写回 `activeHoldId`，并启动现有 60 秒 `renewHold`。Hold TTL 仍为 300 秒。
9. 状态写库、Hold 指针写回、审核驳回和发布前都调用 `extend()`。返回 `false` 表示失权，停止后续副作用，并抛出 `retryable: true` 的错误，禁止使用默认不可重试的 `AppError.conflict`。发布事务继续 `FOR UPDATE` 复核 `activeVersion`。切片写入保持在现有发布事务内，不拆到事务外。
10. 失败回写前再读 `activeVersion`。若版本已发布，不得改成 `FAILED`，也不得清掉成功路径留下的 Hold 指针。
11. 若失败原因是满槽或版本锁未抢到，不得把文档写成 `FAILED`，也不得释放 Hold。该错误继续抛给 Handler 做延迟再投。
12. 若失败时已经失权，或发布事务返回未发布且 `activeVersion` 已达到目标版本，旧执行者不得 `releaseHold`，也不得清空 `activeHoldId`。审核驳回同样先确认仍持锁。接管中的新执行者继续持有该 Hold。
13. 成功发布后按现有规则结算。

补扫保持 `listStaleQueuedDocumentsPlatform` 现有 100 条上限。

#### 2.3.4 其他生产者

| 入口 | 业务身份 | 投递身份 |
| ---- | -------- | -------- |
| 主动托管扫描派发 | 现有 `prtn_exec_{routineId}_{window}` | 稳定投递身份 |
| 主动托管并发重入 | 保持窗口业务身份 | 新投递身份 |
| 模型轮询 | `poll:{asyncJobId}` | 每次新投递身份 |
| webhook 唤醒 | `webhook:{asyncJobId}` | 每次新投递身份 |
| 管理端手动触发 | `manual:{jobName}:{unique}` | 新投递身份 |
| 死信重放 | 原业务身份 | 新投递身份 |

模型消费端继续按异步任务自身状态查单。三处 `enqueuePollJob` 适配器和 webhook 路由一起改。

#### 2.3.5 工作台重发

`useWorkbenchController.ts`：

- 首次发送生成 `clientRequestId`，把完整意图写入内存和 `sessionStorage`：正文、附件、`attachmentMetas`、技能、`connectorMode`、连接器、思考模式、联网模式、`a2uiAction`。`AUTO` 与 `CUSTOM` 必须分开保存，自定义空选不得收成自动连接器。
- `sendMessage` 增加重试覆盖参数。重试不得再从当前草稿读取连接器和模式，也不得再 `makeClientKey('msg')`。
- 无 `atrn_` 编号时，重试走 `sendMessage`，复用快照。重试不再追加第二条乐观用户气泡。
- 已有 `atrn_` 时继续 `retryTurn`。
- 用户改内容后再次发送，视为新请求。
- 页面刷新后若仍无 `atrn_`，从 `sessionStorage` 恢复快照再重试。
- 新会话首次发送时还没有真实 `sessionId`，快照先写入 `ls.workbench.lastSubmit:__new__`。`createSession` 一旦返回真实会话编号，立刻把同一份快照改写到 `ls.workbench.lastSubmit:{sessionId}`，并删除 `__new__` 键。不得等到发送回执成功后再提升。

`agent.service.ts` 的 `sendMessage`：先解析可写会话并锁定 Thread，再用与 intake 相同的 `findTurnByClientRequestId` 查找。查找必须发生在熔断、归档、积分、附件、A2UI 守卫和并发门禁之前。

已受理的定义：命中的 Turn 不是门禁占位回执。占位回执以 `executionOptionsJson.blocked === true` 或 `creditBlocked === true` 判定。占位回执不算已受理。占位重试仍比较正文、附件和动作；只忽略占位旗标，不忽略内容差异。

- 命中已受理 Turn：先按首次落库同一套规则归一化 `thinkingMode` / `webSearchMode`，再比较意图并返回原回执。跳过附件门禁不得跳过这步归一化。即使后来积分不足或并发已满，也不得再走新请求门禁。
- 命中占位回执：不得把它当成成功回执，也不得因 `{ blocked: true }` 报同键冲突。门禁仍失败时，返回同一类错误，不新写第二份占位。门禁已放行时，在同一事务把该占位 Turn 提升为真正的排队受理：写入规范化后的执行选项，清掉 `errorCode` 和 `finishedAt`，保持原 `queueOrder`，状态改为 `QUEUED`，不新开第二轮，也不再追加一条用户消息。提交后按现有路径 `publishTurnWake`。
- 未命中：按新请求处理，逾额预检仍最前置。
- 早查找与后续门禁、占位提升放在同一 Thread 锁事务内，避免查找后放锁再被并发改写。

`intakeTurnMessage` 使用同一套已受理 / 占位区分。命中占位回执时，不得返回成功回执，也不得按占位选项 409；只有门禁通过后的提升路径可以把该 Turn 变成 `QUEUED`。命中已受理 Turn 时，用命中段比较 `content` 和 `fileIds`。若该请求身份等于该 Turn 的首段 `clientRequestId`，再比较执行选项。`thinkingMode` 和 `webSearchMode` 必须先按首次受理同一套规则归一化，再与库中已存值比较。技能字段的 `undefined`、缺省和空数组视为同一意图。连接器：字段缺省表示自动连接器；字段出现且为空数组表示自定义空选，二者不是同一意图。忽略 `traceparent`、`entitlements`、`blocked`、`creditBlocked`。`a2uiAction` 按规范化 JSON 比较。`fileIds` 按顺序比较。`COALESCE_NEXT` 后段只比较该段正文和附件。禁止使用不存在的 `inputText` 列，禁止对整份 `executionOptionsJson` 深比较。一致则返回原回执；不一致则冲突。重试发送沿用首次省略规则：无技能不传 `selectedSkillCodes`，自动连接器不传 `selectedConnectorIds`。

按钮文案保持「重试发送 / 继续生成」。

#### 2.3.6 切换与门禁

发布步骤：

1. 在停写窗口内先跑回填脚本 `scripts/backfill-kb-replay-inputs.mjs`：扫描 waiting / delayed / active 任务，把纯文本、问答原文以及 FILE/IMAGE 的 `forceOcr`、`imageParseMode` 写入重放表。
2. 对仍为 `QUEUED` / `FAILED` 且没有重放行的纯文本和问答，能从队列载荷补写的补写；补不回的标为失败并提示重传，保留旧版本。
3. 停写持续到新 `api` / `agent-worker` 就绪。同时 pause 两条业务队列；现网没有独立 scheduler pause 时，临时移除 scheduler。等待 active 结束，等待时间覆盖 BullMQ stall 窗口。
4. 运行 `scripts/drain-legacy-jobs.mjs`，清除 waiting、delayed、failed 和 DLQ 中的旧信封任务。`retryFailedJob` 不得再碰到旧信封。排空后扫描 `PARSING` / `MODERATION` / `EMBEDDING` 且已无对应队列任务的文档：纯文本/问答有重放行，或 FILE/IMAGE 仍有已确认 `storageFileId`，则收回 `QUEUED` 并保留 `activeHoldId`；否则明确失败、释放仍为 `HELD` 的旧冻结，并保留旧版本。新 `api` / `job-worker` / `agent-worker` 全部就绪前保持 queue 和 scheduler 暂停。
5. 部署只接受新信封的版本。Worker 先解析信封；失败时构造仍满足 `JobEnvelopeSchema` 的降级记录并调用现有 `moveToDlq`，再进入 handler 查找。`originalEnvelope` 要求：`traceId` 至少 8 字符，`tenantId` 为 `SYSTEM` 或合法租户，`deliveryId` / `idempotencyKey` 长度 1～128。能读则读，否则填 `invalid_` 前缀占位。错误码 `JOB_ENVELOPE_INVALID`，`retryable=false`。`replayDlqJob` 拒绝重放该错误码。同步把 `JOB_ENVELOPE_INVALID`、`JOB_DELIVERY_CONFLICT`、`JOB_TENANT_MISMATCH` 写入 `packages/shared` 错误码。`packages/redis/src/index.ts` 导出 `job-id.ts`。平台租户重建索引继续跳过并发槽。
6. 确认旧 `job-worker` 已退出、新进程就绪后，恢复 queue 并重新注册 scheduler。再扫描一次仍无对应新任务的 `QUEUED` / `PARSING` / `MODERATION` / `EMBEDDING` 文档。匹配按载荷 `documentId` 和目标版本，不按新 `jobId`。处理中文档按同样口径收回 `QUEUED` 或失败。对仍无任务的 `QUEUED` 文档立即做一次补投，不依赖 120 秒超时和 5 分钟 cron。
7. 开发环境核对：`node scripts/backfill-kb-replay-inputs.mjs` 后执行 `node scripts/drain-legacy-jobs.mjs`。队列中不再有缺 `deliveryId` 的任务；人为放入的坏信封进入 DLQ，不会 `skipped: true`；新投递只出现新 jobId。部署窗口内不得提前恢复旧队列。

自动化门禁扩展 `scripts/constraints/governance.mjs`，必须能抓住当前仓库里的真实旧写法：

- `kb-handlers.ts` 中 `` `${ctx.envelope.idempotencyKey}:delay:${Date.now()}` ``
- `execute.handler.ts` 中先赋给 `retryKey` 的 `` `_requeue_` ``
- 注册表 `sanitizeBullMqJobId(parsed.data.idempotencyKey)` 或 `sanitizeBullMqJobId(...idempotencyKey)`
- 知识库重投门禁，按当前真实函数名扫描：
  - `packages/kb/src/services/kb-management.service.ts` 的 `retryFailedDocument`、`retryTenantDocumentAdmin`
  - `apps/job-worker/src/handlers/kb-handlers.ts` 的补扫路径（当前 `vectorSweep` 内对 `KB_INGEST_DOCUMENT` 的投递）
  - 本地助手 `enqueueIngest`
  规则：若上述重跑/补扫函数直接 `jobQueue.enqueue` 入库任务，函数体内必须先出现 `loadReplayableIngestPayload`。若它们调用 `enqueueIngest`，则 `enqueueIngest` 函数体内必须出现 `loadReplayableIngestPayload`。当前 `retryFailedDocument` 只传 `storageFileId`、且 `enqueueIngest` 不读重放表的写法必须失败并给出文件位置。
- 工作台 `retryLast` 调用 `sendMessage` 时未传入已保存的请求身份，或 `sendMessage` 在重试路径仍 `makeClientKey('msg')`

门禁对上述反例失败并给出文件位置。改完后的代码通过。Q2 基线中 `kb-handlers.ts` 的 2 处旧写法清零。

#### 2.3.7 日志

投递、去重命中、延迟再投、重跑再投、缺输入失败分别打结构化日志，带 `traceId`、`tenantId`、任务类型、业务身份、投递身份。禁止打印纯文本、问答原文、聊天原文。

### 2.4 供评审的代码设计（for review check）

关键类型、jobId 计算、入队冲突、坏信封拒绝、延迟再投、重放读取、Hold 重跑、版本锁、工作台重试和 intake 同键异参，见 [CODE_DESIGN.md](CODE_DESIGN.md)。片段是设计示意，不是已实现代码。

### 2.5 验收观察

| AC | 构造 | 必须观察到的结果 | 清理 |
| -- | ---- | ---------------- | ---- |
| AC-01 | 两租户同一业务键且同一 `deliveryId`，各投同一任务类型 | 两个 Handler 都实际执行。若漏写租户，后投会被去重，本条失败 | 按本次租户删队列键和业务行 |
| AC-02 | 同一物理队列、两种任务名、同一业务键且同一 `deliveryId` | 后投任务实际执行。若漏写任务名，本条失败 | 同上 |
| AC-03 | 同一文档同一版本提交两次，`traceId` 不同，再补扫一次 | 只发布一次，有效入库扣费一次 | 删文档、切片、Hold、重放行 |
| AC-04 | 用契约夹具构造入库任务业务键长度 40 与 128，不要求真实文档 ID 达到 128。占满并发槽连续十次后放行；重建索引同样做一遍 | 每次信封合法，最终只成功一次 | 释放槽并清理 |
| AC-05 | 业务键和投递身份分别为 1、128、129 | 1 和 128 成功，129 入队前拒绝 | 无残留任务 |
| AC-06 | 入库失败且失败任务仍保留，再走 `retryFailedDocument`。另做：失败已释放 Hold 后杀掉 Worker，同一 job 被停滞恢复拉起 | 出现新的实际执行，文档不永久停在 `QUEUED`。停滞恢复不得重放已释放 Hold | 按文档清理 |
| AC-07 | 纯文本和问答失败后重跑；文件类对照 | 可检索内容含原来的独特句子 | 同上 |
| AC-08 | 已有可用旧版本，删除该目标版本重放行后再投 | 明确失败，旧版本仍可检索，无空版本，且未新增 Hold | 同上 |
| AC-09 | 首次任务仍在处理或已发布时补扫；另做首次任务丢失且未发布 | 不二次发布；丢失场景能按原文完成 | 同上 |
| AC-10 | 版本已发布后删除对应队列记录，再投同一业务身份 | 幂等退出，版本、切片、扣费次数不变 | 同上 |
| AC-11 | 服务端已受理，客户端丢弃回包，页面无 `atrn_`，点重试。另做：已受理后把可用积分打到不足或占满并发，再点重试。再做：首次因 429 或积分不足留下占位回执，门禁恢复后用同一 `clientRequestId` 重试 | 已受理场景轮次数不增加，`clientRequestId` 不变，原文只出现一次。积分或并发不足时仍返回原回执。占位回执恢复后必须真正排队一次，不得把占位当成成功 | 删会话和轮次 |
| AC-12 | 用可同时带动作、附件和技能的发送夹具；回包丢失后重试。另用真实 A2UI 入口只带动作的路径做对照 | 仍是原动作，附件、技能、连接器、思考模式和联网模式不变，不新开第二轮 | 同上 |
| AC-13 | 页面已有失败轮次 `atrn_` | 只调用原轮次重试 | 同上 |
| AC-14 | 同一窗口扫描两次；或并发槽满连续重入十次 | 该窗口只执行一次，键长不随次数增加 | 按例行任务清理 |
| AC-15 | 手动触发完成后再次触发；另重放一条死信 | 两次都能再次执行 | 清理测试任务和 DLQ |
| AC-16 | 同一模型异步任务再次轮询或合法 webhook | 新投递能入队，不重复向供应商提交 | 按任务 ID 清理 |
| AC-17 | 首次投递与补扫乱序消费 | 只发布一次 | 按文档清理 |
| AC-18 | 任务 delayed 后停止 Worker，保留 Redis，再拉起 Worker | 仍按原业务身份完成一次 | 清理队列和文档 |
| AC-19 | 同一租户、同一任务类型、同一业务身份，第二次投递带不同关键载荷。知识库另用同一文档同一版本、不同正文做对照。v1 / v2 只证明它们不是同一业务身份 | 不得把第二次当成第一次成功 | 无业务残留 |
| AC-20 | 开发队列放入缺 `deliveryId` 的旧任务，依次执行回填和排空。另放入一条 active 后失联、文档为 `PARSING` 且旧 Hold 仍 `HELD` 的任务。再模拟排空后、新 Worker 上线前不得恢复队列 | 旧任务消失；新投递只出现新 jobId；坏信封进入 DLQ，不会 `skipped: true`。失联在途文档在新进程就绪并再次扫描后能完成一次，且不新增第二笔有效冻结 | 清理测试队列前缀 |
| AC-21 | 两租户删除各自知识库并清理 | 两次都执行，只清本租户 | 按租户清理 |
| AC-22 | 把本轮列出的五种旧写法分别放回夹具 | 门禁失败并指出位置 | 不改生产代码求绿 |
| AC-23 | 上述用例结束后 | 临时租户、文档、会话、队列键、重放行、积分为 0 | 本表即清理口径 |

真机命令必须带 `TEST_DATABASE_URL`、`TEST_RLS_DATABASE_URL`、`TEST_REDIS_URL`。中间件未启动时先报告，不跳过。

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| -------------- | ---- | -------- | -------- |
| 两租户或同队列两任务使用同一业务键 | 后者被静默丢掉 | jobId 纳入租户和任务名 | AC-01、AC-02、AC-21 |
| 失败任务仍在保留窗口，重跑沿用旧投递身份 | 重跑被吞掉 | 重跑使用新投递身份 | AC-06 |
| 失败重跑复用已释放 Hold | 重跑无法结算 | 已释放则换新冻结键 | AC-06、AC-07 |
| 补扫与延迟任务重叠 | 双执行、互相释放 Hold | 版本执行锁，槽成员改为 jobId | AC-09、AC-17 |
| 纯文本或问答重投缺原文 | 空内容覆盖 | 按版本落库，Hold 前失败 | AC-07、AC-08 |
| 排空时原文只在旧载荷里 | 在途文档无法重跑 | 先回填再排空 | AC-20 |
| 坏信封被当成 Cron 模板 | 任务假成功 | Fail-Fast 入 DLQ | AC-20 |
| 工作台重发换新请求键 | 同一句话两轮 | 复用原请求身份和完整快照 | AC-11、AC-12、AC-13 |
| 同请求身份改了正文再提交 | 被误判为同一次成功 | intake 同键异参冲突 | 工作台契约；AC-19 仍按业务身份验收 |

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| ----------------- | -------------- | -------------------------- | ------------------------ |
| 公共队列信封 | 不兼容旧信封 | 缺 `deliveryId` 的在途任务切换后入 DLQ | 先回填和排空，再同时发布 api、job-worker、agent-worker |
| 知识库 HTTP `idempotencyKey` | 请求字段可继续传入 | 服务端忽略该字段 | 前后端可同发 |
| 工作台发送 | 兼容现有字段 | 旧前端重试仍会换新键 | 商家端与 API 同发 |
| 管理端队列页 | 只读展示 jobId | jobId 变为定长哈希 | 不改页面结构 |

回滚：若新版本未消费任何新任务，可恢复旧进程。若已按新规则入队，回滚前同样要排空。

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
| ---- | ------------- | -------------------------- | -------- | ---------------- |
| T1 公共身份契约 | D1 | 新增 `packages/shared/src/job-identity.ts` 与单测；修改 `jobs.ts`、`index.ts` | 无 | 1 与 128 合法，129 拒绝。不引入 `node:crypto`。AC-05 |
| T2 注册表按作用域生成 jobId | D2 D7 D10 | 新增 `packages/redis/src/bullmq/job-id.ts`；修改 `index.ts`、`queue-registry.ts`、`types.ts`、`worker-host.ts`、`errors.ts`、现有 Redis 集成测试 | T1 | 两租户、两任务在同一 `deliveryId` 下实际执行；同投递异参冲突；坏信封入 DLQ。AC-01、AC-02、AC-19、AC-20 |
| T3 重放输入表 | D5 | 新增 `0047_kb_document_replay_inputs.sql`、schema、仓储 | 无 | 真机按版本读回；FORCE RLS；测试数据按租户清理。AC-07、AC-23 |
| T4 知识库投递与消费 | D4 D5 D8 D9 | 修改 kb 服务、handlers、pipeline、并发槽、reindex；生产代码从 `@lingshu/redis` 导入稳定投递身份 | T1 T2 T3 | 重跑走真实入口；缺输入不 Hold；失败重跑和同投递重试都能重新冻结；重叠入库不互相打回 FAILED。AC-03、AC-06～AC-10、AC-17、AC-21 |
| T5 延迟键定长 | D3 | 修改 `kb-handlers.ts`、`proactive/execute.handler.ts` | T1 T2 | 入库和重建索引连续十次满槽后仍执行一次。AC-04、AC-14 |
| T6 其余生产者 | D1 D4 | 修改三处 poll 适配器、webhook、sweep、手动触发与死信重放 | T1 T2 | AC-15、AC-16 |
| T7 工作台重发 | D6 | 修改 controller、`agent.service.ts`、intake、前端与接口测试 | 无 | 丢回包后不新开第二轮；已受理重试在积分或并发不足时仍返回原回执；占位回执在门禁恢复后必须真正排队一次。AC-11～AC-13 |
| T8 门禁与切换 | FR-02 FR-10 | 修改 governance 脚本与基线；新增回填和排空脚本 | T2 T4 T7 | AC-20、AC-22 |
| T9 真机回归与清理 | NFR-01 | 按 §2.5 扩展真机测试 | T2～T8 | AC-18、AC-23 |

实施顺序：T1 → T2 → T3 → T4/T5/T6 → T7 → T8 → T9。
