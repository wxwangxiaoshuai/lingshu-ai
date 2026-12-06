# Code Review 报告：Feature 982（商业模式 v2 底座重构与业务扩展点位预留）

- **审查对象**：工作区未提交变更（基线 `HEAD = 0b76c2c6`，涉及 72 个已修改文件 + 1 个新增迁移脚本 `packages/db/migrations/0011_commercial_model_v2.sql`）
- **对照基线**：
  - `mai-specs/982-billing-commercial-model-v2/prd/PRD.md`（AC-01 ~ AC-08、BR-01 ~ BR-12）
  - `mai-specs/982-billing-commercial-model-v2/design/TECH_DESIGN.md` & `review/design_review.md`（DR-01 ~ DR-04）
  - 工程宪章 `.agents/rules/AGENTS.md`、双 UI 规范（`lingshu-ui-ux` + `web-design-guidelines`）
- **审查结论**：**通过（可合并，定向复审通过）**
  - 核心商业模式 v2 重构（四档枚举、零月付 Add-on、门店/子账号卡点全端清理、首月 ¥99 防刷与按实付残值升级、加油包档位折扣、995 窄扩展与月赠 50% 单周期结转、无损降级、幂等迁移脚本与 RLS）整体实现扎实、边界清晰、验证充分。
  - 初审识别的 1 项 P1 阻断缺陷及 3 项 P2 优化项已全部修复并经真实 PG 17 + Redis 7 集成测试与全仓库验证通过，定向复审零新增 P0/P1 问题，具备合并就绪度。

---

## 1. 范围、契约对齐与验证证据

### 1.1 需求验收条件（AC-01 ~ AC-08）覆盖矩阵

| AC | 核心验收点 | 关键代码证据 | 静态/自动化验证 | 审查结论 |
|---|---|---|---|---|
| AC-01 | 四档重构与零 Add-on 清理（含前后端门店/子账号卡点彻底清除） | `packages/shared/src/enums.ts`、`packages/billing/src/catalog.ts`、`packages/db/migrations/0011_commercial_model_v2.sql`、`apps/web-merchant/src/pages/StoresSettingsPage.tsx`、`TeamSettingsPage.tsx` | `pnpm typecheck`、`pnpm test`、`rg` 零旧标识符残留 | 通过 |
| AC-02 | 首月 ¥99 转正特惠、并发待支付单拦截、退款不恢复资格、按实付残值升档防套利 | `apps/api/src/modules/subscription/subscription-order.service.ts:230-246,565-585`、`subscription-fulfillment.service.ts`、`packages/billing/src/upgrade-proration.ts` | `subscription.pg-redis.integration.test.ts` + `@lingshu/billing` 单测 | 通过（附 1 项存量行 P2 建议） |
| AC-03 | `ENTERPRISE` `CONTACT_SALES` 脱敏、禁止商家自助下单/升档/续约/降级，管理端支持自定义合同额与权益覆写 | `apps/api/src/modules/catalog-pricing/domain/catalog-pricing.types.ts`、`catalog.service.ts:118-125`、`subscription-order.service.ts:64-82`、`subscription-manual.service.ts`、`subscription-fulfillment.service.ts` | `catalog-pricing.pg-redis.integration.test.ts` + `subscription.pg-redis.integration.test.ts` | **通过（已修复 P1 并补齐真实 PG+Redis 升档/续签集成测试）** |
| AC-04 | 加油包 `PRO` 95 折 / `ENTERPRISE` 默认 90 折且支持覆写，`TRIAL` 禁购、BigInt 单次向上取整、退款单价继承 | `packages/billing/src/credit-pack.ts`、`subscription-order.service.ts:249-270` | `@lingshu/billing` 单测 + `subscription.pg-redis.integration.test.ts` | 通过 |
| AC-05 | 月赠 50% 单周期结转、免疫 995 惰性过期竞态、`min(30天,1自然月)-1秒` 优先扣减、不二次结转、退款联撤 | `packages/db/src/repositories/credit.repository.ts:667-727`、`subscription-lifecycle.jobs.ts:141-284`、`0011_commercial_model_v2.sql:132-193` | `subscription.pg-redis.integration.test.ts:392-487` | 通过（附 1 项 P2 测试补强项） |
| AC-06 | 996 软上限放宽、预约降级无损不冻结门店/不禁用子账号、防滥用错误文案去升级诱导 | `packages/shared/src/errors.ts`、`apps/api/src/modules/tenant/store.service.ts`、`team.service.ts`、`subscription-lifecycle.jobs.ts:287-360` | `api.http.test.ts`、`tenant-store-team.http.test.ts`、`subscription.pg-redis.integration.test.ts` | 通过 |
| AC-07 | 业务扩展点位预留（`checkAgentAccess`、`freeStorageGb`、`cloudConcurrencyLimit`、`allowTempHire`、7 个计量规则） | `packages/billing/src/catalog.ts`、`packages/billing/src/agent-access.ts`、`apps/api/src/modules/catalog-pricing/catalog-pricing.seed.ts` | `@lingshu/billing` 单测 + `catalog-pricing.pg-redis.integration.test.ts` | 通过 |
| AC-08 | `0011` 迁移幂等性、全量测试与工程/UI 约束门禁、全局文档同步 | `packages/db/migrations/0011_commercial_model_v2.sql`、`docs/subscription-billing-design.md`、`docs/phase1-engineering-architecture.md` | 见下方已执行验证汇总 | 通过 |

### 1.2 已执行验证证据

| 检查项 | 命令与结果 |
|---|---|
| 全仓库类型检查 | `pnpm typecheck` — 13/13 tasks 全绿 |
| 全仓库单元测试 | `pnpm test` — 13/13 tasks 全绿（含 `@lingshu/shared` 19、`@lingshu/billing` 33、`@lingshu/api` 49、`@lingshu/ui` 78、`@lingshu/web-merchant` 48） |
| 真实 PG 17 幂等迁移 | `DATABASE_URL=postgres://postgres:postgres@localhost:5432/lingshu_ai pnpm db:migrate` 连续执行 2 次均成功 |
| 真实 PG 17 + Redis 7 集成测试 | `vitest run --fileParallelism=false`（`catalog-pricing.pg-redis.integration.test.ts`、`subscription.pg-redis.integration.test.ts`、`subscription.http.test.ts`）— 3/3 文件、17/17 用例全绿（0 skipped） |
| L3 工程与 UI 规范门禁 | `pnpm check:constraints` — SQL(11)、TS(384)、UI(187) 全绿（无物理 FK、无裸 HTML 控件、无紫粉系、无 U4 违例） |
| 静态残留审计 | `STARTER\|GROWTH\|FLAGSHIP\|ADDON_PURCHASE\|subscription_addons\|maxStorageGb` 在源码中 0 命中；`增购\|addon\|配额已满\|配额上限\|配额超限` 在 `apps/web-*` 中 0 命中 |

---

## 2. 关键发现清单（P0 / P1 / P2）

| 严重级别 | 问题摘要 | 精确位置 | 触发条件 / 机制 / 影响 | 归因 | 是否阻断合并 | 最小修复与复验方式 |
|---|---|---|---|---|---|---|
| **P1** | 管理端 `manualActivate` 拦截在役/宽限期租户，阻断企业版线下升档与续约闭环 | [subscription-manual.service.ts:132-141](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/subscription/subscription-manual.service.ts#L132-L141) → [subscription-fulfillment.service.ts:114-117](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/subscription/subscription-fulfillment.service.ts#L114-L117) | **触发**：在役 `LITE`/`PRO` 租户线下签约升档 `ENTERPRISE`，或在役/宽限期 `ENTERPRISE` 租户续约/换档，运营调用 `manualActivate`。<br>**机制**：商家端自助升档/续约/降级已全面禁用 `ENTERPRISE`（BR-01/FR-01），要求由管理端人工处置；但 `manualActivate` 传入 `bizType: 'PLAN_PURCHASE'` 调用 `applyFulfillmentInTx`，被 `assertFulfillmentPreconditionOrThrowConflict` 硬性限制仅允许 `INACTIVE`/`TRIAL`/`FROZEN_READONLY`，直接抛出 `409 OrderSnapshotConflictError`；而 `manualExtend` 只能顺延天数，无法改档位、周期、合同额与自定义权益。<br>**影响**：在役商家无法正常签约升级大客户，在役大客户也无法通过管理端续签新合同周期。 | 实现遗漏 | **是** | 1. 在 `applyFulfillmentInTx` 增加仅限内部调用的 `allowActiveOverride?: boolean`（仅 `manualActivate` 传入 `true`）：跳过 `INACTIVE/TRIAL/FROZEN_READONLY` 前置拦截，保留状态机合法性校验（`ACTIVE/PENDING_DOWNGRADE/GRACE_PERIOD -> ACTIVE` 已合法），并在写入新周期前作废该租户既有 `PENDING` 发分计划、清空 `pendingPlan*`。<br>2. 在 `subscription.pg-redis.integration.test.ts` 新增真实 PG+Redis 集成测试：在役 `PRO` 租户经 `manualActivate` 升档为 `ENTERPRISE`（带 `customContractAmountMicros` 与 `customEntitlementsOverride`），断言状态、新权益、旧未发计划作废与新计划生效。 |
| **P2** | 存量未回填 `current_period_paid_micros` 的租户在提前续费后再升档，残值基数会漏算原周期实付 | [subscription-fulfillment.service.ts:468](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/subscription/subscription-fulfillment.service.ts#L468) + [0011_commercial_model_v2.sql:16](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/migrations/0011_commercial_model_v2.sql#L16) | **触发**：`0011` 迁移前已存在的在役订阅行（`current_period_paid_micros` 为 `NULL`），先执行同档位提前续费，再在合并周期内途中升级。<br>**机制**：第 468 行写为 `(sub.currentPeriodPaidMicros ?? 0) + line.payAmountMicros`，将 `NULL` 当作 `0` 累加，导致原周期未用天数对应的金额在后续升档残值折算中丢失。<br>**影响**：仅影响“存量迁移行 + 提前续费 + 再次升档”组合，商家升级补差略偏高。 | 边界处理遗漏 | 否 | 当 `sub.currentPeriodPaidMicros === null` 时，在提前续费累加前保持 `null`（让后续升档统一走目录价兜底），或用原周期目录价补齐后再加 `line.payAmountMicros`。 |
| **P2** | 商家端会话 fallback / demo 默认文案残留旧版套餐名 | [merchant-session.tsx:135](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/session/merchant-session.tsx#L135)、[merchant-session.tsx:299](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/session/merchant-session.tsx#L299) | **触发**：接口缺省 `planName` 的降级路径或本地 demo 会话初始化。<br>**机制**：`planCode` 已更新为 `'PRO'`，但相邻 `planName` 仍写 `'新手体验版'` / `'全域增长版'` / `'成长版'`。<br>**影响**：降级或演示场景出现旧版商业命名，与 v2 套餐体系文案不一致。 | 文案漏改 | 否 | 将两处默认 `planName` 更新为 `'面试体验版'` / `'全能增长小队'`。 |
| **P2** | AC-05 集成测试尚未显式推进至 `T+62d` 验证不二次结转及 `TRIAL` 不结转 | [subscription.pg-redis.integration.test.ts:392-487](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/subscription/__tests__/subscription.pg-redis.integration.test.ts#L392-L487) | **说明**：虽然代码已通过 `sourceType='PLAN_MONTHLY_CARRYOVER'` 与 `excludeMetaFlag='isCarryover'` 双重保证结转桶绝不二次结转，但集成测试仅断言到 `T+31d` 首次结转、优先扣减与退款联撤；此外 `design_review.md` 提及的“首月 ¥99 + 提前续费 + 途中升档”与 `TRIAL` 体验包到期不结转也未纳入自动化断言。 | 测试覆盖缺口 | 否 | 在修复 P1 时顺手在 `subscription.pg-redis.integration.test.ts` 补齐 `T+62d` 结转桶到期不二次结转及 `TRIAL` 桶不结转断言。 |

---

## 3. 双 UI 门禁审查结论

本次涉及前端业务 UI 变更的文件共 4 个（`StoresSettingsPage.tsx`、`TeamSettingsPage.tsx`、`MerchantBillingPage.tsx`、`merchant-session.tsx`），其余 5 个为对应测试文件。

1. **`lingshu-ui-ux` 视觉与体验规范**：
   - `StoresSettingsPage.tsx` 与 `TeamSettingsPage.tsx` 已彻底移除门店/子账号配额进度（`activeCount / maxStores`）、`升级套餐` 诱导链接、配额已满告警与超限升级弹窗，页面顶部仅保留清晰的“营业中门店 `N` 家” / “启用中子账号 `N` 人（不含企业主理人）”等宽数字计数，符合反 ERP 阻断与极简克制原则。
   - `MerchantBillingPage.tsx:404` 已同步文案为“能量点加油包”，移除“算力/增购”旧词。
   - 全部变更仅使用 `@lingshu/ui` 原语组件（`Card`、`Text`、`Button`、`Modal`、`InlineCallout` 等），零原生 `<button>/<input>/<select>/<textarea>`、零紫粉系、零 U1–U4 违例（`pnpm check:constraints` 全绿）。
   - 唯一 UI 文案瑕疪见上表 P2（`merchant-session.tsx:135,299` 默认/demo 套餐名未同步 v2）。
2. **`web-design-guidelines`（离线逐行 `references/command.md` 审计）**：
   - `apps/web-merchant/src/pages/StoresSettingsPage.tsx:171-180`、`TeamSettingsPage.tsx:765-777`、`MerchantBillingPage.tsx:401-408`：改动区域无新增可访问性、焦点管理、表单语义、排版或性能缺陷（P0/P1 清零）。

---

## 4. 安全、多租户隔离与并发专项核查

- **多租户隔离**：`credit.repository.ts:701-727` 的 `findExpiredBucketLedgerPoints` 强制显式传入 `tenantId` 并在 SQL `WHERE` 中过滤 `eq(creditLedger.tenantId, tenantId)`；跨租户扫描方法正确命名为 `listExpiredBucketsBySourcePlatform` 并命中 `idx_credit_buckets_source_expires` 局部索引；新表 `subscription_credit_carryovers` 已启用 `ENABLE + FORCE ROW LEVEL SECURITY` 并授权 `lingshu_app`。
- **数据库约束**：`0011_commercial_model_v2.sql` 无任何物理外键 DDL，全部新表与字段含完整中文 `COMMENT`，脚本连续执行两次幂等通过。
- **并发与事务锁序**：`runCreditCarryoverJob` 使用系统级 Redis 分布式锁互斥（`waitTimeoutMs = 0`），租户内严格遵守 `subscriptions (FOR UPDATE) -> credit_accounts -> subscription_credit_carryovers` 锁序，依托 995 不可变 `EXPIRE` 流水与 `(tenant_id, source_bucket_id)` 复合唯一索引彻底免疫惰性过期竞态与重复发分。
- **资金精确度**：加油包折扣、首月特惠、按实付残值升档均采用整数微元 + `BigInt` 运算，零浮点数参与金额计算。

---

## 5. 结论与定向复审记录

- **合并建议**：**通过（可合并）**
- **定向复审闭环确认**：
  1. **P1 已闭环**：`subscription-fulfillment.service.ts` 增加内部参数 `allowActiveOverride?: boolean`（仅 `subscription-manual.service.ts` 的 `manualActivate` 传入 `true`，线上 `onOrderPaid` 保持严格前置校验不变）；开启新周期前在同事务内先作废既有 `PENDING` 发分计划并清空 `pendingPlan*`；`subscription.pg-redis.integration.test.ts` 新增 `AC-02 补充(P1)` 真实 PG+Redis 用例验证在役 `PRO` 年付升档 `ENTERPRISE` 季付（旧 11 期计划作废、新 2 期计划与定制覆写生效）及在役 `ENTERPRISE` 续签，全绿通过。
  2. **P2-1 已闭环**：`subscription-fulfillment.service.ts` 同档提前续费在 `sub.currentPeriodPaidMicros === null` 时保持 `null`，由后续升档统一走目录价兜底，不再误按 `0` 累加。
  3. **P2-2 已闭环**：`apps/web-merchant/src/session/merchant-session.tsx` 两处 fallback / demo 默认 `planName` 已更新为 `'面试体验版'` / `'全能增长小队'`。
  4. **P2-3 已闭环**：`subscription.pg-redis.integration.test.ts` 的 AC-05 用例已补齐 `TRIAL` 体验包到期不结转与 `T+63d` 结转桶到期绝不二次结转的真实 PG+Redis 断言。
  5. **回归验证**：`pnpm typecheck`（13/13）、`pnpm test`（13/13）、真实 PG+Redis 集成测试（3/3 文件、17/17 用例，0 skipped）、`pnpm check:constraints`（SQL 11 / TS 384 / UI 187 + UI 规则 8/8）全部通过。
