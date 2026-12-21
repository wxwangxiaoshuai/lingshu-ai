# Feature 934（L4）技术方案评审报告（含复评结论）

> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md)、[TECH_DESIGN.html](../design/TECH_DESIGN.html) | 有效需求与 AC 真源：[PRD.md](../spec/PRD.md)（`FR-01`~`FR-14`、`FR-C01`~`FR-C02`、`UI-01`~`UI-04`、`BR-01`~`BR-10`、`NFR-01`~`NFR-05`、`AC-01`~`AC-10`） | 代码基线：`main@8051829` | 评审日期：2026-12-21 | 风险分级：**L4**

---

## 一、最终 L4 复评总体结论与治理摘要

- **最终复评结论**：**一致通过（3/3 独立评审者均给出“通过”，零 P0 / 零 P1 遗留，可直接进入编码实施）**
  - 首轮全部 **5 项 P0**、**9 项 P1** 及 **全部 P2**，二轮复评发现的 **3 项实现级 P1**，以及本轮补齐的 `geo_syndicate_contents` 正文/归因列、`geo_probe_results` 回答摘要与竞品/引用链接列、`geo_monthly_quotas` 与积分中心解耦及懒初始化说明，均已由 3 位独立架构评审者逐项核验通过。
- **最终 L4 独立复评执行记录**：

| 职责维度 | 最终复评执行者 | 独立结论 | 核验摘要与实施提示（P2） |
|---|---|---|---|
| **职责 1：业务契约、944 留资签名、计费与双 UI 门禁** | 独立架构评审者 #1（`architecture-review`，`41e7f4c4`） | **通过** | 944 无外层事务直调 `leadIngestPort.ingestLead(systemCtx, input)`、`geo_monthly_quotas` 解耦与懒初始化、新增正文/存证列与 A2UI/980 契约全部核验通过；P2 提示：T1 落地 3 张 A2UI Card Zod Schema 时补 `.strict()` 及可选 `softAttributionCode` |
| **职责 2：多租户隔离、DDL/RLS、并发与故障恢复** | 独立架构评审者 #2（`architecture-review`，`3bbfef80`） | **通过** | `geo_syndicate_contents` DDL、`0051` 补 `desktop_executions.human_verify_media_json`、`desktop.repo.ts` 路径与原地刷新、单槽位 `PENDING -> DISPATCHING`、异常异步入队、`args_json.probeResultId` 兜底与加锁后二次幂等检查全部核验通过；P2 提示：T2 补 `(tenant_id, keyword_id)`/`(tenant_id, approval_id)` 索引，T3 `claim` 对 `geo_tenant_states` 加行锁防 `READ COMMITTED` 双 claim，T5 `lifecycle-sweep` 回收 >2m 无 `desktop_execution_id` 的 `DISPATCHING` 孤儿 |
| **职责 3：架构一致性、性能、链接与 HTML 同步** | 独立架构评审者 #3（`architecture-review`，`93482e15`） | **通过** | `TECH_DESIGN.md §2.4` 5 个锚点、`/directory` `index_ver` 失效与 `TECH_DESIGN.html` 全量同步核验通过；2 处 P2 文档措辞残留（L26/L110/L461）已当场同步修正 |
| **主审汇总与最终裁决** | 主审（本轮主 Agent） | **一致通过** | 三位 L4 独立评审者均给出“通过”，无 P0/P1 阻塞，已满足进入 T1–T8 编码实施的全部治理门槛 |

---

## 二、首轮评审发现复核闭环表（历史留痕）

| 首轮编号 | 首轮级别 | 修订落盘位置与复核证据 | 复核状态 |
|---|---|---|---|
| **P0-1** | P0 | `TECH_DESIGN.md`（§1.1/T2）与 `CODE_DESIGN.md §1–§2`：将 `geoSchema` 注册至 `packages/db/src/client.ts`（单测断言 9 张租户表入 `strictTenantTables`）；公开 SSR 与留资反查收口为白名单只读 `*Platform(tx: PlatformTx)` | **已闭环** |
| **P0-2** | P0 | `TECH_DESIGN.md`（D4/§2.1.2/§2.3.3）与 `CODE_DESIGN.md §3`：改为单槽位在途 ≤ 1 串行接力（规避 935 `409/429`）；补 `word_settled` 与 `request_fingerprint`；统一先锁 `geo_monthly_quotas` 再锁 `geo_probe_runs`；935 全终态出口入队 `geo.desktop-exec-settled`（含 `args_json.probeResultId` 兜底与异常异步入队）；准确分类 `EXPIRED`/`CANCELLED`/`NOT_DISPATCHED` vs `RECONCILE_REQUIRED` | **已闭环** |
| **P0-3** | P0 | `TECH_DESIGN.md §2.3.4` 与 `CODE_DESIGN.md §1`：`0051` 改为 `agent_skills.enabled = FALSE`（保留 `deleted_at IS NULL`），`jsonb` 列用 `jsonb_array_elements_text` + `jsonb_agg` 幂等重建且 `pinned_skill_codes` 严守 `LIMIT 2` | **已闭环** |
| **P0-4** | P0 | `TECH_DESIGN.md §2.1.2` 与 `CODE_DESIGN.md §2`：`evaluateAnchorIndexability` 复用 7 态 `SubscriptionStatus` 实行白名单放行（拦截 `INACTIVE`）并输出 `servePublicBody` | **已闭环** |
| **P0-5** | P0 | `TECH_DESIGN.md §2.1.3` 与 `CODE_DESIGN.md §7`：补导出 `LeadSourceChannelCode`，`lead.repository.ts` 按 `isLast ? leads.lastTouchChannel : leads.firstTouchChannel` 动态过滤 | **已闭环** |
| **P1-1** | P1 | 946 `GEO_PERIODIC_PROBE` 降级复用 `PAUSED_PERMISSION_REVOKED`，更新 `getRoutineKindByType` 返回 `'SCHEDULED'`，桌面模式跳过 50 积分门槛 | **已闭环** |
| **P1-2** | P1 | 补 `HandsProgressPayloadSchema`、`hands.refresh_verify_media`（15s 节流）、`0051` 补 `desktop_executions.human_verify_media_json`、`packages/db/src/repositories/desktop.repo.ts` 按 `(tenant_id, device_id, ledger_entry_id)` 原地刷新（不续期原 10m `humanDeadlineAt`），`agent_events` 仅存 `cosKey` | **已闭环** |
| **P1-3** | P1 | 对齐既有 `geo.probe`（5 分专用于 `CLOUD_LIGHT`）、新增 `geo.desktop_probe`（0 分 `PLATFORM_ABSORBED`），锁定 `TRIAL` 首次首诊/试稿按 0 分平台吸收放行 | **已闭环** |
| **P1-4** | P1 | Slug 全局校验防他租户抢占、改回旧 Slug 删反向行并压平多跳链防 301 死循环、明确「先查活跃页再查 301 表」、双清旧/新 Slug 的 HTML + `llms.txt` 缓存 | **已闭环** |
| **P1-5** | P1 | 缓存键覆盖 HTML + `llms.txt` + `index_ver`（含 `/directory`），管理端紧急下线返回 `410 Gone` 安全占位 + `X-Robots-Tag: noindex, nofollow`（≤ 3s 生效） | **已闭环** |
| **P1-6** | P1 | 拦截下线/停服页、`normalizeLeadPhone(phone)` + 三维限流、按真实 `TenantContext` 无外层事务直调 `leadIngestPort.ingestLead(systemCtx, input)`、新增 944 `LeadAttributionRuleSyncPort` | **已闭环** |
| **P1-7** | P1 | 移除冗余 `expiry_grace_deadline_at`（直读 `subscriptions.gracePeriodEnd`）、续费/升级自动清降级宽限、`geo_anchor_pages` 增 `snapshot_version` 乐观锁防活页覆盖 | **已闭环** |
| **P1-8** | P1 | `/directory` 补 `city`/`industry_code` 复合索引、HTML+JSON-LD `\u003c` 防 XSS、`/sitemap.xml` `LIMIT 50000`、`crawler_hits_30d` 改为 30 天按日分桶滑动窗口、`server.ts` 双端口先排空再关 PG/Redis | **已闭环** |
| **P1-9** | P1 | 3 张 A2UI 卡补齐精简 Zod Props 与 `render: (ctx) => ...` 签名、公众号「仅存草稿」走 `APPROVED_WITH_EDITS`、`TRIAL` 首诊一体生成预览页、`PlanSpec.geo` 补 `poiAuditScope`、T3 明确接入 `reclaimMarkedRows` 与精确清表/清 Redis 键 | **已闭环** |
| **P2 汇总** | P2 | MVP 减法删除 `geo.source-graph-agg` 合并为每日 `geo.source-graph-rebuild`；T1–T8 全部对齐真实仓库路径；补 `PATCH /keywords/:id`、`COPY-04` 口径及定时任务锁/分页/异常隔离 | **已闭环** |

---

## 三、业务测试计划缺口回传

方案已通过 L4 复评，建议在进入或并行 T1–T8 实施前由编排者安排 `my-create-test-plan` 补齐 `TECH_DESIGN.md` 末尾已对齐的 5 类端到端与反例业务验收用例（`AC-01`~`AC-10` 全覆盖）。

---

## 四、未核验项说明（留待编码与代码评审阶段）

- 本次为静态只读方案复评，真机 PG/Redis 集成测试（含 `pnpm check:constraints` 门禁 T1–T4 / U1–U8）、SSR P95 压测与零脏数据残留验证将在 T2–T5 实现阶段执行；
- `spec/prototype/index.html` 视觉对照、`UI-01`/`UI-03` 窄视口与单店折叠降级及 `web-design-guidelines` 离线逐行审计将在 T8 编码与 L4 代码评审阶段执行；
- 947 `StoreService`/`AgentMemoryService` 与 976 `kb.ingest-document` 内部变更钩子方法签名待 T5 实现前最终核对。
