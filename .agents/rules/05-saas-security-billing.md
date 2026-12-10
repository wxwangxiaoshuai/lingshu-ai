# 多租户安全、双账本计费与 AI 韧性规范（05-saas-security-billing）

> 适用场景：租户/鉴权、订阅计费、Agent Worker、异步队列与合规闸门开发。

## 1. 多租户绝对隔离

- 所有请求/Worker/Job 执行前必须构造不可变的 `TenantContext（tenantId, storeId, userId, entitlements）`，严禁业务函数绕过上下文直接透传裸 `tenantId` 字符串做特权查询。
- **管理端与商家端接口入口完全隔离**（详见 `01-architecture.md`）：严禁两端复用同一接口路径；两端必须区分接口入口，以便独立实施认证体系、权限校验、审计日志、限流、访问控制等安全策略，底层业务实现可复用。
- Redis Key 强制统一命名空间：`ls:{tenantId}:{module}:{entity}:{id}`；平台级全局 Key 显式使用 `ls:sys:{module}:{key}`，防止多租户缓存串数。
- 对象存储路径强制按租户物理隔离：`tenants/{tenantId}/{bizDomain}/{bizScene}/{yyyyMM}/{fileId}.{ext}`（经 `CosPaths.tenantObject` 构造），前端访问仅签发短时临时签名 URL（Presigned URL）。

## 2. 双账本计费与幂等防穿仓

- 算力积分（多 Bucket 优先级扣减）与通讯余额（独立实名账户）严格分离，严禁混扣。
- 所有扣费/入账/充值/Hold/Commit/Release/支付回调/线索交接/BullMQ 任务必须携带全局唯一的 `idempotency_key`，重放请求返回原结果，绝不重复扣费或重复发单。
- LLM 与高消耗工具调用必须先经 `metering-guard`（Redis Lua 原子预冻结 `Hold`），结束后按实耗 `Commit` 并退还差额 `Release`；超时未结算的 Hold 由 `job-worker` 定时回收。
- **逾额预校验最前置铁律（Fail-Fast Quota/Credit Pre-Check）**：凡前置检查链涉及积分余额、套餐配额、并发/次数软上限或单轮预算（`maxRunCredits`）等逾额预校验时，**逾额预校验必须排在所有交互式门禁（HITL 审批、OAuth 挂起授权）与外部 I/O 之前**。推荐采用「两段式」设计：① 最前置执行**只读逾额预检**（检查可用余额/剩余配额/预算余量，不足时立即拦截并返回标准引导，如复用 `credit_insufficient` 强事务卡，绝不让用户先审批/授权完再报余额不足造成二次打断）；② 待所有审批与授权放行后、真实执行前再执行原子预冻结（`Hold`），避免挂起等待期间长期锁占额度。
- **复合业务聚合结算唯一口径（978 `settleAggregatedCommit` 铁律，禁止偏移）**：对于 `kb.ingest` 等多子调用复合业务，父业务 `meterKey`（如 `kb.ingest` 3 点/页）**仅作为 `estimateAndHold` 的保守预冻结基线**；所有下游子调用（OCR、VLM `chat.invoke`、Moderation、Embedding 等）必须透传 `billingContext: { mode: 'AGGREGATE_TO_PARENT', parentBizKey, parentHoldId }` 走 `AGGREGATED_SUB_CALL`（子调用不独立扣分，各自按模型费率核算 `points` 与 `costCnyMicros`）；终态严格按全部子调用实算之和 `actualPoints = sum(subCall.points)` 与 `costCnyMicros = sum(subCall.costCnyMicros)` 调用 `meteringService.settleAggregatedCommit` 单笔多退少补（`breakdown` 加总必须与 `actualPoints`/`costCnyMicros` 100% 相等，零误差），**严禁改为父级固定单价覆盖子调用实算之和**。

## 3. 外部调用韧性与合规前置

- 所有模型调用、第三方 API、探针请求必须显式配置 **Timeout、最大重试次数（含指数退避）与熔断/降级策略**；Agent Loop 必须配置最大步数与单次预算上限，防止死循环刷爆成本。
- 所有对外发布内容、私域外发话术、外呼脚本在执行前必须强制经过 `compliance-guard`（广告法/平台违禁词 + 合规时段 + AI 标识策略），**禁止提供绕过合规闸门的后门开关**（仅合规引擎内部调用模型做改写/复核时可显式声明跳过输出合规复检，防死循环）。

## 4. 统一模型执行底座（`packages/model-runtime`）、防逃逸与 Jev 决策模型

- **全仓统一入口与防直连逃逸约束**：
  - 平台所有模型调用（文本/思考/VLM/Jev 决策/向量/重排/OCR/审核/AIGC 媒资/语音）必须统一经由 `packages/model-runtime` 执行，计费（`Hold/Commit/Release`）、限流、熔断 Fallback、输入输出门禁与脱敏观测均内建于该层。
  - **严禁业务代码直连外部模型厂商或直接 import 底层模型 SDK（如 `@ai-sdk/*`、`openai`）**，由 L3 静态门禁强制拦截。
  - **所有 Agent（无论再小）统一经自研 `@lingshu/agent-runtime` 执行**，禁止业务模块自行拼装模型循环；仅纯无状态单次原子推理（如合规改写/复核、Jev 决策打分、单次 GEO 探针）可经窄 Port 直接调用 `packages/model-runtime`。
- **通用接口命名范式**：LLM Chat 原语遵循业内通用命名（`invoke` / `stream` / `invokeStructured`），各模态按能力族暴露强类型 Facade（`chat` / `decision` / `embedding` / `rerank` / `ocr` / `moderation` / `media` / `speech`）。
- **Jev 决策模型（System 1 轻量决策与打分模型）**：
  - **概念定位**：指以 TypeSafe Jev（及同类 System 1 判别式决策模型，如 Decisions API、OpenJev 等）为代表的**非文本生成型快速决策与打分模型**。不同于逐字自回归生成的 LLM（System 2），Jev 通过单次前向传播在限定输出空间上直接返回**类型安全、经过概率校准（Calibrated Probabilities）的决策结果**，具备极低延迟（70–500ms）、极低成本与零格式幻觉特性。
  - **三大标准决策原语**（对应 `model-runtime` 的 `decision` 能力族，支撑策略分类、轻量决策、合规复核、候选词打分、意图/模型路由与风险评级）：
    - `Choice`（多选分类/路由）：给定上下文 `state` 与无序候选标签集，返回选中项、完整概率分布与校准置信度；
    - `Noul`（是非布尔判断）：给定 `state` 与单一命题，返回成立概率 $P(\text{yes}) \in [0, 1]$（适用于护栏触发、合规判定、通用性判断）；
    - `Score`（有序评级/打分）：给定 `state` 与有序等级量表，返回离散概率分布、期望得分/等级与置信度（适用于线索意向打分、风险分级、候选质量对比）。
  - **兼容降级约定**：当未配置原生 Jev 供应商时，`packages/model-runtime` 通过轻量 LLM 的 `logprobs` 或受控结构化输出适配实现同构的 `Choice / Noul / Score` 契约，对上层业务完全透明。
