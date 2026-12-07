# 979 技术方案评审报告（Design Review）

> Feature：979（全模态模型执行底座核心、对话/视觉/Jev 决策引擎与运营台 v1）
> 评审对象：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md)、[design/CODE_DESIGN.md](../design/CODE_DESIGN.md)
> 有效需求来源：[spec/PRD.md](../spec/PRD.md)（v4）
> 代码基线：`main@97deb40` | 评审日期：2026-12-07 | 评审方式：MVP 思维 + 真实代码契约核验 + `lingshu-ui-ux` v4 门禁核查

---

## 1. 总体结论与依据

- **当前复评结论（第 2 轮，2026-12-07）**：**通过**（首轮发现的 **F-01（P0）、F-02/F-03（P1）、F-04/F-05（P2）** 已全部在 [TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md) 与 [TECH_DESIGN.html](../design/TECH_DESIGN.html) 中准确闭环，无剩余 P0/P1 阻断项，可进入业务测试规划或编码实施）。
- **首轮评审结论（历史保留）**：需要修改（1 项 P0、2 项 P1、2 项 P2）。
- **核心依据**：
  1. **架构方向与 MVP 克制度良好**：协议驱动 × 供应商预设正交解耦、2 档智能分级（`fast`/`pro`）先定模型后 Hold、4 张表零物理外键、纯 TS 约 120 行 JSON L2 修复（零新依赖）、Redis ZSET 租约防 OOM 并发泄漏、AES-256-GCM 静态加密（不引入 KMS）均精准命中当前需求，无推测性过度设计。
  2. **核心阻断（P0）**：对照真实代码 `apps/api/src/modules/catalog-pricing/metering.service.ts` 核验，`CODE_DESIGN.md` 中 `ModelBillingPort.estimateAndHold` 假定返回 `freeOnFailure` 与真实接口不符；同时，核心执行管线遗漏了 **JSON L3 二次纠错调用的 Token 累加计费与失败结算边界** 以及 **`chat.stream` 首字输出（TTFT > 0）后禁止切换备模型** 两条资金与正确性硬不变量。
  3. **真实代码联动缺口（P1）**：985 后端 `updateMeterAdmin`（`pricing.service.ts:150`）不修改 `status`，原位配价抽屉编辑已有 `DRAFT`/`DISABLED` 规则并“一键生效”必须串行调 `updateMeter` + `updateMeterStatus`；`packages/ui/src/dialog.tsx` 中 `Drawer` 与 `Modal` 共用 `DialogSize`（`md|lg|xl`），新增 `Drawer` `sm|md|lg` 必须拆型并保障小视口满宽降级。
  4. **范围与未覆盖说明**：本次重点审查了 979×985 计费契约、979×980 合规端口、6 层可靠性治理编排、DB/Redis 结构、管理端原位配价与 `@lingshu/ui` v4 UI 门禁；未运行实机测试或压测（NFR-01 P95 ≤ 30ms 需在 T4 真库集成测试中实测核验）。

---

## 2. 关键发现与复核状态（保留历史发现）

| 编号 | 优先级 | 问题域 | 事实证据（方案 / 真实代码） | 复核状态与依据（第 2 轮复评） |
|---|---|---|---|---|
| **F-01** | **P0** | 核心计费与流式不变量（3 处） | ① `estimateAndHold` 原假定返回 `freeOnFailure` 与 [metering.service.ts](../../../apps/api/src/modules/catalog-pricing/metering.service.ts#L100-L109) 不符；② 缺 JSON L3 二次调用 Token 累加与失败结算；③ 缺 `chat.stream` 首字后禁 Fallback。 | **已解决**。[CODE_DESIGN.md](../design/CODE_DESIGN.md#L448-L485) 已改为 `getActiveMeterPolicy(meterKey)` 合并返回 `{ active, freeOnFailure }`，`estimateAndHold` 仅返 `{ holdId }`；[CODE_DESIGN.md](../design/CODE_DESIGN.md#L600-L690) 与 [TECH_DESIGN.md](../design/TECH_DESIGN.md#L116-L118) 已补齐 L3 四维 Token 累加、`StructuredOutputRepairError` 真实用量兜底结算及 `hasYieldedOutput === true` 禁切备模型硬不变量。 |
| **F-02** | **P1** | 双层超时预算与 ZSET 租约边界 | ① `totalTimeoutMs` 原未传递到重试主循环；② ZSET 单 member 租约未绑定 `totalTimeoutMs`；③ `calculatePlatformCost` 未明确仅匹配 `ACTIVE` 规则。 | **已解决**。[CODE_DESIGN.md](../design/CODE_DESIGN.md#L509-L545) 已构造 `AbortSignal.any([callerSignal, AbortSignal.timeout(totalTimeoutMs)])` 并在剩余 `< 500ms` 停止切换；`leaseTtlMs` 已明确为 `Math.max(plan.totalTimeoutMs + 15_000, 60_000)`；`calculatePlatformCost` 已明确仅匹配 985 `ACTIVE` 规则并复用 `@lingshu/billing` `calculateUsageMetering`。 |
| **F-03** | **P1** | 管理端原位配价双接口编排与 `Drawer` 拆型 | ① [pricing.service.ts](../../../apps/api/src/modules/catalog-pricing/pricing.service.ts#L150) `updateMeterAdmin` 不改 `status`；② [dialog.tsx](../../../packages/ui/src/dialog.tsx#L5-L17) `Modal` 与 `Drawer` 共用 `DialogSize`。 | **已解决**。[TECH_DESIGN.md](../design/TECH_DESIGN.md#L202-L209) 已明确新建直传 `status: 'ACTIVE'`、编辑非 `ACTIVE` 规则串行调 `PUT` + `PATCH status`；`dialog.tsx` 拆分 `ModalSize` 与 `DrawerSize` 并用 `w-full max-w-[560px\|640px\|720px]` 保障小视口满宽降级；高危删除使用 `AlertDialog`。 |
| **F-04** | **P2** | L3 防逃逸门禁覆盖 `package.json` | 原门禁仅扫描 `.ts/.tsx` import，未覆盖各包 `package.json` 依赖声明（PRD FR-11）。 | **已解决**。[CODE_DESIGN.md](../design/CODE_DESIGN.md#L760-L790) 已补充 `9b` 扫描非 `packages/model-runtime` 包的 `dependencies`/`devDependencies`/`peerDependencies`。 |
| **F-05** | **P2** | `PLATFORM_AUDIT_TENANT_ID` 全仓替换清单补齐 | 原 T1 漏列 2 处测试引用（[a2ui-hitl-handoff.test.ts](../../../packages/shared/src/a2ui-hitl-handoff.test.ts#L9)、[compliance.pg-redis.integration.test.ts](../../../apps/api/src/modules/compliance/compliance.pg-redis.integration.test.ts#L15)）。 | **已解决**。[TECH_DESIGN.md](../design/TECH_DESIGN.md#L251) T1 变更文件清单已补齐上述 2 个测试文件。 |

---

## 3. 待评审决策核准与 MVP 减法评估

### 3.1 `TECH_DESIGN.md` §1.3 待评审确认项核准

| 方案决策 | 评审意见 | 依据 |
|---|---|---|
| JSON L2 容错修复采用纯 TS 有限状态机（零新依赖） | **同意** | 约 120 行纯函数、零外部 npm 依赖、行为 100% 可控可测，符合“克制依赖”铁律与 AC-03。 |
| 并发限流采用 Redis ZSET 租约 + Lua | **同意（附 F-02 租约公式）** | 相比 `INCR/DECR` 根治进程崩溃/OOM 并发槽永久泄漏，开销极低。 |
| 渠道 API Key 采用 Node `crypto` AES-256-GCM 静态加密 | **同意** | 零新依赖、满足 NFR-03、`prod` Fail-Fast 校验 ≥ 32 字节，避免 MVP 阶段引入 KMS 过度设计。 |
| `packages/ui` 新增 `ChartDonut` + `Drawer` 宽度变体 | **同意（附 F-03 拆型要求）** | 复用 `dataviz-1..6` Token、登记画廊 `registry.ts` 并配单测，守住 `apps/*` 零视觉类门禁（U4/U5）。 |

### 3.2 必须补齐 / 可延后 / 保持现状

- **本次必须补齐**：F-01（计费/L3/流式不变量）、F-02（双层超时/ZSET 租约/平台成本口径）、F-03（原位配价双接口编排 + `Drawer` 拆型）。
- **保持现状（不需删减，无过度设计）**：4 张新表（`0013_model_runtime_gateway.sql` 已核验紧接 `0012`）、6 层治理管线、981 30/180 天清理守护任务（已核验 [jobs.ts](../../../packages/shared/src/jobs.ts) 与 [worker-app.ts](../../../apps/job-worker/src/worker-app.ts) 接入点清晰）、980 3 个真实 Adapter 与 `calibrated` 护栏（已核验 [compliance-merchant.service.ts](../../../apps/api/src/modules/compliance/compliance-merchant.service.ts#L384-L407) 与 [ports/index.ts](../../../packages/compliance/src/ports/index.ts#L50-L68)）。
- **明确延后（不纳入本次）**：付费小模型 `ComplexityRouterPort` 实现、正文信封加密实现（仅留 `body_encryption_key_id` 列）、BYOK、Embedding/OCR/异步媒资（归 978/977）。

---

## 4. 项目 UI 门禁核查（`lingshu-ui-ux` v4）

- **视觉红线（零紫色 / Token 唯一真源）**：通过。`ChartDonut` 仅使用 `var(--color-dataviz-1..6)`，无硬编码色值与紫粉系。
- **容器选型与去 ERP 化**：通过。3 Tab（运行纵览 / 路由策略 / 渠道与模型）+ 原位计价抽屉 + 720px 上下文试跑抽屉符合心流规范；高危删除自定义策略需明确使用 `@lingshu/ui` `AlertDialog`（禁 `window.confirm`）。
- **组件复用边界与多视口降级**：**通过**。`Drawer` 已拆出独立 `DrawerSize` 并明确 `w-full max-w-[560px|640px|720px]` 窄屏自适应；`ChartDonut` 已纳入画廊 `registry.ts` 与键盘焦点/空态单测。
- **文案去研发化与可访问性审计**：通过。PRD UI-01 / COPY-01~09 与 `/llm-gateway` 路由文案已清除技术黑话，T6 已纳入 `web-design-guidelines` 离线逐行审计（P0/P1 清零）。

---

## 5. 待验证假设与业务测试缺口

- **待实测验证假设**：NFR-01（路由解析 + 分级 + 限流 + Hold 额外延迟 P95 ≤ 30ms）须在 T4 真 PG + Redis 集成测试中以基准用例实测验证。
- **业务测试缺口回传**：当前尚无 `mai-specs/979-model-runtime-core-and-ops/test/TEST_PLAN.md`。本方案新增 6 条高风险跨模块链路（多协议换 Hold、2 档分级单向升档、JSON L3 累加计费与失败结算、流式首字前后中断/Abort、渠道同步+原位配价联动、980 未校准防误替换），建议在修订方案复评通过后，由编排者安排 `my-create-test-plan` 补齐业务验收用例。
