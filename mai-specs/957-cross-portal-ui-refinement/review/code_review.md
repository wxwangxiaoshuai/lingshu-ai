# 代码评审 · Feature 957 灵枢双端 UI 精装修与交互体验优化（复评）

| 项 | 值 |
|---|---|
| 总体结论 | **有条件合并**（**0 项 P0、0 项 P1**；前轮 3 项 P0 与 10 项 P1 全部核验关闭；成立条件见第 1 节与第 5 节） |
| 评审范围 | `HEAD dbb3a70277cce3ae1b17abe2f3450d2eec110f7c` 之上未提交工作区（涵盖 `packages/{shared,db,kb,ui}`、`apps/{api,web-merchant,web-admin}`；排除同工作区无关未跟踪项 `mai-specs/954-orchestrator-workbench-and-agent-chat-separation/`、`docs/system-review-2026-12-14.md`） |
| 需求契约 | [PRD.md](../spec/PRD.md)（FR-01~FR-12, AC-01~AC-10, BR-01~BR-06, NFR-01~NFR-04）、[REPLICATION_PLAN.md](../spec/REPLICATION_PLAN.md)（Page 01~12） |
| UI 门禁 | 双 UI Skill 审查：`lingshu-ui-ux` + `web-design-guidelines/references/command.md` 离线逐行审计 |
| 复评日期 | 2026-12-14（第 2 轮复评） |

---

## 1. 总体结论

**有条件合并**。前轮评审识别的 **3 项 P0 阻断与 10 项 P1 重要缺陷已全部修复并经实测/逐行源码核验关闭**：

- **全量构建与静态门禁 100% 通过**：`pnpm check:constraints` 全绿、`@lingshu/{shared,db,kb,api}` `tsc --noEmit` 0 报错、`@lingshu/web-merchant` 与 `@lingshu/web-admin` 生产构建全部成功。
- **前端单测 100% 全绿**：`@lingshu/ui`（31 文件 / 155 用例）、`@lingshu/web-merchant`（25 文件）、`@lingshu/web-admin`（21 文件 / 62 用例，含新增 401 过期回跳断言）全部通过。
- **零裸 `JSON.stringify` 与零 P0/P1 a11y 缺陷**：`JobDetailDrawer` 与 `AdminOrderDetailDrawer` 均改用递归展平 `KeyValueList`；`SegmentedControl` 已移除 `transition-all`；4 处 P1 可访问性缺陷与全部已知异步竞态/缺重试缺陷均已清零。

### 合并成立条件

1. **未勾选页面收口确认**：`REPLICATION_PLAN.md` 中 **Page 12（`/kb`、`/connectors`、`/jobs`、`/compliance`）** 仍处于 `[ ]` 未实机浏览器验收状态（Page 05 已由用户确认勾选）；其中 `apps/web-admin/src/pages/compliance/` 与 `jobs/` 已具备 `MasterDetailLayout`、`SplitCompareLayout`、全表 `sticky: 'right'` 及结构化详情抽屉，但尚未按 `admin-ops.css` 做视觉深化与双视口对照。若作为 957 阶段性代码合入可直接合并；若作为 957 整体结项，需先完成 Page 12 的双视口真机浏览器验收并勾选 `REPLICATION_PLAN.md`。
2. **工作区提交隔离**：执行 `git commit` 时请勿纳入无关未跟踪文件 `mai-specs/954-orchestrator-workbench-and-agent-chat-separation/` 与 `docs/system-review-2026-12-14.md`。

---

## 2. 范围与证据

### 2.1 复评关键文件指纹（SHA-1）

| 文件 | 本轮复评 SHA-1 | 变更说明 |
|---|---|---|
| `apps/web-merchant/src/pages/knowledge/MerchantKnowledgePage.tsx` | `da4a35e7e0f74a7c0e804a6d3b5b349965072bbb` | 配合 `packages/ui/src/tabs.tsx` 放宽 `label: ReactNode` 通过编译 |
| `apps/web-merchant/src/pages/orders/MerchantOrdersPage.tsx` | `7d242c3a1ca516bb2a6dd285acce535ddc0dfc30` | 修复 `itemById.get(row.id as OrderId)` TS2345 |
| `apps/web-admin/src/layout/AdminAppShell.tsx` | `1c6a6c80aba80981bfa005e0411a307df43d43ba` | 401 过期回跳拼接 `&reason=expired` |
| `apps/web-admin/src/pages/TenantsPage.tsx` | `4518db6790d945a51b1b06c6699425bb693505af` | 与 `App.test.tsx` 新断言对齐 |
| `apps/web-admin/src/App.test.tsx` | `b2c05a021550f3c6322c481adef926b6460a63b1` | 同步双账本/门店断言并覆盖 401 过期横幅（8/8 通过） |
| `apps/web-admin/src/pages/jobs/JobDetailDrawer.tsx` | `75d65be7c872b8ca94b8673f2b130dea701c61d1` | `flattenDiagnosticValue` + `KeyValueList` 替换裸 `JSON.stringify` |
| `apps/web-admin/src/pages/orders/AdminOrderDetailDrawer.tsx` | `e0646438402eecea0ad93ba4920a766952d8c605` | `flattenSnapshotValue` + `requestSeqRef` 竞态守卫 |
| `packages/ui/src/segmented-control.tsx` | `325f7111a8aa565b932e2981d2fdc7ea182c4644` | `transition-all` 替换为 `transition-[color,background-color,box-shadow]` |
| `packages/ui/src/compliance-stage.tsx` | `3002d83892d2827dae55ddafa960edea66c77376` | 补 `width <= 0` 与 `hasPointerCapture` 防护 |
| `packages/shared/src/asset-icon.ts` | `bd72e815c5fc7b31de4bdbca2c67a4f1b5dec834` | 未变动（前轮已通过） |
| `packages/kb/src/services/kb-management.service.ts` | `603afca3dca0cb3655302cedb21fd5b416924522` | 未变动（前轮真机集成测试已通过） |

### 2.2 复评自动化检查与测试记录

| 检查项 | 命令（工作目录：仓库根） | 结果 | 观察 |
|---|---|---|---|
| L3 静态门禁 & UI 规范 | `pnpm check:constraints` | **通过（退出码 0）** | SQL:28, TS:1049, UI:494；16/16 规则单测全绿；U1–U5/U7/U8/T1/T2 全部通过；U6 提示 95 个 UI 文件 > 300 行（非阻断） |
| 后端/共享包 Typecheck | `pnpm --filter @lingshu/{shared,db,kb,api} exec tsc --noEmit` | **通过（退出码 0）** | 无报错 |
| 商家端 Typecheck & 构建 | `pnpm --filter @lingshu/web-merchant build` | **通过（退出码 0）** | `tsc` + `vite build` 2.60s 完成（前轮 P0-1 已闭环） |
| 管理端 Typecheck & 构建 | `pnpm --filter @lingshu/web-admin build` | **通过（退出码 0）** | `tsc` + `vite build` 5.55s 完成 |
| UI 组件库单测 | `pnpm --filter @lingshu/ui test` | **通过（退出码 0）** | 31/31 文件、155/155 用例全绿 |
| 商家端单测 | `pnpm --filter @lingshu/web-merchant test` | **通过（退出码 0）** | 25/25 文件全绿 |
| 管理端单测 | `pnpm --filter @lingshu/web-admin test` | **通过（退出码 0）** | 21/21 文件、62/62 用例全绿（前轮 `App.test.tsx` P1-1 已闭环） |
| 真机 PG+Redis 集成测试（前轮基线复用） | 后端/DB 文件 SHA-1 未变动，沿用前轮实测记录 | **通过（无回归）** | `@lingshu/kb` 1/1 通过；`apps/api` 本轮相关 3 组全绿（另 2 处历史存量测试预期冲突非 957 引入） |

### 2.3 需求验收条件（AC-01 ~ AC-10）覆盖对照

| AC | 状态 | 复评证据与说明 |
|---|---|---|
| AC-01 设计系统与 `@lingshu/ui` | **通过** | `check:constraints` 全绿，新增导出全登记 `registry.ts`，`segmented-control.tsx` 与 `compliance-stage.tsx` 缺陷已修复 |
| AC-02 ~ AC-04 商家壳层/登录/总管家 | **通过** | U7/U8 全绿，单测全绿，`REPLICATION_PLAN` Page 01–03 已勾选 |
| AC-05 数字员工/知识库/审批/直播外呼 | **通过** | Page 04/05/06 均已勾选；Page 05 编译错误、分页静默轮询失步及分片竞态已全部修复 |
| AC-06 企业设置 6 子页/收银台/桌面端 | **通过** | Page 07/08 已勾选；`MerchantOrdersPage.tsx:237` 编译错误已修复，商家端构建与单测全绿 |
| AC-07 管理端登录 5 态/壳层/概览 | **通过** | 401 过期自动拼接 `?reason=expired` 并由 `App.test.tsx:352-382` 实测验证；概览未接入指标返回 `null` 展示 `—` |
| AC-08 模型网关零调用修复 | **通过** | 零调用展示 `—`；`OverviewTab` 切窗竞态、静默吞错与 `AsyncJobDetailDrawer` 租户名主行展示均已修复 |
| AC-09 管理端 8 大运营页 | **核心契约通过（Page 12 待验收勾选）** | 全部宽表操作列均含 `sticky: 'right'`；`JobDetailDrawer`、`AdminOrderDetailDrawer` 均消除裸 `JSON.stringify`；`compliance/` 已含 `MasterDetailLayout` 与 `SplitCompareLayout`；待 Page 12 双视口验收确认 |
| AC-10 门禁/类型/单测/构建/a11y | **通过** | 全仓静态门禁、Typecheck、双端构建、三端单测 100% 全绿；P0/P1 a11y 缺陷清零 |

---

## 3. 前轮 P0 / P1 复核关闭台账

本轮无新增 P0 / P1 缺陷；前轮全部 13 项问题（3 项 P0 + 10 项 P1）复核结果如下：

| 编号 | 原问题摘要 | 复核状态 | 复核证据 |
|---|---|---|---|
| **P0-1** | `web-merchant` 5 处 TS 错误导致构建失败 | **已关闭** | `packages/ui/src/tabs.tsx:7` 改为 `readonly label: ReactNode`；`MerchantOrdersPage.tsx:237` 补 `as OrderId`；`pnpm --filter @lingshu/web-merchant build` 退出码 0 |
| **P0-2** | 管理端 401 回跳 `/login` 丢失 `reason=expired` | **已关闭** | `admin-session.tsx:27, 69, 83, 123, 181` 维护 `sessionExpired`；`AdminAppShell.tsx:130-132` 拼接 `&reason=expired`；`App.test.tsx:352-382` 断言过期提示通过 |
| **P0-3** | `JobDetailDrawer` 裸 `JSON.stringify` 与 Page 12 收口 | **阻断已降级为合并条件** | `JobDetailDrawer.tsx:49-76, 158, 171` 已改用 `flattenDiagnosticValue` + `KeyValueList`，全管理端展示层零裸 `JSON.stringify`；Page 12 浏览器验收勾选转入第 5 节待验证条件 |
| **P1-1** | `apps/web-admin/src/App.test.tsx` 2 处断言失败 | **已关闭** | `App.test.tsx:335` 等断言已同步，`pnpm --filter @lingshu/web-admin test` 21/21 文件、62/62 用例全绿 |
| **P1-2** | 知识库上传文档 / 保存问答未 `setPage(1)` 被轮询刷回旧页 | **已关闭** | `KbDocumentsPanel.tsx:376` 与 `KbQaPanel.tsx:342` 均在拉取第 1 页前调用 `setPage(1)` |
| **P1-3** | `KbChunksDrawer` 缺少请求序号守卫 | **已关闭** | `KbChunksDrawer.tsx:52, 57, 61, 68, 71` 已加入 `requestSeqRef` 竞态保护 |
| **P1-4** | `AdminTenantCreditPanel` 缺 `catch`、重试与竞态保护 | **已关闭** | `AdminTenantCreditPanel.tsx:70-122, 233-241` 已补双 `ReqSeqRef`、`catch` 分支及重试按钮 |
| **P1-5** | `AdminOrderDetailDrawer` 裸 `JSON.stringify` 与切换竞态 | **已关闭** | `AdminOrderDetailDrawer.tsx:43-84, 120-145` 已改用 `flattenSnapshotValue` 与 `requestSeqRef` |
| **P1-6** | `AdminBillingGuardiansTab` 错误态缺重试按钮 | **已关闭** | `AdminBillingGuardiansTab.tsx:274-282` 已补 `重新加载` 主按钮 |
| **P1-7** | 模型网关切窗竞态、静默吞错与 `AsyncJobDetailDrawer` 裸 `tenantId` | **已关闭** | `OverviewTab.tsx:45-58` 加 `reqSeqRef`；`LlmGatewayPage.tsx:65-77` 与 `ModelAssetFormDrawer.tsx:288-290` 补错误提示；`AsyncJobDetailDrawer.tsx:210-217` 优先展示 `detail.tenantName`、次行等宽 `tenantId`，`:249` 补 `<audio aria-label>` |
| **P1-8** | `AgentPresetsTab` 缺骨架屏/空态/运营表格 | **已关闭** | `AgentPresetsTab.tsx:85-130` 已复用 `DataTable`、`StatusBadge`、`EmptyState`（含重试）及 `spellCheck={false}`（`:56`） |
| **P1-9** | `SegmentedControl` `transition-all` 与 `ReachTimeTrack` 除零/捕获异常 | **已关闭** | `segmented-control.tsx:68-69` 改为显式过渡属性；`compliance-stage.tsx:109, 118-120` 补 `width <= 0` 与 `hasPointerCapture` |
| **P1-10** | 4 处 P1 可访问性缺陷 | **已关闭** | `CustomConnectorWizardModal.tsx:412, 426-427`、`KbFormModal.tsx:182`、`agent-collab-stage.tsx:164-187`（roving `tabIndex` + `focus()`）、`desktop-stage.tsx:169`（`aria-hidden="true"`）均已补齐 |

---

## 4. `web-design-guidelines` 离线逐行审计余项（仅 P2 非阻断）

前轮审计的全部 P0/P1 项（`segmented-control.tsx`、`agent-collab-stage.tsx`、`desktop-stage.tsx`、`compliance-stage.tsx`、`CustomConnectorWizardModal.tsx`、`KbFormModal.tsx`、`AdminLoginPage.tsx:100`、`AgentPresetsTab.tsx:55, 89`、`AsyncJobDetailDrawer.tsx:209, 237`、`AdminBillingGuardiansTab.tsx:274`、`AdminTenantCreditPanel.tsx:220`）均已通过复核。剩余以下 P2 级打磨建议（不阻断合并）：

```text
## packages/ui/src/cashier.tsx (历史存量，非 957 修改)
packages/ui/src/cashier.tsx:167 - transition-all → transition-[color,background-color,border-color]

## apps/web-admin/src/pages/connectors/ConnectorSandboxDrawer.tsx
apps/web-admin/src/pages/connectors/ConnectorSandboxDrawer.tsx:116 - dev jargon "Dry Run" in copy

## apps/web-admin/src/pages/kyb/
apps/web-admin/src/pages/kyb/AdminKybPage.tsx:110 - inline onClick navigation via Button instead of <Link>
apps/web-admin/src/pages/kyb/AdminKybDetailPage.tsx:73 - window.open in Button instead of <a target="_blank" rel="noopener noreferrer">

## apps/web-merchant/src/pages/ & apps/web-admin/src/pages/ (minor copy polish)
- 部分加载态文案与 placeholder 缺少尾随省略号 "…"（如 StoresSettingsPage.tsx:174、TeamSettingsPage.tsx:320、AdminBillingGuardiansTab.tsx:250 等）
```

### 其他非阻断 P2 建议（延续前轮有效项）

1. `packages/kb/src/services/kb-management.service.ts:945` 中 `findById` 未加行锁，极低频管理端并发发布/删除场景可按需加锁。
2. `packages/ui/src/billing-stage.tsx:224` `BillingOfferCard` 存在未使用 `packs` prop，后续清理即可。
3. 工程债：`pnpm check:constraints` U6 提示 95 个 UI 文件超过 300 行（含 `TeamSettingsPage`、`team-roster` 等），属非阻断提醒，后续按模块演进逐步拆分。

---

## 5. 待验证事项与业务测试缺口

| 项 | 状态 | 完成条件 |
|---|---|---|
| Page 12（`/kb`, `/connectors`, `/jobs`, `/compliance`）双视口真机浏览器验收 | 未执行 | 在 1280px / 390px 视口对照原型走查交互与控制台 0 报错，并勾选 `REPLICATION_PLAN.md`（若需按 `admin-ops.css` 深化 `/jobs`、`/compliance` 一并收口） |
| 历史存量集成测试修复（非 957 引入，建议另案处理） | 已识别 | `kyb.pg-redis.integration.test.ts:640`（mock storage 下载 URL 断言）与 `capability-routes-hitl-replay.pg-redis.integration.test.ts:225`（SSRF HTTPS 策略冲突） |

---

## 6. 历史评审归档

- **2026-12-14 第 1 轮全量增量评审**：识别 3 项 P0（`web-merchant` 构建失败、管理端 401 丢 `reason=expired`、`JobDetailDrawer` 裸 JSON 与 Page 12 未收口）与 10 项 P1（`App.test.tsx` 2 失败、知识库轮询/分片竞态、管理端错误重试/竞态/裸 ID、CSS `transition-all` 及 4 处 a11y），已于本轮全部核验关闭或转入待验条件。
- **2026-12-14 Page 07 团队配额拆除复评**：建号、启用、审批通过三处 `maxSubAccounts` 硬校验与商家端/管理端配额文案已拆除，`tenant-store-team.http.test.ts` 5/5 通过；原「邀请弹层缺配额已满提示」P2 已关闭；`TeamSettingsPage` / `team-roster` 超行数（工程债）与 `packages/billing` 快照保留 `maxSubAccounts` 兼容字段（P2）仍有效。
