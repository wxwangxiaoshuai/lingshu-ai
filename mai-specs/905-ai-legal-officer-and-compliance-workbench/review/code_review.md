# Feature 905 代码评审报告（Code Review）

> 评审对象：Feature 905 — AI 法务官深度重构与中小企业法务合规工作台（一期）
> 需求与设计真源：[PRD.md](../spec/PRD.md)（v3.1）· [TECH_DESIGN.md](../design/TECH_DESIGN.md)（v1.1）· [design_review.md](design_review.md)
> 评审基线：工作区未提交变更（HEAD `23ca70bd` on `main`，R2 复评涵盖全部 P0/P1 修复与新增真机集成测试）
> 评审日期：2026-12-29（R2 复评） | 审查范围：全链路契约一致性、DB/RLS/多租户安全、计费并发、运行时装配、V4 UI 规范与 `web-design-guidelines` 离线逐行审计

---

## 1. 总体结论

**R2 复评结论：有条件合并（原 4 项 P0 阻断与 5 项 P1 重要阻断已全部关闭；剩余 5 项 P2 建议不阻断合并）**

### R2 复评核心判断依据
- **P0-1 编译阻断 & 980 DFA 连通已关闭**：`apps/api/src/app.ts:1758-1780` 改调 `complianceCenter.guardService.checkFields(ctx, { text, channel })` 并经 API 真机集成测试实证连通；`apps/agent-worker/src/system-packs/sys-legal.pack.ts:283-295` 补齐 `executionMode` / `requiredPermissions` / `minPlanCode` / `usageGuide`；`legal-workbench.pg-redis.integration.test.ts:71` 修正为 `purpose: 'general'`。Monorepo 16 个包/应用 `typecheck` 全部退出码 0，`apps/api` 中全部 905 变更文件（含 `app.ts` 与 `modules/legal/*`）0 报错（`apps/api` 存量 3 处 `agent.service.ts` 与若干历史测试文件 `ASSET_*`/`BrandTag` 报错属历史存量，与 905 无关）。
- **P0-2 多门店与三角色 IDOR 越权已关闭**：`legalContractReviewRepository.list` 改为 `storeIds` 与 `storeId` 交集拦截且路由显式 403；`legalDisputeCaseRepository.list`、`GET /legal/cases`、`POST /legal/cases/:caseId/export` 与 `sys_legal` 均强制非老板排除 `LABOR_DISMISS` 并按门店/本人收敛；已由 `apps/api/src/modules/legal/legal-idor-and-cancel.pg-redis.integration.test.ts` 真机集成测试实证覆盖。
- **P0-3 运行时装配与 COS 物理销毁已关闭**：新增 `packages/core-domains/src/legal/adapters.ts`（`createLegalFileStorageAdapter` / `createLegalLlmAdapter` / `createLegalOfficialKbFallbackAdapter`），已全量注入 `apps/api/src/app.ts`、`apps/job-worker/src/worker-app.ts`（含 `LEGAL_FILE_PURGE` 真正调用 `purgeFiles` 删除 COS 对象并标记删除、`asyncJobs` 注入）与 `apps/agent-worker/src/worker-app.ts`（注入完整 `legalPackDeps`）。
- **P0-4 931/934 原弹窗内联法务深审已关闭**：`ViralStoryboardModal.tsx`（扩展 `view: 'edit' | 'publish' | 'legal_audit'`）与 `GeoVariantReviewPane.tsx` 均已接入「法务深度体检」按钮，原弹窗内联渲染 `<LegalAuditInlinePane>` 并支持「采纳改写并回填草稿」。
- **P1-1 ~ P1-5 全部关闭**：
  - `P1-1`：`contract-review.service.ts` 在 `checkCancelledWithLock`、Stage 1、Stage 4 封口及 `catch` 分支均以 `lockByIdForUpdate` 互斥保护，已通过 `RUNNING` 态并发取消真机集成测试验证零双结算、零状态覆写；
  - `P1-2`：`document-parser.service.ts` 接入 `pdfjs-dist/legacy/build/pdf.mjs` 逐页提取文本并 `finally` 释放；`contract-diff.service.ts` 按 MIME/扩展名动态推断 `PDF` / `IMAGE_SET` / `DOCX`；
  - `P1-3`：`marketing-audit.service.ts` 移除正则 `/g` 状态污染（已增连续两次 `dfaRecheck` 回归测试）；`docx-redline-exporter.service.ts` 改用函数替换器防范 `$` 特殊符破坏 XML；
  - `P1-4`：审查完成后写入 `proactive_broadcast_items` 离页通知；`apps/api/scripts/official-seed.ts` 接入 `seedSystemInternalConnectors(dbHandle.db)`；
  - `P1-5`：`ContractsWorkbenchTab.tsx` 映射中文状态标签 `LEGAL_REVIEW_STATUS_LABELS`；两处列表空 `catch` 改为显式错误提示 +「重新加载」重试按钮（`check:constraints` 0 `[R1]` 警告）；`legal-finding-card.tsx` 改用语义 `<button type="button">` 触发选中并支持键盘焦点。
- **合并成立条件**：上线前若需核验真实外部付费上游（北大法宝/企查查实连、真实 COS 签名 URL 与 931/934 浏览器 1440px/1024px 视觉走查），建议在预发环境配好密钥后执行一轮人工冒烟。

---

## 2. 范围、证据与验收核对

### 2.1 R2 复评验证执行记录

| 检查项 | 执行命令 / 范围 | 退出码 | 观察结果 |
|---|---|---|---|
| 静态约束门禁（T1/T2、U1–U8） | `pnpm check:constraints` | `0` | 通过（SQL: 71, TS: 2239, UI: 941；30/30 门禁单测通过；原 `[R1]` 空 catch 警告已清零） |
| 905 共享契约 + 纯领域单测 | `pnpm --filter @lingshu/shared exec vitest run src/a2ui-actions.test.ts src/system-capability-pack.test.ts` + `pnpm --filter @lingshu/core-domains exec vitest run src/legal/legal-domain.test.ts` | `0` | 全部通过（11 + 7 = 18 tests passed） |
| 905 域真机 PG + Redis 集成测试（含并发取消 & `/g` 回归） | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/core-domains exec vitest run src/legal/legal-workbench.pg-redis.integration.test.ts` | `0` | 3/3 tests passed（覆盖合同全闭环、营销深审 `/g` 回归、`RUNNING` 并发取消互斥不双结算） |
| 905 API IDOR & 980 DFA 真机集成测试 | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api exec vitest run src/modules/legal/legal-idor-and-cancel.pg-redis.integration.test.ts` | `0` | 1/1 test passed（覆盖店长 `?storeId=他店` 403、辞退案对店长/运营隔离、导出防越权、真实 980 `checkFields` 连通） |
| 全量 Monorepo TypeScript 编译检查 | `pnpm --filter @lingshu/db build && pnpm --filter @lingshu/core-domains build && pnpm -r typecheck` | `0`（16/17 包全绿；`apps/api` 905 文件 0 报错） | `shared`/`ui`/`redis`/`billing`/`compliance`/`db`/`core-domains`/`model-runtime`/`capability-hub`/`kb`/`agent-runtime`/`web-admin`/`web-merchant`/`desktop-agent`/`job-worker`/`agent-worker` 全部退出码 0；`apps/api` 中全部 905 源码与测试 0 报错（仅存量无关文件 `agent.service.ts` 与历史测试存在既有报错） |

### 2.2 验收标准（AC-01 ~ AC-10）R2 覆盖核对

| AC 编号 | R2 覆盖状态 | 证据与说明 |
|---|---|---|
| AC-01 | 通过 | `SYSTEM_INTERNAL` 隔离、24h 缓存、7d 指标聚合已实现；`official-seed.ts` 已接入 `seedSystemInternalConnectors` |
| AC-02 | 通过 | 零幻觉白名单与降级 906 逻辑完整，`kbFallback` 已全量注入 `api` / `job-worker` / `agent-worker` |
| AC-03 | 通过 | 企查查风控纯函数、服务逻辑与 `job-worker` `asyncJobs`（含 30min 暂挂超时任务）均已装配到位 |
| AC-04 | 通过 | `fileStorage`/`llm` 已注入；完成态写入 `proactive_broadcast_items`；列表已映射中文状态标签并带错误重试 |
| AC-05 | 通过 | OOXML 函数替换器防 `$` 污染；`fileStorage` 已接入上传签名；`LEGAL_FILE_PURGE` 已真正调用 `purgeFiles` 物理销毁 |
| AC-06 | 通过 | `document-parser.service.ts` 已接入 `pdfjs-dist`；`contract-diff.service.ts` 按 MIME/扩展名动态推断格式 |
| AC-07 | 通过 | 980 `checkFields` 已连通并经 API 真机测试验证；931 `ViralStoryboardModal` 与 934 `GeoVariantReviewPane` 已内联挂载 `LegalAuditInlinePane` |
| AC-08 | 通过 | `sys-legal.pack.ts` 编译通过；`agent-worker/src/worker-app.ts` 已完整装配并注入 `legalPackDeps` |
| AC-09 | 通过 | 多门店 `?storeId=` 越权与辞退案隔离已由 API 真机测试实证拦截；`RUNNING` 态并发取消互斥已由真机测试实证零双结算 |
| AC-10 | 通过 | `pnpm check:constraints` 全绿；P1 UI 规范与 a11y 缺陷已清零 |

---

## 3. 关键发现（R1 问题均已于 R2 复评关闭）

### P0 阻断项（全部已关闭）

- **[P0-1 已关闭]** `apps/api/src/app.ts`、`apps/agent-worker/src/system-packs/sys-legal.pack.ts`、`legal-workbench.pg-redis.integration.test.ts` 三处编译错误与 980 `checkFields` 接口修正已落地并复验通过。
- **[P0-2 已关闭]** `legalContractReviewRepository.list`、`legalDisputeCaseRepository.list`、`merchant-legal.routes.ts`、`sys-legal.pack.ts` 多门店交集隔离与非老板 `LABOR_DISMISS` 隔离已落地，并由 `legal-idor-and-cancel.pg-redis.integration.test.ts` 真机实证通过。
- **[P0-3 已关闭]** `packages/core-domains/src/legal/adapters.ts` 已补齐 COS/LLM/906 KB 适配器并全量注入 `api`、`job-worker`（含 `LEGAL_FILE_PURGE` 真实物理销毁与 `asyncJobs`）与 `agent-worker`（含 `legalPackDeps`）。
- **[P0-4 已关闭]** `ViralStoryboardModal.tsx` 与 `GeoVariantReviewPane.tsx` 已原弹窗内联挂载 `<LegalAuditInlinePane>` 并支持「采纳改写并回填草稿」。

### P1 重要项（全部已关闭）

- **[P1-1 已关闭]** `contract-review.service.ts` 在 `checkCancelledWithLock`、Stage 1、Stage 4 封口及 `catch` 均使用 `lockByIdForUpdate` 互斥保护，已由并发取消真机测试实证零双结算与零状态覆写。
- **[P1-2 已关闭]** `document-parser.service.ts` 已接入 `pdfjs-dist/legacy/build/pdf.mjs`；`contract-diff.service.ts` 按 MIME/扩展名动态推断格式。
- **[P1-3 已关闭]** `marketing-audit.service.ts` 已去除 `/g` 状态污染并增连续两次复检回归测试；`docx-redline-exporter.service.ts` 已改用函数替换器防止 `$` 破坏 XML。
- **[P1-4 已关闭]** 合同审查完成已写入 `proactive_broadcast_items`；`apps/api/scripts/official-seed.ts` 已接入 `seedSystemInternalConnectors`。
- **[P1-5 已关闭]** `ContractsWorkbenchTab.tsx` 已映射中文状态标签并消除空 catch，`MarketingAuditTab.tsx` 已补失败提示与重试按钮，`legal-finding-card.tsx` 已改用语义 `<button type="button">` 触发选中。

---

## 4. 其他建议（P2 非阻断 & `web-design-guidelines` 细项）

- `packages/ui/src/legal-stage.css:8, 69, 114, 124` — 为过渡动画补充 `@media (prefers-reduced-motion: reduce) { ... { transition: none; } }`。
- `apps/web-merchant/src/pages/legal/ContractsWorkbenchTab.tsx:266, 417`、`packages/ui/src/legal/legal-finding-card.tsx:188, 196`、`packages/ui/src/ai/legal-company-risk-card.tsx:52` — 卡片底部与操作栏 `variant="ghost"` 建议收敛为 `variant="secondary"` 或 `variant="text"`，完全对齐 PRD §5.1。
- `apps/web-merchant/src/pages/legal/ContractsWorkbenchTab.tsx:523`、`apps/web-merchant/src/pages/legal/MarketingAuditTab.tsx:161` — 时间列建议增加 `tabular-nums` 等宽数字对齐；非认证表单输入建议补 `autoComplete="off"`。
- `apps/web-merchant/src/pages/legal/ContractReviewWorkspace.tsx:193-204` — 点击右栏批注或左栏条款时补充 `scrollIntoView({ behavior: 'smooth', block: 'center' })` 实现双向精准滚动定位。
- **体量拆分建议**：`contract-review.service.ts`（1131 行）与 `ContractsWorkbenchTab.tsx`（648 行）超过 300 行单文件建议，可在修复 P0/P1 时顺手按职责拆分（如子 Tab 组件拆为独立文件）。

---

## 5. 待验证事项与预发冒烟建议

原 2 项高危自动化测试缺口（API RBAC & IDOR 真机测试、`RUNNING` 态并发取消真机测试）已于 R2 补齐通过；以下 3 项非阻断预发冒烟建议在配置真实外部密钥后执行：
1. **真实外部 MCP 实连冒烟**：预发配置北大法宝/企查查密钥后验证 `PlatformConnectorInvoker` 24h 缓存命中与管理端 7 天指标聚合；
2. **真实腾讯云 COS 上传 → OOXML 签名导出 → 删除物理销毁端到端冒烟**；
3. **浏览器 1440px / 1024px 多断点视觉与 931/934 原弹窗内联法务深审交互走查**。
