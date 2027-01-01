# 畅营家（lingshu-ai）全仓库技术债分析报告

> 范围：全仓库（`apps/*`、`packages/*`、`scripts/constraints/*`、`docker/*`、`turbo.json`） · 基线：HEAD `cd8f7164a35c83807ea92a181ae195cdb6fd98d5`；未提交工作区 52 个变更/未跟踪文件（全部位于 `apps/web-site/`），工作区指纹 `SHA256: 5f72a2bc981416f362bdae5b10021a7e8aed282db08e6193ce17289a406f2bed`
> 日期：2027-01-01 · 请求：用户调用 `/my-analyze-debt 全项目做一次走查` · 模板：`.agents/skills/my-analyze-debt/assets/templates/DEBT_ANALYSIS.tmpl.md`（按全仓走查裁剪）
> 覆盖：`apps/{api,desktop-agent,job-worker,web-merchant,web-admin,web-site}`、`packages/{core-domains,db,kb,compliance,ui,shared}` 及 `scripts/constraints`、`docker/*` · 未覆盖：未运行生产访问、DB 迁移、压测、完整业务测试套件与读屏实测；`billing/order/credit/subscription`、`model-runtime/connectors/pricing`、`agent-runtime/a2ui` 三个域已于近期提交 `7e459db` / `89b3169` / `cd8f716` 专项加固，本轮仅做跨模块边界与历史发现复核，未逐行重复审计；`apps/web-site/` 处于活跃开发修改中，未计入静态债务。

---

## 结论与首要行动

全仓库近期在计费/订阅（`7e459db`）、模型与连接器运行时（`89b3169`）、Agent Runtime 与 A2UI（`cd8f716`）以及 L3 静态门禁（`pnpm check:constraints` 30/30 通过）上完成了高质量收敛，2026-12-17 报告中多数 KB、合规缓存与 Turborepo 测试缓存问题已修复。**当前主要风险集中在近期新增业务域（地图拓客、评论挖掘、GEO、法务工作台、桌面端同步与网关）以及管理端与商家端安全防护未对齐处**。

**首要紧急处置项（独立于债务排序，建议立即修复）**：
1. **D-01（P0 认证缺失）**：`map-radar`（4 条）与 `comment-mining`（9 条）共 13 条商家 HTTP 路由完全未挂载 `guards.requireMerchantAuth`，导致所有真实 HTTP 请求绕过认证/冻结检查并因 `req.tenantContext!` 为 `undefined` 直接 500 崩溃。
2. **D-02（P0 KYB 核验绕过）**：生产态阿里云企业四要素适配器 `aliyun-four-factor.adapter.ts:84` 误用 `||`（`result === '1' || code === '0'`），接口成功返回不匹配结果时自动放行通过，且无生产适配器单测。
3. **D-03（P1 冻结与角色越权）**：`geo`（20 条）与 `lead`（12 条）写路由遗漏 `isWriteAction: true`，绕过平台风控冻结与欠费只读；法务 `/legal/disputes/:id` 与 `/resolve` 未限制 `LABOR_DISMISS` 仅老板可读/结案，同门店店长可越权访问辞退纠纷详情。
4. **D-04（P1 SSRF / DoS / 限流缺口）**：KB OCR 图片拉取仅校验字面 IP（存在 DNS-Rebinding SSRF）且无流式体积截断；公开 `/auth/register`、`/auth/password/reset`、`/public/invites/*` 漏配 IP 限流；桌面 WSS 网关未限制 `maxPayload`（默认 100 MiB）及非心跳帧频控。

---

## 范围、依据与验证

- **当前约束与决定**：`.agents/rules/AGENTS.md`、`scripts/constraints/*`（含 `governance-baseline.json`）；参考历史报告 `docs/technical-debt/2026-12-17-repository-02.md` 及近期专项加固提交 `7e459db`、`89b3169`、`cd8f716`。规则与实现冲突已分列，未以现状替代预期。
- **代码与历史**：项目根 `D:/dev/lingshu-ai`，HEAD `cd8f7164a35c83807ea92a181ae195cdb6fd98d5`，Node `v24.22.3`，pnpm `10.5.2`。近 80 次提交热点集中在 `apps/api/src/app.ts`（32 次）、`packages/shared/src/index.ts`（28 次）、`packages/ui/src/index.tsx`（25 次）、`apps/agent-worker/src/worker-app.ts`（23 次）、`apps/web-merchant/src/pages/workbench/useWorkbenchController.ts`（22 次）、`apps/job-worker/src/worker-app.ts`（22 次）。
- **重点路径**：按四大纵深并行走查——① 桌面端 Electron + WSS 网关 + 同步/清扫；② 核心业务增长域（`legal`/`geo`/`viral`/`lead`/`wecom`/`map-radar`/`comment-mining`/`assets`/`dashboard`/`proactive`）；③ API 底座/鉴权/KYB/KB/合规/DB 索引/Job-Worker；④ `web-merchant`/`web-admin`/`web-site`/`packages/ui`。
- **已执行检查（静态只读）**：
  - `pnpm check:constraints`（根目录，退出码 `0`）：L3 门禁全部通过（SQL: 76, TS: 2334, UI: 970），30/30 门禁单测通过，UI 规范校验通过；提示 192 个 UI 源文件超过 300 行（U6 非阻断）。
  - `pnpm --filter @lingshu/web-site typecheck`（根目录，退出码 `0`）：确认当前工作区 `apps/web-site` 类型检查通过。
  - 主审对所有 P0/P1 关键证据执行了逐行原文件复核（`merchant-map.routes.ts`、`merchant-comment-mining.routes.ts`、`aliyun-four-factor.adapter.ts`、`contract-ledger.service.ts`、`auth-guard.ts`、`merchant-geo.routes.ts`、`image-bridge.ts`、`desktop-unbind.ts`、`slot-manager.ts`、`app.ts`、`web-admin/src/api-client.ts`、`admin-session.tsx`）。
- **未执行 / 受阻**：未连接真机 PG/Redis 运行全量集成测试、未执行 `pnpm build` / `pnpm typecheck` 全量构建、未执行浏览器/读屏交互与压测。最小补验见各发现与任务节。

---

## 已确认债务

| ID | 根因 / 类别 | 证据定位 | 持续成本与后续变化 | 建议及排序理由 |
|---|---|---|---|---|
| **D-01** | 路由鉴权漏挂（TD-05 / TD-03） | `apps/api/src/modules/map-radar/merchant-map.routes.ts:27-65`、`comment-mining/merchant-comment-mining.routes.ts:42-226`、`apps/api/src/app.ts:2182,2209` | 13 条线上端点全量 500 不可用且无鉴权；新模块缺少 HTTP 鉴权集成测试兜底 | **紧急 P0**，立即修复并补路由鉴权门禁 |
| **D-02** | 生产 KYB 判定逻辑缺陷与零单测（TD-02 / TD-03） | `apps/api/src/infra/kyb/aliyun-four-factor.adapter.ts:84` | 生产四要素不匹配被误判通过，合规实名门禁形同虚设 | **紧急 P0**，立即改 `||` 为严格判定并补单测 |
| **D-03** | 写操作冻结门禁与敏感案件角色边界碎片化（TD-05） | `auth-guard.ts:181-196`、`merchant-geo.routes.ts`（19 处）、`merchant-geo-syndicate-stream.routes.ts:17`、`merchant-lead.routes.ts:75-78`、`contract-ledger.service.ts:660-711` | 风控冻结/欠费租户仍可写 GEO/线索；店长可越权读/结案老板专属辞退纠纷；新写路由极易继续漏传 `isWriteAction` | **紧急 P1**，收口默认写拦截与角色校验 |
| **D-04** | 入站/外调边界防护缺口（SSRF/限流/WSS 载荷）（TD-05 / TD-11） | `packages/kb/src/ingest/image-bridge.ts:74-130`、`apps/api/src/plugins/rate-limit.ts:25-48`、`apps/api/src/app.ts:1308`、`desktop-wss.gateway.ts:389-542` | 面临 DNS-Rebinding SSRF、chunked OOM、公开认证/邀请枚举及单设备 WSS 内存/连接池耗尽风险 | **紧急 P1**，复用现有 `createSsrfSafeFetch` 并补齐边界限额 |
| **D-05** | 会话撤销与管理端隔离未闭合（历史 D6/D7/D16）（TD-05 / TD-06） | `auth-guard.ts:140-156,276-322`、`admin-auth.service.ts:31-36`、`admin-agent-test.routes.ts:149-160`、`web-admin/src/main.tsx:9`、`admin-session.tsx:169-186` | 踢下线/登出后已开 SSE 不断流；管理端换号串缓存且登出失败吞错报成功；新增门户/长连接重复踩坑 | **近期治理 P1**，对齐 `web-merchant` 已有防护与 Redis SID 复验 |
| **D-06** | 桌面端终态回流三处分叉（TD-06 / TD-09） | `desktop-wss-handlers.ts:435-640` vs `desktop-unbind.ts:62-119` vs `desktop-sweeper.handler.ts:103-387` | 设备解绑或超时时，`viral`/`comments.scan`/`poi.reviews.scan` 永远收不到终态回调而卡死；每增一类动作需改 4+ 文件 | **近期治理 P1**，抽统一终态分发器 |
| **D-07** | 先推进状态再入队导致任务静默丢失或永久卡死（TD-09） | `apps/job-worker/src/handlers/proactive/sweep.handler.ts:32,50-89`、`packages/core-domains/src/legal/services/contract-review.service.ts:315-391,637-679` | Redis/BullMQ 瞬断即永久丢失主动巡检/早报，或合同审查卡死 `QUEUED`（重提被短路）且需人工修库 | **近期治理 P1**，调整入队顺序或补回滚/兜底清扫 |
| **D-08** | 平台定时清扫固定条数截断与缺单租户容错（新域复现 D8/D9）（TD-09 / TD-11） | `wecom.handlers.ts:768-880`、`lead-sla-sweep.service.ts:159-170`、`geo-maintenance.handlers.ts:343`、`comment-scan-settled.handler.ts:287`、`desktop-sweeper.handler.ts:22-23,103-388` | 规模超 200/500 户后尾部租户永久饥饿（含企微离职员工无法对账踢出）；单租户异常拖垮全平台 SLA 告警 | **近期治理 P1**，统一游标分页 + 单租户隔离 |
| **D-09** | 桌面端本地同步/守护/路径信任边界缺陷（TD-05 / TD-09） | `sync-engine.ts:174-496`、`folder-watcher.ts:46-98` + `desktop-asset-sync.helpers.ts:165`、`slot-manager.ts:234-248,323-560`、`asset-sync-ipc.ts:91-253`、`wss-client.ts:76-182`、`desktop-asset-sync.service.ts:386-411` + `desktop-asset-opportunity.handler.ts:144-172` | 取消同步致服务端批次卡 `RUNNING` 且漏删临时文件；缺失目录 30s 死循环请求；登录与调度争抢浏览器配置目录；渲染进程传任意路径与 `slotId` 遍历风险；机会聚合键并发丢批次 | **近期治理 P1**，按桌面端发版窗口分批收口 |
| **D-10** | 双端 API 契约漂移与前端异步竞态（TD-02 / TD-06） | `web-admin/src/api-client.ts:196-224`、`web-merchant/src/api/sse-stream.ts:106-210` + `useWorkbenchController.ts:156-159`、`ContractsWorkbenchTab.tsx:115-136`、`useDashboardController.ts:95-133` | 管理端 400 表单校验详情全丢失且取消请求误报断网；商家端切店 SSE 错用新店头重连旧会话；法务/驾驶舱慢响应串写当前视图 | **近期治理 P2**，低代价高体验收益 |
| **D-11** | 批量全表扫描、静默吞错、审计缺口与逻辑外键缺索引（TD-09 / TD-11） | `geo-scope.ts:16-37`、`wecom.handlers.ts:783-909`、`admin-job.routes.ts:103,148,232`、DB schema `audit_logs`/`kb_*`/`team_join_requests`/`kyb_*` | GEO 批量接口 20 项触发 40 次全表扫描；企微维护任务异常无日志；DLQ 删除无审计；审计与 KB 维护随数据增长退化全表扫 | **近期治理 P2**，补批量查询、日志、审计与增量索引迁移 |
| **D-12** | 超级装配根/控制器耦合、54 处历史棘轮豁免与环境/测试漂移（TD-03 / TD-08 / TD-10） | `app.ts`（3038L）、`worker-app.ts`（2399L，L2383 `close()` 无隔离）、`useWorkbenchController.ts`（2136L）、`governance-baseline.json`（16 T3 + 38 S2）、21 处集成测试 `skipIf`、`docker-compose.yml:3`（pg17）vs `docker-compose.prod.yml:23`（pg16）、`packages/ui/src/ai/workbench-liquid-menus.tsx` | 每次新需求高频冲突并放大漏接风险（直接诱发 D-01/D-06/D-10）；16 处生产代码 T3 豁免削弱编译期租户事务隔离；CI 漏注变量时集成测试静默绿灯；开发与生产 PG 主版本不一致 | **触发再评估 / 渐进治理 P2**，优先消解 16 处生产 T3 豁免与 CI 强校验开关 |

---

### 重点发现详情

#### D-01：`map-radar` 与 `comment-mining` 全部 13 条商家路由缺失认证中间件
- **约束与行为**：`apps/api/src/app.ts` 中 `merchantApp`（L1641）与 `/auth/login` 共享实例，无全局 `preHandler`，因此每条受保护商家路由必须显式挂载 `guards.requireMerchantAuth(...)`。
- **证据**：`apps/api/src/modules/map-radar/merchant-map.routes.ts:27-65`（4 条）与 `apps/api/src/modules/comment-mining/merchant-comment-mining.routes.ts:42-226`（9 条）的 deps 接口均未接收 `AuthGuards`，路由定义无 `preHandler`，handler 首行直接读取 `req.tenantContext!`。检索 `apps/api/**/*.test.ts` 无任何 HTTP 路由级测试调用这两个注册函数。当前快照，归因未知。
- **持续成本**：13 条线上端点全量 500 不可用，且未来若有人在 `merchantApp` 误加宽松 fallback 会直接变成未鉴权越权漏洞。
- **反证**：已核实 `app.ts` 全文仅有一处 `onClose` 钩子，不存在隐式 `preHandler`；其他商家模块（`geo`、`lead`、`legal`、`viral`、`wecom`、`assets`、`dashboard`）均显式传入 `guards`。
- **决定**：建议立即修复（P0），并可在 `scripts/constraints` 增加静态检查拦截未传 `preHandler` 的受保护路由；Owner 待确认。

#### D-02：生产态阿里云 KYB 四要素适配器误用 `||` 导致不匹配自动通过
- **约束与行为**：KYB 核验仅在第三方明确返回四要素一致时才允许标记通过。
- **证据**：`apps/api/src/infra/kyb/aliyun-four-factor.adapter.ts:84`：`const matched = String(payload.data?.result ?? '') === '1' || String(payload.code ?? '') === '0';`。该适配器在 `app.ts:896` 装配到生产环境；全仓对 `createProdAliyunFourFactorAdapter` 零单元测试（现有测试仅测 Mock 适配器）。当前快照，归因未知。
- **持续成本**：生产环境一旦启用阿里云四要素，接口调用成功（`code: "0"`）但核验不通过（`data.result: "0"`）会直接短路返回 `passed: true`，构成实质性实名认证绕过。
- **反证**：已检查上游响应结构解析（L79-91），`payload.data?.desc` 用于承接不匹配原因，证实 `code === '0'` 表示调用成功而非业务一致。
- **决定**：建议立即修复（P0）并补生产适配器单测；Owner 待确认。

#### D-03：`geo`/`lead` 32 条写路由绕过冻结门禁 + 法务纠纷详情/结案接口未拦截店长访问 `LABOR_DISMISS`
- **约束与行为**：`auth-guard.ts:181-196` 仅在 `opts.isWriteAction === true` 时拦截平台风控冻结（`isFrozen`）与欠费只读（`FROZEN_READONLY`）；`merchant-legal.routes.ts:403,424` 明确规定 `LABOR_DISMISS`（员工辞退纠纷）仅限 `tenant_owner`。
- **证据**：`merchant-geo.routes.ts` 19 条 POST/PATCH/DELETE 路由、`merchant-geo-syndicate-stream.routes.ts:17`、`merchant-lead.routes.ts:75-78`（`followAuth`/`handoffAuth` 覆盖 12 条写路由）均未传 `isWriteAction: true`；`packages/core-domains/src/legal/services/contract-ledger.service.ts:660-711`（`getDisputeDetail`/`resolveDispute`）仅校验 `assertLedgerPermission` 与 `storeId`，未校验 `row.caseType === 'LABOR_DISMISS'`。当前快照，归因未知。
- **持续成本**：每次新增写路由都依赖人工记忆显式传 `isWriteAction: true`，极易遗漏；敏感辞退纠纷存在同门店店长越权泄密风险。
- **反证**：`merchant-assets`、`viral`、`legal`、`dashboard`、`wecom` 写路由均正确传入了 `isWriteAction: true`，说明契约有效；`store_operator` 已被 `assertLedgerPermission` 拦截，缺口精准位于“同门店 `store_manager` 访问 `LABOR_DISMISS`”。
- **决定**：建议 P1 立即收口，且长期在 `auth-guard.ts` 将非 GET/HEAD 请求默认视为 `isWriteAction: true`（仅对明确允许只读态的路由传 `allowFrozenReadonly: true`）；Owner 待确认。

#### D-04：KB OCR 远程拉图 SSRF/OOM、公开认证/邀请接口缺限流、WSS 缺载荷与频控限制
- **约束与行为**：后端拉取外部 URL 需防 DNS-Rebinding SSRF 与内存溢出；所有公开接口需防枚举/刷库；WSS 网关需防单设备资源耗尽。
- **证据**：
  1. `packages/kb/src/ingest/image-bridge.ts:74-130`：`isPrivateOrLoopbackHost` 仅校验字面 IP 与 `.local`/`.internal`，不解析 DNS；L122-128 对无 `Content-Length` 的分块响应直接 `await res.arrayBuffer()` 后再判超限。
  2. `apps/api/src/plugins/rate-limit.ts:25-48`：`DEFAULT_PUBLIC_RATE_LIMIT_RULES` 覆盖了登录与短信发送，但遗漏 `POST /api/v1/merchant/auth/register`、`POST /api/v1/merchant/auth/password/reset`、`GET/POST /api/v1/public/invites/:token*`。
  3. `apps/api/src/app.ts:1308`：`app.register(websocket)` 未配置 `options.maxPayload`（沿用 `ws` 默认 100 MiB），`desktop-wss.gateway.ts:389-542` 对 `slot.report`/`hands.progress`/`hands.result` 无每连接帧频控，每帧直接 `JSON.parse` 并开 PG 事务。
- **反证**：`image-bridge.ts` 已设 `redirect: 'error'` 与 15s 超时；短信校验本身有 5 次原子 Lua 限制；WSS 心跳已对 PG 写入做 5 分钟节流，但非心跳帧与原始包体未受保护。
- **决定**：建议 P1 补齐防护（KB 复用 `@lingshu/capability-hub` 已有 `createSsrfSafeFetch`）；Owner 待确认。

#### D-05 ~ D-12（汇总要点与归因说明）
- **D-05（历史 D6/D7/D16 部分遗留）**：`auth-guard.ts:140-156` 的 `req.reverifyAuth` 仅查 PG 不查 Redis `sid`，`requireAdminAuth`（L276-322）缺 `credentialVersion` 与 `reverifyAuth`，`admin-agent-test.routes.ts:149-160` 未传 `verifyAccess`；`web-admin/src/main.tsx:9` 跨会话共享全局 `QueryClient`（`OverviewPage`/`TenantsPage`/`DesktopNodesPage` 的 `queryKey` 不含用户 ID），`admin-session.tsx:169-186` 登出吞错后仍提示成功。反证：桌面 WSS 已在 `HEARTBEAT_LUA` 校验撤销黑名单，`web-merchant` 已通过 `ContextBoundary` 与 `RetryLogout` 修复同类问题。
- **D-06（桌面端终态回流分叉）**：`desktop-wss-handlers.ts:435-640` 处理 5 类域回调（且对 `comments.scan`/`poi.reviews.scan` 依赖结算队列而非 `signalTurn`），但 `desktop-unbind.ts:62-119` 仅结算 `geo`，`desktop-sweeper.handler.ts:103-387` 仅结算 `geo` 与 `viral`。反证：`geo` 三路径均闭合，证明缺失非有意设计。
- **D-07（先推进状态再入队）**：`proactive/sweep.handler.ts:50-81` 先提交 `advanceNextRunAtOptimisticPlatform` 再入队；`contract-review.service.ts:345-383,655-675` 先提交 `QUEUED` 再入队（失败后重提被 L337 短路返回，且 `idempotencyKey` 被校验却从未读取）。反证：`proactive_routine_runs` 与 `executeReviewPipeline` 已有幂等/行锁保护，调整为先入队或失败回滚安全无双跑风险。
- **D-08（平台清扫固定上限饥饿）**：`wecom.handlers.ts:849,878` 固定 500 连接、`lead-sla-sweep.service.ts:159-170` 固定 200 租户且无 per-tenant `try/catch`、`geo-maintenance.handlers.ts:343` 固定 100、`comment-scan-settled.handler.ts:287` 固定 50 无 `try/catch`、`desktop-sweeper.handler.ts:22-23` 跨 tick 重置游标在单租户持续失败 ≥500 行时饿死健康租户。反证：同仓 `viral-maintenance.handlers.ts` 与 `geo-maintenance.handlers.ts` 的 `lifecycleSweep` 已采用游标分页+单条容错范式。
- **D-09（桌面端同步与本地边界）**：`sync-engine.ts:174-496` 无 `catch` 块且 `cursor` 取消时漏删临时文件；`desktop-asset-sync.helpers.ts:165` 未判 `row.status === 'ACTIVE'` 致 `folder-watcher.ts` 每 30s 死循环报缺失；`slot-manager.ts:242` `path.join(profilesRootDir, slotId)` 未做路径 containment 校验，且 `openSlotForLogin` 与 `acceptDispatch` 无互斥、`onRevoked`/`before-quit` 未关浏览器上下文；`asset-sync-ipc.ts:91-253` 允许渲染进程直传路径且 `folderId` 未 `encodeURIComponent`；`wss-client.ts:116-182` 重配对存在旧 socket `close` 竞态；服务端 `aggKey` 存在非原子 `GET/SET/DEL` 丢批次。反证：凭证 `safeStorage`、FFmpeg SHA-256 校验与 `web.probe` SSRF 防护已验证安全。
- **D-10（端侧契约与竞态）**：`web-admin/src/api-client.ts:196-224` 读不存在的 `error.detail`（真源为 `error.fieldErrors`）且吞 `AbortError`；`web-merchant/src/api/sse-stream.ts:106-210` 切店触发 `selection.signal` 中断后被当作断线重试并携带新门店头重连旧会话；`ContractsWorkbenchTab.tsx:115-136` 轮询依赖整个对象且无取消守卫；`useDashboardController.ts:95-133` `submitQuestion` 缺序号/切店清理守卫。反证：`web-merchant/src/api-client.ts` 与 `loadSnapshot` 均已有正确实现可对照复用。
- **D-11（性能/可观测性/索引）**：`geo-scope.ts:16-37` 在批量路由循环内每次拉全租户内容+关键词表；`wecom.handlers.ts:783-909` 大量 `.catch(() => undefined)`；`admin-job.routes.ts:103,148,232` 缺 `appendJobAudit`；`audit_logs`、`kb_documents.active_hold_id`、`kb_chunk_assets.kb_id`、`kb_search_logs.store_id`、`team_join_requests`、`kyb_*` 缺逻辑外键索引（历史 D26 剩余项）。
- **D-12（结构耦合、棘轮与环境漂移）**：`app.ts`（3038L）、`worker-app.ts`（2399L，L2383 `close()` 串行无异常隔离）、`useWorkbenchController.ts`（2136L）；`governance-baseline.json` 保留 16 处生产 T3 豁免与 38 处测试 S2 豁免；21 处集成测试缺少环境变量时静默跳过；`docker-compose.yml:3` 用 `pg17` 而 `docker/docker-compose.prod.yml:23` 与 `AGENTS.md` 为 `pg16`；`packages/ui/src/ai/workbench-liquid-menus.tsx` 等 4 处手写 Popover 缺 Radix 焦点管理与方向键导航。

---

## 待核验与已排除

| 候选 | 当前线索 | 缺失证据 / 排除依据 | 最小补验动作 / 适用边界 |
|---|---|---|---|
| `apps/web-site` 入口构建错误 | 走查中途曾见 `main.ts` 换行符异常与缺失 `shop-scene.css` | **已排除**：主审复核时工作区已补齐文件且 `pnpm --filter @lingshu/web-site typecheck` 退出码 `0` | 官网提交前执行 `pnpm --filter @lingshu/web-site build && test` |
| 历史 D11/D12/D17/D18/D19/D20（KB 与合规缓存） | 2026-12-17 报告遗留项 | **已排除（已修复）**：KB 租约/结算保护/租户信封核对均已落地；合规缓存已改为有界 LRU（500）+ 30s 最大陈旧 + 503 fail-closed | 仅保留本次新发现的 D-04（`image-bridge.ts` SSRF/OOM） |
| 企微 Webhook、侧边栏认证与公开 GEO 路由 | 高暴露公网入口 | **已排除（已验证安全）**：验签/重放窗口/一次性 state/SSRF 拦截/限流/幂等均完整 | 维持现有安全单测 |
| `web-merchant` `ContextBoundary` 跨门店 `useQuery` | `key` 未包含 `currentStoreId` | **待核验 / 适用边界**：当前商家端 `useQuery` 仅用于租户级页面（门店管理/团队管理），暂无跨店串读 | 未来若新增门店级 `useQuery` 须把 `currentStoreId` 纳入 `queryKey` 或 `ContextBoundary` key |
| 桌面端本地哈希缓存写风暴（`whitelist-store.ts:88-100`） | 4 并发扫描逐文件写 JSON 无防抖 | 影响大目录首次扫描磁盘 IO，未造成功能错误 | 纳入 D-09 演进优化或按用户反馈调优 |

---

## 解决方案比较

> 治理目标与关联发现：在**不改变现有业务契约、权限矩阵、计价口径和历史数据**的前提下，优先闭合 P0/P1 安全与状态机阻断风险（D-01 ~ D-09），并按投入产出比决定是否同步根治跨端基础设施漂移（D-10 ~ D-12）。

| 比较项 | A · 全局最优方案 | B · MVP 方案 |
|---|---|---|
| 设计与关键动作 | 在修复全部 P0/P1 点的基础上，推进机制级根治：<br>1. `auth-guard.ts` 将非 GET/HEAD 默认 `isWriteAction: true` 并加静态门禁防漏挂认证；<br>2. 抽统一 `DesktopActionSettlementRegistry` 承接 WSS/解绑/清扫三路径；<br>3. 抽公共平台游标清扫器与端侧共享 `ApiClient`/`SessionBoundary`；<br>4. 清理 16 处生产 T3 棘轮、拆解 `app.ts`/`useWorkbenchController.ts`、对齐 PG16 镜像并加 CI `REQUIRE_INTEGRATION_TESTS=1` 强校验。 | 聚焦最小改动精准止血（保留现有目录与大文件结构）：<br>1. 立即修补 D-01（13 条路由挂 `guards`）、D-02（KYB `&&` 严格判定+单测）、D-03（补 32 处 `isWriteAction: true` 与 `LABOR_DISMISS` 角色校验）、D-04（复接 `createSsrfSafeFetch`、补限流、设 WSS `maxPayload`/频控）；<br>2. 定点修补 D-05~D-11（Redis `sid` 复验、管理端 `ScopedClient` 与 `adminFetch` 修复、补齐解绑/清扫回调与游标循环、桌面端 `sync-engine`/`folder-watcher`/`slot-manager` 局部修复、GEO 批量校验与索引迁移）。 |
| 改动与影响面 | 跨 `apps/api`、`apps/job-worker`、`apps/desktop-agent`、`apps/web-admin`、`apps/web-merchant`、`packages/{core-domains,db,kb,shared,ui}`、`scripts/constraints`、`docker/`；约 40–60 文件。非目标：不重写业务域模型、不改动已加固的计费/模型/Agent 内核。 | 聚焦各具体缺陷文件与配套测试；约 20–30 文件，零破坏性接口变更。非目标：不拆分 `app.ts`/`worker-app.ts`/`useWorkbenchController.ts`，不动 `governance-baseline.json` 54 处历史豁免，不重构 `packages/ui` Popover。 |
| 收益、代价与风险 | **收益**：从机制上消除“漏挂认证/漏传写标记/漏接终态回调/双端契约漂移”四类反复复发的系统性债务。<br>**代价**：工期较长（预计 3–5 个迭代包），需多轮真机 PG+Redis 回归与桌面端打包验证。<br>**风险**：修改 `auth-guard` 默认行为与拆分装配根存在中等回归面。 | **收益**：1–2 天内消除全部 P0/P1 线上安全、越权、卡死与饥饿风险，性价比最高。<br>**代价**：改动面小、验证聚焦、易于独立回滚。<br>**风险**：低；仅需针对改动模块补跑真机集成测试与桌面端单测。 |
| 实施、验证与回滚 | 按 `T1 → T2 → T3 → T4 → T5 → T6` 分 6 个独立 PR/Feature 渐进交付，每步过 `pnpm check:constraints` + 受影响模块真机 PG/Redis 测试 + 桌面端/前端单测；按 PR 粒度独立回滚（安全缺陷禁止回滚回漏洞状态，仅前滚或开关降级）。 | 仅执行 `T1 → T2 → T3 → T4` 最小子集，每项独立验证上线；异常时暂停对应定时任务或入口并前滚修复。 |
| 剩余债务与演进 | 仅保留 38 处历史 S2 内存测试夹具按需替换（低优先级）。 | 明确保留 D-12（装配根/控制器体量、16 处生产 T3 豁免、端侧 DTO 复用、UI Popover 无障碍）与“新路由/新动作仍可能手误漏配”的系统性风险。**演进到 A 的触发条件**：新增下一类桌面动作、新增第三门户/新业务域路由批量接入，或内测租户规模接近 200+ 时，启动 T5/T6 收口。 |

**推荐：方案 B（MVP 分批止血），并将 T1（P0/P1 安全阻断）设为最高优先级立即落地；随后在下一个稳定窗口择机推进 A 中的 T5（门禁与公共机制收敛）**。理由：当前存在明确且高危的 P0 生产缺陷（D-01 13 条路由 500、D-02 生产 KYB 绕过），方案 B 能以最小回归面在最短时间内清零全部 P0/P1 风险，且不阻塞后续平滑演进到 A。如果近期马上要大规模新增商家端业务域或桌面端新动作类型，则推荐改为直接采纳方案 A。

---

## 有限偿债任务

### T1：P0/P1 安全、鉴权与入站边界紧急止血（共用 · D-01/D-02/D-03/D-04）
- **目标**：消除 13 条路由无鉴权崩溃、生产 KYB 绕过、冻结/角色越权与 SSRF/限流/WSS DoS 风险。
- **范围与非目标**：修改 `merchant-map.routes.ts`、`merchant-comment-mining.routes.ts`、`aliyun-four-factor.adapter.ts`、`merchant-geo*.routes.ts`、`merchant-lead.routes.ts`、`contract-ledger.service.ts`、`image-bridge.ts`、`rate-limit.ts`、`app.ts`（WSS `maxPayload`）与 `desktop-wss.gateway.ts`（频控）及对应测试。不改动业务逻辑与响应结构。
- **保留行为**：保留全部现有权限码、角色矩阵、冻结态续费白名单与正常大小 WSS 帧通信。
- **验证与退出**：新增 `map-radar`/`comment-mining` 匿名 401/合法 200/冻结 403 `app.inject` 测试；新增生产 KYB 适配器 `{code:"0", data:{result:"0"}}` 拒绝单测；新增店长访问 `LABOR_DISMISS` 403 单测；新增 `image-bridge` 域名解析私网与分块超限拒绝单测；跑通真机 PG+Redis 集成测试。
- **风险与回滚**：安全修复禁止回滚到漏洞状态；若 WSS 频控或 `maxPayload` 阈值误伤正常大负载，通过环境变量调大阈值前滚。
- **负责人 / 决定**：待确认（未授权实施）。

### T2：会话撤销闭合与双端状态/契约对齐（共用 · D-05/D-10）
- **目标**：闭合 SSE Redis 撤销漏网、管理端跨会话缓存泄漏/登出吞错/`adminFetch` 契约漂移，以及商家端切店 SSE 与法务/驾驶舱竞态。
- **范围与非目标**：`auth-guard.ts`、`admin-auth.service.ts`、`admin-agent-test.routes.ts`、`web-admin`（`main.tsx`/`admin-session.tsx`/`api-client.ts`）、`web-merchant`（`sse-stream.ts`/`useWorkbenchController.ts`/`ContractsWorkbenchTab.tsx`/`useDashboardController.ts`）。不重构整个工作台控制器。
- **验证与退出**：模拟踢下线后验证 SSE 在下次复验断开；模拟管理端换号/登出断网/400 `fieldErrors`/请求取消；模拟商家切店与法务切换验证无旧响应覆写。
- **风险与回滚**：新增 Redis `exists(sid)` 检查异常时按 fail-closed 断开 SSE 让客户端重连鉴权，风险低可独立回滚前端改动。
- **负责人 / 决定**：待确认。

### T3：后台状态机恢复、桌面终态回调与平台清扫分页收口（共用 · D-06/D-07/D-08/D-11）
- **目标**：杜绝解绑/超时致桌面任务状态机卡死、入队失败丢任务/卡 `QUEUED`、固定条数清扫饿死尾部租户，以及 GEO 批量 N+1、企微吞错、任务审计与热路径逻辑外键索引缺失。
- **范围与非目标**：`desktop-unbind.ts`、`desktop-sweeper.handler.ts`、`desktop-wss-handlers.ts`、`proactive/sweep.handler.ts`、`contract-review.service.ts`、`wecom.handlers.ts`、`lead-sla-sweep.service.ts`、`geo-maintenance.handlers.ts`、`comment-scan-settled.handler.ts`、`geo-scope.ts`、`admin-job.routes.ts` 及新增 DB 索引迁移 SQL。
- **验证与退出**：补跑解绑/超时对 `viral`/`comments.scan`/`poi.reviews.scan` 回调断言；模拟入队抛错验证不丢 `next_run_at` 且不卡 `QUEUED`；验证 >500/200 游标遍历与单租户异常隔离；`pnpm check:constraints` 通过。
- **风险与回滚**：清扫任务异常可经管理端 `job-control` 暂停调度器；索引迁移可单独 `DROP INDEX CONCURRENTLY` 回退。
- **负责人 / 决定**：待确认。

### T4：桌面端同步引擎、目录监听与本地 IPC 边界加固（共用 · D-09）
- **目标**：修复同步取消跳过批次收尾与临时文件泄漏、缺失目录 30s 死循环、`slotId`/路径遍历与登录-调度冲突、`wss-client` 重连竞态及服务端 `aggKey` 原子性。
- **范围与非目标**：`apps/desktop-agent/src/{sync/sync-engine.ts,sync/folder-watcher.ts,main/slot-manager.ts,main/asset-sync-ipc.ts,main/wss-client.ts}`、`apps/api/src/modules/desktop/{desktop-asset-sync.helpers.ts,desktop-asset-sync.service.ts}`、`apps/job-worker/src/handlers/desktop-asset-opportunity.handler.ts`。
- **验证与退出**：单测覆盖取消同步（批次闭合+临时文件清零）、缺失目录停止轮询、`..` 路径拒绝、登录中拒绝调度、Lua 并发聚合不丢批次。
- **风险与回滚**：桌面端改动随客户端新版本灰度发布，支持版本清单回退；服务端 Lua 改动向下兼容旧键格式。
- **负责人 / 决定**：待确认。

### T5：机制级防漂移与门禁升级（仅方案 A · D-01/D-03/D-06/D-12）
- **目标**：将 D-01/D-03/D-06 沉淀为不可绕过的默认机制与 L3 门禁，清理 16 处生产代码 T3 豁免，增加 CI 集成测试强校验开关并统一 dev/prod PG16 镜像。
- **范围与非目标**：`auth-guard.ts` 默认写拦截、`scripts/constraints/` 新增受保护路由鉴权规则、`DesktopActionSettlementRegistry`、`packages/core-domains` 16 处 T3 消除、`docker-compose.yml` 与 `CI` 配置。
- **验证与退出**：`pnpm check:constraints` 全绿且 `governance-baseline.json` 中 T3 条目归零；CI 缺环境变量直接失败。
- **负责人 / 决定**：待确认。

### T6：高频热点模块拆解与前端无障碍收口（仅方案 A · D-10/D-12）
- **目标**：拆解 `apps/api/src/app.ts`、`apps/job-worker/src/worker-app.ts`（含 `close()` 隔离）、`useWorkbenchController.ts`，统一双端 `ApiClient` 与高频 DTO，并将 `packages/ui` 4 处手写 Popover 迁至 Radix 原语。
- **验证与退出**：行为零变更回归测试通过 + 键盘/焦距无障碍单测通过。
- **负责人 / 决定**：待确认。

---

## 下一步选择

- **A（全局最优方案）**：按 `T1 → T6` 规划完整治理 Feature/迭代包，先止血 P0/P1，再落地默认写拦截、路由鉴权门禁、16 处 T3 豁免清零与热点模块拆解。
- **B（MVP 方案，推荐）**：立即聚焦 `T1 → T4` 最小止血（优先执行 T1 消除 P0 鉴权与 KYB 生产漏洞），暂不动大文件结构与历史测试夹具，待租户规模或新域接入触发时再演进至 A。
- **C（暂缓治理 / 先补证）**：暂不修改业务代码，先在本地真机 PG+Redis 环境补跑受影响模块集成测试与全量 `pnpm typecheck`，确认实际运行态基线后再决策。

选择状态：已选择 **A（全局最优方案，T1 → T6）**（来源：用户对话确认，2027-01-01） · 下一阶段范围与授权：方案方向已定，尚未授予直接改码/建 Feature 的实施授权；待用户确认后按 `T1 → T6` 分批推进。

---

## 复查与知识回流

- **复查触发**：完成 T1–T4 任一阶段交付后、新增下一业务域路由/桌面端动作类型前，或生产内测租户接近 200 户前。
- **旧发现状态（对比 `2026-12-17-repository-02.md`）**：
  - 已关闭（有当前代码证据）：D1/D2/D8/D9/D10/D21/D22/D23/D24（见近期提交 `7e459db`/`89b3169`/`cd8f716`）、D11/D12/D17/D18/D19（KB 并发/结算保护已落地）、D20（合规缓存已改有界 fail-closed）。
  - 仍开放 / 新域复发（已并入本报告）：D6/D7/D16 → **D-05**；D8/D9 新域复发 → **D-08**；D25/D26 剩余项 → **D-11 / D-12**；D4（S2 棘轮）→ **D-12**。
- **授权后回流建议**：
  1. `.agents/rules/` 与 `scripts/constraints/`：新增“受保护路由必须挂载鉴权中间件”静态检查；考虑将 `isWriteAction` 改为非 GET/HEAD 默认开启。
  2. 回归用例：为 `map-radar`/`comment-mining` 补 `app.inject` 鉴权测试，为 `aliyun-four-factor.adapter.ts` 补生产响应解析单测。
- **剩余问题**：`apps/web-site/` 当前工作区未提交改动待提交前单独验证；38 处历史 S2 内存测试夹具待按需逐步迁出。
