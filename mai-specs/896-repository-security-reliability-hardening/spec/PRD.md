# PRD：全仓安全边界、后台状态机、桌面端与架构防漂移全局治理

> 状态：已确认（基于 2027-01-01 技术债报告方案 A 授权） | 负责人：汪小帅

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：基于 [2027-01-01 全仓库技术债分析报告](../../../docs/technical-debt/2027-01-01-repository.md)，在计费（899）、模型/连接器/技能（898）、Agent Runtime/A2UI（`cd8f716`）专项加固之后，近期新增业务域与跨端边界仍存在 12 项已确认风险与持续成本债（`D-01` ~ `D-12`），包含 2 项 P0 生产阻断缺陷（`map-radar`/`comment-mining` 13 条路由未挂认证中间件致全量 500、生产态阿里云企业四要素 KYB 适配器误用 `||` 导致不匹配自动通过）及多项 P1 越权、SSRF、状态机卡死、批处理饥饿与双端契约漂移问题。
- **目标**：按用户选定的 **方案 A（全局最优，`T1 → T6`）** 一次性清零全部 P0/P1 安全与可靠性缺陷，并建立机制级防漂移防线（默认写拦截、路由鉴权静态门禁、桌面端终态回流注册表、清零 16 处生产代码 T3 租户事务豁免、CI 集成测试强校验开关及热点模块拆解），在不改变既有业务契约、权限矩阵与计价口径的前提下显著降低后续迭代回归成本。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 商家（老板/店长/运营） | 访问地图拓客、评论挖掘、GEO、线索、法务工作台与桌面同步 | 作为商家用户，我希望所有接口鉴权正常、风控/欠费冻结边界严格生效、老板专属员工辞退纠纷不被店长越权查看，且切店/取消同步/并发操作不出现错乱或永久卡死 | FR-01, FR-03, FR-06, FR-07, FR-09, FR-10 |
| US-02 | 平台管理员 / 运维 | 审核企业 KYB、踢出异常会话、管理后台队列与排查故障 | 作为平台管理员，我希望生产 KYB 仅在四要素严格一致时放行、踢下线后长连接及时断开、管理端换号不串缓存、登出失败如实提示、表单 400 显示字段明细、所有运维操作可审计 | FR-02, FR-04, FR-05, FR-10, FR-11 |
| US-03 | 研发团队 | 持续迭代新业务域、新桌面动作与多租户仓储 | 作为研发工程师，我希望默认写操作自动受冻结保护、漏挂认证在静态门禁即被阻断、桌面终态回调单点登记、生产代码无 `TenantTx` 强转豁免、热点大文件按职责拆分且 CI 不会静默跳过集成测试 | FR-06, FR-11, FR-12 |

## 3. 总体业务流程

### BF-01：入站请求与长连接安全防线

```mermaid
flowchart LR
    A[HTTP / SSE / WSS 入站] --> B[公开入口 IP 限流 / WSS 载荷与频控]
    B --> C[AuthGuards 鉴权 + 默认写冻结门禁]
    C --> D[业务角色/资源边界校验]
    D --> E[长连接周期复验 PG 状态 + Redis SID]
```

**流程说明**：所有商家与管理端入站请求统一经限流与 `AuthGuards` 校验（非 GET/HEAD 默认视为写操作拦截冻结租户）；长连接 SSE 定期复验 PG 状态与 Redis 会话存活；桌面 WSS 限制单帧载荷与高频帧速率。

### BF-02：后台任务与桌面终态可靠闭环

```mermaid
flowchart LR
    A[触发/定时清扫] --> B[游标分页 + 单租户异常隔离]
    B --> C[先幂等入队/原子写状态再推进游标]
    C --> D{终态路径: 回执 / 解绑 / 超时}
    D --> E[统一 DesktopActionSettlementRegistry 分发]
```

**流程说明**：杜绝先推进状态再入队导致的任务丢失或卡死 `QUEUED`；所有桌面终态路径共享同一注册表向各业务域分发结算；平台定时清扫统一游标遍历并隔离单租户故障。

## 4. 功能需求（What）

### 4.1 变更与加固需求

| 需求编号 | 对应债务 | 触发条件 | 预期行为（原行为 → 本次行为） | 输出/结果 |
|---|---|---|---|---|
| **FR-01** | D-01 | 调用 `/api/v1/merchant/map/*`（4 条）或 `/api/v1/merchant/comment-mining/*`（9 条） | 原无 `preHandler` 直接 500 → 全部挂载 `guards.requireMerchantAuth({ permission, isWriteAction })`，匿名返回 401、无权返回 403、冻结租户写操作返回 403 | 13 条路由鉴权与业务行为恢复正常 |
| **FR-02** | D-02 | 生产态调用阿里云企业四要素 KYB 核验 | 原 `result === '1' \|\| code === '0'` 误放行不匹配 → 严格校验 `String(payload.data?.result ?? '') === '1'`（且若存在 `code` 须为 `'0'`/`'200'` 等成功码，不得用 `\|\|` 短路）；缺失 `data.result` 一律 fail-closed 返回 `passed: false` | 不匹配四要素被准确拒绝，补齐生产适配器单测 |
| **FR-03** | D-03 | 冻结/欠费只读租户调用 `geo`/`lead` 写路由；`store_manager` 调用 `/legal/disputes/:id` 或 `/resolve` | 原 `geo`(20 条)/`lead`(12 条) 漏传 `isWriteAction: true` 绕过冻结、`contract-ledger.service` 未拦截 `LABOR_DISMISS` → ① `auth-guard.ts` 将非 `GET`/`HEAD` 请求默认 `isWriteAction = true`（显式 `isWriteAction: false` 或 `allowFrozenReadonly: true` 才放行），同时显式补齐 `geo`/`lead` 标记；② `getDisputeDetail`/`resolveDispute` 拦截非 `tenant_owner` 访问 `LABOR_DISMISS`（返回 403） | 冻结拦截默认安全，辞退纠纷严格老板独占 |
| **FR-04** | D-04 | KB OCR 拉取远程图片；公开调用 `/auth/register`、`/auth/password/reset`、`/public/invites/*`；桌面设备发送 WSS 帧 | 原 `image-bridge` 仅判字面 IP 且全量缓冲 `arrayBuffer()`、公开认证/邀请漏限流、WSS 缺 `maxPayload` 与帧频控 → ① `image-bridge` 复用 `@lingshu/shared` `isBlockedIpAddress` + DNS 校验安全 fetch 与流式字节上限截断；② `rate-limit.ts` 补齐 3 类公开路由规则；③ WSS 设置 `maxPayload: 512 * 1024` 与每连接令牌桶频控（超限关连 `1008`） | 封堵 DNS-Rebinding SSRF、分块 OOM、枚举与 WSS DoS |
| **FR-05** | D-05 | 商家/管理员登出或被踢下线后保持 SSE；管理端同页换号或断网登出 | 原 `reverifyAuth` 不查 Redis `sid`、管理端缺 `credentialVersion` 与测试流 `verifyAccess`、`web-admin` 共享 `QueryClient` 且登出吞错 → ① `SessionStorePort` 增加只读 `exists(scope, sid)` 并接入 `reverifyAuth`；② 管理端登录写入 `credentialVersion`、`requireAdminAuth` 校验并挂载 `reverifyAuth`、`admin-agent-test.routes` 接入 `verifyAccess`；③ `web-admin` 引入按 `[status, user?.id]` 隔离的 `QueryClient` 边界，登出仅将 401 视作已退出，网络/5xx 报错提示重试 | 撤销会话在下次复验断流；管理端换号零串缓存、登出反馈如实 |
| **FR-06** | D-06 | 桌面端任务经 `hands.result`、设备解绑或超时清扫进入终态 | 原三处硬编码分发导致 `viral`/`comments.scan`/`poi.reviews.scan` 在解绑/超时悬空 → 抽象统一终态分发器，确保 `geo`/`viral`/`comments.scan`/`poi.reviews.scan` 在回执、解绑、离线过期、运行超时四路径一致结算 | 任意终态路径不遗漏业务域回调 |
| **FR-07** | D-07 | `PROACTIVE_ROUTINE_SWEEP` 推进下次执行时间；法务发起/恢复合同深度审查 | 原先推进 `next_run_at` 或先写 `QUEUED` 后入队失败导致丢任务/永久卡死 → ① 主动巡检改为先用确定性 `jobId` 入队成功后再推进 `next_run_at`；② `ContractReviewService` 加 `lockByIdForUpdate`，入队抛错时回滚状态至 `FAST_SCANNED`/`WAITING_CONFIRM` 并落盘或清理死参数 `idempotencyKey` | 队列瞬断不丢巡检、不永久卡死 `QUEUED` |
| **FR-08** | D-08 | 平台定时清扫（企微同步/离职对账/回执轮询、线索 SLA、GEO 定时发布、评论扫描超时、桌面端清扫）执行 | 原固定 `LIMIT 50~500` 无游标分页或循环无 `try/catch` → 全部升级为 keyset 游标分页循环 + 单租户/单条 `try/catch` 隔离；桌面端清扫对当轮失败租户做短 TTL 退避跳过防跨 tick 饥饿 | 超过 200/500 户后尾部租户与离职员工持续被处理 |
| **FR-09** | D-09 | 桌面端同步取消/网络报错、监听目录被删、打开登录槽/执行任务、绑定/删改目录、重配对、服务端机会聚合 | ① `sync-engine` 加 `try/catch` 确保取消/异常执行批次收尾与 `onRemoteResult` 且 `finally` 清理 `cursor` 临时文件；② `serializeFolderView` 校验 `status === 'ACTIVE'` 且 `folder-watcher` 缺失时关闭句柄停轮询；③ `slot-manager` 校验 `slotId` 白名单与目录包含关系、登录与调度互斥、`onRevoked`/`before-quit` 回收上下文；④ `asset-sync-ipc` 对 `folderId` 编码校验并增加预览目录令牌绑定 + `renderer/index.html` 加严格 CSP；⑤ `wss-client` 防旧 socket `close` 竞态；⑥ 服务端 `aggKey` 改用原子 Lua 合并与条件消费 | 桌面端同步/监听/多槽/IPC/聚合全链路稳定 |
| **FR-10** | D-10 | 管理端表单 400 或请求取消；商家端切店、法务轮询、驾驶舱问数 | ① `web-admin/src/api-client.ts` 读取 `error.fieldErrors` 并原样重抛 `AbortError`；② 商家端 `sse-stream.ts` 绑定初始 `storeId`，切店时退出不重连；③ `ContractsWorkbenchTab.tsx` 依赖 `id`/`status` 并加取消/ID 守卫；④ `useDashboardController.ts` 为 `submitQuestion`/`refreshPin` 加序号守卫并切店/切周期清理 | 双端表单报错准确、切店与并发零串写 |
| **FR-11** | D-11 | GEO 批量生成/派发、企微定时维护、管理端队列控制、审计日志与 KB 维护查询 | ① `geo-scope.ts` 改为批量单次查询 `assertGeoResources` 消除 O(N) 全表扫描；② `wecom.handlers.ts` 将 `.catch(() => undefined)` 改为结构化 `logger.warn` 并汇总 `failedCount`；③ `admin-job.routes.ts` 为 `trigger`/`retry`/`deleteDlqJob` 补齐 `appendJobAudit`；④ 新增迁移 `0076_hot_path_logical_fk_indexes.sql` 补齐 `audit_logs`/`kb_documents`/`kb_chunk_assets`/`kb_search_logs`/`team_join_requests`/`kyb_*` 热路径逻辑外键索引（零物理外键、全中文注释） | 消除 N+1、日志盲区、审计盲区与全表扫退化 |
| **FR-12** | D-12 | 静态门禁检查、CI 测试执行、开发环境搭建、工作台 Popover 键盘操作与热点大文件维护 | ① `scripts/constraints` 新增受保护路由鉴权静态检查规则与单测；② 清零 `governance-baseline.json` 中全部 16 处生产代码 T3 豁免（直接以 `TenantTx`/`PlatformTx`/`AnyDbTx` 建模）；③ 集成测试支持 `REQUIRE_INTEGRATION_TESTS=1` 缺变量强制失败；④ 对齐 `docker-compose.yml` 为 `pg16`（与 prod/`AGENTS.md` 一致）；⑤ `packages/ui` 4 处手写 Popover 迁至 Radix `Popover` + 方向键支持；⑥ 合理拆解 `app.ts`、`worker-app.ts`（含 `close()` 异常隔离）、`useWorkbenchController.ts` 热点子模块并复用共享错误/解析辅助函数 | 机制防漂移、T3 豁免归零、Popover 无障碍合规、热点文件可维护 |

## 5. UI 视觉与交互（按需）

本 Feature 不改变任何页面视觉布局、色板或业务流程，仅涉及：
1. **管理端登出失败提示与表单字段报错**（`web-admin`）：沿用现有 `toast` 体系，不新增原生控件，不引入抽屉或非规范色值。
2. **工作台 4 处输入坞浮层无障碍升级**（`packages/ui/src/ai/workbench-liquid-menus.tsx`、`workbench-skills-pill.tsx`）：将手写 `role="dialog"` 迁移至 `@radix-ui/react-popover`，补齐焦点进入/关闭回焦、`Escape` 关闭、视口碰撞翻转与 `radiogroup` 上下方向键导航；视觉保持 V4 亮蓝 Token 与圆角规范不变。
3. **强制验收门禁**：所有 UI/前端改动必须通过 `pnpm check:constraints`（U1–U8）及 `web-design-guidelines`（`.agents/skills/web-design-guidelines/references/command.md`）离线逐行审计。

## 6. 业务规则与约束（Rules）

| 规则 ID | 约束内容 | 关联需求 |
|---|---|---|
| BR-01 | 零物理外键 DDL；`0076_hot_path_logical_fk_indexes.sql` 仅建索引并附完整中文注释 | FR-11 |
| BR-02 | 不破坏任何既有 HTTP/SSE/WSS 成功响应结构、权限码定义与计费口径 | FR-01 ~ FR-12 |
| BR-03 | 严禁在 `apps/*` 引入原生表单控件、硬编码色值、紫粉系或外部品牌标识符 | FR-05, FR-10, FR-12 |
| BR-04 | 所有改动后必须在本地真机 PG + Redis 运行受影响集成测试，且测试数据零残留 | FR-01 ~ FR-12 |

## 7. 范围与边界（Scope）

- **包含**：FR-01 ~ FR-12 全部代码修复、迁移 `0076`、静态门禁增强、单测与真机 PG+Redis 集成测试。
- **不包含**：不改动 `apps/web-site/` 未提交工作区文件；不重写已于 898/899/`cd8f716` 加固的计费/模型/Agent 内核；不一次性替换 `governance-baseline.json` 中 38 处历史测试 S2 内存夹具（仅清零 16 处生产 T3 豁免）。

## 8. 验收标准（Acceptance Criteria）

- **AC-01（FR-01）**：`map-radar`（4 条）与 `comment-mining`（9 条）路由在匿名请求返回 401、无权角色返回 403、冻结租户写操作返回 403、合法会话正常通过（Fastify `app.inject` 实测）。
- **AC-02（FR-02）**：`createProdAliyunFourFactorAdapter` 针对 `{ code: "0", data: { result: "0" } }` 返回 `passed: false`，仅 `{ code: "0", data: { result: "1" } }` 返回 `passed: true`（单测验证）。
- **AC-03（FR-03）**：`geo`/`lead` 写路由对冻结/只读租户返回 403；`auth-guard` 非 GET/HEAD 默认写拦截生效；`store_manager` 请求同门店 `LABOR_DISMISS` 详情/结案返回 403、`tenant_owner` 正常返回 200。
- **AC-04（FR-04）**：`fetchExtractedImageFromUrl` 拒绝解析到私网 IP 的主机名并流式截断超限无 `Content-Length` 响应；`/auth/register`、`/auth/password/reset`、`/public/invites/*` 触发 IP 限流返回 429；WSS 超 `maxPayload` 或超帧频控被拒绝/断连。
- **AC-05（FR-05）**：商家/管理员会话从 Redis 删除后，已打开 SSE 在下次复验断开；管理员改密后旧会话失效；`web-admin` 换号自动清空 React Query 缓存，断网登出提示失败且不伪报成功。
- **AC-06（FR-06）**：桌面设备解绑或超时清扫时，`viral`、`comments.scan`、`poi.reviews.scan` 与 `geo` 均触发对应终态结算回调。
- **AC-07（FR-07）**：主动巡检入队失败不推进 `next_run_at`；法务合同审查入队失败回滚状态不永久卡死 `QUEUED`。
- **AC-08（FR-08）**：企微同步/对账、线索 SLA、GEO 定时发布、评论扫描超时与桌面清扫均采用游标遍历与单租户错误隔离，超 200/500 条或单租户报错不饿死后续租户。
- **AC-09（FR-09）**：桌面同步取消后闭合批次并清空 `cursor` 临时文件；缺失目录停止 30s 轮询；非法 `slotId` 路径穿越被拒；登录与调度互斥；服务端 `aggKey` 并发合并与消费不丢批次。
- **AC-10（FR-10）**：`web-admin` 400 显示 `fieldErrors` 明细且 `AbortError` 不报断网；商家端切店不重连旧会话 SSE；法务轮询与驾驶舱问数丢弃过期响应。
- **AC-11（FR-11）**：GEO 批量校验单次查询无 O(N) 扫描；企微清扫记录失败日志；`admin-job` 触发/重试/删 DLQ 写入审计日志；`0076` 迁移在真机 PG 执行通过。
- **AC-12（FR-12）**：`pnpm check:constraints` 全绿且新增路由鉴权规则有正反例单测；`governance-baseline.json` 生产 T3 豁免数归零；`REQUIRE_INTEGRATION_TESTS=1` 缺变量直接报错；`docker-compose.yml` 对齐 `pg16`；工作台 4 处 Popover 过 Radix 键盘单测与 `web-design-guidelines` 离线审计；热点拆分模块与全量受影响包 `typecheck`/`build`/测试全绿。

## 待确认事项

无（方案 A 及完整 SDD 授权已由用户确认）。
