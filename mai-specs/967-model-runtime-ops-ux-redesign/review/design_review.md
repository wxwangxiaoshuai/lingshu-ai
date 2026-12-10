# 技术方案评审报告：模型网关全链路产品体验与配置流重构（Feature 967）

> 评审对象：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md)（基线 `main@643debd`）
> 有效需求来源：[spec/PRD.md](../spec/PRD.md)（`FR-01` ~ `FR-08`、`BR-01` ~ `BR-07`、`NFR-01` ~ `NFR-04`、`AC-01` ~ `AC-10`）
> 评审日期：2026-12-10 | 评审结论：**有条件通过**

---

## 1. 总体结论与依据

**评审结论：有条件通过（0 个 P0 阻断，4 个 P1 实施前置/修正条件，2 个 P2 建议）**

### 核心肯定项（MVP 契合度与证据核验）

1. **架构边界克制、零过度设计**：严格守住 BR-01 红线，不侵入 `@lingshu/model-runtime` 四层架构与执行引擎，零 DB 表结构变更/迁移，零新增 `@lingshu/ui` 导出，全部复用现有 `StepRail`、`Accordion`（含 `meta` 槽与 WAI-ARIA 键盘导航）、`Drawer size="lg"`（720px）、`adminOps.probeProvider` 与 `PricingService`。
2. **关键后端契约经代码核验成立**：
   - `packages/shared/src/model-runtime.ts:729,886` 已存在 `ProtocolManifestSpec.credentialMode?: 'api_key' | 'aliyun_ak_sk'`，同厂商同认证模式复凭校验具备现成真源；
   - `packages/model-runtime/src/protocols/discovery.ts:57` 的 `probeProviderConnection` 仅消费内存中的 `DecryptedProviderConfig`（无 DB 依赖），无落库草稿探活可直接复用；
   - `apps/api/src/modules/model-gateway/model-gateway.routes.ts:487-745` 全部同步多模态试跑端点已原样返回 `meta`（含 `modelKey`、`latencyMs`、`attempts` 等）与 `billingSummary`，前端仅需补齐 `model-gateway-api.ts` 响应类型即可零后端改造拼装试跑命中摘要。
3. **UI/UX 规范与门禁对齐**：容器选型、单主操作 CTA、表格操作列 `sticky: 'right'` + `variant="text"`、全视图零裸 ID 及 `web-design-guidelines` 离线审计均已纳入方案与 T8 验收。

### 放行条件（满足即可进入实施）

以下 4 项 **P1** 须在对应任务实施中直接落实（无需大改整体架构；负责人：汪小帅 / 实施研发）：

| 条件编号 | 对应任务 | 必须落实内容 | 验证方式 |
| --- | --- | --- | --- |
| P1-1 | T6 | 路由策略候选模型过滤与后端 `saveProfile` 对齐：`ocr` / `moderation` 策略允许勾选了对应兜底能力的 `llm`（VLM）模型入选，且对全部非 `logprobs` 附加能力逐项过滤。 | T6 组件交互验证 + `AC-07` 覆盖 VLM 兜底与附加能力筛选 |
| P1-2 | T2 | `enrichReadableNames` 对运行大盘直连合成键 `'直连指定模型'`（及 `null`）显式跳过查库，返回 `profileArchived: false`，禁止展示「直连指定模型（已归档）」。 | T2 真机集成测试（含 1 条 `profileKey=null` 调用日志断言） |
| P1-3 | T1 / T2 | 将 `packages/db/src/repositories/model-runtime.repository.ts` 纳入 T1，扩展 `modelProviderRepository.createPlatform` 接受可选初始探活字段，保证 `POST /providers` 单次 `INSERT ... RETURNING` 返回 `lastProbeStatus='OK'`。 | T2 真机集成测试断言创建响应 `lastProbeStatus === 'OK'` 且 `lastProbeLatencyMs` 精确落库 |
| P1-4 | T3 / T4 | `parseMultiplierToMarkupBps` 补充 `originalBps` 无损透传保护，并将校验上限对齐后端 `100` 倍（`1_000_000 bps`）或在编辑存量超限值时放行原值，防止阻断 `/billing` 存量规则编辑。 | T3 `pricing-units.test.ts` 边界单测 |

---

## 2. 关键发现详情

### [P1-1] 路由策略候选模型过滤会误杀 VLM 兜底能力（`ocr` / `moderation`）且漏检其余附加能力

- **证据**：
  - `PRD.md` FR-04（第 89 行）明确要求保留 LLM 模型的「文档解析兜底（`ocr`）、内容审核兜底（`moderation`）」视觉大模型兜底能力；
  - 真实后端 `apps/api/src/modules/model-gateway/model-gateway.service.ts:819-830` 的 `saveProfile` 按 `requiredCapabilities` 逐项校验 `asset.capabilities.includes(reqCap)`（`logprobs` 仅告警），并未强限 `asset.modelType === expectedType`；
  - 现有前端 `apps/web-admin/src/pages/llm-gateway/RoutingProfileFormDrawer.tsx:147-151` 仅按 `model.modelType !== expectedType` 拦截且只额外检查了 `vision`；而 `PRD.md` BR-07（第 182 行）亦表述为「候选模型 `modelType` 与主能力大类严格匹配」，`TECH_DESIGN.md` 第 2.3.5 节未明确给出修正后的过滤谓词。
- **触发条件与影响**：
  1. 管理员为「文档解析」或「内容审核」策略配置备选模型时，已标注 `ocr`/`moderation` 兜底能力的视觉大模型（`modelType: 'llm'`）会被下拉框隐藏，导致 FR-04 保留的 VLM 兜底能力无法入链；
  2. 对话策略勾选 `reasoning` / `tool_use` / `structured` 时，若沿用旧逻辑只检 `vision`，下拉框会展示不兼容模型，直到提交保存才被后端 400 驳回。
- **可执行动作**：
  - 在 T6 明确 `compatibleModels` 谓词：
    - 主能力大类为 `ocr` / `moderation` 时，允许 `model.modelType === primaryType || (model.modelType === 'llm' && model.capabilities.includes(primaryType))`（节点卡可附轻量 `视觉兜底` 标签）；
    - 对所有非 `logprobs` 的 `requiredCapabilities`，逐项要求 `model.capabilities.includes(cap)`。

---

### [P1-2] 运行大盘直连模型合成键 `'直连指定模型'` 会被 `enrichReadableNames` 误标为「已归档」

- **证据**：
  - 真实代码 `apps/api/src/modules/model-gateway/model-gateway.service.ts:950` 在聚合 `byProfile` 时对无策略调用使用合成键：`const pk = r.profileKey ?? '直连指定模型';`；
  - `TECH_DESIGN.md` 第 2.3.1 节（第 168 行）与第 2.3.6 节（第 240 行）规定：批量查表未命中的 key 置 `profileArchived: true`，前端为归档项追加 `（已归档）` 后缀。
- **触发条件与影响**：
  - 只要统计窗口内存在任何指定模型直连调用（含管理端直连试跑），大盘「各路由策略用量排行」会将该条渲染为 **`直连指定模型（已归档）`**。
- **可执行动作**：
  - 在 T2 的 `model-gateway-bff.helpers.ts` 中显式豁免 `'直连指定模型'`（及 `null`），不参与 `model_routing_profiles` 查库，直接返回 `{ profileDisplayName: '直连指定模型', profileArchived: false }`。

---

### [P1-3] `createProvider` 写入初始探活状态缺仓储层参数，`toSafeProviderDto` 可能返回过期空值

- **证据**：
  - `TECH_DESIGN.md` 第 2.1.3 节（第 144 行）要求 `POST /providers` 传入 `verifiedProbeLatencyMs` 时同步写入 `lastProbeStatus='OK'`、`lastProbeAt=now`、`lastProbeLatencyMs`；
  - 真实代码 `packages/db/src/repositories/model-runtime.repository.ts:118-154` 的 `modelProviderRepository.createPlatform` 不接受探活结果字段，且同文件第 190-203 行的 `updateProbeResultPlatform` 返回 `Promise<void>`；
  - `TECH_DESIGN.md` 第 5 节 T1 变更清单未包含 `model-runtime.repository.ts`。
- **触发条件与影响**：
  - 若仅在事务中补调 `updateProbeResultPlatform` 却直接将 `createPlatform` 返回值传给 `toSafeProviderDto(created, 0)`，新建响应中 `lastProbeStatus` 仍为 `null`，导致向导/列表状态瞬间不一致。
- **可执行动作**：
  - 将 `packages/db/src/repositories/model-runtime.repository.ts` 纳入 T1，为 `createPlatform` 增加可选 `lastProbeStatus?: 'OK' | 'FAILED'`、`lastProbeAt?: Date`、`lastProbeLatencyMs?: number`，在单次 `INSERT ... RETURNING` 内原子落库并返回完整行。

---

### [P1-4] `pricing-units.ts` 倍率上限与无损回显保护尚未对齐 `/billing` 存量契约

- **证据**：
  - 真实共享契约 `packages/shared/src/catalog-pricing.ts:168` 定义 `markupBps` 范围为 `10_000 ~ 1_000_000`（`1.00 ~ 100.00` 倍），`PlanDiscountBpsMapSchema`（第 189 行）为 `1 ~ 100_000`；
  - `TECH_DESIGN.md` 第 2.4.1 节（第 266-274 行）的 `parseMultiplierToMarkupBps` 上限收紧为 `50` 倍且未像 `parseFoldToDiscountBps` 那样在未改动回显文本时保留 `originalBps`。
- **触发条件与影响**：
  - 若 `/billing` 中存在历史规则 `markupBps > 500_000` 或 `planDiscountBps < 100`，运营打开共享抽屉仅修改备注或其他字段并保存时会被前端拦截。
- **可执行动作**：
  - T3 在 `pricing-units.ts` 中为 `parseMultiplierToMarkupBps` 增加 `originalBps` 未改动透传，并将上限放宽至 `100` 倍（对齐 `1_000_000 bps`），同时在 `pricing-units.test.ts` 补齐存量极值回显单测。

---

### [P2-1] `Button` 组件不存在 `size="xs"` 变体

- **证据**：`TECH_DESIGN.md` 第 2.3.4 节（第 217 行）写 `Button(variant="secondary", size="xs")`，而真实代码 `packages/ui/src/button.tsx:30-35` 仅支持 `sm | md | lg | icon`。
- **可执行动作**：T4 实现倍率快捷选钮时统一使用 `size="sm"`，保持 `@lingshu/ui` 零新增。

### [P2-2] `loadAllModelMetersMap` 固定拉取 500 条计量项的容量观测

- **证据**：`apps/api/src/modules/model-gateway/model-gateway.service.ts:206-209` 以 `pageSize: 500` 拉取全量计量项，本次新增的 `/readiness` 与 `/providers` 均会复用。
- **可执行动作**：当前阶段无需做分页循环过度设计；建议在 `loadAllModelMetersMap` 中当 `res.total > res.items.length` 时输出结构化 `warn` 日志，作为后续扩容触发信号。

---

## 3. 范围裁剪与测试缺口评估

- **本次必须补齐**：上述 P1-1 ~ P1-4 四项契约与边界修正（均在原 T1/T2/T3/T6 内消化，不增加新任务）。
- **可删除或延后**：无明显冗余设计；`modelRoutingProfileRepository` 现有 `listPlatform` 已足够支撑小表批量名称映射，无需额外新增 `findByProfileKeysPlatform`。
- **保持现状**：不修改 `@lingshu/model-runtime` 底层四层架构、不改 DB 表结构、不接入 `realtime_voice` 运行时。
- **业务测试缺口提示**：
  - 方案 T2/T3/T8 已覆盖后端真机 PG + Redis 集成测试、纯函数单测与静态/a11y 门禁；
  - 涉及跨抽屉长链路交互（4 步向导中途关闭后由就绪度条续办、无 `admin.pricing.manage` 分权降级、`/billing` 与 `/llm-gateway` 双页共享配价回归、`保存并试跑` 跨策略/模型上下文切换），建议在实现完成后结合浏览器真机走查验证，若需固化端到端验收清单可由编排者按需安排 `my-create-test-plan`。
