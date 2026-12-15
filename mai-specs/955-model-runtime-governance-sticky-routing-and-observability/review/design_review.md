# 955 技术方案评审报告（Design Review）

> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) & [CODE_DESIGN.md](../design/CODE_DESIGN.md)（同步复核 [TECH_DESIGN.html](../design/TECH_DESIGN.html)） | 有效需求来源：[PRD.md](../spec/PRD.md) | 核验代码基线：`main` @ `fd3c249` | 复评日期：2026-12-15

[返回需求简报](../BRIEF.md) · [查看技术方案](../design/TECH_DESIGN.md) · [查看代码设计附录](../design/CODE_DESIGN.md)

---

## 1. 总体结论

- **评审结论**：**通过**（首轮发现的 **3 项 P0 阻断问题**与 **3 项 P1 重要问题**已全部闭环修复并通过代码基线复核；保留 **2 项非阻断 P2 建议**供实施期按需顺手清理）
- **复评依据**：
  - **架构与硬约束合拍**：共享漂移巡检执行器已下沉至 `packages/model-runtime/src/core/drift-sweep.ts` 并通过 `modelRuntime.adminOps.sweepModelDrifts` 暴露，`apps/api` 与 `apps/job-worker` 仅做薄封装，彻底消除跨 `apps/*` 引用违例（P0-1）；
  - **防误报与计费自洽**：`unified-discovery.ts` 扩展了结构化状态码、8s 超时参数与 `contextWindowTokens`，`evaluateDomainAssetDrifts` 按 `modelType` 能力域隔离判定，消除了多域渠道单域失败误报 `UPSTREAM_MISSING` 风险（P0-2）；经负责人确认采用 **P0-3 方案 A**，收紧灰度目标模型（含纯白名单）均须已配价，与运行期 `SKIPPED_UNPRICED` 逻辑 100% 自洽；
  - **观测口径、运行时装配与 UI 门禁完备**：新增 `tier_decision_latency_ms` 列在单条大盘 SQL 中精准聚合 `jevObservability.p95LatencyMs`（P1-1）；`createModelRuntime` 默认装配 `stickyStore` 与 `jevComplexityRouter`，且 `CODE_DESIGN.md` 类型与签名已对齐真实 `ResolvedModelCandidate.modelKey` 与 `capabilities/jev.ts` 的 `winnerKey`（P1-2）；前置明确扩展 `@lingshu/ui` `Combobox` 远程搜索与 `SelectOption.description` 双行渲染并同步画廊（P1-3），满足门禁 U4/U5。
  - **可进入编码实施阶段**（T1 → T6）。

---

## 2. 需求、设计与验证覆盖核查（复评版）

| 需求 / AC | 方案落点 | 复评状态 | 核验说明 |
| --- | --- | --- | --- |
| FR-01 / AC-01（会话粘滞） | `redis-sticky-store.ts`、`candidate-planner.ts`、`index.ts`、`runtime/stream-pipeline.ts` | **通过** | 已明确 `createModelRuntime` 默认装配 `stickyStore`，50ms 竞态保护 fail-open，覆盖三处运行时入口 |
| FR-02 / CHG-01 / CHG-03 / AC-02（Canary 灰度） | `canary-router.ts`、`validateCanaryBusinessRules`、`model-policy-impact.ts` | **通过** | 采用方案 A 收紧配价门槛，与运行期 `SKIPPED_UNPRICED` 完全一致；白名单+FNV-1a 分桶与自动回退逻辑闭环 |
| FR-03 / FR-07 / CHG-02 / AC-03（上游漂移巡检） | `unified-discovery.ts`、`drift-detector.ts`、`drift-sweep.ts`、`adminOps.sweepModelDrifts`、`model-drift-sweep.job.ts` | **通过** | 下沉 `packages/model-runtime` 消除跨应用依赖；结构化域状态 + `contextWindowTokens` + 按 `modelType` 域隔离判定防误报 |
| FR-04 / AC-04（JEV 语义分流） | `jev-complexity-router.ts`、`tier-router.ts`、`index.ts` | **通过** | 默认装配且 `jevCap` 不含 `customRouter` 杜绝递归；对齐 `winnerKey`、继承 `traceId`；单列 `tier_decision_latency_ms` 精确聚合 P95 |
| FR-05 / FR-06 / AC-05（大盘聚合与切主） | `model-runtime.repository.ts`、`model-gateway-observability.helpers.ts` | **通过** | 5 条并行窄 PG SQL 聚合（含 `jev_p95_latency_ms`）+ `BigInt` 净节省精算 + `pg_advisory_xact_lock` 安全切主 |
| FR-08 / UI-01～04 / AC-06（管理端 UI 与对账） | `packages/ui/src/{select,combobox}.tsx`、`apps/web-admin/src/pages/llm-gateway/*` | **通过** | 前置扩展 `@lingshu/ui` `Combobox` 并更新画廊；`Modal size="xl"` 零抽屉；T6 含 `pnpm check:constraints` 与 `web-design-guidelines` 离线逐行审计 |

**本次审查未覆盖范围**：静态原型 [prototype/index.html](../spec/prototype/index.html) 像素级 CSS 与浏览器真机运行验证（留待 T5/T6 实现与离线逐行审计阶段验证）。

---

## 3. 历史发现闭环复核记录（首轮 P0 / P1）

| 编号 | 首轮问题摘要 | 复评状态 | 复核依据（修订落点） |
| --- | --- | --- | --- |
| **P0-1** | 共享漂移巡检执行器置于 `apps/api`，违背禁止 `apps/*` 互引铁律 | **已解决** | `TECH_DESIGN.md` §1.2、§1.3（决策 5）、§2.3.3～2.3.5、§5（T3/T4）与 `CODE_DESIGN.md` §5 已将执行器下沉至 `packages/model-runtime/src/core/drift-sweep.ts` 并暴露为 `modelRuntime.adminOps.sweepModelDrifts`；`apps/api` 与 `apps/job-worker` 仅薄封装调用 |
| **P0-2** | 复用 `discoverUnifiedProviderModels` 缺错误码/超时/`contextWindowTokens` 且多域渠道可能误报 `UPSTREAM_MISSING` | **已解决** | `TECH_DESIGN.md` §2.3.3、§3 与 `CODE_DESIGN.md` §5.1/§5.2 已扩展 `fetchRawItems(provider, timeoutMs)` 返回结构化 `FetchRawItemsResult`、`DiscoveredUnifiedDomainStatus.checkStatus` 与 `DiscoveredUnifiedModel.contextWindowTokens`；`evaluateDomainAssetDrifts` 按 `modelType` 域隔离判定，仅 `checkStatus === 'OK' && modelCount > 0` 的域进入比对 |
| **P0-3** | 白名单灰度允许未配价模型与运行期 `SKIPPED_UNPRICED` 冲突 | **已解决（方案 A）** | 按负责人确认采用方案 A，`TECH_DESIGN.md` 需求依据与验收、§1.3（决策 7）、§2.3.1 与 `CODE_DESIGN.md` §1.1 `validateCanaryBusinessRules` 已统一要求启用灰度时所有目标模型均须已完成配价 |
| **P1-1** | `jevObservability.p95LatencyMs` 在 SQL 聚合中缺失且与主对话耗时口径不同 | **已解决** | `TECH_DESIGN.md` §1.3（决策 8）、§2.1.1、§2.3.2～2.3.3 与 `CODE_DESIGN.md` §2.3、§3、§4.1 已在 `model_invocation_logs` 新增 `tier_decision_latency_ms INTEGER` 并在大盘单条 SQL 中聚合 `percentile_cont(0.95) FILTER (WHERE tier_decision_latency_ms IS NOT NULL)` |
| **P1-2** | `createModelRuntime` 默认装配缺说明，且 `CODE_DESIGN.md` 多处签名与真实代码不对齐 | **已解决** | `TECH_DESIGN.md` §2.3.3 与 `CODE_DESIGN.md` §2.3、§3 已补齐 `createModelRuntime` 默认装配代码示意，并修正为 `c.modelKey`、`isJevProfileBound: () => Promise<boolean>`、`winnerKey` 返回值、完整 `JevChoiceRequest` 入参与父请求 `traceId` 透传 |
| **P1-3** | `@lingshu/ui` 现有 `Combobox` 不支持远程搜索与双行渲染 | **已解决** | `TECH_DESIGN.md` §1.2、§1.3（决策 6）、§2.3.6、§5（T5）与 `CODE_DESIGN.md` §7 已前置明确扩展 `SelectOption.description` 与 `ComboboxProps`（`onSearchChange` / `shouldFilter`）并同步画廊 `registry.ts` 与组件单测 |

---

## 4. 保留的非阻断建议（P2，可实施期顺手处理或延后）

| 编号 | 建议 | 证据与说明 |
| --- | --- | --- |
| **P2-1** | **调用明细筛选将 `jev_fallback` 从 `trafficLane` 拆出为独立参数 `tierDecisionSource`** | `TECH_DESIGN.md` §2.1.3（`GET /invocations`）将 `jev_fallback` 放在 `trafficLane` 枚举中，而 `PRD.md` UI-04 的流量泳道下拉只有「全部/主链/灰度/灰度回退」。T4/T5 实现时可按需分离为 `trafficLane` + 可选 `tierDecisionSource` 参数，使接口语义更纯净 |
| **P2-2** | **同步清理 PRD 残留的 3 处「策略抽屉」旧称呼及 BR-03 方案 A 说明** | `PRD.md` L209、L234-236 仍保留旧文案「策略抽屉」，且 BR-03 仍写有白名单免配价例外；可在后续文档维护时一并对齐 `Modal size="xl"` 与 P0-3 方案 A 确认结论，不阻塞当前编码 |

---

## 5. 减法推演与范围判定

- **本次必须补齐**：无（全部 P0 / P1 已闭环）。
- **可以删除或延后**：无明显过度设计。方案未新建数据表、未引入 MAB 自动放量或外部告警通道，4 张表的增量列（含 `tier_decision_latency_ms`）与 3 张部分索引均直接服务于当前 AC-01～AC-06。
- **保持现状**：
  - `Modal size="xl"` 居中大弹窗（`packages/ui/src/dialog.tsx:5,27` 已原生支持 `size="xl"` 与 `appearance="gateway"`）；
  - PG SQL 5 条并行窄聚合 + `BigInt` 缓存净节省微元精算；
  - `pg_advisory_xact_lock` 串行化切主事务与原主顺延第一备选去重逻辑；
  - `model_invocation_logs` 两张带 `WHERE agent_trace_json IS NOT NULL` 的部分表达式索引。

---

## 6. 业务测试计划缺口说明

- **现状**：`mai-specs/955-model-runtime-governance-sticky-routing-and-observability/` 下尚无独立 `test/` 业务测试计划（`TECH_DESIGN.md` 末尾亦已标注）。
- **影响**：本 Feature 跨 `packages/model-runtime`、`packages/ui`、`apps/api`、`apps/job-worker`、`apps/web-admin` 与 `apps/agent-worker`（通过 `createModelRuntime` 默认消费粘滞与 JEV 路由），涉及真机 Redis 粘滞/熔断联动、多域渠道漂移防误报、灰度切主权限矩阵与大盘无样本 `—` 展示。
- **建议动作**：当前方案已评审通过，可直接进入编码实施（`my-implement-code 955`），或按需先调用 `my-create-test-plan 955` 补齐端到端业务验收清单后再实施。
