# 技术方案评审报告：997 认证、自助注册、短信与多租户 RLS 底座

> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md) | 有效需求来源：[PRD.md](../spec/PRD.md) | 初评日期：2026-12-01 | 复评日期：2026-12-01
> **当前结论：通过（第 2 轮复评已确认全部 P0/P1/P2 闭环，且双端 Cookie 统一为 Host-Only `ls_sid` 与按需 KYB 规则在全套文档中 100% 一致）**

[返回需求简报](../BRIEF.md)

---

## 1. 总体判断与依据

本方案整体架构清晰，复用了项目既有的 `@lingshu/shared`、`@lingshu/db`、`@lingshu/ui` 与 `packages/db` 4 张核心表，避免引入原生编译密码库与重型短信 SDK，并针对 PG16 RLS 设计了非超级用户角色 `lingshu_app (NOBYPASSRLS)` 与 `FORCE ROW LEVEL SECURITY`，同时按视觉参考图规划了零硬编码 Hex 的科技感登录/注册页。

但在**Redis Key 生命周期与防死大 Key 治理**、**强踢一致性**、**验证码并发原子性**以及**既有工程文件清理**上存在可证实的阻断级与重要级缺陷，必须在编码前修订方案并收敛为确定设计：

- **必须补齐 / 修正（P0 × 2，P1 × 4）**：见 §2 与 §3；
- **可删减的过度/有缺陷设计**：直接删除 `ls:sys:tenant_users:{tenantId}` Redis SET（改为租户级强踢时直接查 PG `users` 表 `idx_users_tenant_id`），彻底消灭死大 Key 与漏踢风险；
- **可延后优化（P2 × 2）**：见 §3。

---

## 2. 专项审计：Redis Key 生命周期与防“死大 Key”堆积核查

逐一核查 `TECH_DESIGN.md §2.1.1` 定义的全部 7 类 Redis Key：

| Redis Key | 类型 | 当前 TTL / 清理机制 | 审计结论 | 风险与修正要求 |
|---|---|---|---|---|
| `ls:sys:session:{scope}:{sid}` | String | 7d / 24h，滑动续期 | **安全** | 独立小 Key，有明确 TTL，无堆积风险。 |
| `ls:sys:user_sessions:{scope}:{userId}` | ZSET | 仅在 `createSession` 时 `EXPIRE` 与裁剪 `>5` | **P0 隐患（漏踢 + 僵尸成员）** | 1) 滑动续期未同步刷新该 ZSET TTL，活跃超过 7 天未重登会导致索引提前过期，**单账号强踢漏踢**；2) 过期 `sid` 与主动登出 `sid` 未清理会残留占满 5 个槽位。 |
| `ls:sys:tenant_users:{tenantId}` | SET | 每次商家登录 `SADD` + `EXPIRE 7d` | **P0 隐患（死大 Key + 漏踢）** | 1) 只要租户有人活跃，TTL 无限续期，离职/停用/登出 `userId` 从未 `SREM`，**永久堆积成只增不减的僵尸大 Key**；2) 反之 7 天无人新登录但有滑动活跃会话时索引过期，**租户级强踢漏踢**。**建议直接删除此 Key**，强踢时查 PG `users`。 |
| `ls:sys:sms:day:{mobile}:{YYYYMMDD}` | String (Int) | `INCR` 后 `if (count === 1) EXPIRE` | **P1 隐患（无 TTL 死 Key）** | `INCR` 与 `EXPIRE` 非原子；若 `INCR` 后断连/崩溃，Key 变成 `TTL=-1` 永不过期，导致该手机号永久被限流且内存泄漏。 |
| `ls:sys:sms:ip:{ip}:{YYYYMMDDHH}` | String (Int) | `INCR` 后 `if (count === 1) EXPIRE` | **P1 隐患（无 TTL 死 Key）** | 同上，非原子设 TTL 存在永久死 Key 与永久封 IP 风险。 |
| `ls:sys:sms:code:{scene}:{mobile}` | Hash | `MULTI` 设 `EXPIRE 300`，成功/错 5 次 `DEL` | **需加固原子性（P1）** | TTL 与清理本身合理，但校验分支存在并发 TOCTOU 竞态（见 F-05）。 |
| `ls:sys:sms:cd:{scene}:{mobile}` | String | `SET ... EX 60` | **安全** | 单命令原子设短 TTL，无堆积风险。 |

---

## 3. 详细评审发现（按优先级排序）

### [P0-1] `user_sessions` ZSET 存在滑动续期漏踢与僵尸 `sid` 残留占槽问题
- **证据**：`CODE_DESIGN.md §2.1`（`createSessionImpl`）；`TECH_DESIGN.md §2.1.1`。
- **触发条件与影响**：
  1. 用户登录 1 次后连续 8 天每天活跃（触发 `getAndTouch` 滑动续期），`session:{scope}:{sid}` 仍有效，但 `user_sessions` ZSET 的 7 天 TTL 已过期消失 → 管理员或重置密码执行 `revokeUserSessions` 时查不到该 `sid`，**强踢失效（违背 BR-06 / AC-05 / AC-08）**。
  2. 会话自然过期后或主动 `revokeSession` 登出后，若未从 ZSET `ZREM`，死 `sid` 持续残留并占用 5 个并发上限槽位，导致后续正常登录误挤出活跃设备。
- **可执行修复动作**：
  1. `getAndTouch` 滑动续期时，**同步 `EXPIRE userSetKey ttl`**（与 `sessionKey` 保持同寿命）；
  2. `revokeSession` 主动登出时，必须在同一 `MULTI` 中 `DEL sessionKey` + `ZREM userSetKey sid`（若 `ZCARD === 0` 则 `DEL userSetKey`）；
  3. `createSession` 在判断 `> 5` 前先执行**惰性清理（Lazy Pruning）**：读取 ZSET 内所有 `sid`（最多 5~6 个，O(1)），用 `MGET` / `EXISTS` 批量剔除已自然过期的僵尸 `sid`（`ZREM`），再对存活会话按 `> 5` 执行 FIFO 挤出。

### [P0-2] `ls:sys:tenant_users:{tenantId}` Redis SET 既可能堆积为死大 Key，又会导致租户级强踢漏踢
- **证据**：`TECH_DESIGN.md §2.1.1`、`CODE_DESIGN.md §2.1`（`sadd(tenantUsersKey, input.userId)`）。
- **触发条件与影响**：
  - 长生命周期多员工租户下，该 SET 因不断被新登录续期而永不过期，离职/停用/登出员工的 `userId` 从未被移除，持续堆积；
  - 若租户内所有员工 7 天内仅靠滑动续期活跃未重新登录，该 SET 提前过期，租户级强踢将遗漏全部活跃会话。
- **可执行修复动作（推荐做减法）**：
  - **彻底删除 `ls:sys:tenant_users:{tenantId}` 这个 Redis Key**。
  - 租户级强踢属于低频管理操作，直接通过 `withPlatformAdminTransaction` 查询 PG16 `SELECT id FROM users WHERE tenant_id = $1`（已建 `idx_users_tenant_id` 索引），拿到租户全量 `userId` 后批量调用 `sessionStore.revokeUserSessions('merchant', userId)`。零大 Key 风险、零漏踢风险、登录链路减少 Redis 写入。

### [P1-1] SMS 限流 `INCR` + `EXPIRE` 非原子，异常中断会产生永不过期的死 Key
- **证据**：`CODE_DESIGN.md §1.2`（`sendVerificationCodeImpl`）。
- **触发条件与影响**：进程在 `INCR` 后、`EXPIRE` 前崩溃或网络超时，Key 永久无 TTL，导致该手机号或 IP 永久被限流且无法自愈。
- **可执行修复动作**：使用 Redis 7 原生 `EXPIRE key seconds NX`（在单条 Lua 脚本中原子执行 `INCR` + `EXPIRE key ttl NX`），保证每次计数都有确定 TTL；且仅在未超限时递增或采用原子 Lua 限流脚本。

### [P1-2] SMS 验证码核验分支存在并发 TOCTOU 竞态
- **证据**：`CODE_DESIGN.md §1.2`（`verifyAndConsumeCodeImpl` 先 `hgetall` 再 `hset`/`del`）。
- **触发条件与影响**：攻击者并发发送 20 个不同验证码请求可绕过“连续输错 5 次作废”限制；或同一有效验证码被并发消费两次（两次注册请求同时通过验证码校验）。
- **可执行修复动作**：将 `verifyAndConsumeCode` 改为**单条原子 Redis Lua 脚本**（读取 `codeHash` 与 `attempts` → 匹配则 `DEL` 返回成功；不匹配则 `HINCRBY attempts 1`，若 `>= 5` 立即 `DEL` 返回失败）。同时在 `registerMerchantAtomic` 捕获 PG `23505`（`uq_users_mobile` 唯一冲突）兜底转译为 `409 RESOURCE_CONFLICT`。

### [P1-3] `apps/web-admin/vite.config.ts` 遗留开发态 Header 注入未纳入任务分解
- **证据**：实查 `apps/web-admin/vite.config.ts:5-22`，存在开发代理自动注入 `x-tenant-id`/`x-user-id`/`x-user-role` 的历史代码，且注释明确要求“Feature 997 切换 Cookie Session 后移除”。`TECH_DESIGN.md §5` 任务 `T6` 未列出该文件。
- **可执行修复动作**：将 `apps/web-admin/vite.config.ts`（移除开发态 Header 注入，保留 `/api` 代理）补充纳入 `T6` 变更文件清单。

### [P1-4] Cookie 签名策略未在方案中写死，存在 `req.cookies` 读取不一致风险
- **证据**：`apps/api/src/app.ts:61` 已注册 `@fastify/cookie` 并传入 `secret`，但 `TECH_DESIGN.md` 与 `CODE_DESIGN.md §4.1` 直接读取 `req.cookies[MERCHANT_COOKIE_NAME]`，未说明写入时 `signed` 是 `false` 还是 `true`。
- **可执行修复动作**：在 `TECH_DESIGN.md §2.1.3` 与 `CODE_DESIGN.md` 明确写死策略——推荐 `sid` 为 256-bit 加密随机值（`randomBytes(32).toString('base64url')`），直接以 `signed: false` 写入 `HttpOnly; SameSite=Lax; Path=/` Cookie（无需额外签名拆包，避免读写不匹配）；并注明 `SameSite=Lax` 已覆盖常规跨站 POST CSRF 防护。

### [P2-1] `auth-guard` 每次请求可合并 PG 查询以降低延迟
- **证据**：`CODE_DESIGN.md §4.1` 每次请求在事务内串行发 3 条查询（`user`、`tenant`、`stores`）。
- **改进建议**：合并 `users` 与 `tenants` 为 1 条 JOIN 查询；仅当请求携带 `X-Store-Id` 或路由为 `/auth/me` / `/stores` 时再查询 `stores` 列表，减少热点路径 DB 往返（贴合 `NFR-03`）。

### [P2-2] `0003` 迁移与 `docker-compose.yml` 需明确本地首次初始化顺序
- **证据**：`TECH_DESIGN.md §2.3.2` 提到 `docker/postgres/init-roles.sql` 与 `0003` 迁移。
- **改进建议**：在 `TECH_DESIGN.md` 或脚本说明中明确：若本地已存在旧 PG 数据卷，`init-roles.sql` 不会自动重跑；建议在 `0003` 迁移或独立 `pnpm db:init-role` 脚本中说明如何幂等创建/检查 `lingshu_app` 角色，避免开发者本地踩坑。

---

## 4. 业务测试缺口提醒

本方案涉及双端隔离、并发挤出、强踢即时失效、短信防刷原子性及 PG16 `NOBYPASSRLS` 渗透验证，建议在修订方案后由编排者适时安排 `my-create-test-plan` 补齐端到端业务与安全验收测试计划（尤其是并发登录挤出、滑动续期后强踢、Redis Lua 限流与非超管 RLS 穿透用例）。

---

## 5. 第 2 轮复评核验记录（2026-12-01 · 结论：通过）

已对照修订后的 [PRD.md](../spec/PRD.md)、[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md) 与 [TECH_DESIGN.html](../design/TECH_DESIGN.html) 逐项复核：

| 复核项 | 复核状态 | 证据与说明 |
|---|---|---|
| P0-1：`user_sessions` 滑动续期漏踢与僵尸 `sid` 清理 | **已解决** | `CODE_DESIGN.md §2.1` 已补齐 `getAndTouchImpl` 同步刷新 `userSetKey` TTL、`revokeSessionImpl` 同步 `DEL+ZREM`（空集 `DEL`）、`createSessionImpl` O(1) 惰性清理。 |
| P0-2：删除 `tenant_users` Redis SET 杜绝死大 Key | **已解决** | 全套文档已移除 `ls:sys:tenant_users:{tenantId}`，租户级强踢改为直查 PG `users` 索引后批量清理 `user_sessions`，无残留引用。 |
| P1-1 / P1-2：SMS 限流与校验原子 Lua 化 | **已解决** | `CODE_DESIGN.md §1.2` 已提供 `ATOMIC_INCR_WITH_TTL_LUA`（`EXPIRE NX`）与 `VERIFY_AND_CONSUME_SMS_LUA`，彻底消除无 TTL 死 Key 与 TOCTOU 竞态。 |
| P1-3：`web-admin/vite.config.ts` 移除开发头 | **已解决** | `TECH_DESIGN.md §5` 任务 `T6` 与 `TECH_DESIGN.html` 变更树均已纳入。 |
| P1-4 + 新约定：统一 Host-Only Cookie `ls_sid` | **已解决** | `PRD.md BR-02`、`TECH_DESIGN.md`、`CODE_DESIGN.md` 与 `TECH_DESIGN.html` 已统一为单一 Cookie 名 `ls_sid`（`signed: false`，移除 `COOKIE_DOMAIN` 防止误配泛域名），通过不同二级域名 + Redis `scope` 前缀实现纵深双端隔离。 |
| P2-1 / P2-2：热点 DB 合并与旧卷角色初始化 | **已解决** | `auth-guard` 合并 `users JOIN tenants` 单条查询、按需查 `stores`；补充旧 PG 卷幂等创建 `lingshu_app` 说明。 |

**复评结论**：**通过**，无未闭环 P0/P1 问题，可按 `T1`~`T7` 进入编码实现阶段。
