# PRD：支付订单中心与通用收银台前端

> 状态：draft | Profile：standard | 模板：`mai-specs/_templates/PRD.tmpl.md` | 有效需求来源：[BRIEF.md](../BRIEF.md)（含 2026-12-04 需求讨论确认决策） | 负责人：汪小帅

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：
  - [994 独立支付与订单中心](../../994-payment-order-center/BRIEF.md) 已完成业务无关的订单、1:N 支付流水与 1:N 逆向退款后端闭环，但商家端缺少支付收银台与订单查询入口，平台管理端缺少跨租户订单排障、履约异常处置（`FAILED` / `CONFLICT` / `DUPLICATE_PAID`）与原路退款操作台。
  - 原 995 已重构收敛为独立积分中心底座（前端由 [991 独立积分中心双端前端工作台](../../991-credit-center-ui/BRIEF.md) 承接），套餐/加油包/通讯充值选购下单编排尚未建项。为遵循“全环境真实接口、不造假数据”的工程原则，992 聚焦 994 真实交易底座的双端前端闭环与通用收银台沉淀，同时补齐订单列表的日期区间筛选后端能力与 `@lingshu/ui` L2 组件（`Accordion`、`DatePicker / DateRange`）。
- **目标**：
  1. **商家端**：提供**双形态通用收银台**（原位弹窗 `OrderCashierModal` + 独立可刷新路由 `/cashier/:orderId`）与**订单与账单中心**（`/settings/orders`），支持微信扫码支付拉起、零元单直通、换渠道/重新发起支付、轮询与节流主动查单、主动关单及 1:N 支付/退款明细查看，供未来所有商业化选购场景与 AI 对话流直接复用。
  2. **平台管理端**：在「租户与客户」分组下提供**订单与退款运维工作台**（`/orders`），支持跨租户多维检索（含日期区间与双付筛选）、异常履约重试（`FAILED`）、快照冲突人工处置（`CONFLICT`）、常规及极端双付单（`DUPLICATE_PAID`）原路退款与退款状态同步。
  3. **公共组件与后端补齐**：在 `packages/ui` 沉淀并登记画廊 `Accordion` 与 `DatePicker / DateRange` 两个 L2 组件；在 `apps/api` 与 `packages/db` 为商家端/管理端 `GET /orders` 补齐创建时间区间筛选能力。
- **成功指标**：
  - 商家端从待支付订单拉起收银台至确认支付/关单全链路可在 ≤ 3 次点击内完成，支持页面刷新恢复不丢态。
  - 管理端可在 1 个抽屉内完成单笔异常订单（`FAILED` / `CONFLICT` / `DUPLICATE_PAID`）的流水溯源、履约恢复或原路退款闭环。
  - 全量前端变更通过 `pnpm check:constraints`（U1–U5）与 `web-design-guidelines` 离线逐行审计（P0/P1 缺陷清零）。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 企业主理人（`tenant_owner`） | 有待支付订单需要付款（含正常态与欠费只读态续费） | 作为企业主理人，我希望在订单列表或直达链接中拉起通用收银台完成微信扫码支付或零元抵扣直通，以便快速完成付费并开通权益。 | FR-03, FR-05, FR-10 |
| US-02 | 企业主理人（`tenant_owner`） | 扫码支付二维码失效、支付异常或不想继续付款 | 作为企业主理人，我希望在收银台内重新发起支付（自动关闭旧尝试）、手动刷新支付结果或主动关闭订单，以便避免重复扣款或释放互斥待支付单。 | FR-05 |
| US-03 | 企业主理人 / 店长（`tenant_owner` / `store_manager`） | 对账查单或查看历史消费/退款记录 | 作为企业主理人或店长，我希望按日期区间、支付状态和履约状态筛选本企业订单，并查看订单明细快照、支付流水与退款记录，以便清晰对账。 | FR-02, FR-03, FR-04 |
| US-04 | 门店执行专员（`store_operator`） | 误访问订单页面或收银台链接 | 作为系统权限防线，无 `billing.view` 权限的门店执行专员访问订单或收银台时应被拦截提示，防止越权查看企业账务。 | FR-10 |
| US-05 | 平台运营/财务管理员（`platform_admin`） | 排查商家反馈的“已付款未到账”或对账异常 | 作为平台管理员，我希望跨租户按租户 ID、订单号、外部交易号、日期区间或异常视图快速检索订单，并在抽屉内查看完整 1:N 支付流水与错误信息，以便迅速定位问题。 | FR-02, FR-06, FR-07 |
| US-06 | 平台运营/财务管理员（`platform_admin`） | 订单已付款但瞬时履约失败（`FAILED`）或业务快照冲突（`CONFLICT`） | 作为平台管理员，我希望一键重试 `FAILED` 订单的履约，或对 `CONFLICT` 订单线下核实后填写处置说明标记人工已处置，以便完成履约闭环并留痕审计。 | FR-08 |
| US-07 | 平台运营/财务管理员（`platform_admin`） | 商家申请退款、冲突单需退费或发生极端双付（`DUPLICATE_PAID`） | 作为平台管理员，我希望按金额（全额/部分）对主交易单发起原路退款，或针对 `DUPLICATE_PAID` 多付交易单专属原路退还，并可主动同步处理中的退款单状态，以便保障资金安全。 | FR-09 |
| US-08 | 前端研发 / 设计师 | 后续 991、987 及商业化选购模块复用组件 | 作为研发，我希望在 `@lingshu/ui` 直接复用已登记画廊的 `Accordion` 和 `DatePicker / DateRange`，并可直接唤起 `OrderCashierModal`，以便保持全端视觉与交互一致。 | FR-01, FR-05 |

## 3. 总体业务流程

### BF-01：商家端双形态收银台支付闭环

**参与者与起止**：企业主理人（拥有 `billing.manage`）从订单列表点击「去支付」、外部业务触发 `OrderCashierModal`，或直接访问 `/cashier/:orderId` 开始；至订单变为「已支付」、主动关单「已关闭」或超时失效结束。

```mermaid
flowchart TD
    A[触发收银台: 弹窗或 /cashier/:orderId] --> B[加载订单详情 GET /merchant/orders/:orderId]
    B --> C{订单当前支付状态}
    C -->|PAID / PARTIAL_REFUNDED / REFUNDED| D[展示已支付结果页与履约状态]
    C -->|CLOSED| E[展示已关闭状态与关闭原因]
    C -->|UNPAID| F{是否已过期 expiresAt <= now}
    F -->|是| G[提示订单已超时失效，可主动刷新同步关闭态]
    F -->|否| H{应付金额 payableAmountMicros === 0?}
    H -->|是| I[展示零元抵扣直通按钮]
    I --> J[调用 POST /pay channelCode=ZERO_AMOUNT]
    J --> D
    H -->|否| K[检查是否存在未过期 PENDING 交易或发起新支付]
    K --> L[调用 POST /pay channelCode=WECHAT_NATIVE]
    L --> M[渲染微信支付二维码 + 支付倒计时 + 自动轮询]
    M --> N{用户操作或轮询结果}
    N -->|轮询检测到 PAID| D
    N -->|点击「我已支付，刷新状态」| O[调用 POST /sync-status 节流保护]
    O -->|已支付| D
    O -->|仍未支付| M
    N -->|点击「重新获取二维码 / 换渠道重付」| L
    N -->|点击「取消订单」并二次确认| P[调用 POST /close]
    P --> E
```

**流程说明**：
- 每次点击拉起支付或换渠道重付均生成新的唯一 `idempotencyKey`；后端自动关闭旧活跃 `PENDING` 交易，若旧交易实际已在渠道侧支付成功，后端自动转补单流并返回已支付结果，前端直接收敛至成功态（关联 FR-05, BR-05, BR-06）。
- 若租户处于欠费只读态（`FROZEN_READONLY`），放行支付与关单流程；若处于平台风控冻结态（`isFrozen = true`），提示联系平台客服并禁用写操作（关联 FR-10, BR-09）。

### BF-02：管理端异常单排查与履约处置闭环

**参与者与起止**：平台管理员从 `/orders` 顶部快捷视图筛选「履约异常」或「极端双付」开始；至订单履约收敛为 `SUCCEEDED` / `MANUAL_RESOLVED` 或完成双付退款结束。

```mermaid
flowchart LR
    A[管理端 /orders 异常快捷筛选] --> B[打开订单详情抽屉 Drawer]
    B --> C{识别异常类型}
    C -->|PAID + FAILED| D[点击「重试履约」+ 填写可选原因]
    D --> E[POST /admin/orders/:orderId/retry-fulfillment]
    E -->|成功| F[履约状态更新为 SUCCEEDED]
    E -->|仍失败| G[InlineCallout 展示最新失败原因]
    C -->|CONFLICT| H[人工核对业务快照与现状]
    H --> I{选择处置方式}
    I -->|线下补单/核销| J[填写 2~500 字说明 POST /resolve-conflict]
    J --> K[履约状态更新为 MANUAL_RESOLVED]
    I -->|全额退款终止| L[进入 BF-03 发起全额原路退款]
    L --> K
    C -->|存在 DUPLICATE_PAID 流水| M[定位标记为「重复支付」的流水行]
    M --> N[进入 BF-03 针对该交易单发起专属原路退款]
```

**流程说明**：严格遵守 994 后端状态机约束——仅 `PAID + FAILED` 允许重试履约；`CONFLICT` 全额退款成功后后端自动收敛为 `MANUAL_RESOLVED`（关联 FR-06, FR-07, FR-08, BR-04）。

### BF-03：管理端原路退款与状态同步闭环

**参与者与起止**：平台管理员在管理端订单详情抽屉发起退款开始；至退款单状态收敛为 `SUCCEEDED`（或 `FAILED` / `CLOSED` 后重新评估）结束。

```mermaid
flowchart LR
    A[点击「发起退款」或双付流水的「退还多付款」] --> B[打开退款弹窗 Modal]
    B --> C[输入退款金额 元 与退款原因 2~200 字]
    C --> D[二次确认展示退款对象/金额/不可逆影响]
    D --> E[POST /admin/orders/:orderId/refunds 带 idempotencyKey]
    E --> F{退款单返回状态}
    F -->|SUCCEEDED| G[刷新订单与退款列表，更新已退金额与支付状态]
    F -->|PENDING| H[展示处理中，退款行提供「同步退款状态」按钮]
    H --> I[POST /admin/orders/:orderId/refunds/:refundId/sync-status]
    I --> G
    F -->|FAILED| J[展示渠道失败原因 failReason]
```

**流程说明**：输入金额以元为单位（最多两位小数），前端转换为整数微元（`元 × 1,000,000`，确保为 `10,000` 微元即 1 分的整数倍）提交，避免浮点精度丢失；针对 `DUPLICATE_PAID` 流水退款时锁定 `paymentTransactionId` 且默认带入该笔多付全额（关联 FR-09, BR-02, BR-07）。

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | `@lingshu/ui` 组件库演进与画廊登记 | 组件属性（`Accordion` 支持 `single`/`multiple` 展开、`items`；`DatePicker` / `DateRange` 支持 `value`/`onChange`/`placeholder`/`disabled`/`minDate`/`maxDate`/快捷预设区间） | 按 `lingshu-ui-ux` v4 规范与 Radix UI 范式在 `packages/ui` 实现 `Accordion` 与 `DatePicker` / `DateRange`；全语义 Token（零颜色字面量、零紫色）、完整键盘操作与可访问性；同步登记至管理端画廊 `apps/web-admin/src/gallery/registry.ts` 与状态矩阵展示。 | `@lingshu/ui` 导出 `Accordion`、`DatePicker`、`DateRange`；`/ui-preview` 画廊可交互预览；组件单测与键盘测试通过。 | UI-04, NFR-04 |
| FR-02 | 商家端或管理端按日期区间筛选订单列表，及管理端列表识别双付预警 | 查询参数 `createdFrom`（ISO 日期时间或 `YYYY-MM-DD`，含当日 `00:00:00`）、`createdTo`（ISO 日期时间或 `YYYY-MM-DD`，含当日 `23:59:59.999`） | 在 `packages/db` 的 `ListOrdersFilter` 与查询条件、`apps/api` 的 `merchant-order.routes.ts`、`admin-order.routes.ts` 与 `order.service.ts` 中新增 `createdFrom` / `createdTo` 过滤支持，并校验 `createdFrom <= createdTo`（非法范围返回 400 `VALIDATION_FAILED`）；管理端列表查询同步通过单条 SQL `EXISTS` 返回每笔订单的 `hasDuplicatePaid: boolean` 预警标记（零 N+1）。 | 商家端 `GET /api/v1/merchant/orders` 与管理端 `GET /api/v1/admin/orders` 精确返回创建时间落于区间内的分页订单；管理端列表行直接包含 `hasDuplicatePaid` 标记。 | FR-03, FR-06, BR-08 |
| FR-03 | 拥有 `billing.view` 权限的商家用户进入 `/settings/orders` | 筛选条件：支付状态、履约状态、创建日期区间（`DateRange`）、分页参数（`page` / `pageSize`） | 调用 `GET /api/v1/merchant/orders` 展示本租户订单列表（字段：订单标题与订单号、业务类型、应付/已退金额、支付状态、履约状态、创建时间/过期时间、操作）；支持筛选重置与分页；`UNPAID` 且未过期订单向拥有 `billing.manage` 的角色展示「去支付」主操作；所有订单支持「查看详情」。 | 正常态展示订单表格与分页；加载态展示骨架屏；空态展示说明与去工作台/重置筛选引导；错误态展示可重试提示。 | FR-02, FR-04, FR-05, FR-10 |
| FR-04 | 商家用户在订单列表点击某行或「查看详情」 | 目标 `orderId` | 打开右侧详情抽屉（`Drawer`），调用 `GET /api/v1/merchant/orders/:orderId` 展示：1) 状态头部（支付状态 + 履约状态 + 待支付倒计时或关闭原因）；2) 金额明细（原价、优惠、应付金额、已退金额，等宽数字）；3) 可折叠商品明细快照（`Accordion` 承载 `itemsSnapshot`）；4) 1:N 支付尝试流水（渠道、外部交易号、金额、状态、支付/关闭时间）；5) 1:N 退款记录（若有）；6) 底部操作区（`billing.manage` 对待支付单可「去支付」「取消订单」；`billing.view` 可「刷新状态」）。 | 抽屉完整展示单笔订单全貌；刷新状态或取消订单后同步刷新抽屉与底层列表数据。 | FR-01, FR-03, FR-05, FR-10 |
| FR-05 | 拥有 `billing.manage` 的商家用户从订单列表/详情抽屉/未来业务入口唤起 `OrderCashierModal`，或直接访问 `/cashier/:orderId` | 目标 `orderId`；可选用户操作：选择支付方式（当前启用微信扫码 `WECHAT_NATIVE`，零元单自动匹配 `ZERO_AMOUNT`）、主动刷新状态、重新发起支付、取消订单（可选原因） | 1) 加载 `GET /api/v1/merchant/orders/:orderId`，按状态分支渲染（待支付 / 已支付 / 已关闭 / 已过期）；<br>2) **零元单直通**：`payableAmountMicros === 0` 时展示零元抵扣确认卡，点击「确认 0 元开通」调用 `POST /pay`（`channelCode: 'ZERO_AMOUNT'`）立即完成；<br>3) **微信扫码支付**：自动或点击调用 `POST /pay`（`channelCode: 'WECHAT_NATIVE'`），将返回 `payParams.codeUrl` 渲染为本地二维码图片（不依赖外网图床），展示订单金额、过期倒计时与模拟/正式环境清晰提示，同时开启前端轮询（每 3 秒查一次详情，最多持续至过期或切离/关闭弹窗自动停止）；<br>4) **换渠道 / 重新拉起支付**：提供「重新获取二维码」按钮，使用新 `idempotencyKey` 重新调用 `POST /pay`（后端自动关旧单，若旧单已付则直接收敛至已支付态）；<br>5) **主动刷新状态**：点击「我已支付，刷新状态」调用 `POST /sync-status`，命中节流时按钮进入冷却倒计时提示；<br>6) **主动关单**：点击「取消订单」经 `AlertDialog` 二次确认（可填取消原因）调用 `POST /close`。 | 支付成功后自动停止轮询，展示成功结果与当前履约状态（`SUCCEEDED` / `PENDING` / 异常提示联系客服），提供「查看订单详情」「返回订单列表」或触发回调 `onPaidSuccess`；独立路由 `/cashier/:orderId` 刷新后可无缝恢复当前支付态。 | FR-04, FR-10, BR-05, BR-06 |
| FR-06 | 拥有 `admin.overview.read` 或 `admin.tenants.manage` 权限的平台管理员进入 `/orders` | 快捷视图切换（`SegmentedControl`：全部 / 履约失败 / 状态冲突 / 极端双付）+ 筛选条件：租户 ID、订单号、外部交易号 `outTradeNo`、业务域 `bizDomain`、业务类型 `bizType`、支付状态、履约状态、创建日期区间（`DateRange`）、分页 | 调用 `GET /api/v1/admin/orders` 展示跨租户订单列表（字段：订单号与标题、租户 ID、业务域/类型、应付/已退金额、支付状态、履约状态、双付预警标记、创建时间、操作）；点击 4 项快捷视图分别联动 `all`、`fulfillmentStatus=FAILED`、`fulfillmentStatus=CONFLICT`、`hasDuplicatePaid=true` 并支持一键重置。 | 管理员可快速过滤并定位任意租户的正常与异常订单；异常单通过状态徽章与 `hasDuplicatePaid` 双付标记清晰识别。 | FR-02, FR-07, FR-10 |
| FR-07 | 平台管理员在管理端订单列表点击某订单「查看与处置」 | 目标 `orderId` | 打开右侧宽抽屉（`Drawer`，640px），调用 `GET /api/v1/admin/orders/:orderId` 展示：1) 顶部状态概览与异常告警条（`InlineCallout` 展示 `fulfillmentError`、`resolutionNote` 或 `DUPLICATE_PAID` 预警）；2) 订单基础信息与价格三元组；3) 折叠区（`Accordion`）展示商品明细快照 `itemsSnapshot`、业务载荷 `bizPayload` 与业务快照 `bizSnapshot`（格式化只读展示）；4) 1:N 支付尝试流水表（标注主成交流水 `paidTxId` 与异常 `DUPLICATE_PAID` 流水）；5) 1:N 逆向退款单表（展示退款单号、外部退款号、渠道、金额、状态、失败原因、是否双付退款标记）。 | 完整呈现订单财务与履约排障所需全部事实，并按状态与权限在对应区域挂载处置动作入口。 | FR-01, FR-06, FR-08, FR-09 |
| FR-08 | 拥有 `admin.orders.manage` 或 `admin.tenants.manage` 的管理员在订单详情抽屉执行履约恢复或冲突处置 | 1) 重试履约：可选 `reason`（≤ 200 字）；<br>2) 人工处置冲突：必填 `resolutionNote`（2~500 字） | 1) 仅当 `paymentStatus === 'PAID' && fulfillmentStatus === 'FAILED'` 时显示「重试履约」按钮，点击弹出确认弹窗（可填重试原因），调用 `POST /api/v1/admin/orders/:orderId/retry-fulfillment`；<br>2) 仅当 `fulfillmentStatus === 'CONFLICT'` 时显示「标记人工已处置」按钮，点击弹出表单弹窗校验 2~500 字说明并提示不可逆影响，调用 `POST /api/v1/admin/orders/:orderId/resolve-conflict`。 | 操作成功后 `toast.success` 提示，自动刷新详情抽屉与列表状态；后端报错时在弹窗内 `InlineCallout` 展示原因并保留输入。 | FR-07, FR-10, BR-04 |
| FR-09 | 拥有 `admin.orders.manage` 或 `admin.tenants.manage` 的管理员在订单详情抽屉发起原路退款或同步退款状态 | 1) 发起退款：`amountYuan`（转整数微元 `amountMicros`）、`reason`（2~200 字）、可选 `paymentTransactionId`、自动生成 `idempotencyKey`；<br>2) 同步退款：`orderId`、`refundId` | 1) **常规退款**：当订单已支付且剩余可退金额 `payableAmountMicros - refundedAmountMicros > 0` 且存在可退主交易时，显示「发起原路退款」按钮；弹窗内展示剩余可退额度、快捷填入「全额退款」、校验金额 > 0 且 ≤ 剩余可退且为分（0.01 元）整倍，二次确认后调用 `POST /api/v1/admin/orders/:orderId/refunds`；<br>2) **极端双付专属退款**：在状态为 `DUPLICATE_PAID` 的支付流水行内单独提供「退还多付款」按钮，锁定该笔 `paymentTransactionId`，默认填入该笔交易全额并标明「仅退还重复支付流水，不影响主订单履约状态」；<br>3) **退款状态同步**：在状态为 `PENDING` 的退款记录行内提供「同步退款状态」按钮，调用 `POST /api/v1/admin/orders/:orderId/refunds/:refundId/sync-status`。 | 退款提交与同步结果实时回显；全额退款收敛异常单时自动刷新展示 `REFUNDED` 与 `MANUAL_RESOLVED`；防连点且复用同一提交动作的 `idempotencyKey` 直到弹窗关闭或参数变更。 | FR-07, FR-10, BR-02, BR-07 |
| FR-10 | 不同角色或冻结态租户访问订单/收银台页面与操作 | 当前用户会话 `role`、`tenant.status`、`tenant.isFrozen` | 1) 商家端：`tenant_owner` 全功能可用；`store_manager` 可查列表/详情/刷新状态，隐藏「去支付」「取消订单」写按钮（直达 `/cashier/:orderId` 展示只读说明“仅企业主理人可发起支付或取消订单”）；`store_operator` 路由拦截渲染 403；<br>2) 商家冻结态：`FROZEN_READONLY`（欠费只读）顶部提示可续费且放行支付/关单；`isFrozen = true`（平台风控冻结）展示告警条并禁用支付/关单；<br>3) 管理端：仅具读权限角色可浏览列表与详情，隐藏重试履约/冲突处置/退款按钮；无权访问 `/orders` 渲染 403。 | 权限与冻结态在路由、视图和操作按钮三层严格一致，不出现点击后才 403 的割裂体验。 | FR-03, FR-04, FR-05, FR-06, FR-08, FR-09, BR-09 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-C01 | 商家端进入「设置」（`/settings`） | 当前角色权限 | 原行为：`/settings` 仅包含 `stores / team / kyb / billing / desktop` 五个子导航 → 本次行为：在 `MERCHANT_SETTINGS_ROUTES` 中「订阅与账本」之后新增「订单与账单」（`/settings/orders`，权限 `billing.view`），并在 `apps/web-merchant/src/App.tsx` 挂载订单中心页及独立收银台路由 `/cashier/:orderId`（权限 `billing.view`，写操作按 `billing.manage` 裁剪）。 | 商家端设置子导航可见「订单与账单」，点击进入真实订单中心。 | FR-03, FR-05, FR-10 |
| FR-C02 | 管理端查看左侧导航栏 | 当前管理员权限 | 原行为：「租户与客户」分组下为 `tenants / stores-users / kyb / billing` 四项 → 本次行为：在 `ADMIN_NAV_GROUPS` 的「租户与客户」分组下新增「订单与退款」（`/orders`，权限 `admin.overview.read` / `admin.tenants.manage` / `admin.orders.manage` 任一），并在 `apps/web-admin/src/App.tsx` 挂载订单运维工作台页。 | 管理端侧栏可见「订单与退款」，点击进入真实跨租户订单运维页。 | FR-06, FR-10 |
| FR-C03 | 维护 `@lingshu/ui` L2 组件目录真源 | `.agents/skills/lingshu-ui-ux/references/component-catalog.md` | 原登记：`Upload`、`DatePicker/DateRange`、`Accordion` 均标为 `992` 交付 → 本次调整：`Accordion` 与 `DatePicker/DateRange` 升级为 L1 已实现（由 992 交付并登记画廊），`Upload` 交付归属调整为 `987`（KYB 证照 COS 直传）。 | 组件目录真源与实际交付完全一致。 | FR-01 |

## 5. UI 视觉与交互

> **视觉真源与红线**：严格遵循 [lingshu-ui-ux/SKILL.md](../../../.agents/skills/lingshu-ui-ux/SKILL.md)、[components.md](../../../.agents/skills/lingshu-ui-ux/references/components.md) 与公用设计稿 [`docs/design/lingshu-design-v4.html`](../../../docs/design/lingshu-design-v4.html)。全量代码必须零紫色、零十六进制/任意值类（`tokens.css` 除外）、`apps/*` 零颜色/字阶/圆角/阴影类（U4，统一经 `Text` / `Heading` / `Surface` / `Divider` / `Icon` 表达）、零原生 `<button>` / `<input>` / `<select>` / `<option>` / `<textarea>`。

### UI-01：商家端订单与账单中心（`/settings/orders`）与详情抽屉

**设计依据**：沿用 `apps/web-merchant/src/pages/StoresSettingsPage.tsx`、`SettingsLayout.tsx` 与 `lingshu-design-v4.html` 的白底圆角画布 + 顶部轻筛选栏 + `DataTable` + 右侧 `Drawer` 范式（拟议方案，无独立外部设计稿，开发后以 `/ui-preview` 与视觉红线对照验收）。

| 页面区域/控件 | 新增/变更 | 对照设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 设置子导航 Tab「订单与账单」 | 新增 | 位于 `/settings` 顶部子导航条「订阅与账本」之后，使用 `subNavItemClassName` | FR-C01 |
| 顶部筛选栏 | 新增 | 水平轻排布：支付状态 `SelectInput`、履约状态 `SelectInput`、创建日期区间 `DateRange`、「重置」`Button(text)`；筛选变化自动重置到第 1 页 | FR-02, FR-03 |
| 订单列表 `DataTable` | 新增 | 列：订单信息（标题 + 副行等宽订单号）、业务类型、应付金额（右对齐等宽，若有已退金额副行展示「已退 ¥x.xx」）、支付状态 `StatusBadge`、履约状态 `StatusBadge`、创建时间（等宽）、操作（「去支付」`primary sm` 仅待支付未过期且有 `billing.manage` 时显示；「详情」`text sm`） | FR-03, FR-10 |
| 分页栏 `Pagination` | 新增 | 底部右对齐展示总条数与页码切换 | FR-03 |
| 订单详情抽屉 `Drawer`（520px） | 新增 | 顶部展示订单标题、复制订单号按钮、双状态 `StatusBadge`；中部用 `Surface` 卡片展示价格三元组（原价 / 优惠 / 应付 / 已退）；`Accordion` 折叠商品明细 `itemsSnapshot`、支付尝试流水（1:N）与退款记录（1:N）；底部固定操作栏按权限展示「去支付」「取消订单」「刷新状态」 | FR-04, FR-10 |

**状态与反馈**：
- **加载态**：列表使用 `DataTable` 加载骨架，抽屉使用 `Skeleton`。
- **空态**：无任何订单时显示 `EmptyState`（「暂无订单记录」，说明「完成套餐开通或服务购买后，订单与账单将在此处展示」）；筛选无结果时提供「清空筛选」主行动按钮。
- **错误态**：列表加载失败展示 `InlineCallout(danger)` + 「重新加载」按钮。
- **权限态**：`store_manager` 不显示「去支付」「取消订单」按钮；`store_operator` 命中路由守卫展示 `ErrorPage(403)`。

### UI-02：商家端通用收银台（`OrderCashierModal` & `/cashier/:orderId`）

**设计依据**：遵循 `components.md` 居中弹窗 `Modal`（宽 480px，`rounded-xl`）适用于扫码支付的容器规范；独立路由 `/cashier/:orderId` 采用居中单列白卡（`max-w-[520px] mx-auto`）+ 顶部返回链接，与弹窗共享同一核心业务组件 `OrderCashierContent`。

| 页面区域/控件 | 新增/变更 | 对照设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 订单摘要头 | 新增 | 展示订单标题、订单号（一键复制）、应付金额大号等宽数字（`metric` 字阶）及剩余支付时间倒计时（`mm:ss` 等宽，临近 < 3 分钟切换 `warning` 语义） | FR-05 |
| 零元抵扣直通区 | 新增 | 当 `payableAmountMicros === 0` 时替代支付渠道区，展示「优惠已全额抵扣，无需线上付款」说明卡 + 唯一主按钮「确认 0 元开通」 | FR-05 |
| 支付方式与扫码区 | 新增 | 渠道选择（当前启用「微信支付」，预留多渠道单选扩展位）；扫码卡片展示本地生成的清晰二维码（≥ 180×180px，白底静区）、引导文案「请使用微信扫一扫完成支付」与辅助状态「正在等待支付结果…」（`role="status" aria-live="polite"`） | FR-05 |
| 收银台操作区 | 新增 | 「我已支付，刷新状态」`Button(secondary)`（节流期内禁用并显示 `刷新状态 (Ns)`）、「重新获取二维码」`Button(text)`、「取消订单」`Button(danger-outline)`（触发 `AlertDialog` 确认弹窗，可选填写取消原因） | FR-05 |
| 终态结果视图 | 新增 | 支付成功展示绿色完成态 + 实付金额 + 履约状态徽章（若 `PENDING` 提示「支付已完成，正在为您开通权益」；若 `FAILED`/`CONFLICT` 提示「支付已完成，权益开通异常，请联系客服处理，订单号可一键复制」）；已关闭/已超时展示中性说明与关闭原因 | FR-05 |

**状态与反馈**：
- **关单二次确认**：使用 `AlertDialog`，标题「确认取消该订单？」，正文说明「取消后订单将关闭，不可再继续支付；如已扫码付款，系统将自动核验并保留您的付款记录」，主确认键「确认取消订单」。
- **关闭弹窗/离开页面**：立即清理前端轮询定时器，无内存泄漏或幽灵请求。
- **冻结态反馈**：风控冻结（`isFrozen = true`）顶部展示 `InlineCallout(danger)` 并禁用支付与关单按钮。

### UI-03：管理端订单与退款工作台（`/orders`）与运维抽屉

**设计依据**：沿用 `apps/web-admin/src/pages/TenantsPage.tsx` 与 `lingshu-design-v4.html` 管理端大留白风格，采用顶部异常快捷分段器 + 轻量筛选栏 + `DataTable` + 640px 宽排障抽屉 `Drawer`。

| 页面区域/控件 | 新增/变更 | 对照设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 顶部异常快捷视图 | 新增 | `SegmentedControl`：「全部」「履约失败」「状态冲突」「极端双付」（4 项互斥视图）；切换时联动对应筛选参数并重新查询 | FR-06 |
| 多维筛选栏 | 新增 | 租户 ID `TextInput`、订单号 `TextInput`、外部交易号 `TextInput`、支付状态 `SelectInput`、履约状态 `SelectInput`、创建日期区间 `DateRange`；折叠或次级行提供业务域/业务类型筛选与「重置」按钮 | FR-02, FR-06 |
| 跨租户订单表格 `DataTable` | 新增 | 列：订单号与标题、租户 ID（可复制）、业务域/类型、应付/已退金额（右对齐等宽）、支付状态、履约状态、风险标识（存在双付时展示橙/红 `StatusBadge`「含重复支付」）、创建时间、操作（「详情与处置」） | FR-06 |
| 订单排障抽屉 `Drawer`（640px） | 新增 | 1) 顶部异常 `InlineCallout`（展示 `fulfillmentError` / `resolutionNote` / 双付提示）；<br>2) 基础信息与价格三元组卡片；<br>3) `Accordion` 折叠区：商品明细快照、业务载荷与快照 JSON（等宽只读展示）；<br>4) **1:N 支付流水表**（`LightTable`）：标出「主成交」与「重复支付」标签，重复支付行内挂载「退还多付款」按钮；<br>5) **1:N 退款记录表**（`LightTable`）：展示退款号、渠道、金额、状态、类型（常规/双付退款）、失败原因，`PENDING` 行内挂载「同步状态」按钮；<br>6) 底部固定操作栏：按状态与权限展示「重试履约」「标记人工已处置」「发起原路退款」 | FR-07, FR-08, FR-09, FR-10 |
| 运维操作弹窗 `Modal` | 新增 | 1) **重试履约弹窗**：说明将重新触发对应业务履约处理器，提供可选原因 `Textarea`；<br>2) **冲突处置弹窗**：必填 2~500 字处置说明 `Textarea`，明确提示「标记后将不再自动履约，请确认已完成线下处理」；<br>3) **原路退款弹窗**：展示可退上限、金额 `TextInput`（`inputMode="decimal"`，支持「填入全额」快捷按钮）、必填 2~200 字退款原因 `Textarea`、高危不可逆提示，提交按钮「确认发起原路退款」 | FR-08, FR-09 |

**状态与反馈**：
- 所有写操作提交期间按钮保持加载态防重复点击；成功用 `toast.success` 反馈并刷新抽屉与列表；失败在弹窗内用 `InlineCallout(danger)` 精准展示后端原因。

### UI-04：L2 共享组件 `Accordion` 与 `DatePicker / DateRange` 规格

**设计依据**：严格对齐 [component-catalog.md](../../../.agents/skills/lingshu-ui-ux/references/component-catalog.md) 与 [tokens.md](../../../.agents/skills/lingshu-ui-ux/references/tokens.md)。

| 组件 | 视觉与交互规格 | 键盘与可访问性 | 关联需求 |
|---|---|---|---|
| `Accordion` | 基于 WAI-ARIA Accordion 规范封装于 `@lingshu/ui`；项间使用水平 `hairline` 分隔；标题行左侧文本 + 右侧旋转 chevron 图标；展开/收起动效 ≤ 300ms 且遵循 `prefers-reduced-motion`；支持 `type="single"`（可配置 `collapsible`）与 `type="multiple"`。 | `Tab` 聚焦触发器，`Enter`/`Space` 展开收起，`ArrowUp`/`ArrowDown`/`Home`/`End` 在项间移动焦点；完整 `aria-expanded` / `aria-controls`。 | FR-01 |
| `DatePicker` / `DateRange` | 触发外壳与 `TextInput` 高度（`sm 28` / `md 32` / `lg 40`）、描边、聚焦光环完全一致；弹出日历面板使用 Radix `Popover` + `shadow-overlay` + `rounded-lg`；`DateRange` 支持起止日期选择、悬停预览区间高亮（`surface-selected`）、快捷区间按钮（近 7 天 / 近 30 天 / 本月）与清空按钮；日期展示使用 `Intl.DateTimeFormat` 与等宽数字。 | `Esc` 关闭面板并焦点回位触发器；支持键盘切换日期与月份；图标按钮均具 `aria-label`（如「上一月」「下一月」「清空日期」）。 | FR-01 |

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **正交双状态展示规则**：订单的 `paymentStatus` 与 `fulfillmentStatus` 严格正交独立展示，严禁前端自行合并成单一模糊状态；仅当支付为 `UNPAID` 且履约为 `PENDING` 时视为“待支付”主流程，但详情页仍完整呈现双状态。 | FR-03, FR-04, FR-06, FR-07 |
| BR-02 | **金额精度与微元换算铁律**：后端所有金额字段均为整数微元（`1 元 = 1,000,000 微元`，`1 分 = 10,000 微元`）。前端展示统一格式化为 `¥x.xx`（等宽数字 `tabular-nums`）；退款输入元转微元必须使用整数字符串解析（严禁 `Number(val) * 1000000` 导致浮点误差），校验金额 > 0、≤ 剩余可退金额且最小精度为 0.01 元（`10,000` 微元整倍）。 | FR-03, FR-04, FR-05, FR-09 |
| BR-03 | **订单超时判断规则**：待支付订单在 `expiresAt <= now` 时，前端视为已超时失效，禁止继续发起支付并引导刷新状态同步后端关单结果；倒计时基于服务端返回的 `expiresAt` 计算。 | FR-05 |
| BR-04 | **管理端异常处置前置条件（对齐 994 `order.rules.ts`）**：<br>- 仅 `paymentStatus === 'PAID' && fulfillmentStatus === 'FAILED'` 允许「重试履约」（严禁对 `PARTIAL_REFUNDED` / `REFUNDED` 补发）；<br>- 仅 `fulfillmentStatus === 'CONFLICT'` 允许「标记人工已处置」（`resolutionNote` 必填 2~500 字）；<br>- 对 `CONFLICT` / `FAILED` 异常单发起全额常规退款成功后，后端自动将履约状态收敛为 `MANUAL_RESOLVED`，前端刷新后应准确呈现。 | FR-08, FR-09 |
| BR-05 | **收银台轮询与主动查单节流规则**：<br>- 扫码展示期间前端每 3 秒轮询一次 `GET /merchant/orders/:orderId`，检测订单离开 `UNPAID` 状态、超时或弹窗关闭/页面卸载时立即停止轮询；<br>- 点击「我已支付，刷新状态」调用 `POST /sync-status`；若后端返回节流错误或冷却期内，展示明确冷却倒计时提示，不频繁报错弹窗。 | FR-05 |
| BR-06 | **幂等键管理规则**：<br>- 收银台每次点击“拉起支付 / 重新获取二维码 / 确认 0 元开通”生成新的客户端幂等键（`pay_ui_<orderId>_<uuid/timestamp>`）；同一按钮在请求进行中锁定不可连点；<br>- 管理端退款弹窗在同一次填写的参数下固定一个 `idempotencyKey`，参数（金额/交易单）变化或重新打开弹窗时重新生成，防止网络超时重试导致重复退款。 | FR-05, FR-09 |
| BR-07 | **常规退款与双付退款隔离规则**：<br>- 常规退款不传 `paymentTransactionId`（或传主成交 `paidTxId`），上限为 `payableAmountMicros - refundedAmountMicros`；<br>- 极端双付退款必须显式传入 `status === 'DUPLICATE_PAID'` 的 `paymentTransactionId`，上限为该笔多付交易单金额，且在 UI 明确提示“不影响主订单已支付与履约状态”。 | FR-09 |
| BR-08 | **日期区间筛选语义**：`createdFrom` 与 `createdTo` 均按包含边界过滤（`createdAt >= createdFrom` 且 `createdAt <= createdTo`）；前端仅传日期时统一转换为本地时区当日 `00:00:00.000` 与 `23:59:59.999` 的 ISO 8601 字符串提交后端，校验 `createdFrom <= createdTo`。 | FR-02, FR-03, FR-06 |
| BR-09 | **双端权限与冻结态隔离规则**：<br>- 商家端：`billing.view`（`tenant_owner` / `store_manager`）可查订单与同步状态；`billing.manage`（`tenant_owner` 独占）可支付与关单；`store_operator` 禁止访问；<br>- 商家租户状态：`FROZEN_READONLY`（欠费只读）放行支付与关单以支持续费解冻；`isFrozen = true`（平台风控冻结）拦截一切支付与关单写操作；<br>- 管理端：`admin.overview.read` / `admin.tenants.manage` 可查；`admin.orders.manage` / `admin.tenants.manage` 可写。 | FR-10 |
| BR-10 | **数据安全与脱敏规则**：前端与后端日志严禁打印敏感支付渠道原始凭据或完整鉴权 Token；商家端仅能访问当前租户订单，管理端跨租户接口严格走 `/api/v1/admin/*` 与 `*Platform` 存储路径。 | FR-02, FR-06 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **二维码本地离线渲染**：收银台微信 Native 支付二维码必须在浏览器端本地渲染（SVG/Canvas），严禁将 `codeUrl` 发送至第三方在线二维码生成服务。 | 静态检查源码与网络请求，零外部二维码图床请求。 |
| NFR-02 | **组件与样式工程门禁**：全仓必须通过 `pnpm check:constraints`（U1 零紫色、U2 零色值字面量、U3 零任意值、U4 `apps/*` 零颜色/字阶/圆角/阴影类与零原生表单控件、U5 新增 `@lingshu/ui` 组件已登记画廊 `registry.ts`）。 | CI / 本地执行 `pnpm check:constraints` 全绿。 |
| NFR-03 | **Web 可访问性与体验逐行审计**：新增与变更页面及组件必须通过 `.agents/skills/web-design-guidelines/references/command.md` 离线逐行审计，P0/P1 缺陷清零。 | 编码自检与代码评审输出 `file:line` 审计报告。 |
| NFR-04 | **动效与响应约束**：`Accordion`、`DateRange` 面板、`Drawer`、`Modal` 动效时长 ≤ 300ms 且尊重 `prefers-reduced-motion`；单文件 ≤ 300 行、单函数 ≤ 50 行、严禁 `any`。 | 静态检查与代码评审核验。 |
| NFR-05 | **测试覆盖要求**：后端日期筛选需补齐 PG 真库集成测试；`Accordion`、`DatePicker / DateRange` 需补齐组件交互与键盘单测；商家端收银台/订单页与管理端订单运维页需补齐核心流程与权限裁剪单测。 | `pnpm test` 与 `pnpm typecheck`、`pnpm build` 全部通过。 |

## 7. 范围与边界（Scope）

- **包含**：
  - `packages/ui` 新增 L2 组件 `Accordion`、`DatePicker` / `DateRange`，登记管理端画廊 `/ui-preview` 并同步更新 `component-catalog.md`（FR-01, FR-C03）。
  - `packages/db` + `apps/api` 为商家端与管理端 `GET /orders` 补齐 `createdFrom` / `createdTo` 日期区间筛选（FR-02）。
  - `apps/web-merchant` 新增 `/settings/orders` 订单与账单中心、详情抽屉，以及双形态通用收银台（`OrderCashierModal` + `/cashier/:orderId`）（FR-03, FR-04, FR-05, FR-10, FR-C01）。
  - `apps/web-admin` 新增 `/orders` 跨租户订单与退款运维工作台、详情排障抽屉、重试履约、冲突处置、常规/双付原路退款与退款状态同步（FR-06, FR-07, FR-08, FR-09, FR-10, FR-C02）。
- **不包含**：
  - 套餐选购、加油包购买、通讯充值选购下单页面与后端商业化编排 API（待下游商业化编排 Feature 建项后直接复用本需求沉淀的 `OrderCashierModal` / `/cashier/:orderId`）。
  - 积分中心资产总览、分桶明细、复式流水与管理端积分调账（归属 [991 独立积分中心双端前端工作台](../../991-credit-center-ui/BRIEF.md)）。
  - `Upload` L2 文件直传组件（归属 [987 企业实名认证（KYB）与通用文件直传双端前端工作台](../../987-kyb-verification-ui/BRIEF.md)）。
  - 微信 JSAPI 公众号内支付调起界面（当前 Web 端为桌面浏览器，优先承接 `WECHAT_NATIVE` 与 `ZERO_AMOUNT`；预留渠道扩展位）。
  - 电子发票开具与财务导出 Excel/CSV（后续财务需求独立规划）。
- **依赖**：
  - 依赖 [994 独立支付与订单中心](../../994-payment-order-center/BRIEF.md)（Phase: done，已就绪）。
  - 依赖 [986 AI-Native 视觉语言 v4](../../986-ui-visual-language-v4/BRIEF.md)（Phase: done，L1 组件与门禁已就绪）。
  - 复用 `apps/web-merchant` 已安装的 `qrcode`（`^1.5.4`）进行浏览器端本地二维码离线渲染，零新增第三方依赖。

## 8. 研发资源

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 后端路由契约 | [`apps/api/src/modules/order/merchant-order.routes.ts`](../../../apps/api/src/modules/order/merchant-order.routes.ts) | 商家端订单与支付接口真源（FR-02~05） | 已核验 |
| RES-02 | 后端路由契约 | [`apps/api/src/modules/order/admin-order.routes.ts`](../../../apps/api/src/modules/order/admin-order.routes.ts) | 管理端订单与退款接口真源（FR-02, FR-06~09） | 已核验 |
| RES-03 | 共享枚举真源 | [`packages/shared/src/enums.ts`](../../../packages/shared/src/enums.ts) | 订单/支付/退款状态与渠道枚举（BR-01~07） | 已核验 |
| RES-04 | 权限包真源 | [`packages/shared/src/permissions.ts`](../../../packages/shared/src/permissions.ts) | `billing.*` 与 `admin.orders.manage` 映射（FR-10） | 已核验 |
| RES-05 | 视觉设计真源 | [`docs/design/lingshu-design-v4.html`](../../../docs/design/lingshu-design-v4.html) | 全端视觉基准与组件样式参照（UI-01~04） | 已核验 |
| RES-06 | 组件目录真源 | [`.agents/skills/lingshu-ui-ux/references/component-catalog.md`](../../../.agents/skills/lingshu-ui-ux/references/component-catalog.md) | L1/L2 组件登记与画廊对齐（FR-01, FR-C03） | 已核验 |

### 最终文案

| 文案 ID | 位置/触发状态 | 最终文字 | 变量与格式规则 |
|---|---|---|---|
| COPY-01 | 商家端设置子导航 / 页头 | 标题：`订单与账单`；副标题：`查看企业消费订单、支付流水与退款记录，处理待支付账单。` | 静态文案 |
| COPY-02 | 商家端列表空态（无数据） | 标题：`暂无订单记录`；说明：`完成套餐开通或服务购买后，订单与账单将在此处展示。` | 静态文案 |
| COPY-03 | 商家端列表空态（筛选无结果） | 标题：`未找到匹配的订单`；说明：`可尝试调整支付状态、履约状态或日期范围后重试。`；按钮：`清空筛选` | 静态文案 |
| COPY-04 | 收银台微信扫码引导 | `请使用微信扫一扫完成支付`；倒计时：`请在 {mm:ss} 内完成支付`；等待态：`正在等待支付结果…` | `{mm:ss}` 等宽数字，不足两位补零 |
| COPY-05 | 收银台零元直通说明 | `优惠已全额抵扣，当前订单无需线上付款。`；主按钮：`确认 0 元开通` | 静态文案 |
| COPY-06 | 收银台关单确认弹窗 | 标题：`确认取消该订单？`；说明：`取消后订单将关闭且不可继续支付；如您已完成付款，系统将自动核验并保留付款记录。`；确认键：`确认取消订单` | 静态文案 |
| COPY-07 | 收银台店长只读提示 | `当前账号仅支持查看订单与刷新状态，如需支付或取消订单，请联系企业主理人操作。` | `store_manager` 访问 `/cashier/:orderId` |
| COPY-08 | 收银台风控冻结拦截 | `当前企业账号已冻结，暂不可发起支付或取消订单，请联系平台客服处理。` | `tenant.isFrozen === true` |
| COPY-09 | 管理端侧栏 / 页头 | 标题：`订单与退款`；副标题：`跨租户检索交易订单，处理履约异常、重复支付与原路退款。` | 静态文案 |
| COPY-10 | 管理端冲突处置弹窗 | 标题：`标记人工已处置`；说明：`标记后该订单将不再自动触发履约，请确认已完成线下核实或补偿处理。`；确认键：`确认标记已处置` | 必填 2~500 字说明 |
| COPY-11 | 管理端原路退款弹窗 | 常规标题：`发起原路退款`；双付标题：`退还重复支付款项`；双付说明：`仅对该笔重复支付交易单原路退款，不影响主订单的已支付状态与已开通权益。`；确认键：`确认发起原路退款` | 退款金额显示 `剩余可退 ¥{amount}` |

### 业务枚举与显示映射

| 枚举/字段 | 值 | 显示名 | StatusBadge 色相 / 规则 |
|---|---|---|---|
| `OrderPaymentStatus` | `UNPAID` | 待支付 | `orange`（主流程待处理） |
| `OrderPaymentStatus` | `PAID` | 已支付 | `green` |
| `OrderPaymentStatus` | `CLOSED` | 已关闭 | `gray` |
| `OrderPaymentStatus` | `PARTIAL_REFUNDED` | 部分退款 | `blue` |
| `OrderPaymentStatus` | `REFUNDED` | 已全额退款 | `gray` |
| `OrderFulfillmentStatus` | `PENDING` | 待履约 | `gray`（若已支付则提示“履约处理中”`blue`） |
| `OrderFulfillmentStatus` | `SUCCEEDED` | 已完成 | `green` |
| `OrderFulfillmentStatus` | `FAILED` | 履约失败 | `red` |
| `OrderFulfillmentStatus` | `CONFLICT` | 状态冲突 | `orange` |
| `OrderFulfillmentStatus` | `MANUAL_RESOLVED` | 已人工处置 | `teal` |
| `PaymentTxStatus` | `PENDING` | 支付中 | `blue` |
| `PaymentTxStatus` | `SUCCEEDED` | 支付成功 | `green` |
| `PaymentTxStatus` | `CLOSED` | 已关闭 | `gray` |
| `PaymentTxStatus` | `FAILED` | 支付失败 | `red` |
| `PaymentTxStatus` | `DUPLICATE_PAID` | 重复支付 | `red`（管理端高亮预警并附「退还多付款」操作） |
| `RefundOrderStatus` | `PENDING` | 退款处理中 | `blue`（管理端提供「同步状态」按钮） |
| `RefundOrderStatus` | `SUCCEEDED` | 退款成功 | `green` |
| `RefundOrderStatus` | `FAILED` | 退款失败 | `red` |
| `RefundOrderStatus` | `CLOSED` | 退款关闭 | `gray` |
| `PaymentChannelCode` | `WECHAT_NATIVE` | 微信扫码支付 | 商家端默认可用渠道 |
| `PaymentChannelCode` | `WECHAT_JSAPI` | 微信内支付 | 历史/外部流水只读展示 |
| `PaymentChannelCode` | `ZERO_AMOUNT` | 零元抵扣 | 0 元订单自动选用 |

## 9. 验收标准（Acceptance Criteria）

### AC-01：L2 组件 `Accordion` 与 `DatePicker / DateRange` 沉淀与画廊登记
**关联**：FR-01, FR-C03, UI-04, NFR-02, NFR-04
- **Given**：开发者在 `packages/ui` 新增 `Accordion`、`DatePicker`、`DateRange` 并启动管理端画廊 `/ui-preview`。
- **When**：在画廊中切换单选/多选展开、选择单个日期及起止日期区间、使用键盘 `Tab`/`Enter`/`Esc`/方向键操作。
- **Then**：组件视觉完全符合 v4 Token 规范（零紫色、等宽日期数字、动效 ≤ 300ms），键盘操作与焦点管理完整，且 `pnpm check:constraints` 的 U5 校验通过。
- **验证方式**：组件单元测试（含键盘交互）+ `pnpm check:constraints` + 画廊人工目视确认。

### AC-02：后端双端订单列表日期区间筛选
**关联**：FR-02, BR-08, NFR-05
- **Given**：PG 数据库中存在多个不同创建时间的租户订单。
- **When**：分别调用 `GET /api/v1/merchant/orders?createdFrom=...&createdTo=...` 与 `GET /api/v1/admin/orders?createdFrom=...&createdTo=...`；以及传入 `createdFrom > createdTo` 的非法区间。
- **Then**：合法区间精确返回闭区间内订单且不破坏多租户隔离；非法区间返回 `400 VALIDATION_FAILED`。
- **验证方式**：PG 真库集成测试覆盖合法区间、单边边界与非法区间反例。

### AC-03：商家端订单列表筛选、分页与详情抽屉
**关联**：FR-03, FR-04, FR-C01, UI-01, BR-01, BR-02
- **Given**：企业主理人登录商家端并进入 `/settings/orders`。
- **When**：按支付状态、履约状态、日期区间筛选，点击某订单打开详情抽屉并展开 `Accordion` 查看商品快照、支付流水与退款记录。
- **Then**：金额统一按整数微元格式化为 `¥x.xx` 等宽展示，正交双状态清晰分列，抽屉展示完整 1:N 支付与退款记录；无数据时呈现规范空态。
- **验证方式**：前端单测 + 真实联调验证。

### AC-04：商家端双形态收银台——微信扫码拉起、轮询、节流查单与重新拉起
**关联**：FR-05, UI-02, BR-03, BR-05, BR-06, NFR-01
- **Given**：存在一笔未过期的 `UNPAID` 订单（`payableAmountMicros > 0`），企业主理人分别从订单列表点击「去支付」（打开 `OrderCashierModal`）与直接访问 `/cashier/:orderId`。
- **When**：拉起微信支付获取 `codeUrl`；点击「我已支付，刷新状态」触发节流；点击「重新获取二维码」重新发起支付；随后后端支付回调将订单置为 `PAID`。
- **Then**：本地离线渲染二维码（无外部图床请求）；主动查单尊重节流冷却倒计时；重新拉起使用新 `idempotencyKey`；支付成功后轮询自动停止并收敛至已支付成功态；刷新 `/cashier/:orderId` 仍能准确恢复当前订单状态。
- **验证方式**：前端单测（覆盖弹窗/独立路由、轮询启停、节流态、换渠道重付）+ 联调验证。

### AC-05：商家端收银台——零元单直通与主动关单
**关联**：FR-05, UI-02, BR-06
- **Given**：分别存在一笔 `payableAmountMicros === 0` 的待支付订单与一笔常规 `UNPAID` 订单。
- **When**：对零元单点击「确认 0 元开通」；对常规单点击「取消订单」填写原因并在 `AlertDialog` 确认。
- **Then**：零元单经 `channelCode: 'ZERO_AMOUNT'` 一步直通并展示成功态；常规单调用 `/close` 后立即转为 `CLOSED` 并展示关闭原因，不再允许发起支付。
- **验证方式**：前端单测 + 真实后端联调。

### AC-06：商家端角色权限裁剪与冻结态优雅降级
**关联**：FR-10, BR-09
- **Given**：分别以 `store_manager`、`store_operator`、欠费只读态（`FROZEN_READONLY`）的 `tenant_owner`、风控冻结态（`isFrozen = true`）的 `tenant_owner` 登录商家端。
- **When**：访问 `/settings/orders` 与 `/cashier/:orderId`。
- **Then**：`store_manager` 可看订单与刷新状态但不可支付/关单；`store_operator` 拦截为 403；`FROZEN_READONLY` 老板放行支付与关单；`isFrozen = true` 老板展示冻结告警且禁用写按钮。
- **验证方式**：前端权限与状态矩阵单元测试。

### AC-07：管理端跨租户订单检索与异常快捷视图
**关联**：FR-06, FR-07, FR-C02, UI-03, BR-01
- **Given**：平台管理员进入 `/orders`。
- **When**：切换「全部订单 / 履约异常待处理 / 极端双付待退」快捷视图，并组合租户 ID、订单号、外部交易号、日期区间检索，打开订单详情抽屉。
- **Then**：快捷视图与筛选条件准确联动后端参数，抽屉完整呈现价格三元组、`Accordion` 快照、1:N 支付流水（明确高亮 `DUPLICATE_PAID`）与 1:N 退款记录。
- **验证方式**：前端单测 + 联调验证。

### AC-08：管理端异常单重试履约与冲突人工处置
**关联**：FR-08, UI-03, BR-04
- **Given**：管理端存在 `PAID + FAILED` 订单与 `CONFLICT` 订单，管理员拥有 `admin.orders.manage` 权限。
- **When**：对 `PAID + FAILED` 订单点击「重试履约」；对 `CONFLICT` 订单填写 2~500 字处置说明点击「标记人工已处置」；检查 `REFUNDED` 订单是否出现重试按钮。
- **Then**：重试与处置均正确调用接口并刷新状态；说明不足 2 字前端表单拦截；已退款订单不展示重试履约入口。
- **验证方式**：前端单测 + 真实后端联调。

### AC-09：管理端常规原路退款、极端双付专属退款与状态同步
**关联**：FR-09, UI-03, BR-02, BR-04, BR-06, BR-07
- **Given**：存在已支付常规订单（含可部分退款场景）、存在含 `DUPLICATE_PAID` 流水的订单、存在 `PENDING` 退款单。
- **When**：发起部分/全额常规退款；点击双付流水行内「退还多付款」；点击 `PENDING` 退款行内「同步状态」；尝试输入超过可退上限或三位小数的金额。
- **Then**：非法金额在前端被拦截，合法金额按整数微元精确提交；双付退款正确携带目标 `paymentTransactionId` 并提示不影响主订单；同步状态刷新退款结果；对 `CONFLICT`/`FAILED` 全额退款成功后界面同步更新为 `REFUNDED` + `MANUAL_RESOLVED`。
- **验证方式**：前端单测（含金额微元转换边界测试）+ 真实后端联调。

### AC-10：管理端读/写权限隔离
**关联**：FR-10, BR-09
- **Given**：仅拥有 `admin.overview.read`（无 `admin.orders.manage` / `admin.tenants.manage`）的管理端账号访问 `/orders`。
- **When**：浏览订单列表并打开订单详情抽屉。
- **Then**：可正常检索和查看详情，但「重试履约」「标记人工已处置」「发起原路退款」「退还多付款」「同步状态」写操作按钮全部隐藏。
- **验证方式**：前端权限单测。

### AC-11：全仓 UI 视觉门禁与可访问性逐行审计
**关联**：NFR-02, NFR-03, NFR-04
- **Given**：992 全部前后端代码开发完成。
- **When**：运行 `pnpm check:constraints`、`pnpm typecheck`、`pnpm test`、`pnpm build`，并按 `.agents/skills/web-design-guidelines/references/command.md` 执行离线逐行审计。
- **Then**：所有自动化门禁与构建测试全绿；`web-design-guidelines` 审计报告 P0/P1 缺陷清零。
- **验证方式**：终端命令输出证据 + 离线逐行审计清单。

## 待确认事项

无（范围收敛、双端导航归属、收银台双形态与 L2 组件沉淀范围均已于 2026-12-04 确认并写入正文）。

## 变更记录

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-04 | 初版 PRD 创建（基于 992 BRIEF 与 2026-12-04 需求讨论确认结果：收敛为纯 994 双端闭环 + 后端日期筛选补齐 + `Accordion`/`DateRange` L2 沉淀） | 全文 |
