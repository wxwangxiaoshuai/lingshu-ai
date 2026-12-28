# 技术方案评审报告：AI 搜店获客（GEO）商家端与工作台卡片 UX 全面重构

> Feature：`915-geo-ux-redesign` | 评审对象：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md) | 需求真源：[spec/PRD.md](../spec/PRD.md) | 初评日期：2026-12-28 | 复评日期：2026-12-28 | 代码基线：`main@aecb4767`

## 总体结论

**复评结论：通过（F-01 ~ F-05 全部闭合，无剩余 P0 / P1 阻断项，可进入编码实施）**

### 结论依据

1. **P0 后端契约错配全部清零**：
   - **F-01（已闭合）**：推荐平台数据源已切换为既有 `GET /api/v1/merchant/tenant/profile`（`playbook.recommendedChannels`），并同步修正 `getIndustryPlaybooks` 目录数组返回类型，与 `apps/api/src/modules/tenant/merchant-tenant.routes.ts:43-69` 真实实现一致，继续保持零后端改动。
   - **F-02（已闭合）**：`geoApi.batchDispatch` 入参对齐 `BatchDispatchGeoSyndicateBody`、返回类型修正为 `{ dispatched, scheduled, queuedOffline, failed }` 四数组并覆盖四类汇总反馈；审稿窗与 `buildBatchDispatchItems` 已明确 `TRIAL`（`allowAutoPublish=false`）不走 `batchDispatch` 以及预约模式下自动剥离 `MANUAL_PACK` / `MANUAL_COPY_PACK` 的 `scheduleAt`，与 `packages/core-domains/src/geo/services/geo-syndicate-933.methods.ts:674-770` 真实契约完全对齐。
2. **P1 状态一致性与边界防呆全部闭合**：
   - **F-03（已闭合）**：`GeoPublishApprovalCard` 已规划消费 `GeoVariantUpdates` Context（并补齐 `bodyMarkdown`），同步刷新 `title / bodyMarkdown / compliancePassed / expectedUpdatedAt`，消除精修保存后卡片状态陈旧或触发乐观锁 409 的风险。
   - **F-04（已闭合）**：已补齐单批勾选 `keywordIds.length <= 10` 且 `M × N <= 20` 的前置防呆、多问题审稿标签区分命名，以及素材库选图沿用 `fetch(/preview) → useFileUpload` 转存 `FileId` 的闭环路径与单测要求。
3. **P2 体验优化项同步闭合**：
   - **F-05（已闭合）**：`getDesktopOnlineStatus(storeId?)` 改为按当前门店过滤 `devices[]`，消除多店场景跨店误判在线态。
4. **MVP 与 UI 门禁达标**：零后端改路由、零 DB 迁移、零新增 `@lingshu/ui` 导出、零原生表单控件、零 `Drawer`、零紫色，工作台卡片严格收口于五类 A2UI 动作契约，实施清单（T1–T8）依赖清晰、验证闭环完整。

### 本次复评重点与未覆盖范围

- **复评重点**：逐项对照 `TECH_DESIGN.md` 修订稿与 `apps/api`、`packages/core-domains`、`packages/shared`、`packages/ui`、`apps/web-merchant` 真实源码核验 F-01 ~ F-05 闭合情况，并排查修订引入的新隐患。
- **未覆盖范围**：静态原型视觉像素级走查与运行时浏览器回归（归属编码实施 T8 与交付验收阶段）。

---

## 历史发现复核清单（F-01 ~ F-05）

| 编号 | 原优先级 | 问题摘要 | 历史证据（真实代码位置） | 复评状态 | 复核依据（修订后方案章节） |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **F-01** | **P0** | **推荐平台接口契约错配**：`GET /geo/industry-playbooks` 返回全行业目录数组，当前租户推荐平台实际在 `GET /api/v1/merchant/tenant/profile` | `apps/api/src/modules/geo/merchant-geo.routes.ts:237-239`；`apps/api/src/modules/tenant/merchant-tenant.routes.ts:43-69` | **已闭合** | §1.1、§1.2、§2.1.2、§2.1.3、§2.2.4、§3、T1/T5 已统一改为新增只读封装 `geoApi.getTenantPlaybook()` 调用 `/api/v1/merchant/tenant/profile` 并修正 `getIndustryPlaybooks` 数组类型 |
| **F-02** | **P0** | **`batchDispatch` 返回体字段错配，且未处理 `TRIAL` 403 与 `MANUAL_PACK` 定时 400 拦截** | `packages/core-domains/src/geo/services/geo-syndicate-933.methods.ts:674-688, 725-727, 770`；`packages/shared/src/geo-api.ts:186-200` | **已闭合** | §1.1、§2.1.2、§2.1.3、§2.2.4、§2.3.2（`buildBatchDispatchItems`）、§3、T1/T5 已对齐四数组返回体 `{ dispatched, scheduled, queuedOffline, failed }`，`TRIAL` 不调用 `batchDispatch`，预约模式自动剥离人工图文包 `scheduleAt` |
| **F-03** | **P1** | **`GeoPublishApprovalCard` 接入统一审稿窗后未消费 `GeoVariantUpdates` Context，保存后卡片陈旧易 409** | `packages/ui/src/ai/geo-multi-syndicate-card.tsx:16-18, 49-54`；`packages/ui/src/ai/geo-publish-approval-card.tsx:31-60` | **已闭合** | §2.2.6、§2.3.4、T7 已明确扩展 `GeoVariantUpdates` 补齐 `bodyMarkdown`，并在 `GeoPublishApprovalCard` 中消费 Context 即时同步标题、正文、合规态与 `expectedUpdatedAt` |
| **F-04** | **P1** | **多问题×多平台（`M × N`）审稿标签区分、20 篇批量派发上限与素材库 `AssetView → FileId` 接线细节未闭合** | `packages/shared/src/geo-api.ts:154-156, 179, 197`；`apps/web-merchant/src/pages/growth/GeoAnchorMedia.tsx:194-198` | **已闭合** | §2.2.2、§2.2.4、§2.3 核查项 #3、T3/T5 已补齐词数 ≤ 10 与组合数 ≤ 20 前置拦截、多问题审稿标签区分，以及素材库选图经 `fetch(/preview) → useFileUpload` 转 `FileId` 并补单测 |
| **F-05** | **P2** | **多店场景下 `getDesktopOnlineStatus` 直接读取顶层 `onlineCount` 会跨店误判在线态** | `apps/web-merchant/src/pages/desktop-overview.ts:16-35` | **已闭合** | §1.3、§2.1.3、T1/T3 已改为按 `devices.filter(d => d.online && (!storeId \|\| !d.storeId \|\| d.storeId === storeId)).length` 计算当前门店在线台数并安全降级 |

---

## 复评新增实现提示（非阻断 P2）

| 编号 | 优先级 | 提示摘要 | 证据 | 实施建议 |
| :--- | :--- | :--- | :--- | :--- |
| **N-01** | **P2** | `GeoPublishApprovalCardInner` 内部行内编辑态使用 `useState(title)` / `useState(bodyMarkdown ?? summaryPreview)`，消费 `GeoVariantUpdates` 后需同步刷新本地编辑草稿 | `packages/ui/src/ai/geo-publish-approval-card.tsx:50-53`；方案 §2.3.4 | T7 编码时注意：当 `effectiveExpectedUpdatedAt` 随 `GeoVariantUpdates` 变更时，需同步重置或按版本号派生 `draftTitle` / `draftSummary`（例如以 `{ baseVersion, title, summary }` 追踪未提交行内修改），避免 `useState` 初始值陈旧覆盖弹窗保存后的最新内容 |

---

## 范围收敛与交付提醒

- **必须补齐**：无（所有 P0 / P1 设计缺陷均已闭合）。
- **保持现状**：零后端改动、零 DB 迁移、`GrowthGeoPage` 沿用 `/geo`（兼容 `?tab=poi`）、`GeoAnchor` 使用 `key={p.id}` 防弹窗卸载、工作台 5 张卡片严格收口于 5 类 A2UI 动作契约。
- **UI 门禁提醒（`lingshu-ui-ux` + `12-ui-gate.md`）**：实施 T1–T8 时，确保 `GeoContentStudioModal` 与 `GeoVariantReviewPane` 全量使用 `@lingshu/ui` 原语（零原生 `<button>/<input>/<select>/<textarea>`、零 `Drawer`），并在 T8 完成 `pnpm check:constraints`（U1–U8）与 `.agents/skills/web-design-guidelines/references/command.md` 离线逐行审计。
- **业务测试缺口提示（回传编排者）**：
  - **缺口**：`mai-specs/915-geo-ux-redesign/` 尚未建立独立业务测试计划；本次覆盖 4 Tab 重构、4 类角色/订阅态（`tenant_owner` / `store_manager` / `store_operator` / 冻结只读）、`TRIAL` 单平台与派发分流、公众号短效扫码恢复、预约派发四态回执等关键链路。
  - **建议动作**：可在实施前或提测前由编排者决定是否调用 `my-create-test-plan` 补齐端到端业务验收清单，或在 T8 中将上述场景全部固化为可执行自动化测试；本评审不自行派发。
