# 903 代码评审报告（Code Review · 复评通过）

> **Feature**：903（法务合同台账主动预警、高频模板引导起草与企微客诉直通）  
> **有效需求来源**：[PRD.md](../spec/PRD.md)（`FR-01`~`FR-10`、`FR-C01`~`FR-C03`、`BR-01`~`BR-06`、`AC-01`~`AC-08`）  
> **技术设计**：[TECH_DESIGN.md](../design/TECH_DESIGN.md) & [design_review.md](design_review.md)  
> **初评日期**：2026-12-30（指纹 `b644eb305787774f0e2cad9ece491a772bce23fa4f60f733112d127ca9fa99dd`）  
> **复评日期**：2026-12-30  
> **复评比较基线**：`HEAD` = `main` @ `7bf5bef99442fe1386f22461956e39306f9ad5e8` vs 当前工作区（59 个已修改文件 + 39 个 903 新增未跟踪文件；工作区含无关未跟踪目录 `mai-specs/904-official-lightweight-connectors-and-capability-ux/`，未纳入本次 903 范围）  
> **复评 903 工作区内容指纹（SHA-256）**：`2f296686d7e003067b3f223fb6cff5094953ac9bec35f3bfecadd9c3d60755b7`

---

## 1. 总体结论：**建议合并（复评通过，0 项未关闭 P0/P1 阻断）**

初评检出的 **2 项 P0 阻断缺陷（P0-1~P0-2）**、**5 项 P1 阻断缺陷（P1-1~P1-5）**、**6 项 `web-design-guidelines` 逐行审计问题** 及 **3 项核心 AC 真机集成验证缺口（AC-03/AC-06/AC-07）** 均已完成修复并经真实 PostgreSQL + Redis 集成测试、前端组件测试与静态约束门禁全量复验通过：

- `pnpm check:constraints`（SQL 72 / TS 2266 / UI 949 / 30 项门禁单测 / UI 规范校验）全部通过；
- 5 套自动化验证总计 **94 个测试用例（含 15 个真机 PG + Redis 集成用例）100% 全绿**，实测 PG 零脏数据残留（`Leftover 903 test tenants: 0`）；
- `AC-01`~`AC-08` 全部具备可复查的代码与测试证据，剩余仅保留 4 项非阻断 P2 体验与微调建议。

---

## 2. 范围与证据

### 2.1 复评已执行检查与结果

| 检查项 | 执行命令 / 范围 | 退出码 | 观察结果 |
| --- | --- | --- | --- |
| L3 静态约束与 UI 门禁 | `pnpm check:constraints` | `0` | SQL (72) / TS (2266) / UI (949) 全绿，30/30 门禁单测通过，UI 规范校验通过 |
| 产物构建与分包类型检查 | `@lingshu/ui` build + `@lingshu/core-domains` build + `job-worker` / `agent-worker` / `web-merchant` `tsc --noEmit` + `api` 903 文件类型核查 | `0` | 全部 903 变更包与文件 0 报错（`apps/api` 仅存 3 处非 903 存量报错于 `src/modules/agent/agent.service.ts:440-456`） |
| 903 / 905 + 企微客诉真机 PG/Redis 集成 | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/core-domains exec vitest run src/legal/legal-903.test.ts src/legal/legal-domain.test.ts src/legal/legal-903.pg-redis.integration.test.ts src/legal/legal-workbench.pg-redis.integration.test.ts src/wecom/services/wecom-sidebar-complaint.pg-redis.integration.test.ts` | `0` | 5 文件 / **18 用例全绿**（覆盖 P0-2 跨店 IDOR、P1-2 补日期自动生节点、AC-02 防重与抽要素、AC-04 AI 定制微调重导、P1-3 & AC-06 客诉急救与上报消警闭环） |
| `job-worker` 异步审查与巡检真机集成 | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/job-worker exec vitest run src/handlers/legal-async-and-sweep.pg-redis.integration.test.ts` | `0` | 1 文件 / **2 用例全绿**（覆盖 P0-1 异步 Playbook 注入、AC-03 30/15/7 天按人隔离合并播报、状态推进与二次重跑 100% 幂等） |
| API IDOR、AC-07 MCP 计费 & 908 驾驶舱真机集成 | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api exec vitest run src/modules/legal/legal-idor-and-cancel.pg-redis.integration.test.ts src/modules/legal/legal-mcp-metering.pg-redis.integration.test.ts src/modules/dashboard/dashboard.pg-redis.integration.test.ts` | `0` | 3 文件 / **8 用例全绿**（覆盖 AC-07 & T3 存量 Seed 回归、Hold->Commit、24h 缓存命中扣分且成本归零、NOT_CONFIGURED 0 Hold、超时 100% 释冻零泄漏） |
| 企微侧边栏前端单测（含 340px 客诉急救） | `pnpm --filter @lingshu/web-merchant exec vitest run src/pages/wecom-sidebar/wecom-sidebar.test.tsx` | `0` | 1 文件 / **4 用例全绿**（新增 AC-06 客诉急救模式切换、禁说雷区、安全话术填入与 10m 防重上报测试） |
| 计费包全量单测与 Redis Lua 集成 | `TEST_REDIS_URL=... pnpm --filter @lingshu/billing test` | `0` | 12 文件 / **62 用例全绿**（含 6 个新 MCP `meterKey` 与真实 Redis 积分热闸门） |
| 本地共享 PG 零脏数据核验 | Node 只读查询 `SELECT id, name FROM tenants WHERE name LIKE '903%'` | `0` | `Leftover 903 test tenants: 0`（零测试残留） |
| UI 双 Skill 复审 | 对照 `lingshu-ui-ux/SKILL.md` + 离线直读 `web-design-guidelines/references/command.md` 复核全部 11 个新增/修改 UI 文件及历史价文案全局扫描 | 已完成 | 旧一口价/假余次 0 残留；全部 11 个 UI 文件 `web-design-guidelines` 逐行复审 `pass` |

### 2.2 验收条件（AC-01 ~ AC-08）最终覆盖矩阵

| AC | 核心要求 | 实现状态 | 测试 / 证据状态 | 结论 |
| --- | --- | --- | --- | --- |
| **AC-01** | `/legal` 4 Tab 与三角色多门店隔离 | 完整（P0-2 模板起草与转台账门店守卫已补齐） | `legal-903.pg-redis` 实测运营 403、M1 店长对 HQ/M2 台账与模板草稿 `create/patch/export/createLedger` 全返回 403 | **通过** |
| **AC-02** | 4 路径入账、防重、AI 抽要素、`PENDING_DATE` 补日期 | 完整（P1-2 前后端补日期生节点 + P1-4 `FileUploader` & `legal/contract_doc` 直传已补齐） | `legal-903.pg-redis` 实测手工/续约/模板转入防重 409、`extractFromFiles` 与 `PENDING_DATE` 补日期生成双节点并推进 `EXPIRING_SOON` | **通过** |
| **AC-03** | 30/15/7 天幂等巡检 + 946 按人隔离 + 908 联动消警 | 完整 | `legal-async-and-sweep.pg-redis` 端到端连续 2 次执行 `sweepLegalLedgerAlertsForTenant`，验证老板合并收 3 份、M1/M2 店长按店隔离、运营 0 投递、`ACTIVE -> EXPIRING_SOON` 与第 2 次 0 重复 | **通过** |
| **AC-04** | 15 套模板行业推荐、法定校验、双模式起草与微调重导 | 完整（P1-5 弹窗复弹已修复） | `legal-903.test` + `legal-903.pg-redis` 覆盖 15 套推荐、硬红线校验、`STANDARD`/`AI_CUSTOM`（含 Playbook 注入）、0 分微调保存与 `.docx` 导出 | **通过** |
| **AC-05** | Playbook 20 条上限、双端注入与历史不可变 | 完整（P0-1 `job-worker` 补注 `playbookQuery`） | `legal-903.pg-redis` + `legal-async-and-sweep.pg-redis` 覆盖 20 条上限、历史不可变与异步 `createLegalAsyncHandlers` 命中 `playbookRuleTitle` | **通过** |
| **AC-06** | 927 侧边栏（340px）客诉急救、上报闭环与 908 雷达 | 完整（P1-3 DB 失败删防重锁 + `storeId` 防篡改、P1-5 弹窗防重复拉取） | `wecom-sidebar-complaint.pg-redis` + `wecom-sidebar.test.tsx` 全覆盖合规改写、`complaint_aid_count` 递增、超时降级、越权 403、DB 失败可重试、10m 防重、946 按店播报、908 探针与 PC 结案消警 | **通过** |
| **AC-07** | 905/903 全站统一按量计费收口（零特例） | 完整（P1-1 前端与 `sys_legal` 旧一口价/假余次清零） | `legal-mcp-metering.pg-redis` + `catalog-pricing.test` 覆盖 T3 存量 Seed 回归、6 MCP 工具 Hold->Commit、24h 缓存命中扣分(`cacheHit=true, cost=0`)、NOT_CONFIGURED 0 Hold、超时 100% 释冻 | **通过** |
| **AC-08** | `sys_legal` +3 工具与门禁审计 | 完整（`sys_legal` 工具描述已同步按量计费口径） | `pnpm check:constraints` 全绿 + `web-design-guidelines` 11/11 UI 文件 `pass` | **通过** |

---

## 3. 初评关键发现复核与关闭记录

| 编号 | 级别 | 问题描述 | 复评状态 | 修复位置与复核依据 |
| --- | --- | --- | --- | --- |
| **P0-1** | P0 | `job-worker` 异步合同审查漏注 `playbookQuery` | **已关闭** | [apps/job-worker/src/worker-app.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/worker-app.ts#L1629)（及超期续跑处 [L1718](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/worker-app.ts#L1718)）已注入 `playbookQuery: createLegalPlaybookService({ db: dbPool.db })`；[legal-async-and-sweep.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/handlers/legal-async-and-sweep.pg-redis.integration.test.ts#L98-L152) 真机复验通过。 |
| **P0-2** | P0 | 模板起草与转台账缺失门店隔离校验（跨店 IDOR） | **已关闭** | [template-draft.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/legal/services/template-draft.service.ts#L93-L120) 新增 `assertDraftRecordScope` 并覆盖 `createDraft`/`patchDraftClauses`/`exportDraftDocx`；[contract-ledger.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/legal/services/contract-ledger.service.ts#L232-L246) `createLedger` 已校验 `sourceDraftId` 存在性与门店范围；[legal-903.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/legal/legal-903.pg-redis.integration.test.ts#L278-L355) 真机断言全部返回 403。 |
| **P1-1** | P1 | 前端与 `sys_legal` 遗留 905 旧固定价与“余 99”假计数器 | **已关闭** | 已清除 [ContractsWorkbenchTab.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/legal/ContractsWorkbenchTab.tsx#L479-L598)、[MarketingAuditTab.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/legal/MarketingAuditTab.tsx#L211)、[ContractReviewWorkspace.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/legal/ContractReviewWorkspace.tsx#L283-L287)、[legal-finding-card.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/ui/src/legal/legal-finding-card.tsx#L204-L208) 与 [sys-legal.pack.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/sys-legal.pack.ts#L77) / [L157](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/sys-legal.pack.ts#L157)；全局扫描 `15 积分|10 积分|5 积分|estimatedPoints|余 99|体验版含` 0 命中。 |
| **P1-2** | P1 | `PENDING_DATE` 补日期前后端双断链 | **已关闭** | 后端 [contract-ledger.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/legal/services/contract-ledger.service.ts#L406-L465) 在 `expiryDate`/`autoRenew` 变更时自动同步/补齐 `CONTRACT_EXPIRY` 与 `AUTO_RENEW_NOTICE` 并重算状态；前端 [ContractLedgerTab.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/legal/ContractLedgerTab.tsx#L294-L303) 与 [LedgerDetailModal.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/legal/LedgerDetailModal.tsx#L207-L267) 补齐快捷补填入口；真机集成已验证补日期后自动转 `EXPIRING_SOON` 并生成节点。 |
| **P1-3** | P1 | 企微客诉上报 DB 失败锁死 10 分钟且 `storeId` 可篡改 | **已关闭** | [wecom-sidebar-copilot.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-sidebar-copilot.service.ts#L1685-L1785) 非老板越权传他店 `storeId` 直接 403 且不抢锁，事务 `catch` 立即删除 `dedupKey`；[wecom-sidebar-complaint.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-sidebar-complaint.pg-redis.integration.test.ts#L266-L315) 真机复验通过。 |
| **P1-4** | P1 | 历史合同录入弹窗缺失 PDF/Word/拍照文件上传 | **已关闭** | 后端 [apps/api/src/app.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/app.ts#L780-L795) 注册 `legal/contract_doc`（PDF/DOCX/图片，≤20MB，`legal.contract.review` 权限）；前端 [LedgerEntryModal.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/legal/LedgerEntryModal.tsx#L184-L199) 接入 `@lingshu/ui` `FileUploader` + `useFileUpload`（≤20 文件），真实 `fileFormat` 与 `sourceFileIds` 贯通抽取与建档。 |
| **P1-5** | P1 | `DisputeDetailModal` 重复拉取、`TemplateLibraryPanel` 关闭后复弹 | **已关闭** | [DisputeDetailModal.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/legal/DisputeDetailModal.tsx#L33-L56) 使用 `onCloseRef` + `cancelled` 守卫仅依赖 `[disputeId]`；[TemplateLibraryPanel.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/legal/TemplateLibraryPanel.tsx#L37-L54) 用 `consumedInitialCodeRef` 确保深链仅自动打开一次。 |

**复评新增发现**：无 P0 / P1 新增缺陷。

---

## 4. 待验证事项

- **自动化与真机验证**：初评列出的 3 项合并前置验证缺口（AC-03 巡检、AC-06 客诉闭环、AC-07/T3 MCP 按工具计费）均已落地并全部跑绿，**当前无合并阻塞验证缺口**。
- **可选人工走查（非阻断）**：可在真实企微工作台侧边栏（340px 窄窗）及商家端 `/legal` 浏览器页面下目视确认历史合同 PDF/拍照文件 COS 直传预览体验。

---

## 5. 其他建议（P2 非阻断 & `web-design-guidelines` 复审结果）

### 5.1 后续迭代可选微调（P2 非阻断）
- **台账多店筛选与快捷入口**：[ContractLedgerTab.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/legal/ContractLedgerTab.tsx) 后续可按需补齐多店租户门店下拉筛选与行内「发起续约重审」直达。
- **Playbook 编辑与审阅台确认弹窗**：[ContractReviewWorkspace.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/legal/ContractReviewWorkspace.tsx#L302-L320) 点击「记住为公司底线」后续可升级为预填确认小弹窗；[LegalPlaybookPanel.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/legal/LegalPlaybookPanel.tsx) 可补齐自定义底线编辑按钮。
- **模板转台账金额自动回填**：[TemplateDraftModal.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/legal/TemplateDraftModal.tsx#L144-L156) 转台账时可按模板字段自动拼接 `amountText`。
- **巡检与节点批量 I/O 优化**：`legal-ledger-alert-sweep.handler.ts` 与 `legal-ledger.repo.ts` 中 `check:constraints` 报出的有界循环 I/O 提示（单合同 ≤12 节点）后续可按批次 SQL 进一步收敛。

### 5.2 `web-design-guidelines` 离线逐行复审报告（11/11 全通）

```text
## apps/web-merchant/src/pages/legal/DisputeDetailModal.tsx
✓ pass (<label htmlFor> + aria-label + trailing "…" + stable effect deps fixed)

## apps/web-merchant/src/pages/legal/LegalPlaybookPanel.tsx
✓ pass (name + autoComplete="off" added on param TextInput)

## apps/web-merchant/src/pages/legal/TemplateDraftModal.tsx
✓ pass (name attribute added on clause Textarea)

## apps/web-merchant/src/pages/legal/ContractLedgerTab.tsx
✓ pass (filter/status synced to URL query params + min-w-0/break-words fixed)

## apps/web-merchant/src/pages/legal/LedgerDetailModal.tsx
✓ pass (quick date-edit form with name/aria-label/autoComplete)

## apps/web-merchant/src/pages/legal/LedgerEntryModal.tsx
✓ pass (FileUploader integrated, ≤20 files / ≤20 MB)

## apps/web-merchant/src/pages/legal/TemplateLibraryPanel.tsx
✓ pass (consumedInitialCodeRef prevents re-open on filter change)

## apps/web-merchant/src/pages/legal/MerchantLegalPage.tsx
✓ pass

## apps/web-merchant/src/pages/legal/ContractReviewWorkspace.tsx
✓ pass (legacy followupRemaining counter removed)

## apps/web-merchant/src/pages/wecom-sidebar/SidebarComplaintFirstAidPanel.tsx
✓ pass

## apps/web-merchant/src/pages/wecom-sidebar/SingleChatCopilotView.tsx
✓ pass
```
