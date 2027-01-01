# 业务测试计划：Feature 896（全仓安全边界、后台状态机、桌面端与架构防漂移全局治理）

[返回需求简报](../BRIEF.md)

## 范围与依据

- **需求真源**：[PRD](../spec/PRD.md)（`FR-01 ~ FR-12`、`AC-01 ~ AC-12`）与 [TECH_DESIGN](../design/TECH_DESIGN.md)（已通过架构评审 [DESIGN_REVIEW](../review/DESIGN_REVIEW.md)）。
- **验证目标**：逐项验证全部 12 项 AC，包括本地真机 PG + Redis 集成测试（零测试数据残留）、桌面端与双端单测、L3 静态门禁 `pnpm check:constraints`、`web-design-guidelines` 离线逐行审计及全量受影响包 `typecheck` / `build`。

## 已有测试覆盖

| 需求 / 业务行为 | 已有测试或入口 | 覆盖范围 | 仍需补验 |
|---|---|---|---|
| 静态约束与租户隔离 | `pnpm check:constraints` | 30 项门禁单测 + SQL/TS/UI 扫描 | 新增路由鉴权门禁正反例 + 16 处生产 T3 豁免清零 |
| 订单/订阅冻结与续费 | `apps/api/src/modules/subscription/subscription.pg-redis.integration.test.ts` | 订阅购/续/升档与冻结态 | 补验 `POST /orders/:orderId/sync-status` 冻结只读态放行 |
| 桌面端解绑/清扫/同步 | `apps/job-worker/src/handlers/desktop-sweeper.pg-redis.integration.test.ts`、`apps/desktop-agent/src/**/*.test.ts` | `geo`/`viral` 结算、预处理 | 补验 `comments.scan`/`poi.reviews.scan` 结算、同步取消与目录缺失停轮询 |
| 法务多门店隔离 | `apps/api/src/modules/legal/` 集成测试 | 合同审查与台账权限 | 补验 `store_manager` 访问 `LABOR_DISMISS` 403 与入队失败回滚 |

## 待验业务用例

### TC-01：P0/P1 安全与入站边界（AC-01 ~ AC-04）
- **前提与数据**：本地真机 PG + Redis；准备匿名、正常商家（老板/店长/运营）、风控冻结租户（`isFrozen=true`）、欠费只读租户（`FROZEN_READONLY`）。
- **验证点**：
  1. `map-radar`（4 条）与 `comment-mining`（9 条）匿名返 401、无权返 403、冻结写返 403、合法会话返 200。
  2. `createProdAliyunFourFactorAdapter` 对 `{ code: "0", data: { result: "0" } }` 返 `passed: false`，仅 `result: "1"` 返 `passed: true`。
  3. `geo`/`lead` 写路由拦截冻结/只读租户；`POST /orders/:orderId/sync-status` 对 `FROZEN_READONLY` 放行；`store_manager` 调 `/legal/disputes/:id`（`LABOR_DISMISS`）返 403、`tenant_owner` 返 200。
  4. `fetchExtractedImageFromUrl` 拒绝解析到私网 IP 的域名与无 `Content-Length` 超限流；`/auth/register`、`/auth/password/reset`、`/public/invites/*` 触发 429 限流；WSS 超 `maxPayload` 与高频帧被拒。

### TC-02：会话撤销与双端契约/竞态（AC-05, AC-10）
- **验证点**：
  1. 删除 Redis `sid` 后 `req.reverifyAuth()` 返回 `false`；管理员改密后旧会话 401；`admin-agent-test` SSE 接入 `verifyAccess`。
  2. `web-admin` 切换用户时自动清空 `QueryClient` 缓存；登出 500/断网时不提示“已退出”；400 错误展示 `fieldErrors` 明细；`AbortError` 不报断网。
  3. `web-merchant` 切店时 `consumeAgentSessionSse` 退出不重连；法务轮询与驾驶舱问数丢弃过期响应。

### TC-03：后台状态机、清扫分页、GEO 批量校验与索引迁移（AC-06 ~ AC-08, AC-11）
- **验证点**：
  1. 解绑/超时/门店冻结取消四路径均结算 `geo`/`viral`/`comments.scan`/`poi.reviews.scan`。
  2. 主动巡检入队失败不推进 `next_run_at`；合同审查入队失败回滚 `FAST_SCANNED`/`AWAITING_COUNTERPARTY_CONFIRM`。
  3. 企微/线索 SLA/GEO 定时/评论扫描/桌面清扫支持游标分页与单租户异常隔离。
  4. GEO 批量校验单次查询；`admin-job` 触发/重试/删 DLQ 写审计日志；`0076_hot_path_logical_fk_indexes.sql` 真机迁移成功。

### TC-04：桌面端同步、监听、IPC 与聚合原子化（AC-09）
- **验证点**：同步取消闭合批次且清理 `cursor` 临时文件；缺失目录关闭 watcher 停轮询；非法 `slotId` 路径穿越被拒；登录与调度互斥；`aggKey` 并发 Lua 合并与消费不丢批次。

### TC-05：门禁升级、T3 归零、UI 无障碍与热点拆解（AC-12）
- **验证点**：`pnpm check:constraints` 全绿含新增路由鉴权规则单测；`governance-baseline.json` T3 条目为 0；`REQUIRE_INTEGRATION_TESTS=1` 缺变量抛错；`docker-compose.yml` 为 `pg16`；`packages/ui` 4 处 Popover 通过 Radix 键盘导航单测与 `web-design-guidelines` 离线逐行审计；全量受影响包 `typecheck`/`build`/测试全绿。

## 执行结果

> 执行日期：2027-01-01 · 环境：本地真机 PostgreSQL + Redis（`TEST_DATABASE_URL` / `TEST_RLS_DATABASE_URL` / `TEST_REDIS_URL` 显式注入，测试数据零残留）

| 验证项 / 套件 | 结果 | 实际观察与证据 |
|---|---|---|
| `pnpm db:migrate`（`0076_hot_path_logical_fk_indexes.sql`） | **通过** | 真机 PG 执行成功（21ms），8 个热路径逻辑外键索引全部创建 |
| `pnpm check:constraints` | **通过** | SQL: 77, TS: 2352, UI: 970；31/31 门禁单测全绿（含新增 `A1` 路由鉴权门禁）；`governance-baseline.json` 生产 T3 豁免数归零；UI 规范校验通过 |
| `@lingshu/kb` `image-bridge.test.ts` | **通过** | 3/3 通过（私网/元数据字面 IP 拦截 + DNS-Rebinding 私网/回环解析拦截） |
| `@lingshu/api` 生产 `tsc -p tsconfig.json` + 6 套件真机测试 | **通过** | 生产类型检查 0 错；6/6 文件 28/28 通过（`aliyun-four-factor.adapter` 4/4、`merchant-map-and-comment-auth` 2/2、`security-hardening` 8/8、`legal-idor-and-cancel` 1/1、`order-center` 1/1、`subscription` 12/12） |
| `@lingshu/job-worker` `typecheck` + 真机测试 | **通过** | 类型检查 0 错；`desktop-sweeper` 1/1、`desktop-asset-opportunity` 1/1 通过 |
| `@lingshu/desktop-agent` `typecheck` + 定向单测 | **通过** | 类型检查 0 错；`geo-933-drivers` 4/4 + `sync-engine` 7/7 共 11/11 通过 |
| `@lingshu/ui` `typecheck` + 全量单测 | **通过** | 类型检查 0 错；55/55 文件 272/272 通过 |
| `@lingshu/web-admin` & `@lingshu/web-merchant` `typecheck` + 单测 | **通过** | 两端类型检查 0 错；`web-admin` 33/33 文件 116/116 通过；`web-merchant` `sse-stream` 5/5 通过 |
| 独立 `code-review` + `web-design-guidelines` 离线审计 | **通过** | 首轮 4 P1 + 1 P2 全部修复并复验通过，最终结论 `APPROVE` |
