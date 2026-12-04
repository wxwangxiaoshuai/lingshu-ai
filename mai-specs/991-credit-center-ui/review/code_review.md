# 代码评审报告：独立积分中心双端前端工作台（991）

> Feature：991 | 基线：`main @ b50ad65` + 当前工作区变更 | 需求依据：[PRD.md](../spec/PRD.md) & [TECH_DESIGN.md](../design/TECH_DESIGN.md) | 评审日期：2026-12-04

[返回需求简报](../BRIEF.md)

## 1. 总体结论

**二轮复评结论：建议合并（全部 P0 / P1 缺陷已清零关闭；保留 1 项非阻断 P2 体量建议与 1 项上线前真库端到端走查提示）**

**依据**：
- 一轮检出的 **P1-01 ~ P1-04** 已逐项核验代码实现与新增回归测试，全部闭环通过；
- 全仓工程与 UI 约束门禁 `pnpm check:constraints`（U1–U5）、`web-design-guidelines` 离线逐行审计、以及 `@lingshu/api`（3/3）、`@lingshu/ui`（71/71）、`@lingshu/web-merchant`（21/21）、`@lingshu/web-admin`（17/17）构建与单测全部退出码 0。

---

## 2. 范围与验证证据

- **审查范围**：`packages/db`（`credit.repository.ts`、`tenant.repository.ts`）、`apps/api`（`credit` 与 `tenant` 模块、`app.ts`）、`packages/ui`（`chart.tsx`、`scroll-area.tsx`、`index.tsx`）、`apps/web-merchant`（`billing/*`、`PlanLedgerSummaryCard.tsx`、`App.tsx`）、`apps/web-admin`（`credits/*`、`gallery/*`、`routes.tsx`、`App.tsx`）。
- **已执行验证**：
  - `pnpm check:constraints`：退出码 0（SQL: 8、TS: 310、UI: 155；U1–U5 全绿）。
  - `@lingshu/db build`、`@lingshu/api build`：退出码 0。
  - `@lingshu/ui test`（71/71）、`@lingshu/web-merchant test`（21/21）、`@lingshu/web-admin test`（16/16）：全部通过。
- **未执行检查**：真实 PG + Redis 运行时环境 API 集成测试与双端浏览器联调走查（待 P1 修复后补齐）。

---

## 3. 关键发现

| 编号 | 级别 | 位置（`file:line`） | 触发条件、问题机制与影响 | 归因 | 阻断 | 最小修复与复验方式 |
|---|---|---|---|---|---|---|
| **P1-01** | **P1** | `apps/web-admin/src/pages/credits/AdminCreditCalibrationDrawer.tsx:31-38` 对照 `apps/api/src/modules/credit/credit-maintenance.jobs.ts:13-26` | **手动账务校准结果字段名与后端真实返回值不匹配，导致提示永远显示 `0`**。<br>后端实际返回 `{ scannedTenants, expiredCount, failedTenants }`（`hold-expiry`）、`{ scannedTenants, expiredPointsTotal, failedTenants }`（`bucket-expiry`）、`{ scannedTenants, driftCount, anomalyCount, failedTenants }`（`reconciliation`）；前端却读取不存在的 `res.released`、`res.expiredBuckets`、`res.checked`、`res.processed`。 | 新增 | 是 | 对齐 `CreditMaintenanceJobs` 真实字段名并展示租户数/释放笔数/清理点数/偏差修正数与失败数；在 `AdminCredits.test.tsx` 用真实后端字段结构断言回显文本（AC-09）。 |
| **P1-02** | **P1** | `apps/web-admin/src/pages/credits/AdminCreditsPage.tsx:104-135` | **跨 Tab 切换时将企业名关键词误传给 `tenantId` 引发 400 校验报错**。<br>在「租户账户」Tab 输入企业名（如 `"星澜"`）并查询后，切换至「积分桶 / 变动流水 / 在途冻结」Tab 时，共享的 `appliedKeyword` 被原样作为 `tenantId` 发送，命中后端 `TenantIdSchema`（要求 `tn_` 前缀）报 400。 | 新增 | 是 | 将「租户账户」的 `keyword` 与其他 3 个 Tab 的 `tenantId` 筛选状态拆分，或切换 Tab 时重置非租户 ID 的筛选值；在 `AdminCredits.test.tsx` 补充切换 Tab 回归用例（AC-05）。 |
| **P1-03** | **P1** | `apps/web-merchant/src/pages/billing/MerchantBillingPage.tsx:164-175` | **顶部「活跃积分桶构成」占比图直接消费下方带筛选/分页的 `buckets` 状态，导致筛选表格时图表失真**。<br>用户将下方表格筛选为「已用尽」「已过期」或「仅看 7 天内临期」时，上方「活跃积分桶构成」会变空或仅剩单个分类，而右侧汇总仍显示全部 `summary.availablePoints`，造成数据矛盾。 | 新增 | 是 | 在 `loadSummaryAndTrend` 并发请求一次独立活跃桶列表（`status=ACTIVE, page=1, pageSize=100`）专供 `distributionSegments` 渲染，与下方筛选表完全解耦；在 `MerchantBilling.test.tsx` 断言筛选过期桶时占比图不变（AC-02/03）。 |
| **P1-04** | **P1** | `apps/api/src/modules/credit/credit-date-filter.ts`、`credit-query.port.ts`、`admin-credit.routes.ts` | **后端新增逻辑尚无自动化单测覆盖**。<br>东八区日期闭区间解析、`getUsageTrend` 连续日期补零逻辑以及管理端 `keyword` 检索/名称富化尚无独立测试断言，仅做了编译检查。 | 新增 | 是 | 新增 `apps/api/src/modules/credit/credit-query-enhancements.test.ts`，覆盖东八区闭区间起止边界、`getUsageTrend` 7/30 天补零与聚合、以及 `keyword` 空命中早返回与 `tenantName`/`signedNetAvailablePoints` 组装。 |
| **P2-01** | **P2** | `apps/web-admin/src/pages/credits/AdminCreditsPage.tsx`（582 行）、`AdminCreditActionModals.tsx`（515 行）、`AdminTenantCreditDrawer.tsx`（396 行） | **U6 源文件体量超过 300 行软建议上限**。<br>虽不阻断门禁，但拆出独立弹窗文件（如调账/冻结/校准拆分）与列定义可降低后续维护成本。 | 新增 | 否 | 可在修复 P1 时顺手将 `AdminCreditActionModals.tsx` 拆分为 `AdjustCreditsModal.tsx` 与 `AccountRiskModals.tsx`（或后续迭代治理）。 |

---

## 4. 双 UI Skill 审查结论

- **`lingshu-ui-ux` v4 复核**：零紫粉、零硬编码色值、零原生表单标签、`apps/*` 零视觉类（U4）、画廊登记（U5）与去研发化文案（静默幂等键、「校准余额」「手动账务校准」「积分桶扣减明细」）均通过。
- **`web-design-guidelines` 离线逐行审计**：P0/P1 无障碍与焦点缺陷已清零（`packages/ui/src/chart.tsx:172` 焦点环、`FormField` render-prop 绑定 `aria-invalid`/`aria-describedby`、输入框 `name`/`autoComplete`/`spellCheck` 均已规范）。

---

## 5. 二轮复评闭环记录（2026-12-04）

| 编号 | 状态 | 复核依据（代码位置与测试证据） |
|---|---|---|
| **P1-01** | **已关闭** | `apps/web-admin/src/pages/credits/AdminCreditCalibrationDrawer.tsx:30-46` 已完全对齐 `credit-maintenance.jobs.ts` 的 `scannedTenants / expiredCount / expiredPointsTotal / driftCount / anomalyCount / failedTenants` 字段；`AdminCredits.test.tsx` 新增真实结构断言并通过（17/17）。 |
| **P1-02** | **已关闭** | `apps/web-admin/src/pages/credits/AdminCreditsPage.tsx` 已将账户企业名 `keyword` 与明细 Tab 精确 `tenantId` 状态物理隔离；`AdminCredits.test.tsx` 新增跨 Tab 切换回归断言并通过。 |
| **P1-03** | **已关闭** | `apps/web-merchant/src/pages/billing/MerchantBillingPage.tsx` 已独立拉取 `activeBucketsForChart` 专供占比图渲染，与下方筛选表完全解耦；`MerchantBilling.test.tsx` 回归通过（21/21）。 |
| **P1-04** | **已关闭** | 新增 `apps/api/src/modules/credit/credit-query-enhancements.test.ts` 覆盖东八区日期闭区间、`getUsageTrend` 连续补零与双端默认排序差异，运行 3/3 通过。 |

## 6. 三轮复评记录（方案 A 收拢 + 趋势图悬浮升级，2026-12-04）

**结论：建议合并（零 P0、零 P1；仅 1 项非阻断 P2 死导出清理建议）**

- **架构与清理核验（通过）**：`git status` 证实 `apps/api/src/app.ts`、`tenant-query.port.ts`、`tenant.store.ts`、`tenant.repository.ts`、`apps/web-admin/src/router/routes.tsx`、`App.tsx`、`App.test.tsx` 均已完全还原零冗余；管理端单租户积分面板 `AdminTenantCreditPanel.tsx` 已干净内嵌至 `TenantsPage.tsx` 详情抽屉 `算力积分` Tab，并保留右上角「手动账务校准」入口。
- **图表交互与无障碍核验（通过）**：`packages/ui/src/chart.tsx` 新增全高透明 `<rect>` 悬停热区、竖向虚线参考线与自动防溢出悬浮 Tooltip（`pointer-events-none` + `role="status"`），保留 `<circle tabIndex={0}>` 键盘聚焦环，符合 `web-design-guidelines`。
- **全量验证通过**：`pnpm check:constraints`（U1–U5 全绿）、`db/api build`、`@lingshu/api`（3/3）、`@lingshu/ui`（71/71）、`@lingshu/web-merchant`（21/21）、`@lingshu/web-admin`（16/16）全部退出码 0；已在本地 PG 17 + Redis 7 真库环境启动双端联调验收。
- **P2-02（非阻断建议）**：`apps/web-admin/src/pages/credits/credit-labels.ts:53-102` 残留 5 个原 `AdminCreditsPage` 使用的 `ADMIN_*_OPTIONS` 导出常量当前已无引用，可随时删除以保持精简。
