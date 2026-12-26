# Feature 924 代码评审报告（R2 复评）

> 评审对象：Feature `924-public-comment-lead-mining`（工作区增量实现）
> 有效需求来源：[spec/PRD.md](../spec/PRD.md)（[BRIEF.md](../BRIEF.md) / [TECH_DESIGN.md](../design/TECH_DESIGN.md) / [design_review.md](design_review.md)）
> 比较基线：`main @ e64feb9` + 当前未暂存工作区（`git diff --cached` 为空）
> 评审日期：2026-12-26 | 复评结论：**建议合并（有条件：提交前需分离工作区非 924 液态精修改动；全部 P0/P1 已关闭并经真机 PG+Redis 集成测试验证）**

---

## 1. 总体结论

**结论：建议合并（0 项 P0 阻断、0 项 P1 遗留）**

R1 评审发现的 **3 项 P0 阻断**、**3 项 P1 重要缺口**以及 **P2-2（a11y/文案）与 P2-3（单事务推进线索状态）** 已全部完成修复并经真机验证：
- **P0-1 已关闭**：`apps/agent-worker` 已装配完整 `CommentMiningService` 并向 `open_desktop` 能力包注册 `desktop_comments_scan`，`execute` 透传真实 `execCtx.turnId` 与 `execCtx.executionId` 至桌面派发链路；
- **P0-2 已关闭**：在 `packages/core-domains/src/comment-mining/adapters.ts` 沉淀统一的 `llmPort`（`model-runtime` `chat.fast` 批量结构化调用）、`compliancePort`（980 `checkFields` 闸门）、`businessContextPort`（947 门店/城市 + 934 预约名片短链 + 931 已发作品 + 多店属地）与 `desktopDispatcher`（在线派发 + 24h `QUEUED_OFFLINE` 离线队列），并已全量注入 `apps/job-worker`、`apps/api` 与 `apps/agent-worker`；
- **P0-3 已关闭**：`verifyAndSanitizePublicReply` 将防吞评自动替换词拆分为 `sanitizedHints`，`passed` 严格按最终态（`recheck.passed && compliancePassed`）判定，不再误拦安全改写后的公域话术；
- **P1-1 已关闭**：`proactive-routine.service.ts` 在创建与恢复期拦截 `TRIAL`/`LITE` 使用 `PUBLIC_COMMENT_PATROL`；`apps/job-worker/src/worker-app.ts` 已在 `DESKTOP_RUNNING_TIMEOUT_SWEEP`（每分钟）注册 `sweepTimedOutCommentScanBatches`；`finalizeCommentPatrolRun` 已补齐连续 3 次 0 意向检测与 931 转化钩子优化建议；
- **P1-2 已关闭**：同行爆款复制话术（`CommentLeadRadarCard` 经 `DIRECT_API`）及桌面端预填成功（`merchant-comment-mining.routes.ts`）均已自动幂等入 944 线索池为 `CONTACTING`；0 意向空态已补「优化下期引导话术」`AGENT_CONTINUE` 按钮；931 `ViralRoiPanel` 已增「扫评论找客户」行内轻入口；927 `SingleChatCopilotView` 已接入 `CommentSoftAttributionBanner`；
- **P1-3 已关闭**：`createCommentMiningDesktopDispatcherAdapter` 已接通 946 离线槽位 `QUEUED_OFFLINE`（24h 有界队列）→ 设备上线回传 → `settleScanBatch` → `finalizeCommentPatrolRun` 闭环，并由真机 PG+Redis 集成测试验证。

**合并前操作提示**：当前工作区同时混有非 924 的工作台液态精修未提交改动（如 `WorkbenchPage.tsx`、`workbench-liquid-polish.test.tsx` 等），提交 Feature 924 前须仅暂存 924 相关文件，避免混入无关改动。

---

## 2. 范围与证据

### 2.1 R2 已执行构建、门禁与测试验证

| 检查项 | 执行命令（工作目录：仓库根） | 退出码 | 实际观察 |
|---|---|---|---|
| 后端与共享包编译 | `pnpm --filter @lingshu/db --filter @lingshu/core-domains --filter @lingshu/ui --filter @lingshu/agent-worker --filter @lingshu/job-worker --filter @lingshu/api build` | `0` | 6 个受影响包/应用全部 `tsc` 编译通过，零类型错误（`web-merchant` 仅存非 924 的 `WorkbenchPage.tsx`/`workbench-liquid-polish.test.tsx` 既有改动报错，924 新增/修改前端文件零报错） |
| L3 工程与 UI 约束门禁 | `pnpm check:constraints` | `0` | SQL(65)/TS(1940)/UI(792) 门禁、30 项规则自测与 UI 规范校验全绿 |
| 924 全量单测 + 真机 PG/Redis 集成测试 + 931/927 页面回归 | `TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=redis://localhost:6379/0 pnpm vitest run packages/core-domains/src/comment-mining/domain/comment-mining.domain.test.ts packages/core-domains/src/comment-mining/services/comment-mining.integration.test.ts apps/desktop-agent/src/drivers/comments-drivers.test.ts packages/ui/src/ai/comment-lead-radar-card.test.tsx apps/agent-worker/src/system-packs/open-desktop.pack.test.ts apps/api/src/modules/comment-mining/merchant-comment-mining.pg-redis.integration.test.ts apps/job-worker/src/handlers/comment-scan-settled.pg-redis.integration.test.ts apps/web-merchant/src/pages/viral/ViralCenterPage.test.tsx apps/web-merchant/src/pages/wecom-sidebar/wecom-sidebar.test.tsx` | `0` | **9 个测试文件、45 个用例全绿**（含 API 权限矩阵 + 15s Redis pubsub 预填/超时回退 + 946 套餐门禁/离线入队/超时回收/连续 3 次 0 意向钩子建议；`afterAll` 精准清理全部测试租户与缓存，零残留） |

### 2.2 验收标准（AC-01 ~ AC-10）复核矩阵

| AC | 主题 | R2 状态 | 验证证据 |
|---|---|---|---|
| AC-01 | 双轨只读巡检与视频号边界 | **通过** | `open-desktop.pack.test.ts` 断言 `desktop_comments_scan` 注册并透传真实 `turnId`/`executionId`；`comments-drivers.test.ts` 通过 |
| AC-02 | AI 分级、同城置顶与防吞评双检 | **通过** | `adapters.ts` 完整注入 `llmPort`/`compliancePort`/`businessContextPort`；`comment-mining.domain.test.ts` 与 API 集成测试验证 `verifyAndSanitizePublicReply` 改写放行与 980 拦截 |
| AC-03 | 双轨分层入 944 与幂等去重 | **通过** | `comment-lead-radar-card.test.tsx` 断言同行复制触发 `initialStatus: 'CONTACTING'`；API 集成测试验证预填成功自动入池 `CONTACTING` |
| AC-04 | 回复双模式与失败静默回退 | **通过** | `merchant-comment-mining.pg-redis.integration.test.ts` 验证离线 0ms 回退、在线 Redis pubsub 回执与超时回退 |
| AC-05 | 934 强归因 + 927/944 7 天软归因 | **通过** | `businessContextPort` 读取 934 已发布预约名片短链；944 `LeadDetailModal` 与 927 `SingleChatCopilotView` 均已接入 `CommentSoftAttributionBanner` |
| AC-06 | 三段式首单冷启动 | **通过** | `evaluateColdStartState` 与 `buildIndustryDemoRadarCard` 接入真实 `businessContextPort`（931 已发作品 + 行业/城市） |
| AC-07 | 946 每日自动巡检与降噪 | **通过** | `comment-scan-settled.pg-redis.integration.test.ts` 验证离线入队 `QUEUED_OFFLINE`、超时回收释放配额、高意向播报、0 意向静默及连续 3 次 0 意向附 931 钩子建议 |
| AC-08 | 四档配额、0 额外工具费与 TRIAL 锁定 | **通过** | `proactive-routine.service.ts` 拦截 `TRIAL`/`LITE` 创建/恢复 `PUBLIC_COMMENT_PATROL` 并通过真机 PG 集成测试 |
| AC-09 | 风控部分保底与 0 意向反哺 | **通过** | Driver 风控保底测试通过；`CommentLeadRadarCard` 0 意向「优化下期引导话术」`AGENT_CONTINUE` 按钮测试通过 |
| AC-10 | UI 视觉、A2UI 与 a11y 门禁 | **通过** | `pnpm check:constraints` 全绿；P2-2 全部 5 项 a11y/文案细节已修复 |

---

## 3. R1 发现复核与关闭记录

| 编号 | 级别 | R2 状态 | 复核依据 |
|---|---|---|---|
| P0-1 | 阻断 | **已关闭** | `apps/agent-worker/src/worker-app.ts:1118-1155`、`open-desktop.pack.ts:265`、`open-desktop-comments.tools.ts:79-91` 已完成装配与 `turnId`/`executionId` 透传；`open-desktop.pack.test.ts` 9/9 通过 |
| P0-2 | 阻断 | **已关闭** | `packages/core-domains/src/comment-mining/adapters.ts` 实现统一适配器，`apps/job-worker/src/worker-app.ts`、`apps/api/src/app.ts`、`apps/agent-worker/src/worker-app.ts` 均已注入真实 Port |
| P0-3 | 阻断 | **已关闭** | `comment-analysis.service.ts:71-102` 拆分 `sanitizedHints` 与 `blockedReasons`，`passed` 仅按最终态计算；单测与 API 集成测试均通过 |
| P1-1 | 重要 | **已关闭** | `proactive-routine.service.ts:365-372,588-594` 补齐套餐门禁；`apps/job-worker/src/worker-app.ts:1327-1365` 注册 `sweepTimedOutCommentScanBatches`；`comment-scan-settled.handler.ts:196-230` 补连续 3 次 0 意向钩子建议；`comment-scan-settled.pg-redis.integration.test.ts` 通过 |
| P1-2 | 重要 | **已关闭** | `comment-lead-radar-card.tsx`（同行复制顺手入池 `CONTACTING` + 0 意向 `AGENT_CONTINUE`）、`merchant-comment-mining.routes.ts:199-205`（预填成功顺手入池）、`ViralRoiPanel.tsx` / `ViralCenterPage.tsx`（931 行内轻入口）、`SingleChatCopilotView.tsx:317-324`（927 软归因条）全部落地并测试通过 |
| P1-3 | 重要 | **已关闭** | `adapters.ts:285-331` 显式按 `allowOffline` 落盘 24h `QUEUED_OFFLINE` 队列，`comment-scan-settled.pg-redis.integration.test.ts` 真机 PG 验证入队→结算→播报闭环 |
| P2-2 | 建议 | **已关闭** | `comment-lead-radar-card.tsx` 补齐卸载清理定时器、`aria-live="polite"`、`role="tabpanel"` + 方向键切 tab、`aria-pressed`、`Textarea name`；`CommentSoftAttributionBanner.tsx:78` 对齐 18 字截断 + `…` |
| P2-3 | 建议 | **已关闭** | `comment-mining.service.ts:747-770` 将 `REPLIED` 推进已入池线索 `NEW -> CONTACTING` 下沉至单事务，并由 API 集成测试验证 |

---

## 4. 保留的非阻断事项与待验证缺口

1. **P2-1（非阻断 · 技术债）**：`comment-mining.service.ts`、`comment-lead-radar-card.tsx`、`comment-scan-settled.handler.ts` 超过 300 行建议上限，可在后续迭代按 `radar-presenter.ts` 与 `CommentLeadRadarItemRow.tsx` 拆分，不阻断本次合并。
2. **外网真机 4 平台抽检（业务验收缺口）**：抖音、小红书、微信视频号、知乎真实 DOM/JSON 评论采集与风控降级需在本地桌面客户端联网真机环境下做人工抽检（本地测试环境已通过 mock Playwright Page 验证拦截器与零发送按钮硬约束）。
3. **工作区提交隔离**：提交 Feature 924 时仅 `git add` 924 相关文件，不混入非 924 的工作台液态精修未提交改动。
