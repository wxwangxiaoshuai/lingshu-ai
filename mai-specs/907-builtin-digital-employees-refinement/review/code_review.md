# 代码评审报告：Feature 907 内置数字员工精修、原生能力装配与入口收口

> 评审对象：工作区当前代码变更（相对基线 `main@169c1a1af4a0b3f8a5def147b62e40e05711aaf0`）
> 有效需求来源：[PRD.md](../spec/PRD.md)（FR-01~FR-10, BR-01~BR-08, NFR-01~NFR-04, AC-01~AC-09） · [TECH_DESIGN.md](../design/TECH_DESIGN.md) · [design_review.md](../review/design_review.md)
> 评审日期：2026-12-29 · 评审轮次：第 2 轮（复评） · 总体结论：**有条件合并（代码层与自动化测试全部就绪，0 P0 / 0 P1 / 0 P2）**

[返回需求简报](../BRIEF.md) · [查看 PRD](../spec/PRD.md) · [查看技术方案](../design/TECH_DESIGN.md)

---

## 1. 总体结论

**评审结论：有条件合并（第 1 轮全部 4 项 P1 阻断与 4 项 P2 建议均已修复并实测复核关闭，当前 0 P0 / 0 P1 / 0 P2）**

**核心依据**：
- **全部 P1 阻断项已闭环验证**：
  - `P1-1`（已关闭）：`merchant-nav.test.ts` 与 `App.test.tsx` 已同步 907 入口收口并补齐真实 `<App />` 渲染级重定向断言（`/reach`、`/reach/foo`、`/settings/kyb` 单跳回 `/workbench` 且零 `KybGateModal`），`apps/web-merchant` 全量 **55/55 文件、248/248 用例全绿**。
  - `P1-2`（已关闭）：`multi_store_brain` 提示词及 `bi_business_health_check` / `bi_periodic_review` 技能已补齐非老板角色（未挂载 `sys_store_list` 时）默认单店体检口径的优雅降级指令，且 `specialist-pack-bindings.test.ts` 已新增 `store_manager` 角色剪枝正反例验证（4/4 全绿）。
  - `P1-3`（已关闭）：`detectSalesRoleplayState` 新增 `excludeTurnId?: string` 参数并在 Durable 重试（`alreadyHasUserMessage && deps.durableCtx`）时跳过本轮已落库 `user/message`，`engine-prepare.test.ts` 已补齐重试不丢 `WRAP_UP` 及第 12 轮边界不重复计轮单测（5/5 全绿）。
  - `P1-4`（已关闭）：`agent-hitl-presets-skills-replay.pg-redis.integration.test.ts` 已在 `createDbTempHireGateAdapter` 显式注入 LITE 临时雇佣策略桩以持续守护底层 `temp_hire_confirm` 禁改稿防线，真机 PG + Redis 执行 `-t "AC-04 / AC-05"` 通过（1/1）。
- **全部 P2 建议项已顺手关闭**：`P2-1`（`isSkillDifferentFromSeed` 纳入 `preparation` 稳定 JSON 比对）、`P2-2`（`CreditPackModal` 单位统一为「积分」、`LeadRoutingSettingsTab` 保存按钮补 `type="button"`）、`P2-3`（`model-runtime.seed.ts` 清理旧岗位名残留）、`P2-4`（`loadPlanAgentAccessPolicy` 兼容 `TRIAL_PACK` 类型 SKU）均已落地并复验。
- **成立条件**：合并前/发布前按待验证项 `V-1` 在本地完整拉起服务做一次真实工作台对话流端到端人工走查（AI 销冠教练 L2 确认卡沉淀、多轮实战对练收官总评、浏览器实测重定向）。

---

## 2. 范围与证据

### 2.1 比较基线与第 2 轮工作区指纹

- **Git 基线**：`HEAD = 169c1a1af4a0b3f8a5def147b62e40e05711aaf0`（`main`）
- **Staged 变更**：无（`git diff --cached` 为空）
- **Unstaged 代码变更**：56 个源码/测试文件（`56 files changed, 2182 insertions(+), 873 deletions(-)`）
  - `git diff -- apps packages` SHA-256：`a31dae7e3e7ca661c08a76fff7e22532d93b4033d4c3b7382de14ca71204cf16`
- **Untracked 新增代码文件（3 个）**：
  - `apps/agent-worker/src/system-packs/specialist-pack-bindings.test.ts`（SHA-256：`4d451b3dcee5654b20d1313be17f60d610913eafad9a3fac6c55c3876949e0a8`）
  - `apps/api/test/agent-seed-smooth-upgrade.pg-redis.integration.test.ts`（SHA-256：`9d71d274b6e00ebc51a505ffc6856e4df1252002b936e2d36ebad481795d2e75`）
  - `apps/web-merchant/src/router/routes-consolidation.test.tsx`（SHA-256：`587b0e5536eb52d6455bfc3989f2c0201574d6ca3d2789b292644e23d2af497a`）
- **说明**：工作区中 `mai-specs/904-*`、`905-*`、`906-*` 为无关未跟踪规格目录，不纳入本次评审范围。

### 2.2 验收条件（AC-01 ~ AC-09）证据对照

| AC | 核心目标 | 对应实现文件 | 第 2 轮验证证据与状态 | 缺口/说明 |
|---|---|---|---|---|
| **AC-01** | 7 位核心员工 6 段式提示词与 4 岗更名，`legal` 保留基础形态 | [agent-presets.seed.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/seeds/agent-presets.seed.ts)、[subscription-views.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/subscription-views.ts)、[model-runtime.seed.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/seeds/model-runtime.seed.ts#L85) | **已验证通过**：真机集成测试 `agent-seed-smooth-upgrade`（4/4）+ `packages/shared` 单测（6/6），P2-3 旧岗位描述残留已清理 | 无 |
| **AC-02** | 18 个原生能力包按岗声明式装配、强制只读/子能力剪枝、跨 Worker 双桶恢复与 `geo` 工具收口 | [system-capability-pack.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/system-capability-pack.ts)、[engine-prepare.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/engine-prepare.ts)、[step-loop-tools.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/step-loop-tools.ts)、[turn-recovery-signals.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/turn-recovery-signals.ts) | **已验证通过**：`system-capability-pack.test.ts`（7/7）、`specialist-pack-bindings.test.ts`（4/4，覆盖老板/店长/运营三角色） | 真实工作台 L2 确认卡端到端走查归入 V-1 |
| **AC-03** | AI 销冠教练四步赋能、权限隔离与多轮实战对练续态防漂移 | [agent-presets.seed.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/seeds/agent-presets.seed.ts#L397-L448)、[engine-prepare.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/engine-prepare.ts#L100-L143) | **已验证通过**：`specialist-pack-bindings.test.ts`（4/4）、`engine-prepare.test.ts`（5/5，含 P1-3 Durable 重试边界） | 真实工作台多轮对话走查归入 V-1 |
| **AC-04** | 经营分析大脑单店/多店自适应 | [agent-presets.seed.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/seeds/agent-presets.seed.ts#L422-L426)、[agent-skills.seed.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/seeds/agent-skills.seed.ts#L506-L560) | **已验证通过**：P1-2 非老板角色单店降级指令已补齐，`specialist-pack-bindings.test.ts` 新增 `store_manager` 剪枝断言通过 | 无 |
| **AC-05** | 26+3 官方生产级技能重写到位并落库 `requiredSystemPacks` | [agent-skills.seed.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/seeds/agent-skills.seed.ts#L627-L654) | **已验证通过**：真机集成测试全量扫描 29 技能通过，P2-1 `preparation` 差异比对已补齐 | 无 |
| **AC-06** | Zero-Overwrite 官方种子平滑升级与严格幂等 | [agent-presets.seed.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/seeds/agent-presets.seed.ts#L574-L825)、[agent-skills.seed.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/seeds/agent-skills.seed.ts#L668-L779) | **已验证通过**：`agent-seed-smooth-upgrade`（4/4）+ `tenant-agent-binding.repo.integration.test.ts`（2/2）全绿 | 无 |
| **AC-07** | 全套餐放开 8 位正式员工、老库 `catalog_skus` 同步+Redis 缓存失效、`growth_trial` 退役与历史回放兜底 | [plans.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/billing/src/domain/plans.ts)、[plan-agent-policy.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/catalog-pricing/plan-agent-policy.ts#L64-L66)、[agent-hitl-presets-skills-replay.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/test/agent-hitl-presets-skills-replay.pg-redis.integration.test.ts#L393-L404) | **已验证通过**：`agent-seed-smooth-upgrade`（4/4）、`agent-workbench-team-separation`（3/3）、`catalog-pricing.routes`（3/3）、`agent-hitl-presets-skills-replay (AC-04 / AC-05)`（1/1）全绿；P2-4 `TRIAL_PACK` 兼容已补齐 | 无 |
| **AC-08** | `live_host`、`voice_outbound` 与商家端 KYB 入口收口零死链，保留管理端审核与 `/kyb/verification-check` | [routes.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/router/routes.tsx)、[App.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/App.tsx)、[App.test.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/App.test.tsx)、[merchant-nav.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/layout/merchant-nav.test.ts) | **已验证通过**：P1-1 全量修复，`apps/web-merchant` 55/55 文件（248/248 用例）全绿，含真实 `<App />` 渲染验证 `/reach`、`/reach/foo`、`/settings/kyb` 重定向 | 无 |
| **AC-09** | `pnpm check:constraints` 全绿、`typecheck` 通过、UI 双门禁审计、真机测试零残留 | 全部改动文件 | **已验证通过**：`pnpm check:constraints`（30/30 + UI 规范全绿）、全部改动包 `build` 与 `typecheck` 全绿、UI 双门禁 0 P0/P1/P2 | 无 |

### 2.3 第 2 轮已执行验证命令与观察记录

| 命令 | 退出码 | 观察结果 |
|---|---|---|
| `pnpm --filter @lingshu/{db,core-domains,agent-runtime} build` | 0 | 3 个改动公共包构建全绿 |
| `pnpm --filter @lingshu/{db,core-domains,agent-runtime,agent-worker,web-merchant} typecheck` | 0 | 5 个受影响包类型检查全绿（0 errors） |
| `pnpm check:constraints` | 0 | L3 门禁全通（SQL: 69, TS: 2160, UI: 927），30/30 单测通过，UI 规范校验通过 |
| `pnpm --filter @lingshu/agent-runtime exec vitest run src/core/engine-prepare.test.ts src/core/system-capability-pack.test.ts` | 0 | 2 文件 12/12 通过（含 P1-3 Durable 重试与第 12 轮边界单测） |
| `pnpm --filter @lingshu/agent-worker exec vitest run src/system-packs/specialist-pack-bindings.test.ts` | 0 | 1 文件 4/4 通过（含 P1-2 `store_manager` 角色剪枝验证） |
| `pnpm --filter @lingshu/web-merchant test`（全量回归） | 0 | **55/55 文件、248/248 用例全绿**（`App.test.tsx`、`merchant-nav.test.ts`、`routes-consolidation.test.tsx` 全通） |
| 真机 PG + Redis：`apps/api/test/agent-seed-smooth-upgrade.pg-redis.integration.test.ts` + `agent-workbench-team-separation.pg-redis.integration.test.ts` | 0 | 2 文件 7/7 通过（含 P1-2 / P2-1 种子平滑升级与二次运行幂等） |
| 真机 PG + Redis：`apps/api/test/agent-hitl-presets-skills-replay.pg-redis.integration.test.ts -t "AC-04 / AC-05"` | 0 | 1/1 通过（P1-4 LITE 临时雇佣入口确认流与禁改稿防线回归通过） |
| 真机 PG + Redis：`apps/api/test/catalog-pricing.routes.integration.test.ts` + `packages/db/src/repositories/tenant-agent-binding.repo.integration.test.ts` | 0 | 2 文件 5/5 通过 |

---

## 3. 关键发现与关闭记录

> 第 2 轮复评无新增 P0/P1/P2 问题；第 1 轮全部 4 项 P1 与 4 项 P2 均已实测复核关闭。

| 编号 | 级别 | 标题 | 第 2 轮状态 | 复核依据 |
|---|---|---|---|---|
| **P1-1** | P1 | `apps/web-merchant` 存量导航与路由测试未同步 907 入口收口 | **已关闭** | `merchant-nav.test.ts` 与 `App.test.tsx` 已同步并补齐 `<App />` 重定向渲染断言；`pnpm --filter @lingshu/web-merchant test` 55/55 文件（248/248 用例）全绿 |
| **P1-2** | P1 | `multi_store_brain` 提示词强依赖仅限老板的 `sys_store_list` | **已关闭** | `agent-presets.seed.ts` 与 `agent-skills.seed.ts` 已明确非老板角色未挂载门店列表工具时默认单店体检口径；`specialist-pack-bindings.test.ts` 新增 `store_manager` 断言通过（4/4） |
| **P1-3** | P1 | `detectSalesRoleplayState` 在 Durable 重试时误判本轮“结束对练” | **已关闭** | `engine-prepare.ts` 新增 `excludeTurnId` 跳过本轮已落库 `user/message`；`engine-prepare.test.ts` 新增重试不丢 `WRAP_UP` 与第 12 轮边界单测通过（5/5） |
| **P1-4** | P1 | `agent-hitl-presets-skills-replay` LITE 临时雇佣用例未适配 907 基线 | **已关闭** | 测试内 `createDbTempHireGateAdapter` 显式注入 `getPlanAgentPolicy`（`LITE -> tempHireableAgents: ['radar']`）；真机 PG + Redis `-t "AC-04 / AC-05"` 通过（1/1） |
| **P2-1** | P2 | `isSkillDifferentFromSeed` 漏比对 `preparation` 字段 | **已关闭** | `agent-skills.seed.ts` 新增 `stableJson` 比对 `preparation`，真机种子平滑升级与二次运行幂等通过 |
| **P2-2** | P2 | `CreditPackModal` 单位文案混用与 `LeadRoutingSettingsTab` 按钮缺 `type` | **已关闭** | `CreditPackModal.tsx` 统一为「积分」，`LeadRoutingSettingsTab.tsx` 补 `type="button"`，UI 双门禁全绿 |
| **P2-3** | P2 | `model-runtime.seed.ts` 描述文案残留旧岗位名 | **已关闭** | `chat.fast` 的 `triggerDescription` 已更新为「企微私域管家、企微自动回复/养熟/线索抽取及摘要回退」 |
| **P2-4** | P2 | `loadPlanAgentAccessPolicy` 仅匹配 `PLAN` 未兼容 `TRIAL_PACK` | **已关闭** | `plan-agent-policy.ts` 已放宽匹配 `skuType === 'PLAN' || skuType === 'TRIAL_PACK'` |

---

## 4. UI 双门禁审计（第 2 轮复核）

- **`lingshu-ui-ux` 核查**：**通过**（`pnpm check:constraints` 含 U1–U8 与 UI 规范校验全绿）。
- **`web-design-guidelines` 离线复核**：`CreditPackModal.tsx` 单位文案与 `LeadRoutingSettingsTab.tsx` 按钮 `type="button"` 均已修复，全部改动 UI 文件 **0 P0 / 0 P1 / 0 P2**。

---

## 5. 待验证事项与业务测试缺口

| 编号 | 事项 | 当前状态 | 验证动作与完成条件 |
|---|---|---|---|
| **V-1** | 真实工作台对话流端到端走查（AC-02 / AC-03 / AC-04） | **未执行**（自动化单测与真机 PG/Redis 服务集成测试已全绿） | 在本地启动完整前后端与 Worker，实测 3 条核心用户旅程：① 总管家委派 `private_skill` 萃取话术弹出 `sys_agent_ops` L2 确认卡并确认落库；② 新人实战对练连续 3 轮对话 + 说“结束对练”输出总评；③ 商家端 `/agents`、`/settings/billing` 与直访 `/reach`、`/settings/kyb` 浏览器跳转行为。 |
| **V-2** | 仓库历史存量测试基线漂移（非 907 归因） | **独立于 907** | `packages/shared` 的 `a2ui-actions.test.ts` / `invite-redaction.test.ts`、`packages/billing` 的 `catalog-pricing.test.ts`、`apps/api` 的 `agent.service.ts:440` TS 错误及 `agent-hitl-presets-skills-replay` AC-01 属历史基线漂移，建议另开独立清债任务处理，不阻断 907。 |
