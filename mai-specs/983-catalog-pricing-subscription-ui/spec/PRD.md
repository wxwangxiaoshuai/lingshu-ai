# PRD：商品目录、计价引擎与订阅中心双端前端工作台（商业模式 v2）

> 状态：评审中 | 负责人：wangxing | Profile：`standard` | 模板：`mai-specs/_templates/PRD.tmpl.md` | 有效需求来源：本文档（承接 985、984 与 982 商业模式 v2 底座及已确认交互决策）

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：
  - 982 商业模式 v2 底座重构已验收结项，平台商业化正式定稿为**“雇佣 AI 增长小队”极简订阅 + 真人/门店/桌面/自媒体全免费（零月付 Add-on）+ 统一能量点弹性消耗 + 独立通讯余额边界**。
  - 后端现已就绪 `TRIAL / LITE / PRO / ENTERPRISE` 四档目录、`LITE` 首月转正特惠 `¥99`（含升档实付残值防套利）、`PRO/ENTERPRISE` 算力加油包 85 折/定制折扣、正式订阅月赠能量点 50% 单周期结转、大客户 `CONTACT_SALES` 价格脱敏与人工定制覆写，以及 7 条计量规则与 4 类守护任务，但双端前端尚未承接。
  - 商家端需要以有温度、去 ERP 化的视觉表达呈现“雇佣 AI 增长小队”心智，消除传统 SaaS 的“人头税/门店税”压迫感；管理端需要激活 `/billing` 双 Tab 工作台，并在 `/tenants` 与 `/orders` 打通大客户定制开通、延期与商业退款闭环。
- **目标**：在不新增任何一级导航菜单的前提下，交付双端商业化完整闭环：
  1. **商家端**：在 `/settings/billing` 顶部融合去 ERP 化的「AI 增长小队与权益卡」，下方保留 991 双账本并补齐「50% 月赠结转桶」视觉标识；选购抽屉默认选中月付（首屏放大 `LITE` 首月 `¥99` 特惠）并做好年付 `8 折 · 赠 1 月` 醒目引导；支持体验包、正式套餐、途中升档补差、主套餐续费、无损预约降级、加油包按档位折扣下单与 `ENTERPRISE` 专属顾问联系弹窗，直连 992 通用收银台。
  2. **管理端**：激活 `/billing` 双 Tab 工作台（「商品目录 SKU」3 类商品含大客户内部默认指导价与首月特惠、「计量与计价规则」7 条规则与改价前毛利试算 + 4 项受控周期任务）；`/tenants` 租户详情新增「订阅与权益」Tab（含大客户合同价与权益覆写人工开通、人工延期）；`/orders` 订单详情抽屉原位升级商业退款向导（兼容双付退还分流）。
- **成功指标**：
  - 商家端自助选购/升级/续费/买加油包从点击到唤起收银台 ≤ 3 步，报价与实付金额 100% 精确一致（零浮点误差）。
  - `ENTERPRISE` 内部默认指导价在商家端界面与网络响应中 0 泄露；降级与团队扩张全程传递“门店与员工全免费、降级零损伤”心智。
  - 双端 UI 100% 通过 `pnpm check:constraints`（U1–U5）与 `web-design-guidelines` 离线逐行审计（P0/P1 缺陷清零）。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 企业主理人（`tenant_owner`） | 新注册（`INACTIVE`）或体验中（`TRIAL`）进入「订阅与账本」 | 作为企业主理人，我希望清晰对比 ¥9.9 面试体验礼包、轻量获客组（首月特惠 ¥99）、全能增长小队与企业定制版，默认看月付低门槛价格的同时一眼看懂年付 8 折加赠 1 月的划算度，并顺畅完成支付开通。 | FR-01, FR-02, FR-03 |
| US-02 | 企业主理人（`tenant_owner`） | 正式订阅生效中需要扩容算力、升级或调整方案 | 作为企业主理人，我希望直观看到当前在编 AI 员工、月赠与结转能量点、免费素材空间、并发与加油包折扣，自助完成途中升档补差、主套餐续费、按档位折扣买加油包或无损预约降级，且明确知道门店和员工账号永远免费不受影响。 | FR-01, FR-03, FR-04, FR-05, FR-06, FR-C01 |
| US-03 | 企业主理人（`tenant_owner`） | 订阅处于体验临期、宽限期或只读冻结 | 作为企业主理人，我希望在页面顶部看到温和清晰的提醒并一键直达续费或升级，宽限期内也可正常补买加油包，业务零数据丢失地迅速恢复。 | FR-05, FR-07 |
| US-04 | 大客户主理人（`ENTERPRISE`）或店长/运营 | 查看当前定制权益或无下单权限角色查看订阅 | 作为大客户主理人，我希望在商家端清晰查看专属定制权益并自助按定制折扣购买加油包，续约或调配时一键联系专属顾问；作为店长，我希望只读查看当前 AI 小队与权益并知道由企业主理人办理变更。 | FR-01, FR-02, FR-03 |
| US-05 | 平台定价管理员（`admin.pricing.manage`） | 调整套餐定价、首月特惠、大客户内部指导价或计量计价规则 | 作为定价管理员，我希望在「订阅与计费」页可视化维护 3 类 SKU 与 7 条双轨计价规则，改价前实时试算高低谷毛利率并查看历史版本快照，避免毛利倒挂。 | FR-08, FR-09, FR-10, FR-11 |
| US-06 | 平台大客运营/财务（`admin.billing.adjust`） | 大客户线下签约定制开通、商务赠期或运维周期补偿 | 作为大客运营，我希望在租户详情「订阅与权益」Tab 查看订阅、发分排期与退款记录，常规套餐极简开通、大客户自动展开合同实收价与权益覆写表单，并能在「订阅与计费」右上角手工触发 4 类幂等周期任务（含 50% 月赠结转）。 | FR-12, FR-13, FR-15 |
| US-07 | 平台客服/订单运营（`admin.orders.manage`） | 处理商业订阅/体验包/加油包退款或客诉折让 | 作为订单运营，我希望在「订单与退款」详情抽屉对商业单主支付流水执行退款试算与提交，清晰区分标准撤销退款（连带回收未用结转桶）与客诉折让，且不影响多付款流水的原路退还。 | FR-14, FR-C02 |

## 3. 总体业务流程

### BF-01：商家端雇佣 AI 增长小队、升级续费与加油包支付闭环

**参与者与起止**：企业主理人从 `/settings/billing` 或全局 `TopBanner` 发起，至 992 `OrderCashierModal` 支付完成并自动刷新订阅权益与双账本结束。

```mermaid
flowchart LR
    A[进入 /settings/billing 或点击 TopBanner] --> B[查看 AI 增长小队与权益卡]
    B --> C{选择业务动作}
    C -->|雇佣新方案 / 面试体验包| D[默认月付视图 + 年付8折引导<br/>选 LITE/PRO 或体验包]
    C -->|了解企业定制版| E[弹出专属顾问联系卡<br/>扫码/电话 + 一键复制企业信息]
    C -->|途中升级| F[选更高档位或更长周期<br/>按实付残值折算补差]
    C -->|续费主套餐| G[选续费周期与目标档位]
    C -->|购买能量点加油包| H[选阶梯包与数量<br/>PRO/大客户自动85折或定制折]
    D & F & G & H --> I[实时调用 quotes/* 获取精准报价]
    I --> J[确认明细并点击去支付]
    J --> K[生成幂等键调用 orders/* 建单]
    K --> L[原位唤起 OrderCashierModal 收银台]
    L --> M{支付结果}
    M -->|支付成功 / 零元直通| N[关闭收银台并刷新订阅态与积分账本]
    M -->|取消 / 待支付| O[保留订单并提示前往订单中心继续支付]
```

**流程说明**：支持在 `FROZEN_READONLY` 状态下执行新购与主套餐续费自救；`ACTIVE` / `PENDING_DOWNGRADE` / `GRACE_PERIOD` 状态下（含 `ENTERPRISE` 在期租户）均支持自助购买加油包；每次切换周期、方案或数量时实时重算报价，确保原价、首月特惠/档位折扣/实付残值抵扣与应付总额完全透明。

### BF-02：管理端 SKU 目录、双轨计价规则与毛利试算闭环

**参与者与起止**：定价管理员进入管理端 `/billing`（「订阅与计费」），完成 3 类 SKU 或 7 条计价规则的新建/编辑/毛利试算/上下架与版本追溯。

```mermaid
flowchart LR
    A[进入管理端 /billing] --> B{切换页内 Tab}
    B -->|商品目录 SKU| C[按分类/状态/关键词筛选 3 类 SKU]
    C --> D[新建或编辑 SKU 抽屉<br/>含销售渠道/首月特惠/v2权益载荷]
    C --> E[查看不可变历史版本快照抽屉]
    C --> F[上下架或归档状态切换]
    B -->|计量与计价规则| G[按模式/状态/关键词筛选 7 条规则]
    G --> H[编辑成本与扣分策略抽屉]
    H --> I[联动毛利试算区: simulate-margin]
    I --> J{毛利是否低于红线}
    J -->|触发红线预警| K[展示高峰/低谷毛利告警，调整参数]
    J -->|毛利健康| L[填写变更备注并保存生效]
    K --> H
```

**流程说明**：SKU 与计价规则每次保存均递增版本号并归档不可变快照；`PLAN_ENTERPRISE` 在管理端清晰标注为“内部默认指导价（商家端不可见）”；计价规则支持改价前以 `draftRule` 实时试算毛利率。

### BF-03：管理端大客户定制开通/延期与商业退款闭环

**参与者与起止**：大客运营在 `/tenants` 租户详情「订阅与权益」Tab 执行线下开通或人工延期；订单运营在 `/orders` 商业订单详情抽屉执行商业退款。

```mermaid
flowchart LR
    A[管理端 /tenants 打开租户详情抽屉] --> B[切至「订阅与权益」Tab]
    B --> C{运维动作}
    C -->|线下开通| D[选套餐与周期<br/>选 ENTERPRISE 自动展开合同价与权益覆写]
    C -->|人工延期| E[填延期天数/凭据号/原因]
    D & E --> F[提交并刷新订阅态、权益与发分排期]
    G[管理端 /orders 打开商业订单详情抽屉] --> H[主支付流水点击「发起退款」]
    H --> I[选标准撤销或客诉折让，调用 refunds/preview 试算]
    I --> J[核对可退上限、消耗比例与权益/结转桶回滚影响]
    J --> K[填写退款金额与原因并确认提交]
    K --> L[刷新订单与退款状态]
```

**流程说明**：商业模式 v2 已移除月付 Add-on，商业退款不再触发旧版门店/成员超限阻断门禁；`STANDARD_REVOKE` 同步回收原订单关联的未用月赠桶与衍生结转桶，`GOODWILL_ALLOWANCE` 仅原路退款不回收任何权益与积分；`DUPLICATE_PAID` 多付款流水继续走 994 双付专属原路退还。

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 商家端用户进入 `/settings/billing`（需 `billing.view`） | 当前租户会话 | 在 991 双账本上方渲染有温度、去 ERP 化的「当前 AI 增长小队与权益卡」，调用 `GET /api/v1/merchant/subscriptions/current` 展示：<br>1）**顶部状态栏**：当前小队名称（面试体验版 / 轻量获客组 / 全能增长小队 / 企业定制版）、语义状态徽标、计费周期与有效期/剩余天数，以及按状态、档位与权限裁剪的动作按钮组；<br>2）**在编 AI 员工区**：清晰展示当前已就位的 AI 员工标签组（如总管家、获客官、GEO 专员、企微客服等）；当 `allowTempHire === true`（如 `LITE`）时，在旁以柔和提示说明“需要评论截流、AI 外呼等高阶能力时，可直接按次临时雇佣（20 点/次），无需升级整套方案”；<br>3）**核心权益指标区**：以 4 项清爽等宽指标呈现「月赠能量点（含 50% 结转说明）」「免费素材空间（`freeStorageGb` GB，附超额按天灵活抵扣说明）」「云端并发上限（`cloudConcurrencyLimit` 路并行）」「能量点加油包权益（如 `PRO` 享 85 折 / `ENTERPRISE` 享定制折扣）」；<br>4）**全免费安心底栏**：以一行克制温暖的说明告知“您的门店、员工账号、桌面端与社媒绑定全部免费，团队扩张无额外费用”，**不渲染门店/子账号配额进度条**；<br>5）若处于 `PENDING_DOWNGRADE`，底部展示预约切换提示条与「取消预约」按钮；若为 `ENTERPRISE` 在期租户，仅保留「购买加油包」自助按钮，其余变更引导「联系专属顾问」；非 `billing.manage` 角色隐藏所有交易按钮并展示 `COPY-04`。 | 首屏直观传达“雇佣 AI 增长小队”价值与温度，彻底消除 ERP 人头税压迫感。 | US-01, US-02, US-04 |
| FR-02 | 企业主理人点击「雇佣 AI 小队」「切换方案」或「查看全部方案」 | 计费周期切换（默认 `MONTHLY`，支持 `QUARTERLY` / `YEARLY`） | 打开定价选购大抽屉，调用 `GET /api/v1/merchant/catalog/skus`：<br>1）**默认月付 + 年付醒目引导**：周期切换 `SegmentedControl` **默认选中「按月付费」**，在「按季付费」标注 `9 折`，在「按年付费」上以醒目青绿/品牌蓝徽标标注 **`8 折 · 赠 1 月`**，下方或卡片旁给出直观省钱提示（如“切换年付立省 ¥xxx，额外再赠 1 个月能量点”）；<br>2）**面试体验礼包横条**：当 `status === 'INACTIVE' && !hasEverSubscribedFormal` 时，在方案区上方展示精致的「¥9.9 面试体验礼包」入口（立得 5,000 能量点 · 30 天有效 · 面试 1 名 AI 员工）；点击选中调用报价时由后端做完整资格校验，若超过注册 30 天或曾购买过体验包，原位温和提示原因并自动引导选择「轻量获客组（首月特惠 ¥99）」；<br>3）**三档正式小队并排对比**：按 `sortOrder` 展示 `LITE`（轻量获客组）、`PRO`（全能增长小队，推荐高亮）与 `ENTERPRISE`（企业定制版）：<br>   - `LITE` 在月付且命中首月特惠资格时，高亮展示 **「首月转正特惠 ¥99」** + 划线原价 `¥199/月` + 轻注“次月按 ¥199/月 续费 · 每企业限享 1 次”；<br>   - `PRO` 清晰突出全员 AI 员工、55,000 点/月（享 50% 结转）、100 GB 免费素材空间、10 路并发与 **加油包 85 折**；<br>   - `ENTERPRISE`（`purchaseChannel === 'CONTACT_SALES'`）价格位显示 **「定制报价」**（严禁展示或传输内部指导价），展示默认定制能力亮点，底部按钮为 **「联系专属顾问」**；<br>4）点击「联系专属顾问」弹出精简信息弹窗：展示专属顾问企业微信二维码占位/真源图、咨询电话与工作时间，并提供 **「一键复制企业信息」**（复制当前企业名称 + 租户 ID，toast 反馈已复制），方便发给顾问快速建单。 | 兼顾首月 ¥99 低门槛破冰与年付高转化引导，大客户入口专业体面且零价格泄露。 | US-01, US-04 |
| FR-03 | 企业主理人在定价选购抽屉下单体验包/正式套餐，或在加油包抽屉购买能量点加油包 | `skuCode`、`billingCycle`（套餐）、`quantity`（加油包，1–100） | 1）实时调用 `POST /api/v1/merchant/subscriptions/quotes/purchase` 展示透明费用明细：商品原价、周期优惠 / 首月转正特惠（`isFirstMonthPromo` 时显式标注） / 档位折扣（`PRO` 85 折或 `ENTERPRISE` 定制折扣）、应付总额、预计到账能量点与有效期（加油包 12 个月有效）；<br>2）点击「确认并去支付」生成唯一 `idempotencyKey` 调用 `POST /api/v1/merchant/subscriptions/orders/purchase`，拿到 `orderId` 后原位唤起 992 `OrderCashierModal`；<br>3）支付成功后自动关闭收银台并静默刷新当前订阅态、991 积分桶与顶栏摘要；<br>4）加油包支持 `ACTIVE`、`PENDING_DOWNGRADE` 与 **`GRACE_PERIOD`**（含 `ENTERPRISE` 在期租户）购买；`INACTIVE`、`TRIAL`、`FROZEN_READONLY` 禁用加油包下单并展示 `COPY-05`。 | 完成体验包、首月特惠套餐、正式套餐及折扣加油包的精准报价与收银台支付闭环。 | US-01, US-02, US-04 |
| FR-04 | 正式订阅（`ACTIVE` / `PENDING_DOWNGRADE` 且非 `ENTERPRISE`）主理人点击「升级方案」 | 目标更高档位 `targetSkuCode` 及/或更长 `targetBillingCycle` | 打开升级抽屉，仅允许选择同周期更高档位（如 `LITE → PRO`）或短周期升长周期（如 `LITE` 月付 → 季付/年付；严禁选 `ENTERPRISE` 自助升档、禁止反向降档或长变短）；实时调用 `POST /api/v1/merchant/subscriptions/quotes/upgrade` 拆解：新方案折算价、当前周期实付残值抵扣（若当前周期为首月 ¥99 特惠，明确附注“按当前周期实付金额 ¥99 折算剩余残值”）、应付补差金额、立即补发的能量点差额与年付赠分差额；确认后调用 `POST /api/v1/merchant/subscriptions/orders/upgrade` 并唤起收银台（补差 0 元自动走零元直通）。 | 补差与赠分差额透明可预期，首月特惠实付折算口径清晰无误解。 | US-02 |
| FR-05 | 正式订阅（`LITE`/`PRO`）在期、宽限期或只读冻结主理人点击「立即续费」或「立即续费恢复」 | 续费周期 `billingCycle`（默认当前周期，并突出年付 8 折引导）、可选目标套餐 `targetPlanCode`（仅 `SELF_SERVE` 正式档位） | 打开极简主套餐续费抽屉（零 Add-on 勾选），实时调用 `POST /api/v1/merchant/subscriptions/quotes/renewal` 展示续费方案、周期原价、周期优惠、应付总额、续费后新有效期及预计月赠能量点（续费不触发首月特惠）；确认后调用 `POST /api/v1/merchant/subscriptions/orders/renewal` 并唤起 992 收银台；宽限期与冻结态支付成功后立即恢复 `ACTIVE`。<br>**体验到期冻结分流**：若处于 `FROZEN_READONLY` 且当前为 `TRIAL`（体验期满冻结），不走续费接口，点击「升级正式方案」直接打开定价选购抽屉走 `purchase` 新购正式套餐。 | 续费流程一步到位，体验冻结与正式冻结分流准确无误。 | US-02, US-03 |
| FR-06 | `PRO` 在期主理人点击「预约降级」或已预约状态点击「取消预约」 | `targetPlanCode`（`LITE`） | 打开预约降级弹窗，对比当前「全能增长小队」与下周期「轻量获客组」的权益差异（高阶 AI 员工转为按次临时雇佣、月赠点 55,000 → 15,000、免费素材空间 100 GB → 20 GB、并发 10 → 3、加油包恢复原价），并以温和的蓝色 `InlineCallout` 展示 `COPY-06`（**明确承诺：您的门店、员工账号、桌面端与全部历史数据均不受任何影响，零冻结、零删除**；若素材超 20 GB 仅按天从能量点灵活抵扣或随时清理）；确认后调用 `POST /api/v1/merchant/subscriptions/downgrade`；已预约状态支持点击「取消预约」经二次确认调用 `DELETE /api/v1/merchant/subscriptions/downgrade`。 | 降级无损心智清晰传达，无焦虑感且随时可撤销预约。 | US-02 |
| FR-07 | 商家端任意受保护页面加载且订阅处于 `TRIAL`（剩余 ≤ 7 天）、`GRACE_PERIOD` 或 `FROZEN_READONLY` | 当前租户订阅状态（由商家端全局壳层轻量拉取 `GET /api/v1/merchant/subscriptions/current` 并共享状态） | 在全站主工作区顶部 `TopBanner` 槽位展示单行柔和状态提示：<br>1）**体验期临期（`TRIAL` ≤ 7 天）**：当前会话内可手动关闭，右侧按钮「升级正式方案」直达 `/settings/billing` 并展开定价选购抽屉；<br>2）**宽限期（`GRACE_PERIOD`）**：常驻不可关闭，带剩余宽限天数，自助方案按钮「立即续费」展开续费抽屉，`ENTERPRISE` 按钮「联系专属顾问」弹出顾问联系卡；<br>3）**只读冻结（`FROZEN_READONLY`）**：常驻不可关闭，说明历史数据安全保留；其中 `TRIAL` 冻结态按钮为「升级正式方案」（直开定价选购抽屉走 `purchase`），`LITE`/`PRO` 冻结态按钮为「立即续费恢复」（直开续费抽屉走 `renewal`），`ENTERPRISE` 冻结态为「联系专属顾问」；<br>4）**容错与同步**：无 `billing.view` 权限角色静默不弹错误提示；在 `/settings/billing` 完成支付后立即刷新全局共享状态使 `TopBanner` 实时消失。 | 异常状态全站可见、分流精准、支付后实时消除，无压迫式弹窗打断。 | US-03 |
| FR-08 | 管理端定价管理员进入 `/billing`（「订阅与计费」，需 `admin.pricing.manage`） | 分类（`PLAN` / `TRIAL_PACK` / `CREDIT_PACK`）、状态、关键词（`keyword`）、分页 | 激活 `/billing` 双 Tab 工作台（「商品目录 SKU」与「计量与计价规则」）；在「商品目录 SKU」Tab 调用 `GET /api/v1/admin/catalog/skus`（后端只读扩展可选 `keyword` 参数）展示编码、名称、分类、销售渠道（自助购买 / 联系销售）、关联档位、基准月价/内部指导价（对 `CONTACT_SALES` 标注「内部指导价 · 商家不可见」）、当前版本、状态与更新时间；支持「新建商品」与点击行编辑抽屉（`POST/PUT /api/v1/admin/catalog/skus`），动态配置：`purchaseChannel`、`cycleDiscounts`（含 `firstMonthPromoPriceMicros` 首月特惠价、季/年折扣与年付赠月）、v2 权益载荷（`monthlyGrantPoints` / `grantPoints` / `validDays` / `freeStorageGb` / `cloudConcurrencyLimit` / `creditPackDiscountBps` / `carryoverRateBps` / `allowTempHire` / 4 项防滥用软上限）、资格规则与变更备注。 | 运营可完整维护商业模式 v2 全部 3 类 SKU 属性与大客户内部指导价。 | US-05 |
| FR-09 | 管理端定价管理员在 SKU 列表切换状态或查看版本历史 | 目标状态（`DRAFT`/`ACTIVE`/`ARCHIVED`）、变更备注 | 支持上架、下架/归档（`PATCH /api/v1/admin/catalog/skus/:skuCode/status`，带影响说明的 `AlertDialog` 二次确认，同 `planCode` 唯一 `ACTIVE` 冲突时原位反馈后端错误）；支持打开「版本历史」抽屉（`GET .../versions` 与 `.../versions/:version`）倒序查看不可变快照与变更备注。 | 状态变更受控防误操作，历史定价与配置完整可追溯。 | US-05 |
| FR-10 | 管理端定价管理员切至 `/billing`「计量与计价规则」Tab | 模式、状态、关键词（`keyword`）、规则编辑表单 | 调用 `GET /api/v1/admin/pricing/meters`（后端只读扩展可选 `keyword` 参数）展示全部 7 条预置及自定义规则（含新增 `kb.ingest`、`storage.overage`、`agent.temp_hire`）的规则键、名称、计费模式、扣分策略、失败免扣标识、当前版本与状态；新建/编辑抽屉（`POST/PUT /api/v1/admin/pricing/meters`）按 `LLM_TOKEN`/`FLAT_UNIT` 与 `COST_MARKUP`/`FIXED_POINTS` 动态渲染表单，档位折扣映射键对齐 `TRIAL/LITE/PRO/ENTERPRISE`；支持状态切换与版本历史快照抽屉。 | 完整可视化维护双轨计量规则与业务扩展点位单价，前端同步校验时区、峰谷时间与必填项。 | US-05 |
| FR-11 | 管理端定价管理员在计价规则抽屉或操作区触发「毛利试算」 | 草稿参数 `draftRule`（或已有 `meterKey`）、典型用量 `sampleUsage`、单点面值、毛利红线（默认 50%）、可选档位（`TRIAL/LITE/PRO/ENTERPRISE`） | 宽屏抽屉内右侧联动「改价前毛利试算」面板（支持填入预设典型用量，如 10k 输入 / 2k 输出或单次调用），点击「运行试算」调用 `POST /api/v1/admin/pricing/simulate-margin`，并排展示高峰/低谷（或单轨）的进价成本、扣减能量点、预估收入与毛利率；低于红线时醒目展示 `COPY-07`。 | 改价前即时量化毛利与红利倒挂风险，无需先保存再验证。 | US-05 |
| FR-12 | 管理端运营在 `/tenants` 打开租户详情抽屉并切至「订阅与权益」Tab（需 `admin.tenants.manage`） | `tenantId` | 调用 `GET /api/v1/admin/subscriptions/:tenantId`（后端只读扩展追加 `creditSchedules` 与 `refundRecords`）展示：当前订阅状态、小队档位（若存在大客户定制覆写则展示「已定制覆写」徽标与合同实收金额）、生效起止与宽限/冻结时间、预约降级信息、在编 AI 员工清单与核心权益（月赠点/结转率/免费空间/并发/加油包折扣/防滥用软上限）、按月发分排期表及历史商业退款记录表（含直达 `/orders` 对应订单详情的快捷链接）。 | 运营在同一租户抽屉即可穿透查看基本信息、算力积分、订阅定制权益、发分排期与退款记录全貌。 | US-06 |
| FR-13 | 拥有 `admin.billing.adjust` 权限的管理员在租户详情「订阅与权益」Tab 点击「线下开通」或「人工延期」 | 线下开通：`skuCode`、`billingCycle`、凭据号、原因、可选 `customContractAmountMicros` 与 `customEntitlementsOverride`；人工延期：`extendDays`（1–365）、凭据号、原因 | 1）**线下开通 Modal**：选择正式套餐（`LITE` / `PRO` / `ENTERPRISE`）与周期、填写对公凭据号与原因；**常规套餐（`LITE`/`PRO`）默认保持极简视图**，底部提供折叠开关「自定义合同价与权益覆写」；**当选择 `PLAN_ENTERPRISE` 时自动展开**合同实收金额（附注内部默认指导价参考）与分组权益覆写区（月赠能量点、免费素材空间、云端并发、加油包折扣、月赠结转比例、在编 AI 员工多选、4 项防滥用软上限），默认预填该档位基线值，提交时仅携带实际修改的覆写字段并附唯一 `idempotencyKey` 调用 `POST /api/v1/admin/subscriptions/:tenantId/manual-activate`；<br>2）**人工延期 Modal**：输入延期天数、凭据号与原因，带 `idempotencyKey` 调用 `manual-extend`；<br>3）成功后 toast 反馈并自动刷新租户订阅详情与算力积分 Tab。 | 常规线下开通 10 秒完成，大客户按合同定制覆写直观受控、零误改全局目录。 | US-06 |
| FR-14 | 拥有 `admin.orders.manage` 权限的管理员在 `/orders` 打开商业订单（`bizDomain === 'subscription'`）详情抽屉，点击主支付流水（`SUCCEEDED` 且 `tx.id === order.paidTxId`）的「发起退款」 | `orderId`、退款模式（`STANDARD_REVOKE` / `GOODWILL_ALLOWANCE`）、退款金额、原因 | 原位升级 992 订单详情抽屉退款流程：商业单主支付流水自动切换至「商业退款向导」；进入及切换模式时调用 `POST /api/v1/admin/subscriptions/refunds/preview`，基于接口返回的 `allowed`、`maxRefundableMicros`、`willRevokeEntitlements`、`willRevokeCredits` 及订单实付/已退金额展示可退上限与回滚影响（`STANDARD_REVOKE` 明确说明将按策略回滚订阅态与未用赠分及衍生结转桶；当 `allowed === false` 即标准可退上限为 ¥0 时禁用提交并提示“服务期已满或能量点已耗尽，如属客诉场景可切换「客诉折让」”；`GOODWILL_ALLOWANCE` 高亮 `COPY-09` 说明仅退还金额不回收权益与能量点）；输入金额（≤ 上限）与原因后带 `idempotencyKey` 调用 `POST /api/v1/admin/subscriptions/refunds`。**重要分流**：同一商业订单的 `DUPLICATE_PAID` 多付款流水「退还多付款」及非商业订单退款必须继续走 994 原有通道，零误回滚。 | 商业单主退款强走 984 逆向回滚引擎（含结转桶连带回收），双付退还零误伤正常权益。 | US-07 |
| FR-15 | 拥有 `admin.billing.adjust` 权限的管理员在管理端 `/billing` 右上角点击「执行周期任务」 | 任务类型：`monthly_grant`（按月发放赠分）/ `credit_carryover`（月赠能量点 50% 结转）/ `downgrade_switch`（预约降级无损切换）/ `lifecycle_expiry`（到期与宽限流转） | 打开轻量二次确认弹窗，说明所选任务的幂等执行范围与影响；确认后调用 `POST /api/v1/admin/subscriptions/jobs/run` 并以结构化摘要反馈本次扫描与处理条数。 | 为运维与测试验收提供覆盖全部 4 类守护任务的受控手工补偿入口。 | US-06 |
| FR-16 | 拥有 `admin.billing.adjust` 权限的管理员在管理端 `/orders` 订单详情抽屉查看待支付（`UNPAID`）订单时点击「调整应付金额」 | `newPayableAmountMicros`（`0 <= 新应付 <= 订单原价`，精确到分）、`reason`（必填，2–500 字） | 1）管理端弹窗支持快捷点选 **`¥0.00`（测试免单）** / **`¥0.01`（小额测试）** 或自定义输入元金额与原因，调用 `PATCH /api/v1/admin/orders/:orderId/price`；<br>2）后端在订单分布式锁内先核验并关闭已有 `PENDING` 微信预支付流水（遇渠道已付则自动补单并返 409 拒绝改价），更新 `payableAmountMicros` 与 `discountAmountMicros`，同步修正单行订阅单 `bizSnapshot.lineItems[0].payAmountMicros` 与 `itemsSnapshot` 防套利，若距过期不足 10 分钟自动顺延至当前 +30 分钟，并记录审计日志；<br>3）商家端收银台轮询感知价格变化或旧码作废时清空旧二维码并温和提示，改为 `¥0.00` 时自动切至 0 元开通卡直通履约。 | 支撑 0 元/小额测试单验证与商务沟通议价降价，同时保证资金与退款上限 100% 闭环一致。 | US-06, US-07 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-C01（变更 991 `/settings/billing`） | 商家端进入 `/settings/billing` | 无 | 原行为：页首直接展示算力积分总览与双账本分区，加油包按钮未接下单抽屉，积分桶列表未区分结转桶 → 本次行为：<br>1）页首插入「当前 AI 增长小队与权益卡」（FR-01）；<br>2）下方完整保留 991 双账本分区（算力积分总览卡沿用现有 `availablePoints` 与 `expiringWithin7DaysPoints` 口径，不做前端分页伪汇总），并将算力积分区右上角「购买加油包」接入真实加油包下单抽屉（FR-03），与顶部订阅卡共用同一权限与状态门禁（非 `billing.manage` 隐藏，`INACTIVE`/`TRIAL`/`FROZEN_READONLY` 禁用并提示 `COPY-05`，`ACTIVE`/`PENDING_DOWNGRADE`/`GRACE_PERIOD` 可用）；<br>3）**轻量增强 991 积分桶明细行**：基于接口原生返回的 `sourceType`，对 `PLAN_MONTHLY_CARRYOVER` 桶行渲染「上期结转 · 优先消耗」语义徽标并附轻提示“到期不二次结转”；对 `PLAN_MONTHLY_GRANT` 原始月赠桶行旁标注“未用部分到期自动结转 50%”。 | 991 双账本零回归，订阅权益、50% 结转与加油包充值形成统一温暖闭环。 | FR-01, FR-03 |
| FR-C02（变更 992 `/orders` 详情抽屉） | 管理端在 `/orders` 打开订单详情抽屉点击支付流水退款按钮 | `order.bizDomain`、`tx.status` | 原行为：所有已支付订单统一走 994 直接原路退款 Modal → 本次行为：当订单 `bizDomain === 'subscription'` 且点击主支付流水（`SUCCEEDED` 且 `tx.id === order.paidTxId`）的「发起退款」时，自动路由至 984 商业退款向导（FR-14，先 `preview` 试算再提交）；`DUPLICATE_PAID` 流水的「退还多付款」及非订阅订单仍走 994 原有通道。 | 消除管理端双退款入口冲突，商业单主退款强走 984 逆向回滚，双付退还零误回滚。 | FR-14 |
| FR-C03（变更管理端路由注册表） | 管理员登录管理端查看侧栏 | 管理员权限 | 原行为：`/billing`（「订阅与计费」）为 `implemented: false` 占位页 → 本次行为：标记 `implemented: true` 并接入 985/982 商品目录与计价引擎双 Tab 工作台（FR-08~FR-11, FR-15），同时移除路由描述中研发占位语。 | 管理端「订阅与计费」正式上线，零研发残留文案。 | FR-08, FR-10, FR-15 |
| FR-C04（精装升级 992 收银台 `OrderCashierModal`） | 商家端在订阅中心发起体验包、正式套餐、升档补差、续费或加油包支付 | `orderId`、`order.bizSnapshot` | 原行为：收银台仅展示商品标题与金额，渠道区并排展示两个“即将支持”灰块，支付成功后直接关闭弹窗并弹普通 toast → 本次精装升级：<br>1）**权益到账摘要条**：金额下方渲染极轻的浅蓝圆角权益确认胶囊（如“轻量获客组（首月特惠已省 ¥100）· 支付后立得 15,000 能量点”），消除扫码前犹豫；<br>2）**去半成品占位感**：渠道区聚焦干净的微信支付（扫码即刻到账），移除灰色“即将支持”块，底部以一行轻文案引导“如需企业对公转账或定制签约，请联系专属顾问办理”（点击直出顾问联系卡）；<br>3）**安全信任背书**：二维码下方展示一行轻盾牌背书“微信官方加密通道 · 支付后权益秒级到账 · 资金与数据安全保障”；<br>4）**支付成功成交仪式感**：扫码成功后不强行闪退，原位丝滑过渡为精致成交回执态（≤300ms 轻动效，尊重减少动态效果）：青绿完成徽标 + 温暖主标题（如「全能增长小队已就位！」/「55,000 能量点已到账！」）+ 到账能量点/有效期/AI 员工回执卡 + 主按钮「立即对话 AI 经营总管家」（跳转 `/workbench`）与次按钮「留在订阅中心」。 | 收银台全流程优雅、安心、有成交愉悦感，直接提升付费转化与留存。 | US-01, US-02 |

## 5. UI 视觉与交互

### UI-01：商家端 `/settings/billing` AI 增长小队订阅卡 + 定价选购/升级/续费/加油包抽屉 + 结转桶增强

**设计依据与原型**：
- 静态高保真原型：[prototype/index.html](prototype/index.html)（含商家端 `PRO` 生效态 / `LITE` 生效态 / `INACTIVE` 未订阅态 / `TRIAL` 体验临期态 / `GRACE_PERIOD` 宽限态 / `FROZEN_READONLY` 冻结态 / `ENTERPRISE` 大客户态 / 店长只读态，及定价选购抽屉、升级补差抽屉、主套餐续费抽屉、加油包折扣抽屉、无损降级弹窗、专属顾问联系弹窗）。
- 设计规范真源：[docs/design/lingshu-design-v4.html](../../../docs/design/lingshu-design-v4.html)、[.agents/skills/lingshu-ui-ux/SKILL.md](../../../.agents/skills/lingshu-ui-ux/SKILL.md)、[mai-specs/_ui/PROTOTYPE_BASELINE.md](../../_ui/PROTOTYPE_BASELINE.md)。
- 覆盖范围与未核验项：原型完整覆盖双端核心视图与边界切换态；真实自托管字体未在 `file://` 原型内嵌（采用系统字体栈示意），线上实现统一经 `@lingshu/ui` 原语渲染。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 全站顶部 `TopBanner` | 新增触发场景 | `TRIAL`（≤7 天）展示浅蓝温和提示条，`GRACE_PERIOD` 展示琥珀色警告条，`FROZEN_READONLY` 展示柔和红调只读提示条，右侧单按钮直达 `/settings/billing` 并自动打开选购/续费抽屉（`ENTERPRISE` 打开专属顾问弹窗）。 | FR-07 |
| AI 增长小队与权益总览卡 | 新增 | 置于 `/settings/billing` 顶部白色圆角画布卡，遵循极简呼吸感与专业温度：<br>1）顶栏：小队名称 + 带青绿微光在岗点的状态 `StatusBadge`（「全员在岗」/「体验中」等）+ 周期徽标 + 温暖有效期说明，右侧 1 个主按钮 + 克制次按钮组；<br>2）中段上：**在编 AI 员工区**以带青绿在岗指示点的精致胶囊呈现已就位 AI 员工，悬停 Tooltip 显示一句话职责；`LITE` 附柔和轻注说明高阶员工可按次临时雇佣（20 点/次）；<br>3）中段下：4 列清爽等宽指标卡（月赠能量点与 50% 结转、免费素材空间、云端并发上限、加油包礼遇折扣），零进度条压迫感；<br>4）底栏：柔和浅蓝微底安心条「您的门店、员工账号、桌面端与社媒绑定全部免费，团队扩张零额外成本」；<br>5）未订阅态（`INACTIVE`）呈现有呼吸感的**启航欢迎卡**（3 条核心安心承诺 + ¥9.9 面试体验与首月 ¥99 雇佣轻量获客组双入口）。 | FR-01 |
| 991 算力积分桶明细（结转增强） | 变更 | 在现有算力积分桶表格/列表中，对 `PLAN_MONTHLY_CARRYOVER` 展示「上期结转 · 优先消耗」徽标与“到期不二次结转”轻提示；对 `PLAN_MONTHLY_GRANT` 展示“未用部分到期自动结转 50%”轻注。 | FR-C01 |
| 定价选购大抽屉 | 新增 | 右侧宽抽屉（820px，窄屏自适应），顶部 `SegmentedControl` **默认选中「按月付费」**，「按季付费」带 `9 折` 徽标，「按年付费」带醒目青绿微底徽标 **`省 20% · 赠 1 月`**；`INACTIVE` 顶部展示精致的「¥9.9 面试体验礼包」横条；主体三列并排 `LITE`（月付首购高亮「首月转正特惠 ¥99」+ 划线 ¥199 + 价值换算「日均仅 ¥3.3 · 雇佣 3 位核心 AI 员工」）、`PRO`（顶部品牌蓝极细高亮边 + 「省心主力」 + 85 折加油包）、`ENTERPRISE`（定制报价 + 「联系专属顾问」）；底部固定实时报价栏以青绿色高亮“已为您省 ¥xxx”，主按钮文案为「立即支付 ¥xx.xx · 马上启用」。 | FR-02, FR-03 |
| 专属顾问联系弹窗 | 新增 | 点击 `ENTERPRISE`「联系专属顾问」或收银台对公引导触发：精简白卡展示企业微信顾问二维码区、服务热线与响应时间，底部提供「一键复制企业信息（企业名 + 企业编号）」按钮与复制成功 toast。 | FR-02, FR-C04 |
| 升级 / 续费 / 加油包抽屉 + 无损降级弹窗 | 新增 | 统一复用右侧抽屉与实时报价栏；升级以大白话展示「当前周期剩余 N 天已为您抵扣 -¥xx.xx，支付后立即补发 xx,000 能量点」；加油包顶部展示专属礼遇青绿条（`PRO`/`ENTERPRISE`）并轻注大额包折合百点单价；降级弹窗将「门店、员工账号与历史数据 100% 安全保留，零冻结、零删除」安心承诺置顶。 | FR-03~FR-06 |
| 992 通用收银台精装升级 | 变更 | 复用并精装升级 `OrderCashierModal`（FR-C04）：新增金额下方权益到账摘要条、去“即将支持”灰块占位并配对公联系顾问轻引导、二维码底部安全信任背书、支付成功原位丝滑切换至成交仪式感回执态（含「立即对话 AI 经营总管家」与「留在订阅中心」双路径），同时静默刷新全站订阅态与 991 双账本。 | FR-03~FR-05, FR-C04 |

**状态与反馈**：
- **加载态**：订阅卡与抽屉报价区使用局部 `Skeleton` 骨架屏，切换周期/数量时仅刷新报价区，不丢失当前选择。
- **空态与未订阅态**：`INACTIVE` 展示有温度的启航引导卡（“还没有雇佣 AI 增长小队”+ ¥9.9 面试体验礼包与查看正式方案双路径）。
- **禁用与权限态**：无 `billing.manage` 隐藏全部下单与变更按钮，底栏轻提示 `COPY-04`；`INACTIVE`/`TRIAL`/`FROZEN_READONLY` 状态加油包按钮禁用并附 `COPY-05`。
- **错误恢复**：报价或建单失败（含首月特惠并发未支付单冲突）以 `InlineCallout` 展示清晰原因并提供「重新算价」或「前往订单中心」恢复动作。

### UI-02：管理端 `/billing` 商品目录与双轨计价工作台

**设计依据与原型**：同 [prototype/index.html](prototype/index.html)（切换底部 `.proto-bar` 至「管理端：商品目录」「管理端：计价规则与毛利试算」）。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 页头与双 Tab | 新增 | 复用 `PageContainer`，右上角主按钮随 Tab 切换为「新建商品」或「新建计价规则」；对拥有 `admin.billing.adjust` 的管理员额外提供次按钮「执行周期任务」（含 4 项守护任务）；页内 `Tabs` 切换「商品目录 SKU」与「计量与计价规则」。 | FR-08, FR-10, FR-15 |
| SKU 列表与编辑/版本抽屉 | 新增 | 筛选条支持关键词搜索、3 类商品分类（订阅套餐 / 面试体验礼包 / 能量点加油包）与状态筛选；列表清晰区分 `SELF_SERVE` 与 `CONTACT_SALES`（标注「内部指导价 · 商家不可见」）；编辑抽屉动态渲染首月特惠价、周期折扣、v2 权益载荷与资格规则；版本历史抽屉按版本号倒序对比快照。 | FR-08, FR-09 |
| 计价规则列表与双栏编辑/毛利试算抽屉 | 新增 | 筛选条支持关键词搜索、计费模式与状态筛选，完整覆盖 7 条预置规则；宽屏抽屉采用**左表单 + 右毛利试算面板**（窄屏上下堆叠），档位折扣选择对齐 `TRIAL/LITE/PRO/ENTERPRISE`，实时呈现高低谷成本、扣分、预估收入、毛利率与红线告警。 | FR-10, FR-11 |

**状态与反馈**：金额输入统一按“元”编辑并经 `@lingshu/shared` 的 `yuanStringToMicros` 零浮点转换；上下架/归档、周期任务触发均经 `AlertDialog` 二次确认；同档位唯一 `ACTIVE` 冲突在抽屉顶部 `InlineCallout` 原位提示。

### UI-03：管理端 `/tenants` 订阅与权益 Tab + `/orders` 商业退款向导

**设计依据与原型**：同 [prototype/index.html](prototype/index.html)（切换至「管理端：租户订阅与大客开通」「管理端：订单商业退款向导」）。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| `/tenants` 租户详情「订阅与权益」Tab | 新增 | 位于「基本信息」「算力积分」后第 3 个 Tab：顶部展示小队档位、状态、定制覆写标识（若有）与合同实收金额，右侧「线下开通」「人工延期」按 `admin.billing.adjust` 裁剪；下方依次展示在编 AI 员工与核心权益摘要、按月发分排期 `LightTable` 与商业退款记录 `LightTable`（含「查看订单」快捷链接）。 | FR-12, FR-13 |
| 线下开通 Modal（支持大客定制覆写） | 新增 | 选 `LITE`/`PRO` 时仅展示套餐、周期、对公凭据号与原因 4 项极简字段，底部提供折叠开关「自定义合同价与权益覆写」；选 `PLAN_ENTERPRISE` 时自动展开合同实收金额（附注内部默认指导价参考）与分组定制覆写区（月赠点、免费空间、并发、加油包折扣、结转率、在编 AI 员工、软上限），未修改字段不提交覆写。 | FR-13 |
| `/orders` 商业退款向导 Modal | 变更 | 仅在商业单主支付流水点「发起退款」触发（`DUPLICATE_PAID` 流水仍走 994 双付退还）：顶部 `SegmentedControl` 切换「标准撤销退款」或「客诉折让（不回滚权益）」；自动加载 `preview` 结果卡片（实付/已退金额、最大可退上限、预计权益与结转桶回滚影响；`allowed === false` 时禁用提交并提示可按需切换客诉折让）；切换客诉折让高亮 `COPY-09`；确认金额（≤ 上限）与原因后提交。 | FR-14, FR-C02 |

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **购买、续费与加油包资格门槛**：`INACTIVE` 可购 ¥9.9 面试体验礼包或直购 `LITE`/`PRO`；`TRIAL`（含 `TRIAL` 到期转 `FROZEN_READONLY`）仅可新购正式套餐（`purchase`），不可走 `renewal`；**能量点加油包支持 `ACTIVE` / `PENDING_DOWNGRADE` / `GRACE_PERIOD`（含 `ENTERPRISE` 在期租户）购买**，`INACTIVE`/`TRIAL`/`FROZEN_READONLY` 不可下单；正式套餐（`LITE`/`PRO`）进入 `FROZEN_READONLY` 后允许 `renewal`（续费）或 `purchase` 自救。 | FR-01, FR-03, FR-05, FR-07 |
| BR-02 | **`ENTERPRISE` 内部指导价脱敏与合约受控**：商家端界面与接口绝不展示或传输 `PLAN_ENTERPRISE` 的 `basePriceMicros` 或周期价；商家端禁止对 `ENTERPRISE` 发起自助新购、升档至 `ENTERPRISE`、自助续费与自助预约降级（统一引导「联系专属顾问」）；`ENTERPRISE` 在期租户允许自助购买加油包并按定制 `creditPackDiscountBps` 折算。 | FR-01, FR-02, FR-03, FR-04, FR-05, FR-06 |
| BR-03 | **首月特惠 `¥99` 与升档实付残值透明口径**：`PLAN_LITE` 月付在租户历史从未付费过正式主套餐时自动生效 `¥99` 首月特惠（每企业终身限 1 次，退款不恢复，存在未支付首月特惠单时后端拦截并发重复建单）；途中升档（同周期升 `PRO` 或短升长转季/年付）残值严格按当期实付金额折算，禁止反向降档或长变短。 | FR-02, FR-03, FR-04 |
| BR-04 | **无损降级与防滥用软上限心智**：门店、子账号、桌面端与社媒绑定均为免费权益，预约降级生效日绝不冻结门店或停用子账号；前端严禁在商家端展示门店/成员硬配额进度条或停用警告。 | FR-01, FR-06 |
| BR-05 | **金钱与费率零浮点规则**：前后端金额传输一律使用整数 `*_micros`（1 元 = `1_000_000` 微元），比例使用整数 `bps`（`10000` = 100%）；前端展示与输入转换统一复用 `@lingshu/shared` 的 `yuanStringToMicros` / `microsToYuanString`，严禁 JS 浮点乘除。 | FR-02~FR-05, FR-08, FR-10, FR-11, FR-13, FR-14 |
| BR-06 | **版本化与同档位唯一生效约束**：SKU 与计价规则每次更新递增 `version` 并归档不可变快照；同一 `planCode` 下最多允许一个 `ACTIVE` 主套餐 SKU，冲突时原位反馈后端错误提示。 | FR-08, FR-09, FR-10 |
| BR-07 | **幂等与防重提交**：所有写交易接口（商家端新购/升级/续费/加油包、管理端人工开通/延期、商业退款）每次意图会话生成唯一 `idempotencyKey`，提交中按钮置 `loading` 禁用。 | FR-03~FR-05, FR-13, FR-14 |
| BR-08 | **双端权限严格裁剪**：商家端查看需 `billing.view`，下单/升降级/续费需 `billing.manage`；管理端 `/billing` 需 `admin.pricing.manage`，`/tenants` 订阅查看需 `admin.tenants.manage`，人工开通/延期与守护任务触发需 `admin.billing.adjust`，`/orders` 商业退款需 `admin.orders.manage`。 | FR-01, FR-08, FR-12~FR-15 |
| BR-09 | **数据安全与脱敏**：商家端页面与接口严禁展示任何进价成本（`costConfig`）、加价倍率、大客户内部指导价、操作人（`updatedBy`）或内部变更备注（`changeNote`）。 | FR-02, FR-03, FR-08 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **视觉与组件工程门禁（U1–U5）**：彻底零紫色；`apps/*` 严禁裸用原生 `<button>/<input>/<select>/<option>/<textarea>` 与颜色/字阶/圆角/阴影类；所有交互控件统一复用 `@lingshu/ui`，新增组件必须登记画廊 `registry.ts`。 | `pnpm check:constraints` 全绿退出码 0。 |
| NFR-02 | **Web 工程与可访问性审计**：双端全部新增与改造页面通过 `web-design-guidelines` 离线逐行审计，覆盖键盘可达（Tab/Esc）、焦点环、表单 `aria-invalid`/`aria-describedby`、表格语义及 `tabular-nums` 对齐，P0/P1 缺陷清零。 | 离线对照 `.agents/skills/web-design-guidelines/references/command.md` 输出 `file:line` 审计报告且 P0/P1 = 0。 |
| NFR-03 | **界面文案温度与去研发化**：双端所有可见文本严禁出现需求编号（如 982/983/984/985）、后端裸枚举（如 `FROZEN_READONLY`/`COST_MARKUP`）或冰冷内部术语（如“防刷”“未付费”“硬配额”）。 | 静态审查与浏览器全流程走查确认。 |

## 7. 范围与边界（Scope）

- **包含**：
  - 商家端 `/settings/billing` AI 增长小队与权益总览卡、991 算力积分桶 50% 结转标识增强、默认月付且带年付 8 折引导的定价选购抽屉（含 ¥9.9 体验礼包、`LITE` 首月 ¥99 特惠、`PRO`、大客户「联系专属顾问」精简弹窗）、途中升档补差、主套餐续费、无损预约降级、加油包按档位折扣下单与 992 收银台联动、全站 `TopBanner` 状态提示（FR-01~FR-07, FR-C01）。
  - 管理端 `/billing` 3 类商品目录 SKU 管理（关键词搜索/筛选/CRUD/大客户内部指导价与首月特惠配置/上下架/版本历史）、7 条双轨计量计价规则管理（关键词搜索/筛选/CRUD/上下架/版本历史/改价前高低谷毛利试算）、4 类受控守护任务手工触发（含 `credit_carryover`）（FR-08~FR-11, FR-15, FR-C03）。
  - 管理端 `/tenants` 租户详情「订阅与权益」Tab（状态/定制权益/AI 员工/发分排期/退款记录/线下开通含折叠式合同价与权益覆写/人工延期）与 `/orders` 商业退款向导（主支付流水试算/标准撤销与客诉折让，双付流水保留 994 退还）（FR-12~FR-14, FR-C02）。
  - **极轻量后端只读扩展（`apps/api`）**：① `CurrentSubscriptionView`（商家端 `GET /api/v1/merchant/subscriptions/current` 与管理端 `GET /api/v1/admin/subscriptions/:tenantId` 共用）从已查出的 `sub` 与 `snapshot` 直接透出 `enabledAgents`、`monthlyGrantPoints`、`hasEverSubscribedFormal`，管理端视图额外透出 `isCustomOverride` 与 `currentPeriodPaidMicros`（合同实收金额）；② `GET /api/v1/admin/subscriptions/:tenantId` 追加只读数组 `creditSchedules` 与 `refundRecords`；③ `GET /api/v1/admin/catalog/skus` 与 `GET /api/v1/admin/pricing/meters` 追加可选 `keyword` 模糊搜索参数（全量零写逻辑与状态机改动）。
- **不包含**：
  - 982/984/985 后端核心状态机、计价算法或写事务规则重构。
  - 独立通讯余额账本（`telecom_ledger`）充值与外呼消费明细（沿用 991 现有「数据接入中」占位）。
  - 大客户在线留资线索表与管理端线索工单流（本期采用精简顾问联系弹窗）。
  - 商家端自助发起退款申请、电子发票开具与财务对账报表导出。
- **依赖**：
  - 982、985、984 已合入主干的双端 API 接口及 Seed 数据（7 个 SKU + 7 条计价规则）。
  - 992 已交付的商家端 `OrderCashierModal` 通用收银台组件与管理端 `/orders` 订单详情抽屉。
  - 991 已交付的商家端 `/settings/billing` 双账本页面与管理端 `/tenants` 详情抽屉。

## 8. 研发资源

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 静态高保真原型 | [prototype/index.html](prototype/index.html) | 双端全部核心视图与边界状态交互演示（UI-01~UI-03） | 已核验（复用项目基线） |
| RES-02 | 公用设计稿真源 | [docs/design/lingshu-design-v4.html](../../../docs/design/lingshu-design-v4.html) | 视觉 Token、阴影、圆角与壳层风格基线 | 已核验 |
| RES-03 | 商业模式 v2 文档 | [docs/subscription-billing-design.md](../../../docs/subscription-billing-design.md) | 商业模式 v2 定价、档位权益与规则依据 | 已核验 |
| RES-04 | 985/982 共享契约 | [packages/shared/src/catalog-pricing.ts](../../../packages/shared/src/catalog-pricing.ts) | SKU/计价规则/毛利试算 Zod Schema 与 DTO | 已核验 |
| RES-05 | 984/982 共享契约 | [packages/shared/src/subscription.ts](../../../packages/shared/src/subscription.ts) | 订阅报价/建单/降级/定制覆写开通/商业退款 Schema | 已核验 |
| RES-06 | 域枚举与金钱工具 | [packages/shared/src/enums.ts](../../../packages/shared/src/enums.ts)、[packages/shared/src/money.ts](../../../packages/shared/src/money.ts) | 枚举 SSOT 与零浮点微元/元转换函数 | 已核验 |

### 最终文案

| 文案 ID | 位置/触发状态 | 最终文字 | 变量与格式规则 |
|---|---|---|---|
| COPY-01 | 商家端 `TopBanner`（体验期 ≤ 7 天） | 面试体验期还剩 {days} 天，到期后将切换为只读查看，升级正式小队即可无缝延续业务。 | `{days}` 等宽整数，动作按钮「升级正式方案」 |
| COPY-02 | 商家端 `TopBanner`（宽限期） | 当前方案已到期，处于 {days} 天宽限保护期，服务正常运行中，请及时续费。 | `{days}` 等宽整数，动作按钮「立即续费」（大客为「联系专属顾问」） |
| COPY-03 | 商家端 `TopBanner`（只读冻结） | 订阅已暂停，当前为只读模式，您的历史数据与门店信息已安全保留，续费后立即恢复。 | 动作按钮「立即续费恢复」（大客为「联系专属顾问」） |
| COPY-04 | 商家端非主理人只读引导 | 如需雇佣或调整 AI 增长小队，请联系企业主理人办理。 | 无变量 |
| COPY-05 | 商家端加油包不可购提示 | 开通正式方案后即可随时按需补充能量点加油包。 | 无变量 |
| COPY-06 | 商家端预约降级无损承诺 | 下周期切换为「轻量获客组」后，您的门店、员工账号、桌面端与全部历史数据均不受任何影响（零冻结、零删除）。仅高阶 AI 员工转为按次临时雇佣，免费素材空间调整为 20 GB（超额部分按天从能量点灵活抵扣，清理即停）。 | 温和信息色 `InlineCallout` |
| COPY-07 | 商家端全免费安心底栏 | 您的门店、员工账号、桌面端与社媒绑定全部免费，团队扩张无额外费用。 | 次级文字色，置于订阅卡底部 |
| COPY-08 | 商家端 `LITE` 临时雇佣提示 | 需要评论截流、AI 外呼等高阶能力时，可直接按次临时雇佣（20 点/次），无需升级整套方案。 | 在编 AI 员工区轻注 |
| COPY-09 | 管理端客诉折让风险提示 | 客诉折让仅向原支付渠道退还指定金额，不会回收已生效的套餐周期、已发放能量点与结转余额。 | 二次确认前高亮展示 |
| COPY-10 | 管理端毛利试算红线预警 | {periodLabel}毛利率为 {marginPct}%，低于预设红线（{thresholdPct}%），建议提高加价倍率或将红利归属调整为平台留存。 | 百分比保留 2 位小数，等宽数字 |
| COPY-11 | 商家端大客户续约/变更引导 | 您当前使用的是企业定制方案，如需续约、扩容或调整专属配置，请联系您的专属顾问办理。 | 附「联系专属顾问」按钮 |
| COPY-12 | 商家端 991 结转桶轻提示 | 上期结转 · 优先消耗（到期不二次结转） / 未用部分到期自动结转 50% | 分别用于 `PLAN_MONTHLY_CARRYOVER` 与 `PLAN_MONTHLY_GRANT` 桶行 |

### 业务枚举与预置数据

| 枚举/字段 | 值 | 显示名/含义 | 默认、排序、停用或空值规则 |
|---|---|---|---|
| `SubscriptionStatus` | `INACTIVE` / `TRIAL` / `ACTIVE` / `PENDING_DOWNGRADE` / `GRACE_PERIOD` / `FROZEN_READONLY` / `ARCHIVED` | 未订阅 / 体验中 / 生效中 / 已预约切换 / 宽限保护 / 只读冻结 / 已归档 | 徽标色：`ACTIVE` 绿、`TRIAL`/`PENDING_DOWNGRADE` 蓝、`GRACE_PERIOD` 琥珀、`FROZEN_READONLY` 红、`INACTIVE`/`ARCHIVED` 灰 |
| `PlanCode` | `TRIAL` / `LITE` / `PRO` / `ENTERPRISE` | 面试体验版 / 轻量获客组 / 全能增长小队 / 企业定制版 | 升降级顺序严格按 `PLAN_CODE_RANKS`（0→3） |
| `CatalogPurchaseChannel` | `SELF_SERVE` / `CONTACT_SALES` | 自助购买 / 联系销售 | `PLAN_ENTERPRISE` 为 `CONTACT_SALES`，商家端隐藏价格 |
| `BillingCycle` | `MONTHLY` / `QUARTERLY` / `YEARLY` | 按月付费 / 按季付费 / 按年付费 | 选购抽屉默认 `MONTHLY`，`YEARLY` 突出 `8 折 · 赠 1 月` 引导 |
| `CatalogSkuType` | `PLAN` / `TRIAL_PACK` / `CREDIT_PACK` | 订阅套餐 / 面试体验礼包 / 能量点加油包 | 彻底无 `ADDON`，管理端按此 3 类筛选 |
| `CatalogStatus` / `PricingMeterStatus` | `DRAFT` / `ACTIVE` / `ARCHIVED` | 草稿 / 已上架（生效中） / 已归档 | 仅 `ACTIVE` 对商家端可见 |
| `PricingMeterMode` | `LLM_TOKEN` / `FLAT_UNIT` | 大模型 Token / 通用按量工具 | 决定成本与用量输入表单结构 |
| `ChargingStrategy` | `COST_MARKUP` / `FIXED_POINTS` | 成本加价倍率 / 固定积分单价 | `COST_MARKUP` 需配 `markupBps` 与红利归属 |
| `BenefitAllocationMode` | `PASS_THROUGH` / `PLATFORM_ARBITRAGE` | 红利让渡商家 / 红利平台留存 | 控制低谷/缓存折扣归属 |
| `SubscriptionRefundMode` | `STANDARD_REVOKE` / `GOODWILL_ALLOWANCE` | 标准撤销退款 / 客诉折让（不回滚权益） | 默认 `STANDARD_REVOKE` |
| `SubscriptionLifecycleJob` | `monthly_grant` / `credit_carryover` / `downgrade_switch` / `lifecycle_expiry` | 按月发放赠分 / 月赠能量点 50% 结转 / 预约降级切换 / 到期与宽限流转 | 均幂等执行 |

#### AI 员工编码标准中文映射（双端 SSOT，下沉 `packages/shared`）

| 编码（`enabledAgents`） | 标准中文显示名 | 所属档位与简要职责 |
|---|---|---|
| `orchestrator` | AI 经营总管家 | 全档位 · 全局统筹与对话任务编排 |
| `growth_trial` | 体验数字员工 | `TRIAL` · 跑通首条线索与追爆预览 |
| `acquisition` | 获客官 | `LITE` / `PRO` / `ENTERPRISE` · 多平台内容与获客发布 |
| `geo` | GEO 专员 | `LITE` / `PRO` / `ENTERPRISE` · 品牌全域搜索优化 |
| `wecom_basic` | 企微基础客服 | `LITE` / `PRO` / `ENTERPRISE` · 私域线索 24h 承接 |
| `radar` | 评论截流雷达 | `PRO` / `ENTERPRISE`（`LITE` 可按次临时雇佣）· 全域意向评论捕捉 |
| `voice_outbound` | AI 外呼专员 | `PRO` / `ENTERPRISE`（`LITE` 可按次临时雇佣）· 语音线索跟进 |
| `legal` | AI 法务官 | `PRO` / `ENTERPRISE`（`LITE` 可按次临时雇佣）· 智能合同与合规审查 |
| `live_host` | 数字人直播场控 | `PRO` / `ENTERPRISE`（`LITE` 可按次临时雇佣）· 直播间互动与场控 |
| `multi_store_brain` | 多店经营大脑 | `PRO` / `ENTERPRISE`（`LITE` 可按次临时雇佣）· 跨店经营复盘与协同 |
| `private_skill` | 销冠私有技能 | `PRO` / `ENTERPRISE`（`LITE` 可按次临时雇佣）· 沉淀专属销冠话术与连接器 |

## 9. 验收标准（Acceptance Criteria）

### AC-01：商家端去 ERP 化 AI 小队订阅卡、权限裁剪与 991 结转桶共存
**关联**：FR-01, FR-C01, BR-04, BR-08
- **Given**：商家租户处于任意订阅状态（含 `LITE` / `PRO` / `ENTERPRISE` / `INACTIVE` / `TRIAL` / `GRACE_PERIOD` / `FROZEN_READONLY`），且积分账本同时存在 `PLAN_MONTHLY_CARRYOVER` 结转桶与 `PLAN_MONTHLY_GRANT` 月赠桶。
- **When**：分别以 `tenant_owner`（有 `billing.manage`）和 `store_manager`（仅 `billing.view`）访问 `/settings/billing`。
- **Then**：顶部卡片准确展示当前小队名、在编 AI 员工清单（`LITE` 含 `COPY-08` 临时雇佣提示）、4 项等宽权益指标与底部全免费安心说明 `COPY-07`（无门店/成员配额进度条）；下方 991 积分桶明细清晰标识「上期结转 · 优先消耗」与 50% 自动结转提示；`store_manager` 隐藏全部下单与变更按钮并展示 `COPY-04`。
- **验证方式**：前端单测 + 本地真库双角色浏览器走查。

### AC-02：商家端默认月付选购、首月 ¥99 特惠、年付引导、加油包折扣与大客户脱敏闭环
**关联**：FR-02, FR-03, FR-04, FR-05, BR-01, BR-02, BR-03, BR-05, BR-07
- **Given**：后端已初始化 982 的 7 个 SKU Seed（含 `TRIAL_PACK_990`、`PLAN_LITE` 首月特惠 `¥99`、`PLAN_PRO` 85 折加油包、`PLAN_ENTERPRISE` 联系销售）。
- **When**：依次验证：① 未订阅主理人打开选购抽屉，观察默认月付视图、年付 `8 折 · 赠 1 月` 引导、`LITE` 首月 `¥99` 特惠展示，以及点击 `ENTERPRISE`「联系专属顾问」弹出联系卡并复制企业信息；② 购买 ¥9.9 面试体验礼包 → 购买 `LITE` 首月 `¥99` → 当月途中升级 `PRO`（核对按实付 `¥99` 残值折算补差）→ `PRO` 态购买加油包（核对 85 折实付）→ 主套餐续费，均经 992 `OrderCashierModal` 支付；③ `ENTERPRISE` 在期租户自助购买加油包（按定制折扣）且不展示自助升级/续费/降级按钮。
- **Then**：报价与实付逐分一致（零浮点误差）；商家端界面与网络响应完全不含 `PLAN_ENTERPRISE` 内部指导价；`GRACE_PERIOD` 允许买加油包，`INACTIVE`/`TRIAL`/`FROZEN_READONLY` 禁用加油包并提示 `COPY-05`。
- **验证方式**：真库（PG + Redis）端到端浏览器闭环验收 + 前端单测。

### AC-03：商家端无损预约降级与全站 `TopBanner` 柔和自救
**关联**：FR-06, FR-07, BR-01, BR-04
- **Given**：① `PRO` 在期租户；② 处于 `TRIAL`（≤7 天）、`GRACE_PERIOD` 或 `FROZEN_READONLY` 的租户。
- **When**：① `PRO` 租户提交预约降级至 `LITE` 后再取消预约；② 异常状态租户访问任意业务页观察 `TopBanner` 并点击动作按钮。
- **Then**：① 降级弹窗清晰展示 `COPY-06` 无损承诺（无冻结门店/停用成员警告），预约后展示提示条且可随时取消；② `TopBanner` 展示对应温和文案，点击直达对应续费/升级抽屉（大客直开顾问弹窗），冻结态续费后立即恢复 `ACTIVE`。
- **验证方式**：前端单测 + 真库浏览器走查。

### AC-04：管理端 `/billing` 3 类 SKU 全生命周期、内部指导价标注与版本追溯
**关联**：FR-08, FR-09, FR-C03, BR-05, BR-06
- **Given**：平台管理员具备 `admin.pricing.manage` 权限。
- **When**：进入 `/billing`「商品目录 SKU」Tab，按关键词/分类/状态筛选，查看 `PLAN_ENTERPRISE` 内部指导价标注，新建/编辑 SKU（含 `purchaseChannel`、首月特惠价与 v2 权益载荷），执行状态切换与版本历史快照查看。
- **Then**：金额按“元”输入零浮点换算微元落库；每次编辑版本号 +1 可追溯；同 `planCode` 重复上架冲突原位提示；侧栏 `/billing` 已移除占位描述。
- **验证方式**：前端单测 + 真库浏览器走查。

### AC-05：管理端 `/billing` 7 条计价规则、改价前毛利试算与 4 类周期任务触发
**关联**：FR-10, FR-11, FR-15, BR-05, BR-06
- **Given**：平台管理员具备 `admin.pricing.manage` 与 `admin.billing.adjust` 权限。
- **When**：在「计量与计价规则」Tab 检索并编辑 `LLM_TOKEN` 与新增扩展规则（`kb.ingest` / `storage.overage` / `agent.temp_hire`），保存前以草稿参数运行毛利试算（覆盖高于/低于红线两种配置）；点击右上角「执行周期任务」触发 `credit_carryover`（50% 月赠结转）或 `monthly_grant`。
- **Then**：毛利试算实时返回高低谷成本、扣分、预估收入与毛利率，低于红线高亮 `COPY-10`；4 类守护任务均需二次确认并返回结构化执行摘要。
- **验证方式**：前端单测 + 真库浏览器走查。

### AC-06：管理端 `/tenants` 订阅与权益 Tab 及大客户定制覆写人工开通/延期
**关联**：FR-12, FR-13, BR-02, BR-07, BR-08
- **Given**：平台管理员具备 `admin.tenants.manage` 与 `admin.billing.adjust`。
- **When**：在 `/tenants` 打开租户详情切至「订阅与权益」Tab，分别体验：① 选 `PLAN_LITE` 线下开通（默认极简，覆写区折叠）；② 选 `PLAN_ENTERPRISE` 线下开通（自动展开合同实收金额与定制权益覆写，修改月赠点与加油包折扣后提交）；③ 执行「人工延期」。
- **Then**：开通/延期后订阅态、定制覆写标识、AI 员工、发分排期与算力积分 Tab 即时刷新；全局 `PLAN_ENTERPRISE` 目录未被污染；无 `admin.billing.adjust` 权限隐藏写操作按钮。
- **验证方式**：前端单测 + 真库浏览器走查。

### AC-07：管理端 `/orders` 商业退款向导与双付退还分流
**关联**：FR-14, FR-C02, BR-07, BR-08
- **Given**：管理端存在已支付商业订单（含一笔带 `DUPLICATE_PAID` 多付款流水的商业单）及一笔非订阅订单。
- **When**：在 `/orders` 订单详情抽屉分别操作：① 商业单主支付流水点「发起退款」，先后预览 `STANDARD_REVOKE` 与 `GOODWILL_ALLOWANCE` 并提交退款；② 多付款流水点「退还多付款」；③ 非订阅单点「发起退款」。
- **Then**：① 主支付流水走 984 退款向导，准确基于 `allowed` 与 `maxRefundableMicros` 展示可退上限及回滚/不回滚说明（`COPY-09`），`allowed === false` 时禁用提交并提示可切换客诉折让，无旧 Add-on 阻断门禁；② `DUPLICATE_PAID` 流水走 994 双付退还且不触发 984 权益回滚；③ 非订阅单保持 994 原有交互零回归。
- **验证方式**：前端单测 + 真库浏览器走查。

### AC-08：UI 工程门禁与 Web 可访问性逐行审计
**关联**：NFR-01, NFR-02, NFR-03
- **Given**：Feature 983 双端前端代码实现完毕。
- **When**：执行 `pnpm check:constraints`、双端类型检查/单测/生产构建，并离线对照 `.agents/skills/web-design-guidelines/references/command.md` 逐行审计所有新增与改造 TSX 文件。
- **Then**：U1–U5 全绿（零紫色、零原生 HTML 表单/按钮控件、零业务层样式泄漏、新增组件已登记画廊）；`web-design-guidelines` P0/P1 缺陷清零；双端界面文案专业有温度、零需求编号与裸枚举。
- **验证方式**：自动化 CI 命令 + 离线逐行审计报告（`file:line`）。

### AC-09：管理端待支付订单改价（0 元单 / 小额测试 / 商务降价）与防套利闭环
**关联**：FR-16, BR-05, BR-08
- **Given**：存在一笔 `UNPAID` 待支付商业订阅订单（原价 ¥499，且已有 `PENDING` 微信预支付单），管理员具备 `admin.billing.adjust` 权限。
- **When**：在 `/orders` 详情抽屉点击「调整应付金额」，分别测试改为 `¥0.01`（小额测试）与 `¥0.00`（测试免单），填写改价原因后提交。
- **Then**：① 旧 `PENDING` 微信流水被自动置为 `CLOSED`，订单 `payableAmountMicros` / `discountAmountMicros` 及 `bizSnapshot.lineItems[0].payAmountMicros` 同步更新并写入审计日志；② 若距过期不足 10 分钟自动顺延至当前 +30 分钟；③ 商家端收银台刷新/轮询后清除旧二维码并提示价格更新，改为 `¥0.00` 后自动展示「确认 0 元开通」并可直通履约；④ 权限不足管理员隐藏改价入口，已支付/已关闭订单拒绝改价。
- **验证方式**：后端与前端单测 + 本地真库联调走查。

## 待确认事项

无（商业模式 v2 对齐项及 5 项核心产品/UX 决策均已由需求负责人确认并归入正文）。

## 变更记录

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-06（v2.3） | 新增 FR-16 / AC-09「管理端待支付订单改价」能力（仅允许 `UNPAID` 降价至 `0 <= 新应付 <= 原价`、精确到分、强校验 `admin.billing.adjust`、自动作废旧 `PENDING` 微信流水、同步 `bizSnapshot` 防升档/退款套利、临期 <10 分钟自动顺延至 +30 分钟、管理端支持 `¥0.00` / `¥0.01` 快捷测试点选）。 | FR-16, AC-09 |
| 2026-12-06（v2.2） | 纳入「订阅中心 + 收银台深度精装修」确认方案：新增 FR-C04 精装升级 992 收银台（权益到账摘要条、去“即将支持”灰块占位、安全信任背书、支付成功成交仪式感回执态）；细化订阅中心在岗名片、AI 员工职责悬停、未订阅启航欢迎卡、选购价值翻译与青绿立省高亮、加油包礼遇条与百点单价。 | FR-C04, UI-01, 原型 |
| 2026-12-06（v2.1） | 对照 982/984/985/991 真实源码复核 PRD 并补齐 5 项发现：① Scope 补充 `CurrentSubscriptionView` 只读透出 `enabledAgents`/`monthlyGrantPoints`/`hasEverSubscribedFormal`/`isCustomOverride`/`currentPeriodPaidMicros`；② 明确 `TRIAL` 冻结态走 `purchase` 与正式套餐冻结态走 `renewal` 分流；③ 第 8 节补全 11 个 AI 员工编码标准中文映射表；④ 明确全站 `TopBanner` 壳层拉取、无权限静默与支付后刷新；⑤ 明确 991 总览卡沿用现有接口口径、结转标识落位积分桶明细行，同步去技术化刷新原型。 | FR-05, FR-07, FR-C01, BR-01, Scope, 第 8 节, 原型 |
| 2026-12-06（v2） | 对齐已结项的 982 商业模式 v2 底座与 5 项已确认产品/UX 决策：重构四档为 `TRIAL/LITE/PRO/ENTERPRISE`；彻底删除月付 Add-on 全链路与降级冻结门店/成员警告；商家端订阅卡去 ERP 化升级为有温度的「AI 增长小队与权益卡」并增强 991 积分桶 50% 结转标识；定价选购抽屉改为默认月付（放大 `LITE` 首月特惠 ¥99）+ 年付 `8 折 · 赠 1 月` 醒目引导；新增 `ENTERPRISE` 专属顾问联系弹窗、管理端大客户合同价与权益覆写折叠表单及 `credit_carryover` 第 4 项周期任务。 | 全文（BF-01~03, FR-01~15, FR-C01~03, UI-01~03, BR-01~09, COPY-01~12, AC-01~08） |
| 2026-12-06（v1） | 初版 PRD 与 984/985/991/992 源码复核。 | 初版基线 |
