# 技术方案评审报告 — 926 模型网关内置策略体系重构与多模态契约极简化

> Feature：`926-model-gateway-builtin-profiles` | 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) & [CODE_DESIGN.md](../design/CODE_DESIGN.md) | 需求依据：[PRD.md](../spec/PRD.md) | 代码基线：`main@e3c3820` | 评审轮次：第 2 轮（复评） | 评审日期：2026-12-26

---

## 1. 总体结论

**评审结论：通过（无 P0 / P1 阻断项，可进入编码实施）**

- **复评核验结果**：首轮评审指出的 1 项 P0 阻断、4 项 P1 重要缺陷与 2 项 P2 建议均已在修订版 [TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md) 与 [PRD.md](../spec/PRD.md) 中完整闭环，并对照全仓真实代码（`packages/db/src/schema/agent.ts`、`packages/model-runtime/src/core/candidate-planner.ts`、`packages/model-runtime/src/domain/thinking-params.ts`、`apps/api/src/modules/model-gateway/model-gateway.service.ts` 等）完成二次核验。
- **MVP 与门禁合规性**：
  - 方案以最少必要复杂度完成 17 条内置策略收敛、自定义策略物理清理、四模态四态（含 `PRO_NATIVE`）唯一真源与 `auto_tier` 规则瘦身，无多余抽象或假想扩展；
  - 遵循项目 UI 门禁（`12-ui-gate.md` 与 `lingshu-ui-ux`）：全 `@lingshu/ui` 组件、零原生表单控件、零紫色、居中 `Modal`、白底分组平铺，并在 T6 纳入 `pnpm check:constraints` 与 `web-design-guidelines` 离线逐行审计。

---

## 2. 历史发现复核记录（第 1 轮 → 第 2 轮）

| 原优先级 | 分类 | 历史问题描述 | 复核状态 | 复核依据 |
| --- | --- | --- | --- | --- |
| **P0** | 调用方遗漏（编译阻断） | 遗漏 `packages/model-runtime/src/adapters/asset-encoder.ts` 对 `CHAT_DEFAULT` 的硬编码引用 | **已解决** | 已纳入 [TECH_DESIGN.md §2.2.3 / §2.2.4 / T3](../design/TECH_DESIGN.md)、[CODE_DESIGN.md §3.1](../design/CODE_DESIGN.md#31-candidate-plannerts--tier-routertsbr-05--br-06) 与 [PRD.md §8.2(5)](../spec/PRD.md)：`VISION` → `CHAT_MULTIMODAL`、`SUMMARY` → `CHAT_FAST`，并补入 T3 单测验收；全仓 `git grep` 复查无其他遗漏生产调用方。 |
| **P1** | 分流语义冲突 | `upgradeOnReasoning` 与 `needsProByThinking` 重复判定导致快链支持思考仍被误升档及 `auto_tier + always_on` 锁死强链 | **已解决** | 已按确认方案定案并全面对齐：物理移除 `AutoTierRules` / `tier-router.ts` 中的 `upgradeOnReasoning` 并在迁移 0063 清洗该键；仅由 `candidate-planner.ts` 的 `needsProByThinking`（`effectiveThinking === 'on' && fastHasNonThinking`）触发深度思考硬升档（见 [TECH_DESIGN.md §1.3 / §2.1.2 / §2.2.3](../design/TECH_DESIGN.md) 与 [CODE_DESIGN.md §1.1 / §3.1](../design/CODE_DESIGN.md)）。 |
| **P1** | 迁移数据清洗遗漏 | 迁移 0063 未对 13 条系统专用策略做存量字段规范化清洗（如 `compliance.rewrite` 残留 `modality_policy_json` 或误改 `auto_tier`） | **已解决** | [CODE_DESIGN.md §2.1 Step 3.5](../design/CODE_DESIGN.md#21-幂等-sql-迁移packagesdbmigrations0063_model_gateway_builtin_profilessql) 已补充幂等规范化 `UPDATE`（保留非空链迁移至 `fixed_chain_json`，统一置 `fixed` / `NULL` / `off` 并按 SSOT 校准 `required_capabilities`），且已在 T2 纳入真机 PG 验证。 |
| **P1** | 接口路径不一致 | `chat-routing-profiles` 文档路径误写为复数 `agents` | **已解决** | [TECH_DESIGN.md §2.1.3](../design/TECH_DESIGN.md#213-接口设计) 已修正为真实路径 `GET /api/v1/admin/agent/chat-routing-profiles`。 |
| **P1** | 主文与代码设计不一致 | `capability-introspector.ts` 对 `NATIVE` 与 `PRO_NATIVE` 灰度节点核查口径不统一 | **已解决** | [TECH_DESIGN.md §2.1.2 / §2.2.3](../design/TECH_DESIGN.md) 与 [CODE_DESIGN.md §3.2](../design/CODE_DESIGN.md#32-capability-introspectortspro_native-投影与强链熔断检查) 已统一口径：`NATIVE` 与 `PRO_NATIVE` 均纳入对应启用中的灰度节点检查。 |
| **P2** | 前端判定缺陷风险 | `RoutingProfileFormModal.tsx` 沿用 `primaryType === 'llm'` 会误判 3 条系统专用策略 | **已解决** | [TECH_DESIGN.md §2.2.5 / T5](../design/TECH_DESIGN.md) 已显式要求统一使用 `profile.profileGroup === 'chat'` 控制对话策略表单显隐。 |
| **P2** | UI 组件变体与文件体量 | `Button(variant="link")` 变体名错误及 `RoutingProfileFormModal.tsx` 超长 | **已解决** | [CODE_DESIGN.md §4.2](../design/CODE_DESIGN.md#42-前端模式切换自动降级与桥接未绑定引导routingprofileformmodaltsx--routingprofilecontractsectiontsx) 已修正为 `variant="text"`；T5 已规划顺势拆分模型链编排与高级分级/灰度子组件。 |

---

## 3. 复评新增提示（非阻断）

| 优先级 | 分类 | 问题描述与证据 | 触发条件与影响 | 建议动作（实施期顺手落地） |
| --- | --- | --- | --- | --- |
| **P2** | 校验执行顺序 | `packages/shared/src/model-policy-contract.ts:289-295` 中 `evaluateRoutingProfileContract` 在开头对 `status !== 'ACTIVE'` 或 `allowEmptySystemColdStart && isAllEmpty` 直接早返回 `{ valid: true }`；而 `apps/api/src/modules/model-gateway/model-gateway.service.ts:1600` 仅在 `targetStatus === 'ACTIVE'` 时调用契约校验。 | 若运营在 `DISABLED` 状态（或冷启动空链场景）提交 `fixed + PRO_NATIVE`、`chat.multimodal` 图片 `OFF/BRIDGE` 或 `chat.fast + always_on`，可能绕过内置结构约束校验。 | 在 T1 / T4 实施时，将 `validateBuiltinAndModalityConstraints`（纯结构/内置特化约束）置于 `updateProfile` 前置校验（或置于 `evaluateRoutingProfileContract` 的 `status`/`isAllEmpty` 早返回之前），确保任意状态均返回 `400 VALIDATION_ERROR`。 |

---

## 4. 范围裁剪与验证覆盖确认

- **范围边界清晰**：`ModelAssetFormModal.tsx` 与 `web-merchant` 商家端保持零改动；数据库零历史兼容壳一次性清理到位。
- **验证覆盖充分**：T1~T6 已覆盖单测、真机 PG+Redis 集成测试（含迁移幂等、13 条系统专用策略清洗、`PRO_NATIVE` 多轮与 `always_on`、快链支持思考不误升档、自省熔断闭环）、前端组件测试、全仓 `git grep` 零残留检查、`pnpm check:constraints` 及 `web-design-guidelines` 离线逐行审计，无阻塞性测试缺口。
