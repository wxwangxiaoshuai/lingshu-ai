# 917 管理端成员管理 代码评审

> 评审对象：工作区相对 `HEAD` `2a0addd` 的 Feature 917 实现 | 有效需求来源：[PRD](../spec/PRD.md) AC-01～AC-06 | 方案：[TECH_DESIGN](../design/TECH_DESIGN.md) | 测试计划：[TEST_PLAN](../test/TEST_PLAN.md)

## 总体结论

**建议合并。**

实现覆盖平台管理员列表、添加、停用、启用、重置密码、强制下线，以及菜单改名与三个占位入口删除。结项复跑中发现的停用并发窗口已修复：停用前按主键顺序锁住全部正常管理员再判断是否只剩最后一名。无未关闭 P0 / P1。

共享开发库仍有其他需求留下的平台管理员，因此最后一名管理员的串行停用未做真机验收；这不构成已证实缺陷。

## 范围与证据

### 比较基线

| 项 | 值 |
|---|---|
| HEAD | `2a0addd00b72f67722400595bf05035fb179daa9`（`feat(918): 交付管理端审计日志检索与缺失写入补齐`） |
| 比较对象 | 工作区相对 HEAD；staged 为空 |
| 纳入 | 917 规格、成员契约/仓储/服务/路由、管理端成员页、菜单收口、审计文案 |
| 排除 | 工作区中 920～922 及其他无关改动；`app.ts` 与 `packages/db/src/index.ts` 中的桌面素材同步 hunk |

关键文件指纹（SHA-256）：

- `packages/shared/src/admin-members.ts` `89a95c8149e2c27170636f014a82e15921eee7dba81abfa9846aafe6a0827e5e`
- `packages/db/src/repositories/platform-admin.repository.ts` `d3d0452479634917523f7e21374d19cf867831ae7434a42eea8b0447fd493f0e`
- `apps/api/src/modules/auth/admin-members.service.ts` `01bae70155f4b2b494c708ab0afab3484f4552d279b9f9b75e1842142d313522`
- `apps/api/src/modules/auth/admin-members.routes.ts` `f23d909344fdfb2943fd95f28a7a0e57d40c3ad223174724135de2d6800ffe3a`
- `apps/api/src/modules/auth/admin-members.pg-redis.integration.test.ts` `718d86b4123e7faabad6154394b3dbf04850f2c35b95d3d46ff67187c972b6b7`
- `apps/web-admin/src/pages/members/AdminMembersPage.tsx` `8e575449609d54ca3410d629dc48a0c86453bdc5747cb7a01e980df061d0c762`
- `apps/web-admin/src/pages/members/AdminMemberModals.tsx` `54eb79ace04e7b83306e494ac94fc8c7f6f3c8fb4b8a0e9e29e084ff67df20fe`
- `apps/web-admin/src/router/routes.tsx` `eefda75759c630ff50bc597c7467b000df0a817bac0ddfaa575246e2733f6b0e`

### 本轮已执行

| 检查 | 结果 |
|---|---|
| `apps/web-admin` `AdminMembersPage.test.tsx` + `App.test.tsx` | 3 + 9 passed |
| `TEST_DATABASE_URL` / `TEST_RLS_DATABASE_URL` / `TEST_REDIS_URL` 下成员集成测试 | 2 passed |
| web-admin 与 api `tsc -p tsconfig.json --noEmit` | 通过 |
| `pnpm check:constraints` | 通过 |
| 浏览器 `/system/members` 桌面与窄窗 | 列表脱敏、当前账号、检索、添加校验、停用确认后取消、旧路径 404 |
| 清理核对 | 本需求夹具用户、商家租户为 0 |

### 验收对照

| AC | 实现与证据 | 判断 |
|---|---|---|
| AC-01 列表可读且脱敏 | 列表 DTO 只回 `mobileMasked`；页面姓名为主、ID 为次行；当前账号无写入口 | 成立 |
| AC-02 添加并一次性展示初始密码 | 创建接口返回 `initialPassword`；页面测试与真机创建登录通过；重复手机号 409 | 成立 |
| AC-03 停用启用重置下线 | 真机覆盖停用后旧会话失效、启用、重置后旧密码失效、自停用 403；浏览器确认弹窗可取消 | 主路径成立。最后一名管理员串行停用未在共享库执行 |
| AC-04 商家会话不能访问 | 集成测试商家 cookie 访问列表 ≥ 401 | 成立 |
| AC-05 菜单收口 | 侧栏 16 项；旧三个路径 404 | 成立 |
| AC-06 UI 门禁 | 无原生表单控件、无 Drawer；`check:constraints` 通过 | 成立 |

## 关键发现

无未关闭 P0 / P1。

### P1-1 并发停用可能去掉最后两名正常管理员（已关闭）

- **原问题**：`disable` 只锁目标行再 `countActivePlatform`，两笔并发停用不同管理员时都可能看到人数大于 1。
- **本轮修复**：`packages/db/src/repositories/platform-admin.repository.ts:74-82` 按 `id` 顺序锁住全部正常平台管理员；`apps/api/src/modules/auth/admin-members.service.ts:92-98` 先锁再判断。
- **复核**：仓储与服务已改为先锁后计；集成测试 2/2 通过。共享库无法在不停用既有管理员的前提下复现最后两名并发停用。
- **状态**：关闭。

### P2-1 筛选条在宽屏仍纵向铺满

- **位置**：`apps/web-admin/src/pages/members/AdminMembersPage.tsx:198-232`
- **说明**：搜索与状态控件默认拉满一行，查询按钮落到下一行。与审计日志页同类，不阻断。

### P2-2 窄窗表格手机号被裁切

- **位置**：成员列表在 390 宽视口
- **说明**：登录手机号列被挤成片段。管理端主路径是桌面，不阻断。

### P2-3 列表失败空态没有重试按钮

- **位置**：`apps/web-admin/src/pages/members/AdminMembersPage.tsx:234-235`
- **说明**：文案提示刷新页面，没有原位重试。不阻断。

## 待验证事项

- 最后一名正常管理员的串行/并发停用：需隔离库或先清理共享库中的其他平台管理员后再验。
- 缺少 `admin.tenants.manage` 的平台会话：当前角色模型只有 `platform_admin`，未单独构造无权限平台账号。

## UI 审计

对照 `lingshu-ui-ux` 与 `web-design-guidelines/references/command.md`：

- `AdminMembersPage.tsx` / `AdminMemberModals.tsx` 使用 `@lingshu/ui`，无原生 `button/input/select/textarea`，无 Drawer。
- 表单有 `name`、`autoComplete="off"`、可见标签。
- 占位「搜索姓名或手机号」未加省略号，与审计页一致，记为体验建议。
- 破坏性操作均有确认弹窗。
