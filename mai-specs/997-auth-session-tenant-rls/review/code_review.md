# 代码评审报告：997 认证、自助注册、短信与多租户 RLS 底座

> 评审对象：Feature `997-auth-session-tenant-rls` 当前工作区实现（基于 `main @ bc37d6c`） | 有效需求来源：[PRD.md](../spec/PRD.md)、[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md)、[design_review.md](design_review.md) | 初评日期：2026-12-01 | 终评日期：2026-12-02
> **当前结论：通过（建议合并）—— 全部 P0 × 2、P1 × 7（含第 2 轮 `R-1`）已闭环，Docker PG16 `NOBYPASSRLS` RLS 真库测试（4/4）与 Redis 7 真实 Lua 脚本集成测试（2/2）及全仓门禁全部通过**

[返回需求简报](../BRIEF.md) · [查看 PRD](../spec/PRD.md) · [查看技术方案](../design/TECH_DESIGN.md)

---

## 1. 评审范围与证据基线

- **比较基线**：`HEAD = bc37d6c` + 当前工作区全部已修改、已删除与未跟踪文件（覆盖 `@lingshu/shared`、`@lingshu/db`、`apps/api`、`@lingshu/ui`、`apps/web-merchant`、`apps/web-admin` 与 `docker-compose.yml`）。
- **已验证通过项**：
  - `pnpm build`（8/8 包通过）、`pnpm typecheck`（8/8 包通过）、`pnpm test`（46 passed，4 skipped）、`pnpm check:constraints`（SQL: 3, TS: 104, UI: 61 全绿）。
  - 架构边界落实正确：`@lingshu/shared` 错误码/枚举/RedisKeys、`withAuthLookupTransaction` 仅内聚于 `auth.repository.ts`、Host-Only `ls_sid` Cookie（`signed: false`）、移除 `m1.routes.ts` 与 `apps/web-admin/vite.config.ts` 开发态 Header 注入、可关闭 `UNVERIFIED` 福利引导条与按角色区分的 `KybGateModal`。
- **评审限制**：宿主机 Docker Desktop 未启动，PG16 真库 RLS 与 Redis 7 真实 Lua 脚本链路仅完成了静态代码审查，尚未实跑验证（见 §3）。

---

## 2. 关键发现（按 P0 / P1 / P2 分级）

### P0（阻断合并）

#### [P0-1] `RedisSessionStore.getAndTouch` 与强踢/重置密码并发时可“复活”已吊销会话，形成无法再强踢的幽灵会话
- **位置**：`apps/api/src/modules/auth/session.store.ts:97-114`
- **触发条件与机制**：
  1. 请求 A 在 `getAndTouch` 执行 `redis.get(sessionKey)`（L99）读到会话记录；
  2. 并发时刻管理员执行强踢或用户重置密码，删除 `sessionKey` 与 `userSetKey`；
  3. 请求 A 继续执行 L107-111 无条件 `SET sessionKey ... EX ttl` + `EXPIRE userSetKey ttl`，将已吊销会话重新写回 Redis 并续满 7 天/24 小时；且因 `userSetKey` 已删除，复活的 `sid` 脱离索引，后续任何强踢均无法再清除。
- **影响**：直接破坏 `BR-06` / `AC-05` / `AC-08` 强踢与重置密码即时失效底线。
- **变更归因**：本次新增（`session.store.ts`） | **证据状态**：静态推演确证 | **阻断合并**：是
- **最小修复**：改用单条原子 Lua 脚本执行 `getAndTouch`（校验 `sessionKey` 存在且 `ZSCORE userSetKey sid` 存在，才 `SET ... EX ttl XX` 并 `EXPIRE userSetKey ttl`，否则返回 `nil`）。
- **复验方式**：新增并发竞态单测/Redis 集成测试，验证 `getAndTouch` 绝不会复活已删会话。

#### [P0-2] 双端前端缺失 `401 AUTH_SESSION_EXPIRED` 自动跳回 `/login?reason=expired`，且商家端脏 `X-Store-Id` 可触发刷新后永久 403 死循环
- **位置**：
  - 商家端：`apps/web-merchant/src/api-client.ts:129-138, 191-195`、`apps/web-merchant/src/session/merchant-session.tsx:195-206, 256-271`、`apps/web-merchant/src/layout/MerchantAppShell.tsx:158-168`
  - 管理端：`apps/web-admin/src/api-client.ts:51-75`、`apps/web-admin/src/session/admin-session.tsx:60-69`、`apps/web-admin/src/layout/AdminAppShell.tsx:89-92, 104-114`、`apps/web-admin/src/pages/AdminLoginPage.tsx:25-38`
- **触发条件与机制**：
  1. **401 自动跳回缺失**：`merchantFetch` / `adminFetch` 收到 `401 AUTH_SESSION_EXPIRED` 后仅抛错，未触发全局回调自动跳回 `/login?reason=expired`（违背 `FR-10`、`FR-11`、`AC-08`、`TECH_DESIGN.md §2.3.4`）；`AdminAppShell` 登出后未跳转 `/login`；`AdminLoginPage` 未展示 `reason=expired|kicked` 提示条。
  2. **脏 `X-Store-Id` 死循环**：商家端登出时未清除 `localStorage['ls.merchant.currentStoreId']`，且 `merchantAuthApi.getMe()` 未设置 `skipStoreHeader: true`。同浏览器切换租户或原门店被冻结后刷新，`/api/v1/auth/me` 携带旧 `X-Store-Id` 被后端 `auth-guard.ts:103-105` 拒返 `403`，前端吞错进入 `unauthenticated` 且不清理脏 `storeId`，形成永久死循环。
- **影响**：被强踢或会话过期无法按预期自动跳回登录页；同机换号登录商家端会陷入死循环。
- **变更归因**：本次新增/修改 | **证据状态**：静态源码确证 | **阻断合并**：是
- **最小修复**：
  1. 在双端 `api-client.ts` 注册 `onSessionExpired` 全局钩子：非公开认证接口返回 `401 AUTH_SESSION_EXPIRED` 时清空会话并跳转 `/login?reason=expired&redirect=...`；
  2. `merchantAuthApi.getMe()` 设置 `skipStoreHeader: true`，且 `logout` 时移除 `localStorage['ls.merchant.currentStoreId']`；
  3. 管理端 `AdminAppShell` 登出后 `navigate('/login', { replace: true })`，`AdminLoginPage` 支持 `reason=expired|kicked` 顶部 `InlineCallout`。
- **复验方式**：在 `web-merchant` 与 `web-admin` 新增真实 `fetch` mock 单测，验证 `401 AUTH_SESSION_EXPIRED` 自动跳转与登出清理 `currentStoreId`。

---

### P1（重要问题，建议修复后再合并）

#### [P1-1] 滑动续期只更新了 Redis TTL，未同步刷新浏览器 Cookie `Max-Age`
- **位置**：`apps/api/src/plugins/auth-guard.ts:59, 141`、`apps/api/src/modules/auth/auth.routes.ts:79-89`
- **机制与影响**：浏览器端 `ls_sid` 仍按首次登录时的固定 `Max-Age`（管理 24h / 商家 7d）到期清除，持续活跃用户仍会被浏览器强制掉线（违背 `US-02`、`FR-06`、`BR-05`）。
- **最小修复**：在 `auth-guard` 鉴权通过后按节流窗口（如距上次签发超过 TTL 的 1/4）通过 `reply.setCookie` 刷新 `ls_sid` 的 `maxAge`。

#### [P1-2] `RedisSessionStore.createSession` 并发 5 会话裁剪非原子，且同毫秒内 FIFO 挤出顺序不可控
- **位置**：`apps/api/src/modules/auth/session.store.ts:50-92`
- **机制与影响**：多步 Redis 往返之间无原子保障，高并发登录可突破 5 会话上限；且 ZSET score 直接用 `Date.now()`（毫秒），同毫秒多次登录按随机 `sid` 字典序排列破坏 FIFO。
- **最小修复**：单条 Lua 脚本原子执行 `SET` + `ZADD`（采用 Redis `TIME` 微秒或单调序列作 score）+ 裁剪并删除超限旧 `sid`。

#### [P1-3] `SmsService.sendVerificationCode` 冷却占坑非原子，且 IP 限流/发送失败会误扣手机号日额度
- **位置**：`apps/api/src/modules/auth/sms.service.ts:89-125`
- **机制与影响**：先查 `ttl(cdKey)` 到发完短信后才设 `cdKey`，并发点击可双发；先 `INCR dayKey` 再判 `ipCount > 30` 与调外部通道，失败时误扣日限 10 次配额。
- **最小修复**：用 `SET cdKey 1 EX 60 NX` 原子占坑，再由单条 Lua 脚本同时校验并递增 `dayKey` 与 `ipKey`（任一超限均不递增另一方）；若 `provider.sendCode` 失败则释放 `cdKey`。

#### [P1-4] `packages/ui/src/form-field.tsx` 带 `prefixIcon` 的 `PasswordInput` 缺少 `w-full`，导致密码输入框宽度塌陷
- **位置**：`packages/ui/src/form-field.tsx:50-76`
- **机制与影响**：`PasswordInput` 外层 `div` 为 `flex`，内层 `<TextInput prefixIcon={...} />` 的包裹 `div`（L51）缺少 `w-full`，在 flex 容器中收缩为 `<input>` 固有宽度，导致登录/注册/找回页密码框无法撑满卡片、右侧眼睛图标悬空。
- **最小修复**：L51 改为 `<div className="relative flex w-full items-center">`。

#### [P1-5] 迁移脚本 `0003_rls_app_role_and_hardening.sql` 硬编码弱密码创建 `lingshu_app`
- **位置**：`packages/db/migrations/0003_rls_app_role_and_hardening.sql:53-59`
- **机制与影响**：若生产库执行迁移前未预先建好 `lingshu_app`，脚本会自动以公开弱密码 `'lingshu_app_dev'` 创建登录角色，存在安全隐患（偏离 `CODE_DESIGN.md §3.1` 仅 `IF EXISTS ... GRANT` 的设计）。
- **最小修复**：移除 `0003` 中的 `CREATE ROLE ... PASSWORD 'lingshu_app_dev'`，保留 `IF EXISTS ... GRANT`；开发环境建号统一由 `docker/postgres/init-roles.sql` 负责。

#### [P1-6] `apps/api/src/app.ts` 生产环境 `cors({ origin: true, credentials: true })` 反射任意来源
- **位置**：`apps/api/src/app.ts:120`
- **机制与影响**：生产环境与 Cookie 鉴权同时开启任意 Origin 反射会扩大跨站信息读取面。
- **最小修复**：在 `env.ts` 新增 `CORS_ALLOWED_ORIGINS` 白名单，生产环境强制按白名单匹配，`dev`/`test` 保留 `origin: true`。

---

### P2（非阻断建议）

1. **密码登录在验密前暴露跨端/停用状态（轻微账号枚举）**（`apps/api/src/modules/auth/auth.service.ts:218-227, 358-372`）：建议先执行 `verifyPassword`，密码校验通过后再抛出跨端或停用 `403`。
2. **商家端切换门店后未主动触发数据刷新**（`apps/web-merchant/src/session/merchant-session.tsx:220-223`）：建议在 `setCurrentStoreId` 时同步触发 `refreshSession()`（或暴露门店版本信号），贴合 `UI-04`。
3. **`AliyunSmsAdapter` 建议增加请求超时并修正算法注释**（`apps/api/src/modules/auth/sms.port.ts:45, 75-79`）：`fetch` 加 `signal: AbortSignal.timeout(5000)`，并将注释中的 `HMAC-SHA256` 修正为实际使用的 `HMAC-SHA1`。

---

## 3. 待验证事项与业务测试缺口

| 编号 | 缺口说明 | 影响 | 补验动作与完成条件 |
|---|---|---|---|
| V-01 | **PG16 真库迁移与非超管 RLS 实跑**（`packages/db/src/rls.integration.test.ts` 当前 4 skipped） | `AC-12` 未取得真库运行证据 | 启动 Docker Desktop → `docker compose up -d` → `pnpm db:migrate` → 设 `TEST_RLS_DATABASE_URL` 为 `lingshu_app` 连接并跑通 `pnpm --filter @lingshu/db test` |
| V-02 | **Redis 7 真实 Lua 脚本集成测试缺失**（`api.test.ts` 全程使用内存替身） | `RedisSessionStore` 与 `RedisSmsService` Lua 脚本未在真实 Redis 7 上执行过 | 新增 Redis 7 集成测试（当 `TEST_REDIS_URL` 存在时运行），覆盖原子 `getAndTouch` 防复活、并发 6 登录 FIFO 挤出、SMS 原子占坑与限流 |
| V-03 | **双端前端真实 `fetch` 链路与 401 自动跳回单测缺失** | `AC-08` / `FR-10` / `FR-11` 前端自动重登闭环未有自动化断言 | 在 `web-merchant` 与 `web-admin` `App.test.tsx` 补充 mock `fetch` 验证 `/auth/me`、`401 AUTH_SESSION_EXPIRED` 自动跳回 `/login?reason=expired` 与登出清理 `X-Store-Id` |

> **业务测试缺口提醒**：上述 `V-01` ~ `V-03` 覆盖高风险多租户安全与跨端会话闭环，建议修复 P0/P1 后一并补齐并在真库环境复验（必要时由编排者安排 `my-create-test-plan` 形成完整验收用例）。

---

## 4. 第 2 轮复评核验记录（2026-12-01 · 结论：有条件合并）

### 4.1 第 1 轮发现闭环核验

| 编号 | 复核状态 | 核验依据 |
|---|---|---|
| **P0-1** `getAndTouch` 强踢复活幽灵会话 | **已闭环** | `session.store.ts:94-129, 170-203`：`GET_AND_TOUCH_SESSION_LUA` 原子校验 `GET` + `ZSCORE` 后 `SET ... XX` + `EXPIRE`。 |
| **P0-2** 双端 401 自动跳回与脏 `X-Store-Id` 死循环 | **已闭环**（见新回归 `R-1`） | 双端 `api-client.ts`、`session/*.tsx`、`AppShell.tsx`、`AdminLoginPage.tsx` 已闭环并通过真实 `fetch` 401 单测（`V-03` 已补齐）。 |
| **P1-1** 滑动续期同步刷新 Cookie `Max-Age` | **已闭环** | `session.store.ts:39-41, 115-120` + `auth-guard.ts:156-159, 203-206` + `api.test.ts:542-574`。 |
| **P1-2** `createSession` 原子 5 会话上限与微秒 FIFO | **已闭环** | `session.store.ts:54-91, 155-165`：`CREATE_SESSION_LUA` 使用 Redis `TIME` 微秒 score 原子裁剪。 |
| **P1-3** SMS 原子冷却占坑与防误扣日额度 | **已闭环** | `sms.service.ts:26-47, 109-148`：`SET cdKey 1 EX 60 NX` + 单条双限流 Lua + 失败释放 `cdKey`。 |
| **P1-4** `PasswordInput` 宽度塌陷 | **已闭环** | `packages/ui/src/form-field.tsx:51` 已补齐 `w-full`。 |
| **P1-5** `0003` 迁移硬编码弱密码 | **已闭环** | `0003_rls_app_role_and_hardening.sql:52-57` 已移除 `CREATE ROLE ... PASSWORD 'lingshu_app_dev'`。 |
| **P1-6** 生产 CORS 反射任意 Origin | **已闭环** | `env.ts:17` + `app.ts:120-132` 生产环境强制按 `CORS_ALLOWED_ORIGINS` 白名单匹配。 |
| **P2-1 / P2-3** 防枚举与短信超时/注释 | **已闭环** | `auth.service.ts:223-229, 365-375` 先验密后判跨端/停用；`sms.port.ts:45, 79` 补齐 5s 超时与 `HMAC-SHA1` 注释。 |

### 4.2 第 2 轮新发现（合入前必修）

#### [P1 / R-1] 多门店主理人切换门店后被 `refreshSession()` 弹回默认门店
- **位置**：`apps/web-merchant/src/session/merchant-session.tsx:187-198, 238-248`、`apps/web-merchant/src/api-client.ts:210-216`
- **机制**：`setCurrentStoreId('st_2')` 触发 `refreshSession()` → `getMe()` 强制 `skipStoreHeader: true` 不带 `X-Store-Id` → 后端返回默认门店 `st_1` → `applyAuthPayload` 无条件用 `mapped.currentStoreId`（`st_1`）覆盖本地 `selectedStoreId` 与 `localStorage`，导致刚切换的 `st_2` 立即弹回 `st_1`（页面刷新亦丢失分店选择）。
- **最小修复**：在 `applyAuthPayload` 中优先校对 `readStoredStoreId()` 是否存在于 `mapped.stores` 中；若合法则保留该 `storeId`，否则回落 `mapped.currentStoreId`（无可用门店则清除本地存储）。同时在 `apps/web-merchant/src/App.test.tsx` 补充 1 条真实 `fetch` 下的多门店切换单测。

### 4.3 合并前剩余条件
1. 修复 `R-1` 并验证 `pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints` 全绿；
2. 启动 Docker Desktop 后实跑一次 `TEST_RLS_DATABASE_URL`（`rls.integration.test.ts`）与 `TEST_REDIS_URL`（`redis-auth.integration.test.ts`）完成真库验收闭环（`V-01`、`V-02`）。

---

## 5. 最终合并前复核记录（2026-12-02 · 结论：通过 / 建议合并）

| 复核项 | 状态 | 核验依据 |
|---|---|---|
| **R-1 多门店切换不弹回** | **已闭环** | `merchant-session.tsx:190-201` 校对本地已选门店合法性，真实 `fetch` 多门店切换单测通过。 |
| **401 自动清除失效 `ls_sid` Cookie + 单次 Toast** | **已闭环** | `auth-guard.ts:95-98, 184-187` 失效即清 Cookie；双端移除 `?reason=` 遗留横幅，仅业务页过期弹单次去重 Toast 并自动跳转登录页。 |
| **飞书风公共 UI 组件升级** | **已通过** | `packages/ui/src/{tokens.css,form-field.tsx,auth-layout.tsx,auth-visual-showcase.tsx,index.tsx}` 零紫色、统一飞书输入与语义 Toast。 |
| **V-01 PG16 真库 `NOBYPASSRLS` RLS 实跑** | **已通过** | `packages/db/src/rls.integration.test.ts` 4/4 passed（`lingshu_app` 角色隔离验证全绿）。 |
| **V-02 Redis 7 真实 Lua 脚本实跑** | **已通过** | `apps/api/src/redis-auth.integration.test.ts` 2/2 passed（原子 FIFO ≤5、强踢防复活、SMS 原子限流全绿）。 |

**最终结论**：无未关闭 P0/P1 问题，代码评审流程结束，建议合并。


