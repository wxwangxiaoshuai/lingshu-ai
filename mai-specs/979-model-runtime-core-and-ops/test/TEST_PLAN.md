# 业务测试计划

[返回需求简报](../BRIEF.md)

## 范围与依据

- **目标 Feature**：`979`（全模态模型执行底座核心、对话/视觉/Jev 决策引擎与运营台 v1；当前 Phase：`draft`，Profile：`standard`）。
- **有效需求来源**：[PRD（v4）](../spec/PRD.md)（`FR-01 ~ FR-18`、`UI-01 ~ UI-02`、`BR-01 ~ BR-13`、`NFR-01 ~ NFR-04`、`COPY-01 ~ COPY-09`、`AC-01 ~ AC-08`）。
- **设计依据**：[TECH_DESIGN.md](../design/TECH_DESIGN.md) 与复评通过的 [design_review.md](../review/design_review.md)（已闭环 F-01 ~ F-05 关键不变量）；管理端交互参照 [静态原型](../spec/prototype/index.html)。
- **本次工作说明**：Feature 979 处于“技术设计复评通过、编码实施前”阶段（`packages/model-runtime` 与 `/llm-gateway` 尚未编码实现）。本次仅完成提测前的业务测试规划：界定应由实施流程新建/补齐的开发测试，并规划覆盖全部 8 项验收标准（AC-01 ~ AC-08）及跨模块高风险不变量的业务端到端、UI、跨层与门禁验收用例；**本次不执行测试、不启动服务、不修改源码**。
- **不在本次验收范围**：Embedding / Reranker / OCR / Moderation（归 978）、异步媒资/语音（归 977）、Agent Worker 挂载与商家端画布、付费小模型路由器实现、BYOK 及观测正文信封加密实现。

## 已有测试覆盖

> 说明：以下“已有测试入口”均基于 979 编码前基线存在，**尚无覆盖 979 新契约的当前有效通过结果**；“实施阶段补齐项”须由开发流程在对应任务（T1–T6）内完成，不重复翻译为自然语言用例。

| 需求 / 业务行为 | 已有测试或入口 | 覆盖范围及结果依据 | 仍需补验的部分 |
|---|---|---|---|
| 共享契约、常量统一与 L3 防逃逸门禁（FR-11, FR-17） | `packages/shared/src/shared.test.ts`、`packages/shared/src/a2ui-hitl-handoff.test.ts`、`packages/shared/src/jobs.test.ts`、`pnpm check:constraints`（[check-constraints.mjs](../../../scripts/check-constraints.mjs)） | 已有基线覆盖旧 `PLATFORM_AUDIT_TENANT_ID`、既有 Job 定义及 U1–U5 UI 门禁；尚无 979 新增 8 个 `MODEL_*` 错误码、2 个网关权限码、L3 规则。 | 实施 T1 更新受影响测试为 `PLATFORM_TENANT_ID` 并新增 L3 门禁正反单测；业务验收执行 **TC-12**。 |
| 985 计价规则、四维计量与 Seed 重建（FR-03, FR-16） | `packages/billing/src/domain/usage-metering.test.ts`、`packages/billing/src/domain/catalog-pricing.test.ts`、`apps/api/src/modules/catalog-pricing/catalog-pricing.pg-redis.integration.test.ts`、`apps/web-admin/src/pages/billing/AdminMarginSimulatorPanel.test.tsx` | 已有基线覆盖 985 计量计价核心与旧两段式 Seed `llm.deepseek-chat`；尚未重建三段式 Seed，也未覆盖原位配价四维缓存进价表单与双接口即时生效。 | 实施 T2/T6 同步更新 Seed 引用与表单组件单测；业务验收执行 **TC-02、TC-03**。 |
| DB 迁移、零物理外键与平台租户口径（FR-10, FR-17, NFR-03） | `packages/db/src/db.test.ts`、`packages/db/src/rls.integration.test.ts` | 已有基线仅覆盖至 `0012` 迁移；尚无 `0013_model_runtime_gateway.sql` 4 张表测试及 `/tenants`、`/overview` 排除 `PLATFORM_TENANT_ID` 专项单测。 | 实施 T2/T5 补充迁移、Repository 与平台租户统计排除单测；业务验收执行 **TC-08**。 |
| `packages/model-runtime` 纯领域算法与安全脱敏（FR-02, FR-05 ~ FR-08） | 无（新包尚未创建） | 无已有覆盖。 | 实施 T3 新建零 I/O 单元测试（2 档分级、参数合并与静默裁剪、4 协议四维 Token 归一化、JSON L1/L2、Logprobs 校准与封顶、PII/密钥脱敏、AES-GCM 加密往返）；业务验收聚焦端到端链路 **TC-03 ~ TC-07、TC-10**。 |
| `packages/model-runtime` 治理管线与真库基准（FR-05 ~ FR-08, NFR-01, NFR-02） | 无（新包尚未创建） | 无已有覆盖。 | 实施 T4 新建真 PG+Redis 集成测试（含 NFR-01 额外延迟 P95 ≤ 30ms 实测基准、Redis 抖动降级、双层超时与 ZSET 租约）；业务验收执行 **TC-03 ~ TC-08、TC-10**。 |
| 980 合规三个真实 LLM Port 与防误替换（FR-09, FR-18） | `packages/compliance/src/compliance.test.ts`、`apps/api/src/modules/compliance/compliance.pg-redis.integration.test.ts` | 已有基线仅验证默认/Mock Port 与旧 `PLATFORM_AUDIT_TENANT_ID`；未覆盖 979 真实 Adapter、`guardMode: 'bypass_for_compliance'` 与 `calibrated === false` 阻断自动替换。 | 实施 T5 更新常量引用并补 980×979 集成测试；业务验收执行 **TC-09**。 |
| 981 观测正文 30 天置空与 180 天清理（FR-08, BR-08） | `apps/job-worker/src/worker-app.pg-redis.integration.test.ts` | 已有基线覆盖 981 Worker 调度与已有定时任务；尚无 `model.invocation-body-purge` 注册与真库清理验证。 | 实施 T5 补齐定时清理集成测试；业务验收执行 **TC-10**。 |
| `@lingshu/ui` 增量组件与管理端运营台（FR-12 ~ FR-16, UI-01, UI-02, NFR-04） | `packages/ui/src/radix-components.test.tsx`、`apps/web-admin/src/App.test.tsx` | 已有基线未含 `ChartDonut`、`DrawerSize` 窄屏降级、共享 `PricingMeterFormDrawer` 及 `/llm-gateway` 3 Tab。 | 实施 T6 补齐 `ChartDonut` 键盘焦点/空态单测、画廊 `registry.ts` 登记、表单单测及 `web-design-guidelines` 离线逐行审计；业务验收执行 **TC-01、TC-02、TC-11**。 |

## 待验业务用例

### TC-01：渠道接入、连通探活与一键同步厂商模型（含幂等去重与降级）

- **关联需求**：[PRD AC-05](../spec/PRD.md#ac-05一键同步厂商模型11-原位配价闭环seed-重建与未配价拦截)（FR-01, FR-03, FR-12, COPY-02 ~ COPY-04, COPY-09, BR-08）
- **前提与数据**：
  - 真实 PG + Redis 已执行 `0013` 迁移与新 Seed；`apps/api` 与 `apps/web-admin` 运行中。
  - 具备 `admin.model_gateway.manage` 的 `platform_admin` 账号。
  - 准备 3 类上游渠道测试目标（本地受控协议 Mock 或测试端点）：① 支持标准 `GET /models` 的 OpenAI/Anthropic/Gemini 渠道；② 凭证错误渠道；③ 对 `/models` 返回 404/405/501 的私有网关渠道。
- **操作步骤**：
  1. 在管理端进入「模型网关 → 渠道与模型 → 模型渠道」，确认空态文案（无渠道时展示 COPY-02）并新增支持标准发现的渠道，填写 API Key 保存。
  2. 检查列表与详情接口响应，确认 API Key 仅返回掩码；点击「测试连通」，分别验证正常渠道与错误凭证渠道的反馈。
  3. 打开正常渠道详情抽屉，点击「从厂商同步模型」，勾选 2 个模型批量导入；修改其中一个模型的人工中文展示名。
  4. 再次点击「从厂商同步模型」，观察列表中已导入模型的状态，并重复提交导入请求。
  5. 新增不支持 `/models` 的私有网关渠道，在渠道详情点击「从厂商同步模型」，随后改用「手动注册模型」完成注册。
- **预期结果**：
  1. 凭证加密落库，所有响应与日志均不出现明文 API Key；写操作记录 `audit_logs` 且 Redis 配置版本号递增。
  2. 连通成功展示 COPY-03（含等宽整数耗时），连通失败展示 COPY-04 及「检查凭证」快捷入口，渠道状态记录最近探活时间与结果。
  3. 批量导入后自动生成符合 `llm.<providerCode>.<modelSlug>`（≤ 64 字符）且只读锁定的自然键；新导入未配价模型标记为「待配价」。
  4. 二次同步时已导入模型显示「已导入」且置灰防重，幂等重复提交不会产生重复记录，且**不覆盖**已修改的人工中文展示名与只读 `modelKey`。
  5. 不支持 `/models` 的渠道优雅展示 COPY-09 提示，不报错卡死，通过手动注册可正常完成建档。
- **验证方式与证据**：AI 浏览器端到端走查 + API 响应与数据库/审计日志核对；留存渠道同步弹窗、COPY-03/04/09 反馈截图与 DB 加密列检查记录。
- **清理**：验收完成后删除测试渠道与测试模型（或在独立测试库重置）。

---

### TC-02：1:1 原位配价即生效、`/billing` 双向联动与未配价/能力/引用拦截

- **关联需求**：[PRD AC-05](../spec/PRD.md#ac-05一键同步厂商模型11-原位配价闭环seed-重建与未配价拦截)（FR-03, FR-04, FR-12, FR-16, UI-02, BR-01, BR-02, BR-10, COPY-05）
- **前提与数据**：
  - 确认旧两段式 Seed `llm.deepseek-chat` 已清除，新三段式初始 Seed（如 `llm.deepseek.deepseek-chat`）已就绪。
  - 存在 1 个未配价模型 M1（含 `chat` 能力、无 `vision` 能力）、1 个已有 `DRAFT` 或 `DISABLED` 计价规则的模型 M2、1 个已配价且被生效路由策略引用的模型 M3。
  - 分别准备具备 `admin.pricing.manage` 与不具备 `admin.pricing.manage` 的管理端测试账号。
- **操作步骤**：
  1. 在「路由策略」尝试将未配价模型 M1 加入面向租户的策略；并尝试将不含 `vision` 能力的模型加入强依赖 `vision` 的策略；另在仅含无 `logprobs` 模型的 Jev 决策策略上执行保存。
  2. 尝试停用被生效策略引用的模型 M3 及其所属渠道。
  3. 在「渠道与模型 → 全部模型」行内点击 M1 的「配置单价」，在原位滑出的计价抽屉填写完整四维单价（含缓存命中进价与缓存写入进价），点击「保存并立即生效」。
  4. 对已有 `DRAFT`/`DISABLED` 规则的模型 M2 原位点击「配置单价」，修改单价并点击「保存并立即生效」。
  5. 切换至 `/billing` 页面，新建 `LLM_TOKEN` 规则观察模型下拉选择器状态；再新建 `FLAT_UNIT` 规则验证原有手工行为。
  6. 使用不含 `admin.pricing.manage` 的账号访问「模型网关」查看配价按钮，并直接请求后端计价写接口。
- **预期结果**：
  1. M1 加入租户路由被拦截并展示 COPY-05 与原位「立即配置单价」入口；缺失 `vision` 能力时禁止保存；Jev 策略全无 `logprobs` 模型时保存给出「将全部降级为普通自评（未校准）」强提示。
  2. 停用被引用模型 M3 或其所属渠道均被拦截并提示先从生效策略移出。
  3. M1 原位保存后直接以 `ACTIVE` 状态落库 985（四维进价完整落库），模型列表实时更新为「已配价」，`modelKey` 保持只读不可改，零页面跳转。
  4. M2 原位抽屉自动回填既有单价，提交后先更新单价再切换状态为 `ACTIVE`，列表同步变为「已配价」。
  5. `/billing` 新建 `LLM_TOKEN` 时仅可从模型资产下拉选择，已配价的 M1/M2 置灰防重，选中后 `meterKey` 自动锁定；`FLAT_UNIT` 保持原有手工填写行为不变。
  6. 无 `admin.pricing.manage` 账号在前端看到配价按钮置灰提示，直调后端计价写接口返回权限拒绝（403）。
- **验证方式与证据**：AI 浏览器走查（`/llm-gateway` 与 `/billing` 双页联动）+ API 鉴权核对；留存原位计价抽屉、COPY-05 拦截与 `/billing` 下拉去重截图。
- **清理**：移出测试策略引用后清理测试模型与计价规则。

---

### TC-03：多协议执行、Prompt 缓存透传、985 四维 Token 映射与跨协议换 Hold 切换

- **关联需求**：[PRD AC-01](../spec/PRD.md#ac-01多协议归一化缓存透传985-四维-token-映射与跨协议无感切换)（FR-02, FR-05, BR-03, BR-11, BR-12）
- **前提与数据**：
  - 普通付费测试租户 T1（具备充足积分）与低余额租户 T2（余额足够主模型但不满足高价备模型）。
  - 同一路由策略下配置跨协议主备模型：主模型 A（Anthropic 或 OpenAI 协议，985 规则设 `freeOnFailure: false`）、备模型 B（另一协议且单价高于 A，985 已 `ACTIVE`）。
- **操作步骤**：
  1. 以租户 T1 发起带 `cacheable: true` 消息块、推理输出与超限 `maxOutputTokens` 及上游不支持采样参数的 `chat.invoke` 请求。
  2. 模拟主模型 A 在无有效输出前返回 `429`（可重试）或超时，触发熔断并自动切换至不同协议的备模型 B，以租户 T1 发起调用。
  3. 保持主模型 A 不可用，以低余额租户 T2 发起相同调用（触发由 A 向更高价备模型 B 的切换）。
  4. 核对上游实际收到的协议报文、985 计量记录、995 积分流水及观测表切换轨迹。
- **预期结果**：
  1. Anthropic 协议正确透传缓存断点；不兼容采样参数被静默裁剪不报错，`maxOutputTokens` 被底座硬顶截断；传给 985 的四维 Token（`inputUncachedTokens` / `inputCachedTokens` / `cacheWriteTokens` / `outputTokens`）无双算，`reasoningTokens` 仅作独立观测不重复加总。
  2. 主模型 A 无输出失败后，以 `forceCancel: true` 成功释放旧 Hold（不受 `freeOnFailure: false` 阻断），并以派生子幂等键按备模型 B 重新 Hold 并跨协议完成推理，上层返回结构零协议差异，最终仅按备模型 B 费率扣费一次。
  3. 租户 T2 在重 Hold 备模型 B 时因余额不足立即终止切换，返回 `BILLING_INSUFFICIENT_CREDITS`，旧 Hold 已释放，零穿仓、零悬挂冻结。
- **验证方式与证据**：真 PG + Redis 集成验收（配本地受控多协议上游 Mock）；保留 995 积分流水、985 计量记录、上游请求抓包与观测表 `fallback_trace_json`。
- **清理**：复位 Redis 熔断键并清理测试租户流水。

---

### TC-04：双调用模式（路由策略 vs 指定模型）与 2 档智能分级单向升档兜底

- **关联需求**：[PRD AC-02](../spec/PRD.md#ac-02双调用模式按路由策略--指定具体模型与-2-档智能分级fast--pro)（FR-04, FR-05, BR-02, BR-13）
- **前提与数据**：
  - 路由策略 `chat.general` 配置为 `auto_tier` 模式：`fast` 档绑已配价模型 F1、`pro` 档绑已配价模型 P1；另存在 1 个未配价或计价已停用的模型 U1。
  - 普通付费测试租户 T1。
- **操作步骤**：
  1. 按路由策略发起调用：分别传 `complexityHint: 'fast'`、`complexityHint: 'pro'`；再不传 `complexityHint`，分别传入普通短文本与含图片/超长文本/多工具/深度思考请求。
  2. 模拟 `fast` 档全部候选（F1）处于熔断 `open` 态，以短文本（本应命中 `fast`）发起调用。
  3. 模拟 `pro` 档全部候选（P1）处于熔断 `open` 态，以 `complexityHint: 'pro'` 发起调用。
  4. 改用指定模型模式 `target: { mode: 'model', modelKey: P1 }` 正常调用；再分别以 `target: { mode: 'model', modelKey: U1 }` 发起调用。
- **预期结果**：
  1. 显式 `complexityHint` 优先命中对应档位；无提示时短文本命中 `fast`（F1）、图片/超长/多工具/深度思考命中 `pro`（P1）；每次调用均在 Hold 之前确定真实 `modelKey`，计费模型与实际执行模型 100% 一致，观测记录 `resolved_tier` 与 `tier_decision_source`。
  2. `fast` 档全熔断时自动升档至 `pro` 档（P1）兜底，按 P1 费率重新 Hold 计费，观测记录跨档切换轨迹。
  3. `pro` 档全熔断时**严禁静默降档至 `fast`**，直接返回 `MODEL_CIRCUIT_OPEN`（或 `MODEL_PROVIDER_UNAVAILABLE`），释放并发槽且无扣费。
  4. 指定已配价模型 P1 同样完整经过限流、门禁、Hold/Commit 与观测闭环；指定未配价/计价停用模型 U1 被拦截返回 `MODEL_METER_INACTIVE`。
- **验证方式与证据**：真 PG + Redis 集成验收；核对观测表 `call_mode`、`resolved_tier`、`tier_decision_source`、`model_key` 与 995 积分流水。
- **清理**：复位 Redis 熔断态。

---

### TC-05：Chat 结构化输出（JSON 三级修复 L1/L2/L3 累加计费与失败结算）与 Tool 参数归一化

- **关联需求**：[PRD AC-03](../spec/PRD.md#ac-03chatinvoke--chatstream-结构化输出json-三级修复与-tool-参数归一化)（FR-06, BR-06；对齐 [design_review.md F-01](../review/design_review.md)）
- **前提与数据**：
  - 普通付费测试租户 T1；主模型配置 985 规则分别测试 `freeOnFailure: false` 与 `freeOnFailure: true` 两种计价策略。
  - 上游可控响应分别模拟：① 带 Markdown 围栏与前后噪声的合法 JSON（触发 L1）；② 带尾逗号/单引号/未闭合括号的 JSON（触发 L2）；③ 缺必填字段 JSON，二次纠错返回合规 JSON（触发 L3 成功）；④ 首次与 L3 二次纠错均不符合 Zod Schema（L3 失败）；⑤ Tool 调用参数含字符串数字（如 `"42"`）与多余空键。
- **操作步骤**：
  1. 携带 Zod `outputSchema` 依次触发上述 ①②③ 场景调用 `chat.invoke`。
  2. 在 `freeOnFailure: false` 与 `freeOnFailure: true` 两种配置下，分别触发场景 ④（L3 仍失败）。
  3. 携带 Tool Zod Schema 触发场景 ⑤ 调用 `chat.invoke`。
- **预期结果**：
  1. 场景 ①②③ 均返回通过 Schema 校验的强类型对象 `T`，观测记录对应 `json_repair_level`（`L1` / `L2` / `L3`）；其中场景 ③ 将首次与 L3 二次调用的四维 Token **累加后**统一 `settleCommit` 并记入同一观测记录。
  2. 场景 ④ 抛出 `MODEL_STRUCTURED_OUTPUT_FAILED`；当 `freeOnFailure: false` 时按两次调用累加的真实四维 Token 完成 `settleCommit`，当 `freeOnFailure: true` 时执行 `releaseHold` 免扣费，且不留悬挂 Hold。
  3. 场景 ⑤ 自动清洗空键并将弱类型参数归一化为 Schema 要求的类型后返回合法 `toolCalls`。
- **验证方式与证据**：真 PG + Redis 集成验收；核对返回对象、995 实扣积分与观测表 `json_repair_level` 及四维 Token 总和。

---

### TC-06：流式推理（`chat.stream`）、首字后禁切备模型与主动 Abort 三分支清理

- **关联需求**：[PRD AC-03](../spec/PRD.md#ac-03chatinvoke--chatstream-结构化输出json-三级修复与-tool-参数归一化)、[PRD AC-06](../spec/PRD.md#ac-06复用-tn_platformcost_only6-层可靠性与主动-abort-释放)（FR-05, FR-06, BR-06, NFR-02；对齐 [design_review.md F-01、F-02](../review/design_review.md)）
- **前提与数据**：
  - 普通付费测试租户 T1；策略配置主模型 A 与备模型 B，设定明确的 `attemptTimeoutMs` 与 `totalTimeoutMs`。
  - 可控流式上游模拟：① 正常流式结构化 JSON 分片输出；② 首字输出前报错；③ 吐出首字后流中途断连报错；④ 主动触发 `AbortSignal` 的三分支（零输出中断 / 有输出且上游返 usage 中断 / 有输出但无 usage 中断，后者分别覆盖 `freeOnFailure: true` 与 `false`）。
- **操作步骤**：
  1. 携带 `outputSchema` 调用 `chat.stream`，消费完整分片流。
  2. 分别在“首字输出前故障”与“吐出首字后中途断连”两种场景下调用 `chat.stream`。
  3. 在流式调用过程中，分别于零输出前、有输出且有 usage、有输出无 usage 三个时机触发 `AbortSignal`（以及模拟客户端断开 SSE 连接）。
  4. 检查 Redis ZSET 并发槽位、995 Hold 状态与最终结算流水。
- **预期结果**：
  1. 正常流式结构化持续增量吐出 `partialObject`，流尾经 L1/L2 校验输出最终强类型 `object`。
  2. 首字输出前故障允许自动切换备模型 B 完成流式响应；**一旦已吐出首个内容分片，严禁切换备模型**（防止拼接两段不同模型文本），直接终止并按已产出规则结算/释放。
  3. 主动 Abort 或客户端断连立即中止上游连接、释放 Redis ZSET 并发槽位，且 Hold 严格按 BR-06 三分支闭环：① 零输出以 `forceCancel: true` 释放免扣；② 有输出有 usage 按真实四维 Token `settleCommit`；③ 有输出无 usage 时按 `freeOnFailure` 决定免扣或保守估算 `settleCommit`。
- **验证方式与证据**：真 PG + Redis 集成验收 + SSE 断连测试；核对 Redis 并发 ZSET 归零、995 Hold 无悬挂及结算明细。

---

### TC-07：Jev 轻量决策引擎（`choice` / `noul` / `score`）校准概率与降级封顶

- **关联需求**：[PRD AC-04](../spec/PRD.md#ac-04jev-轻量决策引擎校准概率与无-logprobs-降级)（FR-07, BR-07）
- **前提与数据**：
  - 模型 A（具备 `logprobs` 能力且上游返回有效 `topLogprobs`）；模型 B（不具备 `logprobs` 能力，或虽声明支持但上游未返回 `topLogprobs`）。
- **操作步骤**：
  1. 分别针对模型 A 与模型 B 发起 `jev.choice`（多选一）、`jev.noul`（是非判断）、`jev.score`（区间打分）三类调用。
  2. 检查每次调用返回结果与观测表中 `jev_calibrated` 字段。
- **预期结果**：
  1. 模型 A 基于 `logprobs` 返回归一化 bps 概率分布（各候选 bps 和为 `10000`）与 `calibrated: true`，观测记录 `jev_calibrated = true`。
  2. 模型 B 自动无缝降级为 `chat.invoke` 结构化输出，置信度被强制封顶（`≤ 8000 bps`），显式返回 `calibrated: false` 与降级原因，观测记录 `jev_calibrated = false`。
- **验证方式与证据**：集成验收；核对返回载荷与观测记录。

---

### TC-08：三池限流隔离、防 0 分预估、平台租户 `tn_platform` 与商业统计口径隔离

- **关联需求**：[PRD AC-06](../spec/PRD.md#ac-06复用-tn_platformcost_only6-层可靠性与主动-abort-释放)（FR-05, FR-10, FR-17, BR-03, BR-04, BR-05）
- **前提与数据**：
  - 体验/轻量版租户（`standard` 池）、专业/企业版租户（`priority` 池）与平台租户 `PLATFORM_TENANT_ID = 'tn_platform'`（`platform` 池）。
  - 1 个已配价模型 M1、1 个未配价模型 M2。
- **操作步骤**：
  1. 使用极短输入（如 1–2 个字符的 Jev 判定）以普通付费租户发起调用，验证 985 预估 Hold 是否正常。
  2. 压满某测试租户的并发上限或 RPM/TPM 限额，观察超限调用结果，同时确认不同资源池租户不受跨池阻塞。
  3. 以 `tn_platform` 分别调用已配价模型 M1 与未配价模型 M2。
  4. 在管理端或通过 API 查询 `/tenants` 商家列表与 `/overview` 平台商业概览统计，检查是否包含 `tn_platform`；并在全仓确认不存在 `PLATFORM_AUDIT_TENANT_ID` 残留。
- **预期结果**：
  1. 极短输入按 `maxOutputTokens` 下限保守预估，不触发 985 0 分 `422` 报错，正常完成 Hold 与 Commit。
  2. 超限请求快速返回 `MODEL_RATE_LIMITED`（`retryable: true`），不产生无效 Hold；不同资源池隔离互不挤占。
  3. `tn_platform` 全程走 `COST_ONLY`（跳过 995 积分扣减）：调用 M1 准确记录 `cost_cny_micros`（仅匹配 985 `ACTIVE` 规则），调用 M2 记录 `cost_cny_micros = 0` 且标 `cost_unpriced = true`（界面显示 COPY-08）。
  4. `/tenants` 商家列表与 `/overview` 商业指标均严格排除 `tn_platform`。
- **验证方式与证据**：真 PG + Redis 集成验收 + 管理端 API/页面口径核对。
- **清理**：清理测试限流键与测试调用记录。

---

### TC-09：`packages/compliance` 三个真实 LLM Port 闭环与未校准防误替换

- **关联需求**：[PRD AC-07](../spec/PRD.md#ac-07packagescompliance-三个真实-llm-port-闭环与未校准防误替换验证)（FR-09, FR-18, BR-07, BR-09）
- **前提与数据**：
  - 980 合规服务注入基于 979 `model-runtime` 的 3 个真实 Adapter，对应内置策略 `compliance.rewrite`、`compliance.semantic_review`、`compliance.candidate_scorer` 均已绑定可用模型。
  - 存在租户现役静态词库及待晋升改写候选词。
- **操作步骤**：
  1. 以普通租户触发 Tier 2 合规改写与深度语义复核，核对模型执行过程与最终返回结果。
  2. 触发词库进化候选对比打分，分别在 `compliance.candidate_scorer` 命中支持 `logprobs` 模型（返回 `calibrated: true` 且领先达标）与不支持 `logprobs` 模型（返回 `calibrated: false`）两种条件下运行晋升裁决。
- **预期结果**：
  1. 合规改写与深度语义复核携带业务租户上下文与 `guardMode: 'bypass_for_compliance'`，无合规门禁递归死循环，输出经 980 二次 DFA 复检后返回，且租户积分正常计量扣减。
  2. 词库进化打分使用 `tn_platform`（`COST_ONLY`）调用 Jev 原语；当 `calibrated === true` 且满足领先阈值时允许按既定规则晋升，当 `calibrated === false` 时 **980 裁决器拒绝自动替换租户现役静态词**（保留候选记录供人工审阅）。
- **验证方式与证据**：980 × 979 跨模块真库集成验收；核对观测记录 `tenant_id`、`profile_key`、`jev_calibrated` 及租户静态词表变更记录。

---

### TC-10：脱敏观测、弱依赖异步降级与 30 天正文置空 / 180 天记录清理

- **关联需求**：[PRD AC-06](../spec/PRD.md#ac-06复用-tn_platformcost_only6-层可靠性与主动-abort-释放)、[PRD AC-08](../spec/PRD.md#ac-08脱敏观测全仓-l3-门禁与-3-tab-管理端可访问性审计)（FR-08, BR-08, NFR-02, NFR-03）
- **前提与数据**：
  - 构造包含模拟 `sk-` API Key、`Bearer` Token、11 位手机号、18 位身份证号及 VLM Base64 图像的请求/响应负载。
  - 在测试库构造 3 条不同时间点的观测记录：R1（5 天前）、R2（31 天前，未清理正文）、R3（181 天前）。
- **操作步骤**：
  1. 发起携带上述敏感信息与图像数据的模型调用，检查 `model_invocation_logs` 落库结果、`GET /api/v1/admin/model-gateway/invocations` 列表接口响应、`GET /invocations/:id` 详情响应及服务端 `pino` 日志输出。
  2. 注入观测表写入异常（模拟观测 DB 写入失败），再次发起正常模型调用。
  3. 触发 981 `model.invocation-body-purge` 定时清理任务，检查 R1、R2、R3 清理后的数据库状态。
- **预期结果**：
  1. 观测表正文中的密钥与高敏 PII 均被替换为 `[REDACTED]`，Base64 图像替换为 COS 引用/摘要；列表接口**不返回**正文大字段；详情接口仅返回脱敏摘要；`pino` 日志零密钥、零请求/响应原文。
  2. 观测表写入异常时仅输出告警日志，**主推理业务正常返回成功结果**且计费结算不受影响。
  3. 清理任务执行后：R1 完整保留；R2 的 `redacted_request_body` / `redacted_response_body` 被置空且写入 `body_purged_at`，但其结构化指标、四维 Token 与 `cost_cny_micros` 完整保留；R3 整行被删除。
- **验证方式与证据**：真 PG + 981 Worker 集成验收 + 日志审计；保留 DB 查询前后对照与 `pino` 日志采样。
- **清理**：删除测试观测记录。

---

### TC-11：管理端「模型网关」3 Tab 运营台、720px 上下文试跑抽屉与零黑话/权限/a11y 验收

- **关联需求**：[PRD AC-05](../spec/PRD.md#ac-05一键同步厂商模型11-原位配价闭环seed-重建与未配价拦截)、[PRD AC-08](../spec/PRD.md#ac-08脱敏观测全仓-l3-门禁与-3-tab-管理端可访问性审计)（FR-12 ~ FR-15, UI-01, BR-10, NFR-04, COPY-01, COPY-06 ~ COPY-08）
- **前提与数据**：
  - `apps/api` 与 `apps/web-admin` 运行中；准备 `platform_admin` 账号及仅具 `admin.model_gateway.read` 的只读测试账号。
  - 库中已有商家与 `tn_platform` 混合调用观测记录、4 条系统内置策略、至少 1 条自定义策略（含 1 个处于熔断态主通道以便验证一键恢复）。
- **操作步骤**：
  1. 登录管理端，从左侧导航进入「模型网关」（`/llm-gateway`），验证默认首屏「运行纵览」Tab：切换时间范围与流量来源（全部 / 仅商家 / 仅平台内部），切换模型分布环形图维度（按调用量 / 按采购成本），点击调用明细行打开 640px 详情抽屉。
  2. 切换至「路由策略」Tab：验证系统内置策略无删除入口、自定义策略支持新建/编辑（切换固定主备与智能分级 2 档编排）及二次确认弹窗删除；对熔断策略点击「一键恢复主通道」。
  3. 分别在模型行与路由策略行点击「试跑 / 测试策略」唤起 720px 试跑抽屉：验证自动锁定对象，依次测试流式对话与思考、点击「停止生成」（COPY-07）、以及智能判定（核对概率条与 COPY-06 校准/未校准徽标），并试跑未配价模型核对 COPY-08。
  4. 切换窄屏视口（如 768px / 390px）检查 560/640/720px 抽屉自适应满宽降级与宽表横向滚动；使用仅 `admin.model_gateway.read` 账号访问，确认写入口隐藏/禁用；通览全部页面检查零紫色、零技术黑话（不出现 `Fallback`/`Jev`/`VLM`/`logprobs`/`Flash`/`Pro`/`profileKey`/`providerCode`/`meterKey`/`LLM_TOKEN`/`tnt_*`）。
- **预期结果**：
  1. 导航标题为 COPY-01，3 个一级 Tab 布局与原型一致；运行纵览 4 格指标胶囊、3 组零紫色图表与明细表数据联动正确，详情抽屉以中文步骤轨展示切换轨迹与脱敏摘要（原始技术报文默认折叠）。
  2. 系统策略不可删，自定义策略增删改与二次确认（非浏览器原生 `window.confirm`）正常；一键恢复主通道后熔断态实时清除并写审计日志。
  3. 720px 试跑抽屉锁定对象准确，强制走 `tn_platform` 不扣商家积分；SSE 流式输出平滑，点击「停止生成」触发中断并反馈 COPY-07；智能判定展示概率条与 COPY-06；未配价模型展示 COPY-08。
  4. 窄屏抽屉满宽无横向溢出，只读账号无法执行写操作；全页面 100% 业务中文、零紫色、无原生控件违规，离线 `web-design-guidelines` 逐行审计 P0/P1 为 `0`。
- **验证方式与证据**：AI 浏览器全流程走查（桌面 + 窄屏）+ 控制台/网络检查 + `web-design-guidelines` 审计报告；留存 3 Tab、策略编排抽屉、720px 试跑抽屉与详情抽屉截图。
- **清理**：删除验收期间新建的自定义策略。

---

### TC-12：全仓 L3 防直连模型逃逸静态门禁与工程约束校验

- **关联需求**：[PRD AC-08](../spec/PRD.md#ac-08脱敏观测全仓-l3-门禁与-3-tab-管理端可访问性审计)（FR-11, NFR-03, NFR-04；对齐 [design_review.md F-04](../review/design_review.md)）
- **前提与数据**：
  - 979 全量代码实施完成，工作区干净。
- **操作步骤**：
  1. 在干净工作区执行 `pnpm check:constraints`、`pnpm typecheck` 与 `pnpm test`。
  2. 分别构造 3 类违规负样本验证门禁拦截能力（验证后立即还原）：① 在 `apps/api` 任意 `.ts` 文件引入 `openai` 或 `@ai-sdk/openai`；② 在 `apps/api` 源码中硬编码主流模型厂商 API 域名；③ 在非 `packages/model-runtime` 包的 `package.json` 添加 `ai` 或 `@anthropic-ai/sdk` 依赖声明。
- **预期结果**：
  1. 干净工作区下 `pnpm check:constraints`（含 L3 防逃逸、零物理外键与 U1–U5 UI 门禁）退出码为 `0`；`packages/model-runtime` 内部合法引入协议 SDK 不被误报。
  2. 上述 3 类违规负样本均被 `pnpm check:constraints` 准确阻断（非 0 退出码）并输出清晰定位信息。
- **验证方式与证据**：命令执行输出日志（记录命令、cwd、退出码与正反样本拦截输出）。
- **清理**：撤销 3 类临时负样本改动并确认 `git status` 无残留。

## 待确认与补齐事项

### 待确认的验收口径与环境准备
1. **外部厂商真网冒烟策略**：TC-01、TC-03 ~ TC-07 的确定性异常/协议分支以本地受控多协议 Mock 服务器验收；是否额外在提测验收阶段接入至少 1 个真实厂商测试 API Key（如 DeepSeek 或阿里云百炼）做 1 轮真网探活、同步与对话冒烟，待确认。
2. **只读 / 无定价权限测试账号来源**：TC-02 与 TC-11 需要“仅具 `admin.model_gateway.read`”和“具 `admin.model_gateway.manage` 但无 `admin.pricing.manage`”两个权限边界场景，待确认是否通过验收脚本临时构造角色/Token 或由 `admin:seed` 补充测试账号。
3. **30/180 天清理任务的测试数据构造方式**：TC-10 需在测试库通过 SQL 回拨 `created_at` 构造 31 天 / 181 天观测记录后手动触发 `model.invocation-body-purge`，待确认测试环境允许该方式执行。

### 实施阶段必须补齐的开发测试缺口（交开发流程）
- **T1**：更新 `packages/shared/src/a2ui-hitl-handoff.test.ts` 与 `apps/api/src/modules/compliance/compliance.pg-redis.integration.test.ts` 中的 `PLATFORM_AUDIT_TENANT_ID` → `PLATFORM_TENANT_ID`；补充 L3 门禁覆盖源码 import、厂商域名与 `package.json` 依赖声明的单测。
- **T2**：新增 `0013_model_runtime_gateway.sql` 迁移与 Repository 测试；更新 `packages/billing/src/domain/usage-metering.test.ts`、`apps/api/src/modules/catalog-pricing/catalog-pricing.pg-redis.integration.test.ts`、`apps/web-admin/src/pages/billing/AdminMarginSimulatorPanel.test.tsx` 适配三段式新 Seed。
- **T3**：新建 `packages/model-runtime` 零 I/O 纯函数全量单测（分级规则、参数三层合并与裁剪、4 协议四维 Token 归一化、JSON L1/L2、Logprobs 校准与降级封顶、PII/密钥脱敏、AES-256-GCM 加密与 `prod` Fail-Fast）。
- **T4**：新建 `packages/model-runtime` 真 PG + Redis 集成测试，含 **NFR-01（路由解析 + 分级 + 限流 + Hold 额外延迟 P95 ≤ 30ms）实测基准**、Redis 抖动降级与并发租约自愈测试。
- **T5**：补充 980 × 979 跨模块集成测试、981 `model.invocation-body-purge` 真库清理测试、`/tenants` 与 `/overview` 排除 `PLATFORM_TENANT_ID` 单测，以及 `/api/v1/admin/model-gateway/*` 接口集成测试。
- **T6**：补充 `packages/ui` `ChartDonut` 键盘焦点/空态单测与画廊 `registry.ts` 登记、`DrawerSize` 窄屏测试、共享 `PricingMeterFormDrawer` 单测，并产出 `web-design-guidelines` 离线逐行审计零 P0/P1 报告。

### 执行前置条件
- **真实中间件**：本地或测试环境已启动真实 PostgreSQL 16 与 Redis 7（严禁使用内存假库替代），并执行 `pnpm db:migrate`（含 `0013`）与新 Seed。
- **运行配置**：已配置 `MODEL_CREDENTIAL_SECRET`（验证 `NODE_ENV=production` 缺失/< 32 字节 Fail-Fast 另行单测验证）；`apps/api`、`apps/web-admin` 与 `apps/job-worker` 可正常启动。
- **验收隔离与清理**：所有验收测试使用独立测试租户与测试渠道前缀，验收结束后清理测试渠道/模型/自定义策略及 Redis 熔断/限流键，不影响基础 Seed。
