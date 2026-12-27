# 918 管理端审计日志 代码评审

> 评审对象：工作区相对 `HEAD` 的 Feature 918 实现 | 有效需求来源：[PRD](../spec/PRD.md) AC-01～AC-07 | 方案：[TECH_DESIGN](../design/TECH_DESIGN.md) | 方案评审：[design_review.md](design_review.md) | 测试计划：[TEST_PLAN](../test/TEST_PLAN.md)

## 总体结论

**建议合并。**

本轮是对上一轮「修改后重新审查」的复评。P1-1、P1-2、P1-3 均已关闭：夹在句子里的大陆手机号会被遮盖，已脱敏的 `phoneMasked` 会保留，管理端核对积分账户写入会带上客户端 IP。详情接口真机断言、纯函数探针和登录失败前后条数均已复核。无 P0，无未关闭 P1。

上一轮 P2 仍为体验与存量中文名问题，不破坏 AC-01～AC-07，不阻断。AC-04 接口侧无权限会话、总管家不双写计数、其余补写逐项计数、NFR-01 的 20 次 P95 采样仍待验证，但不构成本轮已证实缺陷。

`admin-job.pg-redis.integration.test.ts` 队列总览断言失败仍属非 918 回归，本轮未复跑该文件。

## 范围与证据

### 比较基线

| 项 | 值 |
|---|---|
| HEAD | `288c8845768c05b5fedb3bb8d536ea92db7d2486`（`feat(923): 交付地图拓客全闭环…`） |
| 比较对象 | 工作区相对 HEAD；staged 为空 |
| 纳入 | 918 规格目录、审计查询模块、`client_ip` 迁移与仓储、登录/HITL/追爆/计价/解绑/团队门店/邀请/队列写入、既有 HTTP `append` 的 IP 线程、管理端审计页，以及本轮脱敏与对账 IP 修复 |
| 排除 | 工作区中 map-radar / 923、agent-runtime、compliance UI、seeds、ROADMAP、920～922 等无关改动 |

关键文件指纹（SHA-256，本轮复评）：

- `packages/shared/src/audit-log.ts` `bdee1c6ec831c547f87869fbe1437966b45e3f7a8bf16fff2d8a60370bec3500`（上一轮 `e19f0783…`）
- `packages/shared/src/audit-log.test.ts` `e2dca55456b179459f47a77cb7072e3c236f0a1aca8e6548d0975dddbb9e44f9`
- `packages/db/src/repositories/audit.repository.ts` `ef139ee31d54e458691a3ae5ad1f4d51c478f2ef32cc67d47ccd7c018cb8438a`（未变）
- `apps/api/src/modules/audit/admin-audit.service.ts` `693f596a5956fc9d5c2f41ae94ff5a9a84d18e2a9fa6955cd1d3843253fbc8e4`（未变）
- `apps/web-admin/src/pages/audit/AuditLogsPage.tsx` `33dcd0e3aa4c269f7bc5ebd4208b1ddd8948d4f56066185da0982ff83cc85f8c`（未变）
- `apps/web-admin/src/pages/audit/AuditLogDetailModal.tsx` `63de921c40a930d53901e65afbaa330f5cdc8f18a9ac7150ec09da27dabf5863`（未变）
- `packages/core-domains/src/credit/credit-reconcile.service.ts` `2bc269561c8edd5f4383e72bcf12c0cc53d4f6a6b4459dcd74235f7ac1243bb0`
- `apps/api/src/modules/audit/admin-audit.pg-redis.integration.test.ts` `d91813c4bde7281338488be233536f05c9a81a1de80ea92943a917415a0fb3fd`

`packages/shared/dist/audit-log.js` 已含字符串扫描与 `MASKED_PHONE_KEY`；`packages/core-domains/dist/credit/credit-reconcile.service.js` 已含 `clientIp`。本地 API 子进程在 dist 更新后于 `00:31:02` 拉起。

### 本轮已执行

| 检查 | 结果 |
|---|---|
| 脱敏探针（`packages/shared/dist/audit-log.js`） | `redactAuditSnapshot({ phoneMasked, note: '联系 <11 位号码>', mobile })` 保留 `phoneMasked`，夹带号码变为 `137****7000` 形态，删除 `mobile` 键，结果不含完整手机号 |
| 回归探针 | `maskedPhone` 保留；`phone` / `passwordMasked` 删除；已脱敏 `138****8000`、座机、`SKU-001`、13 位时间戳不改写；嵌套数组中的夹带号码被遮盖 |
| `packages/shared` `src/audit-log.test.ts` | 5 passed |
| `apps/web-admin` `AuditLogsPage.test.tsx` + `App.test.tsx` | 3 + 9 passed |
| `TEST_DATABASE_URL` / `TEST_REDIS_URL` 下 `admin-audit.pg-redis.integration.test.ts` | 3 passed |
| `pnpm check:constraints` | 通过 |
| `validate-feature.mjs --artifact code-review` | 路径有效 |
| 浏览器 `http://admin.localhost:5174/audit-logs` | 已登录；默认 `2026-12-21 至 2026-12-27`；打开登录详情可见客户端 IP `127.0.0.1`，原始记录默认收起；字段对比仍显示 `password` / `succeeded` |
| 清理核对 | `tenants` 名 `918审计商家_%` 为 0；显示名 918审计管理员 / 审计商家主理人 / 审计员工 为 0；`918前台电脑`、`918 审批夹具`、`custom.unknown.918` 为 0 |

未复跑 catalog-pricing / admin-desktop / password-notice / desktop unbind 集成，也未复跑 `admin-job.pg-redis.integration.test.ts`。本轮以 918 专用集成测试、脱敏探针、页面测试和浏览器走查为准。

### 验收对照

| AC | 实现与证据 | 判断 |
|---|---|---|
| AC-01 默认近 7 天全量列表 | 占位路由已替换；列表走 `listPlatform`；浏览器默认近 7 天可见登录与队列记录 | 主路径成立。大量既有动作仍显示「其他操作」，见 P2-1 |
| AC-02 筛选、空态、失败恢复 | 商家名筛选有集成断言；前端覆盖筛选空态与失败重试 | 主路径成立 |
| AC-03 详情可读且脱敏 | 详情有中文摘要、字段对比、折叠原文；夹带手机号被遮盖；`phoneMasked` 保留；历史 IP「未记录」由夹具断言 | 成立。P1-1 / P1-2 已关闭 |
| AC-04 无权限不可见 | 路由 `admin.audit.read`；页面夹具测试进入无权限页；接口未登录 401、商家会话拒绝 | 页面与未登录成立。缺少 `admin.audit.read` 的平台接口会话未单独打到，见待验证 |
| AC-05 缺失写入可查且不泄密 | 集成测试覆盖管理端登录、HITL 驳回及幂等、计量改价、解绑、重置密码、暂停队列；登录失败前后全表计数不变；对账记录 `clientIp` 为真 | 六类样例主路径成立。其余 BR-06 动作与总管家不双写未在本轮真机计数 |
| AC-06 查阅不留痕、只读 | 集成测试查阅前后 `countPlatform` 不变；页面无导出 | 成立 |
| AC-07 UI 门禁 | 居中 `Modal`，无 Drawer，审计页无原生表单控件；`check:constraints` 通过。筛选条在宽屏仍可能纵向铺满 | 门禁主项成立，布局见 P2-2 |

## 关键发现

无未关闭 P0 / P1。

### P1-1 快照字符串中的完整手机号不会被脱敏（已关闭）

- **原问题**：`MAINLAND_MOBILE` 只匹配整段字符串，夹带号码原样进入详情。
- **本轮修复**：`packages/shared/src/audit-log.ts:7`、`packages/shared/src/audit-log.ts:125-142` 对字符串扫描 `(?<!\d)1[3-9]\d{9}(?!\d)` 并改成 `138****8000` 形态。单测 `packages/shared/src/audit-log.test.ts:23-32` 预期改为遮盖后的夹带号码。
- **复核**：探针输出夹带号码已遮盖且无完整手机号。集成测试 `apps/api/src/modules/audit/admin-audit.pg-redis.integration.test.ts:224` 断言详情全文不含夹具中的完整夹带号码。
- **状态**：关闭。

### P1-2 脱敏按子串删键，误伤已脱敏字段 `phoneMasked`（已关闭）

- **原问题**：`SENSITIVE_KEY` 用 `phone` 子串匹配，`phoneMasked` 被整键删除。
- **本轮修复**：`packages/shared/src/audit-log.ts:5-6`、`packages/shared/src/audit-log.ts:137-138` 保留 `phoneMasked` / `maskedPhone` 这类已脱敏键；`mobile` / `phone` 仍删除。`lead.phone_revealed` 快照继续写 `phoneMasked`（`packages/core-domains/src/lead/lead-management.service.ts:346`）。
- **复核**：探针保留 `phoneMasked`。集成测试 `admin-audit.pg-redis.integration.test.ts:225-226` 断言详情 `raw.before.phoneMasked` 仍在。`passwordMasked` 仍被删除，未见误保留真正敏感键。
- **状态**：关闭。BR-08 既有脱敏字段语义恢复。

### P1-3 管理端核对积分账户的既有 HTTP 写入未带客户端 IP（已关闭）

- **原问题**：`POST /api/v1/admin/credits/accounts/:tenantId/reconcile` 对账审计只传 `traceId`。
- **本轮修复**：`packages/core-domains/src/credit/credit-reconcile.service.ts:51` 补 `clientIp: actorCtx.clientIp ?? null`。入口仍走 `req.tenantContext`（`apps/api/src/modules/credit/admin-credit.routes.ts:132-135`），管理端鉴权写入 `clientIp: req.ip`（`apps/api/src/plugins/auth-guard.ts:322`）。`credit.store.ts` 把入参交给 `auditRepository.append`。
- **复核**：`git diff` 相对 HEAD 仅新增该字段。集成测试 `admin-audit.pg-redis.integration.test.ts:399-409` 在管理员会话下对账后，`credit.account.reconcile` 行的 `clientIp` 为真。
- **状态**：关闭。

### P2-1 既有动作和对象类型缺少中文名

- **位置**：`packages/shared/src/audit-log-labels.ts:2-96`；`apps/api/src/modules/audit/admin-audit.service.ts:173`
- **现象**：未知动作主行是「其他操作」，对象主行可以是「其他对象」，次行才是原动作码或 ID。
- **依据**：BR-03 允许未知动作显示「其他操作」。FR-01 / US-01 仍要求运营看懂谁做了什么。当前标签表覆盖了本期补写和部分旧动作，模型网关等存量动作未登记。
- **建议**：按库内实际 `action` / `target_type` 补中文名。不阻断本期补写验收。本轮未改标签表。

### P2-2 宽屏筛选条纵向铺满，详情枚举值未中文化

- **位置**：`apps/web-admin/src/pages/audit/AuditLogsPage.tsx:148-189`；`apps/web-admin/src/pages/audit/AuditLogDetailModal.tsx:61-65`；`packages/shared/src/audit-log.ts:149-152`
- **现象**：本轮浏览器打开登录详情，字段对比仍显示 `password`、`succeeded`。筛选控件已用 `flex-wrap`，宽屏是否仍各占一行未再截宽屏对照。
- **建议**：筛选控件按内容宽度横排；登录方式/结果等已知枚举给出中文。属体验项，不阻断。

### P2-3 详情请求失败时弹窗停在“正在加载详情…”

- **位置**：`apps/web-admin/src/pages/audit/AuditLogDetailModal.tsx:89-91`；`apps/web-admin/src/pages/audit/AuditLogsPage.tsx:81-85`
- **现象**：`detailId` 已设置但详情查询失败时，`detail` 仍为 `null`，界面继续显示加载文案，没有失败与重试。
- **建议**：把 `detail.isError` 传入弹窗，给出重试或关闭。本轮未改该路径。

## 本轮回归检查

- 字符串扫描使用非数字边界，13 位时间戳、座机号、商品编码、已脱敏号码未被改写。字母夹着的 11 位大陆号段会被遮盖，这与 BR-04 禁止完整手机号一致。
- `MASKED_PHONE_KEY` 只豁免已脱敏手机号键；`passwordMasked` 仍删除。
- 对账测试会懒创建积分账户并回写 Redis `credit:avail`。`afterAll` 已删 `credit_accounts` 并 `DEL` 对应 Redis 键（`admin-audit.pg-redis.integration.test.ts:141-148`）。本轮复跑后 918 租户、用户、设备、审批夹具均为 0。库外另有一条无对应租户的 `credit:avail` 键，TTL 约 12 分钟且默认可用缓存 TTL 为 21600 秒，与本轮 918 对账写入时间不符，不记为 918 残留。
- 登录失败条数改为对比全表 `countPlatform`。本机复跑通过；若并行套件同时写审计，该断言可能抖动，见其他建议。

## 非 918 回归

`apps/api/src/modules/job-control/admin-job.pg-redis.integration.test.ts:228` 断言队列总览长度为 2。上一轮复跑失败，实际返回 5 条。`packages/shared/src/jobs.ts` 在 HEAD `288c884` 已包含 5 个 `JOB_QUEUES`；该断言 blame 指向 2026-12-06，早于 918。918 只在暂停/恢复/死信重放成功后追加审计，没有改队列清单。该失败应另开队列测试修正，不记为 918 缺陷。本轮未复跑该文件。

## 已核对且本轮未发现问题的约束

- 管理端路由挂在 `/api/v1/admin/audit-logs`，`requireAdminAuth({ permission: 'admin.audit.read' })`；商家端未新增审计查询。
- 列表/详情走 `withPlatformAdminTransaction` + `listPlatform` / `findByIdPlatform`。
- 关键词先把租户名、用户名、门店名解析成最多 50 个 ID，快照只做白名单字段等值，没有 JSON `ILIKE`。
- HITL 在幂等键命中后直接返回；审计写在首次 `transitionFromPending` 成功之后。集成测试重放后 `hitl.approval.decided` 仍为 1 条。
- 追爆 `vapp_` 走 `decideViralApproval`，只由 `viral-publish.service.ts` 写 `viral.publish.decided`。
- 设置页 REST 由组织服务写 `team.*` / `store.*`；`sys-store-team.pack.ts` 传 `skipAudit: true` 并继续写 `sys_store_team.*`。Worker 组装组织服务时未注入 `db`，即使漏传 skip 也不会双写。
- 队列审计发生在 `pauseQueue` / `resumeQueue` / `replayDlqJob` 成功之后；手动触发守护和失败任务重试未写审计。
- 登录失败在写审计前抛错；本轮集成测试确认失败前后全表计数不变。退出登录未写审计。
- 新文件体量：审计页、详情、查询服务、仓储、纯函数均未超过 300 行。`invite.service.ts` 现 288 行。集成测试 411 行，属测试文件，不单列阻断。

## 待验证事项

1. **AC-04 接口侧无权限平台会话**：现网管理端角色只有 `platform_admin`，且含 `admin.audit.read`。页面已用权限夹具验证。接口 403 仍缺“已登录但去掉该权限”的会话夹具。完成条件：该夹具请求列表/详情返回 403，响应体无审计记录。
2. **AC-05 登录失败条数**：已关闭。本轮集成测试在失败登录前后对比 `countPlatform`，计数不变。
3. **TC-08 总管家不双写**：代码已 `skipAudit` 且 Worker 未注入 `db`。本轮没有真机跑总管家重置密码并计数。完成条件：总管家一次成功只新增一条 `sys_store_team.*`，设置页一次成功只新增一条 `team.member.password_reset`。
4. **TC-10 其余补写**：商家短信登录、SKU 上下架、恢复队列、死信重放、设置页门店写操作，本轮浏览器看到部分新动作出现在列表中，但没有逐项计数与快照断言。
5. **NFR-01 P95**：实施记录称 20 次采样 P95 17.5ms。本轮集成测试只断言单次默认列表 ≤ 800ms，未复做 20 次采样。
6. **支付回调类写入的 IP**：`order-settlement.ts`、退款结算路径仍有不带 `clientIp` 的 `append`。若这些入口能拿到请求 IP，应按 FR-06 补传；若属于无浏览器会话的回调，详情显示「未记录」可接受。需按入口核对一次。Worker / 密码通知等无请求上下文写入保持空，符合 BR-05。

## 其他建议

- 918 集成测试 `afterAll` 用字符串拼接 SQL 清理，且只按本次夹具 ID 删除。本轮复跑后 918 夹具已清掉；列表里仍能看到其他套件留下的登录/死信审计。后续真机用例应继续按唯一标识清理，避免污染本地库。
- 动作下拉直接展开 `AUDIT_ACTION_LABELS`，同名中文（如两个「创建门店」）会并列。可用动作码区分，避免运营选错。
- 登录失败条数断言使用全表计数，本地并行跑其他写审计套件时可能误失败。可改为只统计本夹具管理员相关动作。

## 下一步

代码评审流程结束。P1-1 / P1-2 / P1-3 已关闭，无未关闭交付阻塞。剩余 P2 与待验证项不阻断本轮合并建议；结项时按项目约定和用户授权处理 Phase / ROADMAP，本评审不改这些文件。
