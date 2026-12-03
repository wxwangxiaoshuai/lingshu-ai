# 993 技术方案评审报告（Design Review）

> Feature：993 | 被审方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md) & [CODE_DESIGN.md](../design/CODE_DESIGN.md) | 有效需求来源：[PRD.md](../spec/PRD.md) | 评审日期：2026-12-03

[返回需求简报](../BRIEF.md)

---

## 总体结论

**二轮复评（2026-12-03 增量变更审查）：有条件通过**（针对新增的 `TENCENT_HUIYAN_REDIRECT_URL` 与 PC 扫码轮询接口 `GET /api/v1/merchant/kyb/face-session/:faceSessionId` 完成增量核查；**无 P0 阻断项**，满足以下 1 项 P1 + 2 项 P2 约定条件后即可直接进入 `my-implement-code` 实现，无需再返工整篇方案）。

### 二轮复评增量发现（针对 PC 扫码轮询与 `redirectUrl`）

| 优先级 | 方案位置 | 问题 | 证据（章节或文件:行） | 触发条件与影响 | 证据状态 | 建议动作 | 需谁决定 |
|---|---|---|---|---|---|---|---|
| **P1** | CODE_DESIGN 第 4 节 (`submitAutoVerification`) | **PC 轮询刚拿到 `PASSED` 缓存后，`submit` 仍无条件重复调用 `queryFaceResult`** | [CODE_DESIGN.md#L232-L246](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/mai-specs/993-kyb-enterprise-verification/design/CODE_DESIGN.md#L232-L246) | PC 端轮询接口刚调完腾讯 `GetDetectInfoEnhanced` 并将 `status: 'PASSED'` 写入 Redis 缓存，100ms 后自动触发 `submit` 又重复调一次外部接口，平白多 1 次网络往返与瞬时抖动失败面 | **已证实问题** | 实施 `submitAutoVerification` 时：若 Redis `faceSession.status === 'PASSED'`（已由本服务端查腾讯确认），直接复用该权威结果不再重复调用 `queryFaceResult`；仅当 `status === 'PENDING'` 时才兜底调用一次 `queryFaceResult` | 研发（实施期落实） |
| **P2** | PRD FR-07 & TECH_DESIGN 2.1.3 / 2.2 | **`redirectUrl` 覆盖校验的白名单来源未指明具体配置项** | [TECH_DESIGN.md#L291](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/mai-specs/993-kyb-enterprise-verification/design/TECH_DESIGN.md#L291)；[env.ts#L17](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/config/env.ts#L17) | 研发实现白名单校验时可能自行硬编码域名或另增多余环境变量 | **潜在风险** | 实施期直接复用已有配置：允许 `redirectUrl.origin` 匹配 `TENCENT_HUIYAN_REDIRECT_URL` 的 `origin` 或命中 `CORS_ALLOWED_ORIGINS`（生产强制 `https:`，非生产放行 `localhost`/`127.0.0.1`），不新增配置项 | 研发（实施期落实） |
| **P2** | PRD AC-04 & TECH_DESIGN T7 | **AC-04 尚未补充 PC 扫码轮询三态、2s 节流及非法 `redirectUrl` 的验收用例** | [PRD.md#L231-L236](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/mai-specs/993-kyb-enterprise-verification/spec/PRD.md#L231-L236) | 编码阶段可能遗漏轮询接口的集成测试覆盖 | **已证实问题** | 在 T7 集成测试中必含：`GET /merchant/kyb/face-session/:id` 的 `PENDING`/`PASSED`/`FAILED`/`EXPIRED`、2s 节流不重复打三方、`PENDING` 直接调 `submit` 返回 `422` 不扣次数及非白名单 `redirectUrl` 返回 `422` | 研发（T7 验收） |

---

### 一轮复评核验记录（2026-12-03，全部已关闭）

| 原发现项 | 复核状态 | 核验依据 |
|---|---|---|
| **P0-1**：移除全部新增 `in-memory` 假实现，全环境直连真实 PG16 + Redis 7 | **已关闭** | `TECH_DESIGN.md`（1.1、1.2、1.3、2.3.2、T4 ~ T7）及 `TECH_DESIGN.html` 已彻底移除 `file.in-memory.store.ts`、`kyb.in-memory.store.ts` 与 InMemory `FaceSessionStore`，仅保留既有 `InMemoryTenantRecord` 兼容字段与 `order.in-memory.store.ts` 2 行过滤 |
| **P0-2**：PG 原子锁死 `faceSessionId` 单次消费 + 锁 TTL 25s / Watchdog + Redis `markConsumed` 降级 `warn` | **已关闭** | `TECH_DESIGN.md`（2.1.1、2.1.2）与 `CODE_DESIGN.md`（第 4、5 节）已新增 `uq_kyb_attempts_face_session` 部分唯一索引、25s 锁 TTL、三方单次 ≤ 5s 超时及 best-effort `markConsumed` |
| **P1-1**：全模块 KYB 写操作统一共用租户互斥锁 `kyb:mutate` | **已关闭** | `TECH_DESIGN.md`（1.1、1.3、2.3.2、T5）、`CODE_DESIGN.md`（第 4 节）及 `TECH_DESIGN.html` 已统一为 `resource: 'kyb:mutate'` |
| **P1-2**：`0008` 迁移显式向 `lingshu_app` 角色 `GRANT` 表权限 | **已关闭** | `TECH_DESIGN.md`（2.1.1 第 5 点）与 `CODE_DESIGN.md`（第 5 节）已补齐 3 张表的 `GRANT SELECT, INSERT, UPDATE, DELETE ... TO lingshu_app` |
| **P1-3**：COS V5 签名向量单测门槛与 `headObject` 状态码映射 | **已关闭** | `TECH_DESIGN.md`（2.3.1、T3）已新增 `tencent-cos.signature.test.ts` 与 `404 → exists: false` / `5xx → StorageProviderUnavailableError` 约定 |
| **P2**：跨租户 `StorageOrphanSweepJob` 与 `isCreditCodeOccupiedByOtherTenant` 显式走 `withPlatformAdminTransaction` | **已关闭** | `TECH_DESIGN.md`（2.3.2、T4）与 `CODE_DESIGN.md`（第 4 节）已明确极窄 `withPlatformAdminTransaction` 作用域 |

---

## 初评历史归档（2026-12-03）

---

## 一眼看清

| 项 | 内容 |
|---|---|
| 必须先解决（P0 / P1） | 1. **P0**：彻底移除方案中所有新增 `in-memory` 假中间件（`file.in-memory.store.ts`、`kyb.in-memory.store.ts`、InMemory `FaceSessionStore` 及 `in-memory-db.ts` 扩展），全环境统一直连真实 PG16 + Redis 7；<br>2. **P0**：解决 `submitAutoVerification` 中 Redis `markConsumed` 与 PG 落库双写不一致漏洞（改为 PG `kyb_verification_attempts` 部分唯一索引原子兜底防人脸重放，并拉长/续期分布式锁 TTL）；<br>3. **P1**：统一商家端与管理端所有 KYB 写操作的租户级互斥锁 Key（`kyb:mutate`），杜绝商家撤回/解除与管理端审批/撤销并发覆盖；<br>4. **P1**：`0008` 迁移必须显式为重建/新建的 3 张表向 `lingshu_app` 非超管角色 `GRANT` 读写权限；<br>5. **P1**：明确原生 `fetch + node:crypto` 的 COS V5 签名向量单元测试门槛与错误码映射规则。 |
| 可延后 / 减法 | 1. 删除 3 套 `in-memory` 假存储后直接削减 ~700 行无意义样板代码与维护债；<br>2. 若后续仅聚焦核心交付，可评估延后 `FileQueryPort.markFileDeleted` 逻辑删除清理分支（需同步裁剪 AC-02）。 |
| 保持现状 | 双模块物理拆分（`modules/file` / `modules/kyb`）、双供应商 Port 解耦、无主表 `VERIFYING` 瞬时态、`503 ERROR` 排除在幂等部分唯一索引之外、收窄 `/auth/sms/send` 排除 `kyb_revoke`。 |
| 需要谁拍板 | 无需新增业务决策（真实中间件铁律已由用户明确拍板，其余均为工程正确性与并发安全必改项）。 |

---

## 发现表

| 优先级 | 方案位置 | 问题 | 证据（章节或文件:行） | 触发条件与影响 | 证据状态 | 建议动作 | 需谁决定 |
|---|---|---|---|---|---|---|---|
| **P0** | TECH_DESIGN 1.1, 1.2, 1.3, 2.3.2, 2.3.3, T4 ~ T6 | **违背「全环境真实中间件、禁止新增 `in-memory` 假实现」铁律** | [TECH_DESIGN.md#L114](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/mai-specs/993-kyb-enterprise-verification/design/TECH_DESIGN.md#L114)、[L255](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/mai-specs/993-kyb-enterprise-verification/design/TECH_DESIGN.md#L255)、[L261](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/mai-specs/993-kyb-enterprise-verification/design/TECH_DESIGN.md#L261)；[AGENTS.md#L36](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/.agents/rules/AGENTS.md#L36) | 方案拟新增 `file.in-memory.store.ts`、`kyb.in-memory.store.ts`、InMemory `FaceSessionStore` 及扩展 `in-memory-db.ts`，不仅违背新铁律，且内存假库无法验证 PG RLS、部分唯一索引与 Redis 锁语义，平白增加 ~700 行维护债 | **已证实问题** | 删除所有拟新增的 `in-memory` 实现与测试分支；`modules/file`、`modules/kyb`、`FaceSessionStore` 仅实现真实 PG + Redis，993 集成测试统一直连本地真实 PG16 + Redis 7（注：保留既有 `order.in-memory.store.ts` 的 2 行过滤仅作旧测试不破，不新增任何 `in-memory` 文件） | 研发 |
| **P0** | CODE_DESIGN 第 4 节 (`submitAutoVerification`) | **人脸会话 `markConsumed`（Redis）与终态落库（PG）存在双写不一致，且 15s 锁 TTL 存在超时重叠风险** | [CODE_DESIGN.md#L152](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/mai-specs/993-kyb-enterprise-verification/design/CODE_DESIGN.md#L152)、[L220-L237](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/mai-specs/993-kyb-enterprise-verification/design/CODE_DESIGN.md#L220-L237) | ① 步骤 7 PG 落终态成功后，若步骤 8 Redis `markConsumed` 瞬断抛错，接口误返 `500` 且 `faceSessionId` 未标记消费，可被重复提交绕过刷脸；② 串行调四要素 + 慧眼若接近 15s，锁提前释放将放行并发双提交 | **已证实问题** | ① 在 `kyb_verification_attempts` 增加部分唯一索引 `uq_kyb_attempts_face_session (tenant_id, face_session_id) WHERE face_session_id IS NOT NULL AND check_status <> 'ERROR'`，由 PG 事务原子锁死单次消费；② 步骤 8 Redis `markConsumed` 失败仅记 `warn` 不阻断响应；③ 分布式锁 TTL 设为 `25_000`ms（或启用 Watchdog 续期）且三方单次超时严格 ≤ 5s | 研发 |
| **P1** | CODE_DESIGN 第 4 节 (`submit` / `revoke`) & TECH_DESIGN 2.1.3 | **商家端与管理端 KYB 写操作未共用同一把租户级互斥锁，存在并发状态覆盖风险** | [CODE_DESIGN.md#L152](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/mai-specs/993-kyb-enterprise-verification/design/CODE_DESIGN.md#L152)（`kyb:submit`）、[L243](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/mai-specs/993-kyb-enterprise-verification/design/CODE_DESIGN.md#L243)（`kyb:revoke`） | 商家调用 `withdraw`（`MANUAL_REVIEW_PENDING → WITHDRAWN`）与管理端并发点击 `review(APPROVE)`，或商家 `revoke` 与管理端 `admin revoke` 并发时，因锁名不同会同时进入，引发状态覆盖或误消费主理人短信码 | **已证实问题** | 强制全模块所有 KYB 状态变更写操作（商家 `submit`/`manual-review`/`withdraw`/`revoke` 与管理端 `review`/`revoke`）**统一共用同一把租户级互斥锁** `target: { scope: 'tenant', tenantId, resource: 'kyb:mutate' }` | 研发 |
| **P1** | CODE_DESIGN 第 5 节 & TECH_DESIGN 2.1.1 | **`0008` 迁移未包含向 `lingshu_app` 非超管角色 `GRANT` 表权限，真库 RLS 测试必报权限拒绝** | [CODE_DESIGN.md#L276-L303](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/mai-specs/993-kyb-enterprise-verification/design/CODE_DESIGN.md#L276-L303)；对照 [0007_credit_center.sql#L365-L374](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/migrations/0007_credit_center.sql#L365-L374) | `DROP TABLE kyb_verifications` 会清除既有授权，且新建 `storage_files` / `kyb_verification_attempts` 默认无 `lingshu_app` 权限，AC-07 非超管真库 RLS 测试会直接 `permission denied` | **已证实问题** | 在 `0008_storage_files_and_kyb.sql` 末尾显式补充 `IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lingshu_app') THEN GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE storage_files, kyb_verifications, kyb_verification_attempts TO lingshu_app; END IF;` | 研发 |
| **P1** | TECH_DESIGN 1.3 & 2.3.1 | **原生实现 COS V5 预签名 URL 缺少确定性签名向量验证与状态码映射约定** | [TECH_DESIGN.md#L97](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/mai-specs/993-kyb-enterprise-verification/design/TECH_DESIGN.md#L97)、[L247](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/mai-specs/993-kyb-enterprise-verification/design/TECH_DESIGN.md#L247) | COS V5 预签名将 `content-type` 与 `content-length` 签入 `q-header-list` 时，RFC3986 大小写编码或头排序偏差会导致生产 PUT 全部报 `403 SignatureDoesNotMatch` | **潜在风险** | 在 T3 明确要求：基于腾讯云 COS V5 官方签名示例编写离线确定性向量单元测试，并明确定义 `headObject` 404 → `{ exists: false }`、5xx/超时 → `StorageProviderUnavailableError` | 研发 |
| **P2** | TECH_DESIGN 2.3.2 & CODE_DESIGN 第 4 节 | **两处跨租户操作未显式声明使用 `withPlatformAdminTransaction`（在 `FORCE RLS` 下必查空）** | [TECH_DESIGN.md#L254](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/mai-specs/993-kyb-enterprise-verification/design/TECH_DESIGN.md#L254)（`StorageOrphanSweepJob`）；[CODE_DESIGN.md#L186](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/mai-specs/993-kyb-enterprise-verification/design/CODE_DESIGN.md#L186)（`isCreditCodeOccupiedByOtherTenant`） | 在 `lingshu_app` 非超管连接与 `FORCE RLS` 下，普通租户事务无法看到其他租户的 `APPROVED` 信用代码，后台扫表也会扫出 0 行 | **已证实问题** | 在方案中显式声明这两处必须经极窄只读/扫表仓储方法走 `withPlatformAdminTransaction`（且 `isCreditCodeOccupiedByOtherTenant` 仅返回布尔值，严禁泄露他租户信息） | 研发 |

---

## 减法清单

| 可删 / 可延后项 | 删除后验收是否仍满足 | 收益 | 延后的触发条件 |
|---|---|---|---|
| `file.in-memory.store.ts`、`kyb.in-memory.store.ts`、InMemory `FaceSessionStore` 及 `in-memory-db.ts` 新增表 | **完全满足且更真实**（AC-01 ~ AC-08 全部在真实 PG16 + Redis 7 上验证） | 削减 ~700 行假存储样板代码，彻底消除内存与 PG/Redis 行为漂移 | 永久禁止（已写入工程宪章硬约束） |
| `StorageProviderRegistry` / `EnterpriseVerifyProviderRegistry` / `FaceVerifyProviderRegistry` 的独立 Registry 文件 | **满足**（可与对应 `*.port.ts` 合并为轻量 `Map` 注册器，减少碎片文件） | 减少无谓的文件跳转，保持模块紧凑 | 无需延后，直接内联进 `*.port.ts` 即可 |

---

## 待验证事项

| 缺口 | 验证动作 | 完成条件 |
|---|---|---|
| 本地开发/CI 环境 PG16（含 `lingshu_app` 角色）与 Redis 7 可用性 | 编码前验证本地 `DATABASE_URL` 与 `REDIS_URL` 连通性及迁移脚本可执行 | 993 集成测试可直接连真实 PG16 + Redis 7 稳定跑绿 |
| COS V5 / 阿里云四要素 V2 / 腾讯慧眼 `prod` 签名正确性 | T3 编写离线官方测试向量单测，上线前使用预发凭证跑一次端到端冒烟 | 离线签名向量单测通过 + 预发实测通过 |
