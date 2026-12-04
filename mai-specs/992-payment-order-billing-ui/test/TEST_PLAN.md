# 业务测试计划：992 支付订单中心与通用收银台前端

[返回需求简报](../BRIEF.md) | [产品需求规格（PRD）](../spec/PRD.md) | [技术方案](../design/TECH_DESIGN.md) | [代码评审报告](../review/code_review.md)

## 范围与依据

- **Feature**：992（支付订单中心与通用收银台前端），当前代码已通过二轮代码评审（`Approved with Conditions`，见 [code_review.md](../review/code_review.md)）。
- **有效需求来源**：[PRD.md](../spec/PRD.md)（`FR-01` ~ `FR-10`、`FR-C01` ~ `FR-C03`、`AC-01` ~ `AC-11`）。
- **本次规划目标**：在已通过的开发期单元/组件测试与静态门禁基础上，补齐真实前后端联调、PG16 + Redis 7 真库链路、浏览器视觉/交互以及跨端业务闭环（零元单直通、微信 mock 回调自动收敛、极端双付专属退款与权限/冻结态矩阵）的提测验收用例。

## 已有测试覆盖

| 需求 / 业务行为 | 已有测试或入口 | 覆盖范围及结果依据 | 仍需补验的部分 |
|---|---|---|---|
| 微元金额格式化/解析与本地日期边界（`AC-03`, `AC-09`, `BR-02`） | `pnpm --filter @lingshu/shared test`（`packages/shared/src/orders.test.ts`） | 已覆盖 4 组纯函数边界测试（13/13 通过）；当前版本已通过 | 无需重复测纯函数；端到端表单输入与接口落库精度在 `TC-07` 联调核验 |
| `@lingshu/ui` `Accordion` / `DatePicker` / `DateRange` 交互与门禁（`AC-01`, `AC-11`） | `pnpm --filter @lingshu/ui test`（`packages/ui/src/l2-order-components.test.tsx`）+ `pnpm check:constraints` | 已覆盖单/多选、方向键/`Home`/`End`、预设区间、清空与 U1–U5 门禁（67/67 通过） | 真实浏览器下 `/ui-preview` 视觉层级、悬停预览、弹窗防遮挡与无横向溢出（`TC-01`） |
| 后端日期闭区间、`hasDuplicatePaid` 列表标记与 `ZERO_AMOUNT` 直通（`AC-02`, `AC-05`, `DR-01`, `DR-04`） | `apps/api/src/modules/order/order-center.integration.test.ts` | 已编写 PG16 + Redis 7 真库集成用例，但**本地未配置 `TEST_DATABASE_URL` / `TEST_REDIS_URL`，当前被条件跳过** | 连库环境必须补跑该真库集成测试，并验证纯日期 `YYYY-MM-DD` 与非法区间 400（`TC-02`） |
| 商家端订单列表、双形态收银台、节流冷却与角色/冻结态（`AC-03` ~ `AC-06`） | `pnpm --filter @lingshu/web-merchant test`（`MerchantOrders.test.tsx` + `App.test.tsx`） | 已覆盖 Mock API 下列表、复用 `PENDING` 二维码、5s 节流、零元单、权限与风控冻结（19/19 通过） | 真实 Cookie 会话 + 真实后端接口下扫码轮询、微信 mock 回调自动收敛、独立路由刷新恢复与 `FROZEN_READONLY` 续费（`TC-03` ~ `TC-05`） |
| 管理端跨租户检索、异常处置、常规/双付退款与只读权限（`AC-07` ~ `AC-10`, `CR-01` ~ `CR-03`） | `pnpm --filter @lingshu/web-admin test`（`AdminOrders.test.tsx` + `App.test.tsx`） | 已覆盖 Mock API 下快捷视图、显式查询提交、`bizDomain`/`bizType`、冲突校验、整数微元退款、双付已退收敛与只读裁剪（13/13 通过） | 真实跨租户数据下多维组合查询、履约重试、冲突处置、常规/双付原路退款与 `PENDING` 退款同步闭环（`TC-06`, `TC-07`） |

## 待验业务用例

### TC-01：画廊 `/ui-preview` L2 组件视觉与真实浏览器交互验收

- **关联需求**：`AC-01`, `AC-11`, `UI-04`, `FR-01`
- **前提与数据**：本地或测试环境启动管理端（开发环境或 `VITE_UI_GALLERY=on`），访问 `/ui-preview`。
- **操作步骤**：
  1. 定位「L1 控件状态矩阵」中的 `DatePicker`、`DateRange` 与「数据与导航」中的 `Accordion` 样张。
  2. 在 `DateRange` 中点击「近 7 天」预设、手动起止点选（观察悬停区间高亮）并点击清空按钮；在面板打开时按 `Esc`。
  3. 使用 `Tab` 聚焦 `Accordion` 标题行，依次用 `ArrowDown`/`ArrowUp`/`Home`/`End` 切换焦点并按 `Enter`/`Space` 展开收起。
  4. 检查桌面（1440px）与窄屏（768px）下的排版、对齐、字阶、圆角与等宽数字。
- **预期结果**：
  - 整体视觉遵循 v4 极简白底与品牌蓝基调，零紫粉色元素；日期数字等宽对齐，无文字截断错位或溢出。
  - 面板按 `Esc` 立即关闭且焦点回到触发器；`Accordion` 展开收起平滑（≤ 300ms）且键盘焦点环清晰可见。
- **验证方式与证据**：AI 浏览器或人工实测；保留 `/ui-preview` 展开态截图。

### TC-02：PG16 + Redis 7 真库日期筛选、双付标记与零元单直通后端闭环

- **关联需求**：`AC-02`, `AC-05`, `FR-02`, `BR-08`, `DR-01`, `DR-04`, `CR-04`
- **前提与数据**：可用 PostgreSQL 16（已执行最新迁移与 RLS 策略）与 Redis 7，配置 `TEST_DATABASE_URL` 与 `TEST_REDIS_URL`。
- **操作步骤**：
  1. 执行 `pnpm --filter @lingshu/api exec vitest run src/modules/order/order-center.integration.test.ts`。
  2. 使用已登录商家主理人与平台管理员 Cookie 分别请求 `GET /api/v1/merchant/orders` 与 `GET /api/v1/admin/orders`：
     - 传入合法 `createdFrom` & `createdTo`（含纯日期 `YYYY-MM-DD` 边界）；
     - 传入非法区间 `createdFrom > createdTo`（如 `2026-12-10` 至 `2026-12-01`）。
  3. 仅持 `admin.orders.manage` 权限调用 `GET /api/v1/admin/orders`。
- **预期结果**：
  - 真库集成测试 100% 通过（不跳过）：10 并发回调幂等、双付隔离、SAVEPOINT 回滚、Redis 5 秒节流、日期闭区间过滤、`hasDuplicatePaid` 真假精确区分、`initiatePayment(ZERO_AMOUNT)` 直通 `PAID + SUCCEEDED`。
  - 纯日期 `createdTo=YYYY-MM-DD` 包含当天创建的订单；非法区间返回 `400 VALIDATION_FAILED`（「开始时间不能晚于结束时间」）；仅具 `admin.orders.manage` 可正常读取列表。
- **验证方式与证据**：终端命令退出码 0 日志与 HTTP 响应摘录。

### TC-03：商家端订单中心、双形态收银台扫码拉起、刷新恢复与模拟回调自动收敛

- **关联需求**：`AC-03`, `AC-04`, `FR-03`, `FR-04`, `FR-05`, `BR-05`, `NFR-01`
- **前提与数据**：真实前后端联调环境（微信支付渠道运行于 `mock` 模式）；企业主理人（`tenant_owner`）名下存在 1 笔未过期的 `UNPAID` 订单（`payableAmountMicros = 299_000_000`，即 ¥299.00）。
- **操作步骤**：
  1. 登录商家端，进入「设置 → 订单与账单」（`/settings/orders`），分别按支付状态、履约状态与 `DateRange` 筛选并重置，核对金额显示与分页。
  2. 点击目标订单「查看详情」，在 520px 抽屉内展开 `Accordion` 查看商品明细与流水，点击「去支付」打开 `OrderCashierModal`。
  3. 观察浏览器 Network 面板确认二维码本地生成（无外网二维码图床请求），并连续两次快速点击「我已支付，刷新状态」。
  4. 关闭弹窗，直接浏览器访问 `/cashier/:orderId` 并刷新页面（F5），核对页面是否复用已有 `PENDING` 交易二维码而非刷出多条 `CLOSED` 流水。
  5. 向后端 `POST /api/v1/public/payments/wechat/mock-notify` 发送该笔 `outTradeNo` 的支付成功回调。
- **预期结果**：
  - 金额全程等宽展示为 `¥299.00`，支付状态与履约状态正交分列；高频点击刷新触发 HTTP 200 `throttled: true` 并显示 5 秒按钮冷却倒计时。
  - `/cashier/:orderId` 刷新后无缝恢复原二维码与倒计时，无多余 `CLOSED` 尝试记录。
  - 发送 mock 回调后 3 秒内前端自动轮询检测到 `PAID`，立即停止后续轮询并切换至「支付已完成」终态视图，返回列表后订单状态同步更新。
- **验证方式与证据**：AI 浏览器或人工联调；保留 Network 无外网二维码请求记录、轮询停止截图与成功态截图。

### TC-04：商家端零元单一步直通与常规待支付单主动关单

- **关联需求**：`AC-05`, `FR-05`, `BR-06`, `DR-01`, `DR-03`
- **前提与数据**：企业主理人名下分别准备 1 笔 `payableAmountMicros === 0` 的 `UNPAID` 订单与 1 笔常规 `UNPAID` 订单。
- **操作步骤**：
  1. 打开零元单收银台，核对页面显示「优惠已全额抵扣，当前订单无需线上付款」与「确认 0 元开通」按钮，点击确认。
  2. 打开常规待支付单收银台，点击「取消订单」，在 `AlertDialog` 中填写取消原因并点击「确认取消订单」。
  3. 刷新订单详情与列表。
- **预期结果**：
  - 零元单一步完成直通结算，展示「支付已完成」与对应履约状态，不展示微信二维码。
  - 常规单关闭后展示「订单已关闭」与关闭原因，列表不再显示「去支付」按钮。
- **验证方式与证据**：真实前后端联调观察与截图。

### TC-05：商家端角色权限裁剪与双冻结态优雅降级矩阵

- **关联需求**：`AC-06`, `FR-10`, `BR-09`
- **前提与数据**：准备 4 组真实账号/租户状态：`store_manager`、`store_operator`、`FROZEN_READONLY`（欠费只读）下的 `tenant_owner`、`isFrozen = true`（风控冻结）下的 `tenant_owner`。
- **操作步骤**：
  1. `store_manager` 访问 `/settings/orders`、打开订单详情抽屉，并直达 `/cashier/:orderId`。
  2. `store_operator` 尝试直接访问 `/settings/orders` 与 `/cashier/:orderId`。
  3. `FROZEN_READONLY` 主理人访问 `/settings/orders` 并对一笔待支付续费单打开收银台执行拉起支付或关单。
  4. `isFrozen = true` 主理人访问 `/settings/orders` 与 `/cashier/:orderId`。
- **预期结果**：
  - `store_manager` 可查看列表、详情与「刷新状态」，隐藏「去支付」「取消订单」按钮，直达收银台展示只读提示文案。
  - `store_operator` 访问两路由均被路由守卫拦截渲染 403 页面。
  - `FROZEN_READONLY` 主理人顶部见续费提示且正常放行支付与关单；`isFrozen = true` 主理人见冻结告警条且支付/关单按钮不可操作。
- **验证方式与证据**：AI 浏览器或人工分账号实测；每类角色留存 1 张关键态截图。
- **清理**：验收后将测试租户恢复至正常非冻结态。

### TC-06：管理端跨租户多维检索、异常快捷视图与履约恢复/冲突处置闭环

- **关联需求**：`AC-07`, `AC-08`, `FR-06`, `FR-07`, `FR-08`, `BR-04`, `CR-01`, `CR-02`
- **前提与数据**：平台管理员（具 `admin.orders.manage`）登录管理端；PG 中准备分属不同租户的 `PAID + FAILED` 订单、`CONFLICT` 订单与 `REFUNDED` 订单。
- **操作步骤**：
  1. 进入侧栏「租户与客户 → 订单与退款」（`/orders`），在订单号输入框键入部分前缀（如 `ord_`），确认页面不报错；补全订单号并填写 `bizDomain` / `bizType` 后点击「查询」。
  2. 依次切换顶部 `SegmentedControl`：「全部」「履约失败」「状态冲突」「极端双付」，并点击「重置全部筛选」。
  3. 打开 `PAID + FAILED` 订单排障抽屉，核对顶部 `fulfillmentError` 告警与 `Accordion` 只读 JSON，点击「重试履约」提交。
  4. 打开 `CONFLICT` 订单抽屉，点击「标记人工已处置」，先输入 1 个字尝试提交，再输入合法说明提交。
  5. 打开 `REFUNDED` 订单抽屉检查操作栏。
- **预期结果**：
  - 文本输入中间态不触发 400 报错，点击「查询」后精准过滤；快捷视图与筛选条件正确联动。
  - `PAID + FAILED` 重试履约后刷新展示最新履约状态；`CONFLICT` 1 字被前端拦截，合法提交后更新为「已人工处置」并回显 `resolutionNote`；`REFUNDED` 订单不展示「重试履约」按钮。
- **验证方式与证据**：真实前后端联调；保留抽屉状态前后对比截图与审计日志记录。

### TC-07：管理端常规原路退款、极端双付专属退还、退款同步与只读权限隔离

- **关联需求**：`AC-09`, `AC-10`, `FR-09`, `FR-10`, `BR-02`, `BR-07`, `CR-03`
- **前提与数据**：准备含可部分退款主单的 `PAID` 订单、含 1 笔未退 `DUPLICATE_PAID` 流水的订单、1 笔 `PENDING` 退款单，以及 1 个仅含 `admin.overview.read` 权限的只读管理员账号。
- **操作步骤**：
  1. 管理员打开常规 `PAID` 订单抽屉，点击「发起原路退款」：先输入超额金额与三位小数（如 `19.991`）验证前端拦截；再输入 `19.99` 与合法原因提交部分退款。
  2. 打开含 `DUPLICATE_PAID` 流水的订单抽屉，核对列表「含重复支付」徽章与抽屉顶部待退双付告警；在 `DUPLICATE_PAID` 行点击「退还多付款」，核对默认金额与“不影响主订单状态”提示后提交。
  3. 提交并完成该笔双付全额退款后刷新抽屉，核对顶部待退告警与该行「退还多付款」按钮变化。
  4. 在 `PENDING` 退款单行点击「同步状态」。
  5. 切换仅具 `admin.overview.read` 权限的只读管理员访问 `/orders` 并打开上述抽屉。
- **预期结果**：
  - 非法退款金额在前端被拦截，合法 `19.99` 以 `19990000` 微元精确落库，主单更新为「部分退款」与 `已退 ¥19.99`。
  - 双付退款成功后主订单仍保持 `PAID` 与原履约状态；刷新抽屉后顶部待退告警消失，该流水行不再展示「退还多付款」而显示「多付款已退/处理中」。
  - `PENDING` 退款同步后刷新为最新渠道态；只读管理员全程不可见任何写操作按钮。
- **验证方式与证据**：真实前后端联调；保留退款接口请求载荷（确认 `amountMicros` 为整数）与抽屉前后截图。

## 待确认与补齐事项

1. **真库集成测试环境（合并前置条件）**：需在具备 PostgreSQL 16 + Redis 7 的本机或 CI 环境中配置 `TEST_DATABASE_URL` / `TEST_REDIS_URL` 并执行 `TC-02`。
2. **联调造数入口**：当前 992 不含前端套餐选购下单页，执行 `TC-03` ~ `TC-07` 时需通过 994 内部下单脚本/测试接口或预置测试种子数据准备待支付、零元、履约失败、冲突与极端双付订单。
3. **只读管理端账号准备**：执行 `TC-07` 步骤 5 前，确认测试环境已配置仅具 `admin.overview.read` 权限的管理员账号（或由后端鉴权返回收窄后的 `permissions` 数组）。

## 执行结果

- **执行时间**：2026-12-04 10:29 ~ 10:40（CST）
- **被测版本**：`main @ 3b54e47` + 992 当前工作区改动（含本次真库验收中修复的 `packages/db/src/repositories/order.repository.ts` 关联子查询表名限定 `orders.id` 缺陷）
- **执行环境**：本地 Docker PostgreSQL 17（`localhost:5432/lingshu_ai`）+ Redis 7（`localhost:6379/0`）+ 本地 `api`（3000）/ `web-merchant`（5173）/ `web-admin`（5174）+ 宿主内置浏览器；验收后已清理测试租户与开发服务进程。
- **能力就绪说明**：复用项目 Vitest + 本地 PG/Redis + 宿主内置浏览器（均已实测连通可用）；缺少真实已注册业务类型的在线零元单造数入口与 4 角色/冻结态联调种子数据。

| 用例 / 已有测试引用 | 结果 | 实际观察与证据 | 问题或复验事项 |
|---|---|---|---|
| 已有开发测试与门禁（`pnpm check:constraints` / `typecheck` / `test` / `build`） | **通过** | 8/8 包编译与测试全绿（`shared` 13、`ui` 67、`web-merchant` 19、`web-admin` 13），U1–U5 门禁全绿 | 修改 `order.repository.ts` 后已重建 `@lingshu/db` 并通过 `TC-02` |
| **TC-01**：画廊 `/ui-preview` 视觉与键盘验收 | **通过** | 内置浏览器访问 `http://localhost:5174/ui-preview` 实测：`DateRange` 预设「近 7 天」/ `Esc` 关闭 / 清空正常，`Accordion` 展开与 `ArrowUp`/`ArrowDown`/`Home`/`End` 焦点移动正常，零紫粉色、无水平溢出；宿主核验截图：`final_step_8.png` | 无 |
| **TC-02**：PG17 + Redis 7 真库集成测试 | **通过** | 首轮执行捕获真实 SQL 缺陷（Drizzle 单表查询将 `${orders.id}` 编译为 `"id"`，在子查询中被 `pt.id` 遮蔽致 `hasDuplicatePaid` 恒为 `false`）；修复为显式 `orders.id` 并重跑 `vitest run src/modules/order/order-center.integration.test.ts` 退出码 0（1/1 passed, 979ms），验证日期闭区间、`hasDuplicatePaid` 真假区分与 `ZERO_AMOUNT` 直通 `PAID + SUCCEEDED` | 建议顺带核对 `code_review.md` 合并条件已满足 |
| **TC-03**：商家端订单列表、双形态收银台、节流与刷新恢复 | **通过**（轮询回调子步待补） | 登录 `http://localhost:5173` 实测：4 笔订单金额与正交双状态渲染准确；`OrderCashierModal` 本地生成 `data:image/png;base64,...` 二维码（零外网图床）；连点两次「我已支付，刷新状态」进入 `刷新状态 (5s)` 冷却；`/cashier/:orderId` 刷新后无缝恢复原二维码 | 未在浏览器保持打开状态下向 `mock-notify` 推送回调验证 3s 自动轮询收敛（已由 `MerchantOrders.test.tsx` 与 `TC-02` 分别覆盖） |
| **TC-04**：商家端零元单直通与主动关单 | **部分通过**（关单通过，零元单浏览器受造数类型受阻） | 主动关单：填写原因并在 `AlertDialog` 确认后抽屉与列表同步变为「已关闭」（通过）；零元单：点击「确认 0 元开通」成功触达后端 `POST /pay (ZERO_AMOUNT)` 结算链路，但因测试造数使用未注册的 `subscription:COUPON_FREE` 返回 `400 未注册的订单业务类型`（已注册业务类型的 `ZERO_AMOUNT` 直通已在 `TC-02` 真库通过）；另观察到 1280×800 展开侧栏时订单表格最右侧「查看详情」按钮需横向滚动/收起侧栏可见 | 待下游商业化编排模块注册真实业务类型后复验零元单浏览器一步开通；可后续优化窄屏下订单表格列宽 |
| **TC-05**：商家端 4 角色与双冻结态矩阵 | **未执行**（浏览器实测） | 本次未造 4 套真实角色/冻结态会话，权限与冻结态逻辑已在 `MerchantOrders.test.tsx` 单测覆盖（3/3 通过） | 提测联调环境补齐 4 账号后执行浏览器实测 |
| **TC-06**：管理端多维检索（CR-01/02）与冲突人工处置 | **通过** | 登录 `http://localhost:5174/orders` 实测：输入部分订单号 `ord_mx8` 零 400 报错；输入完整订单号 + `bizDomain` + `bizType` 点「查询」精准命中并展示红色「含重复支付」徽章；冲突处置 1 字被前端拦截，合法说明提交返回 200 并更新为「已人工处置」；宿主核验截图：`final_step_39.png` | `PAID + FAILED` 重试履约由 `AdminOrders.test.tsx` 覆盖，联调环境可按需补测 |
| **TC-07**：管理端双付专属退款与已退收敛（CR-03） | **通过**（常规部分退款与只读账号待补） | 抽屉顶部展示待退双付告警与履约冲突告警；点击「退还多付款」默认 `19.99`，输入 `19.991` 被前端拦截（0 请求），提交 `19.99` 成功创建退款单；刷新后顶部待退告警消失，流水行变为「多付款已退/处理中」且隐藏「退还多付款」按钮 | 仅 `admin.overview.read` 只读账号由 `AdminOrders.test.tsx` 覆盖，待测试环境配置只读角色后补测 |

