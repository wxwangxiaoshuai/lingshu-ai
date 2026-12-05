# PRD：订阅生命周期、商业履约与权益中心

> 状态：draft | 负责人：汪小帅 | Profile：standard | 模板：`mai-specs/_templates/PRD.tmpl.md` | 有效需求来源：`BRIEF.md` + 商业模式复审与需求讨论已确认规则

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：
  - 平台已完成四大独立底层底座建设：994（独立支付与订单中心）、995（独立积分中心）、996（租户治理与门店/团队管理）、985（商品目录、计价引擎与用量计量中心）。
  - 当前各底座边界清晰，但缺少顶层商业编排与权益中台：商家尚无法基于 985 商品目录发起正式套餐首购/续费/升级/降级、9.9 元新手体验包、算力加油包与 Add-on 增购下单；994 支付与退款终态尚无订阅履约处理器注册；租户 `tenants.entitlements_snapshot` 缺乏随订阅变更、Add-on 增减与到期流转的原子刷新机制；缺少按月发分、到期宽限、自动降级与冻结回收守护任务；缺少统一可审计的退款试算门禁与逆向回滚闭环；也缺少 B2B 线下对公签单与人工延期交付能力。
  - 同时，早期代码残留了将“9.9 元体验”与“企业实名认证（KYB）”强耦合的历史命名（`KYB_TRIAL` / `UNVERIFIED` / `TRIAL_KYB_990` / `认证体验版`），与当前「商业订阅权益线」和「993 企业实名合规线」彻底正交解耦的产品设计冲突，须在正式上线前一次性彻底清洗。
- **目标**：
  - 建设单向依赖 985 / 994 / 995 / 996 的顶层商业编排与权益中台，打通「商业报价下单 / 线下对公人工开通 → 支付履约 → 权益快照原子生效 → 同周期/跨长周期升级、预约降级与 Add-on 合单续费 → 按月发分与到期守护 → 退款试算门禁与安全逆向回滚」完整后端闭环。
  - 围绕真实 SaaS 转化漏斗建立无漏洞商业规则：9.9 元新手体验包专注低门槛破冰转正；加油包与 Add-on 仅限正式订阅生效中购买，杜绝“付了钱却因冻结用不了”的客诉；放开月付直升年付并补齐年付升级额外赠分差额，扫清大额成单障碍；内置管理端线下对公与人工延期口子，兼顾线上自助与线下销售交付。
  - 彻底清洗全仓历史枚举命名（`KYB_TRIAL -> TRIAL`、`UNVERIFIED -> INACTIVE`、`TRIAL_KYB_990 -> TRIAL_PACK_990`），让商业订阅线与 993 企业实名认证线在语义、数据、接口与代码层 100% 物理正交。
- **成功指标**：
  - 四类商品（`TRIAL_PACK`、`PLAN`、`CREDIT_PACK`、`ADDON`）支付履约、权益快照刷新与积分发放 100% 幂等，重试或并发回调零双发、零穿仓。
  - 所有商业退款必须先过 `RefundPolicyRegistry` 试算与门禁校验（客诉折让旁路除外），Add-on 撤销型退款在门店/成员超限时 100% 前置阻断，零暴力注销客户数据。
  - 全仓 `KYB_TRIAL` / `UNVERIFIED` / `TRIAL_KYB_990` 历史命名归零并通过全仓类型检查、单测、数据库迁移与真库集成验收。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 企业主理人（`tenant_owner`） | 新注册商家首次选购 | 作为企业主理人，我希望既可以跳过 9.9 元直接购买正式套餐，也可以先买 9.9 元新手体验包（与企业实名认证无关）体验 30 天，以便零阻力启动 AI 经营。 | FR-01, FR-02, FR-06 |
| US-02 | 企业主理人（`tenant_owner`） | 经营扩张途中升级或转年付 | 作为企业主理人，我希望随时升级到更高套餐（同周期补差价，年付同步补足年付额外赠分差额），也支持直接从月付升到季/年付（旧残值抵扣新单并享受长周期折扣），以便趁热锁定更优权益。 | FR-03, FR-06 |
| US-03 | 企业主理人（`tenant_owner`） | 正式订阅中增购 Add-on 或加油包 | 作为正式订阅中的企业主理人，我希望随时增购额外门店/节点/账号/存储（与主套餐同日到期对齐）或购买算力加油包（365 天有效），以便业务扩张与算力补给不断档。 | FR-02, FR-04, FR-06 |
| US-04 | 企业主理人（`tenant_owner`） | 套餐续费或降级调整 | 作为企业主理人，我希望续费时自动带入生效中的 Add-on 合并成一张单（也允许勾选移除部分 Add-on），并可预约下周期降级或随时取消预约，以便降低续费操作成本且不影响当期高配权益。 | FR-05, FR-07, FR-08 |
| US-05 | 商家端成员 / DSH Runtime | 日常查看订阅与权益配额 | 作为商家成员或上层业务模块，我希望实时查询当前租户订阅状态、到期日、生效中 Add-on、预约降级信息与最新合并配额快照，以便准确控制功能门禁与门店/成员上限。 | FR-09, FR-10 |
| US-06 | 平台管理员（`platform_admin`） | B2B 线下对公签单交付与延期 | 作为平台管理员/销售运营，我希望在客户完成对公打款或需定向延长试用/服务期时，通过后台受控入口直接开通套餐/Add-on 或办理延期并记录对公凭据，以便支撑大客户线下成交。 | FR-17 |
| US-07 | 平台管理员（`platform_admin`） | 处理商家退款与客诉折让 | 作为平台管理员，我希望在发起退款前先试算建议可退金额与资源占用风险，明确区分「标准撤销退款（回滚权益）」与「客诉折让旁路（仅退钱不回滚）」，以便在防资损的同时安全处理客诉。 | FR-11, FR-12, FR-13 |
| US-08 | 平台运维 / 系统守护任务 | 账期演进与周期履约 | 作为系统后台，我希望按账单日自动逐月发放季/年付套餐月赠积分、自动执行到期预约降级切换、到期进入 7 天宽限期、宽限期满冻结只读及 90 天后冷归档，以便全自动维持订阅生命周期准确。 | FR-14, FR-15, FR-16 |

## 3. 总体业务流程

### BF-01：订阅全生命周期状态流转（与企业实名认证 KYB 彻底正交）

**参与者与起止**：新注册商家（「未订阅」`INACTIVE`）为起点，经购买新手体验包或正式套餐、升降级、续费、到期宽限、只读冻结直至冷归档（「已归档」`ARCHIVED`）。

```mermaid
stateDiagram-v2
    [*] --> INACTIVE: 商家注册（未订阅：只读看板，不可执行 AI 写任务）
    INACTIVE --> TRIAL: 购 9.9 元新手体验包（30 天体验期 + 5,000 点，与 KYB 无关）
    INACTIVE --> ACTIVE: 跳过体验包，直购正式套餐（或管理端线下对公首开）
    TRIAL --> ACTIVE: 体验期转正，购买正式套餐（或管理端人工开通）
    TRIAL --> FROZEN_READONLY: 体验期 30 天到期未转正（无宽限期）
    ACTIVE --> ACTIVE: 同周期升级 / 短升长周期 / 增购 Add-on / 续费 / 人工延期
    ACTIVE --> PENDING_DOWNGRADE: 预约下周期降级
    PENDING_DOWNGRADE --> ACTIVE: 取消预约 / 途中升级 / 到期切入低配或续费
    PENDING_DOWNGRADE --> GRACE_PERIOD: 到期未续费
    ACTIVE --> GRACE_PERIOD: 正式套餐到期未续费（进入 7 天宽限期）
    GRACE_PERIOD --> ACTIVE: 宽限期内补缴续费（或管理端人工续期）
    GRACE_PERIOD --> FROZEN_READONLY: 宽限 7 天期满仍未续费
    FROZEN_READONLY --> ACTIVE: 重新订阅正式套餐恢复（或管理端人工恢复）
    FROZEN_READONLY --> ARCHIVED: 只读冻结满 90 天冷归档
```

**流程说明**：
- **双线正交原则**：上述状态机仅表达**商业订阅与权益状态**，与 993 企业实名认证（`tenants.kyb_status`）完全独立；商家无论是否完成企业实名，均可正常购买 9.9 元新手体验包或正式套餐，法规要求的实名门禁仅在具体合规业务动作处拦截。
- **体验期转化漏斗**：新商家可直购正式套餐进入「正式生效中（`ACTIVE`）」，也可花 9.9 元进入 30 天「体验期（`TRIAL`）」；体验期内禁止买加油包与 Add-on，30 天到期不享宽限期直接进入「只读冻结（`FROZEN_READONLY`）」，唯一长期使用出口是转正购买正式套餐。
- **正式订阅保护**：正式套餐到期先享 7 天「宽限期（`GRACE_PERIOD`）」（不断服、高频提醒续费），满 7 天未续费进入「只读冻结（`FROZEN_READONLY`）」（停 AI 主动写任务，保留看板只读与导出），满 90 天进入「已归档（`ARCHIVED`）」。
- 关联规则：BR-01 ~ BR-03、FR-06、FR-15、FR-16、FR-17、FR-CHG-01。

### BF-02：商业报价下单（线上 / 线下对公）与原子履约

**参与者与起止**：企业主理人线上报价下单经 994 支付回调 984 `onOrderPaid`，或平台管理员发起线下对公人工开通 → 984 统一执行订阅/Add-on 更新、995 积分发放、原子刷新 `tenants.status` 与 `tenants.entitlements_snapshot`。

```mermaid
flowchart LR
    A[商家线上报价/下单] --> B[984 校验订阅态与门槛 + 985 目录算价]
    B --> C[固化 bizSnapshot 明细行并调 994 建单]
    C --> D[994 完成支付或零元单直通]
    D --> E[994 事务内回调 984 onOrderPaid]
    M[管理端线下对公/人工开通] --> N[校验对公凭据与幂等键 + 985 算价]
    E --> F[984 统一幂等履约引擎]
    N --> F
    F --> G[更新 subscriptions / subscription_addons / 月度发分计划]
    F --> H[调 995 grantCredits 发分]
    F --> I[原子刷新 tenants.status 与 entitlements_snapshot]
```

**流程说明**：
- 线上支付与管理端线下对公开通**复用同一套底层履约引擎与快照刷新逻辑**，确保配额、周期、按月发分计划和审计账目口径 100% 一致。
- 下单前将 SKU 版本、单价、折扣、明细行与升级前快照冻结写入 `bizSnapshot`，不受管理端后续调价影响。
- 关联规则：FR-01 ~ FR-06、FR-10、FR-17、BR-04 ~ BR-08、BR-16。

### BF-03：退款试算门禁、客诉折让旁路与逆向回滚

**参与者与起止**：平台管理员发起退款试算 → 984 `RefundPolicyRegistry` 计算建议上限并做资源占用前置校验 → 管理员确认发起「标准撤销退款」或「客诉折让旁路」 → 984 门禁放行并调用 994 退款 → 994 退款终态回调 984 `onOrderRefunded` 执行逆向回滚或跳过回滚。

```mermaid
flowchart LR
    A[管理员请求退款试算] --> B[984 按订单明细行路由 RefundPolicyRegistry]
    B --> C{模式选择}
    C -->|标准撤销退款| D[校验上限 + Add-on 资源占用门禁]
    D -->|超限阻断| E[拒绝发起退款并返回超额明细]
    D -->|放行| F[调 994 创建原路退款单]
    C -->|客诉折让旁路| G[仅校验不超订单剩余可退额]
    G --> F
    F --> H[994 退款成功回调 984 onOrderRefunded]
    H --> I{是否客诉折让}
    I -->|是| J[仅记审计日志，不回滚权益与积分]
    I -->|否| K[按策略回收 995 剩余积分 + 回退订阅/Add-on + 刷新权益快照]
```

**流程说明**：
- 标准撤销退款受 `RefundPolicyRegistry` 三类策略严格约束；Add-on 撤销退款若导致租户当前活跃门店或活跃子账号超出剩余配额，**在发起退款前即强制阻断**，绝不静默注销客户数据。
- 客诉折让旁路（`GOODWILL_ALLOWANCE`）须填写原因并留审计日志，只退钱不回收积分、不撤销订阅或 Add-on 权益。
- 关联规则：FR-11 ~ FR-13、BR-10 ~ BR-13。

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 企业主理人请求「新购/转正/重新订阅」主套餐报价或下单 | `skuCode`（`PLAN` 类型）、`billingCycle`（`MONTHLY`/`QUARTERLY`/`YEARLY`）、`idempotencyKey` | 校验租户当前订阅态允许新购/转正（`INACTIVE`/`TRIAL`/`FROZEN_READONLY`）；调用 985 校验 SKU 上架状态、购买资格与周期算价；封装含版本快照与周期信息的 `bizSnapshot`；预览模式仅返回报价明细，下单模式调用 994 创建业务域为 `subscription`、业务类型为 `PLAN_PURCHASE` 的订单。 | 预览返回标价、实付微元、首期/总赠分、生效后周期预估；下单返回 994 订单信息与待支付状态。 | BR-01, BR-04, BR-05 |
| FR-02 | 企业主理人请求购买 9.9 元新手体验包（`TRIAL_PACK`）或算力加油包（`CREDIT_PACK`）报价或下单 | `skuCode`、`quantity`（体验包固定为 1；加油包为正整数）、`idempotencyKey` | 1. 购买 `TRIAL_PACK`：仅允许 `INACTIVE` 态发起；调用 985 校验 SKU 上架状态与资格规则（如注册天数、每租户限购 1 次、从未付费，**不校验 KYB 状态**）。<br>2. 购买 `CREDIT_PACK`：**强制校验租户当前处于正式订阅生效态**（`ACTIVE`/`PENDING_DOWNGRADE`/`GRACE_PERIOD`），`INACTIVE`/`TRIAL`/`FROZEN_READONLY`/`ARCHIVED` 一律明确拒绝并提示先开通/恢复正式套餐。<br>计算实付金额、总积分与单点折算价值；下单模式调用 994 建单（`bizType` 分别为 `TRIAL_PACK_PURCHASE` / `CREDIT_PACK_PURCHASE`）。 | 预览返回报价、积分与有效期；下单返回 994 订单信息；不满足前置订阅态时返回标准业务错误码。 | BR-02, BR-05, BR-17 |
| FR-03 | 企业主理人处于 `ACTIVE` 或 `PENDING_DOWNGRADE` 态，请求途中升级报价或下单 | `targetSkuCode`（`PLAN`）、`targetBillingCycle`（可选，默认当前周期）、`idempotencyKey` | 校验升级合法性：允许**① 同周期升更高档位**（`PLAN_CODE_RANKS` 严格递增），或**② 短周期直升长周期**（`MONTHLY -> QUARTERLY/YEARLY`、`QUARTERLY -> YEARLY`，支持同档位或更高档位）；严禁反向降档或长周期变短周期。<br>1. **同周期升级**：保持原 `billingCycle` 与 `currentPeriodEnd` 不变；按剩余天数计算补差实付微元，按当前账单月剩余天数比例计算当月积分差额；若为 `YEARLY` 升级，**同步按剩余天数比例计算年付额外赠分差额**（`floor((newYearlyBonus - oldYearlyBonus) × remainingDays / totalDays)`）。<br>2. **短周期直升长周期**：计算旧套餐当前周期未用残值 `oldResidualMicros`（按剩余天数折算），直接抵扣新长周期实付价 `payDelta = max(0, newCyclePrice - oldResidualMicros)`；若存在生效中 Add-on，一并计算补齐至新周期结束日的对齐差额或明确随新周期顺延口径（见 BR-06）；升级后自生效时刻开启新长周期。<br>补差为 0 时走 994 零元单直通；下单模式将完整升级模式与原快照写入 `bizSnapshot` 并调 994 建单（`bizType = PLAN_UPGRADE`）。 | 预览返回升级模式（同周期/短升长）、原残值、新周期价、需补差微元、即时补发月赠/年赠积分与生效后周期；下单返回 994 订单信息。 | BR-06, BR-07 |
| FR-04 | 企业主理人处于正式订阅生效态（`ACTIVE` / `PENDING_DOWNGRADE`），请求途中增购 Add-on 报价或下单 | `addonSkuCode`（`ADDON` 类型）、`quantity`（正整数）、`idempotencyKey` | 强制校验租户处于正式订阅生效态（`INACTIVE`/`TRIAL`/`GRACE_PERIOD`/`FROZEN_READONLY` 禁止增购 Add-on）；调用 985/billing `calculateDynamicAddonQuote` 按主订阅 `currentPeriodEnd` 剩余天数计算同日到期对齐（Co-termination）折算价；固化增量配额与目标到期日到 `bizSnapshot` 并调用 994 建单（`bizType = ADDON_PURCHASE`）。 | 预览返回单价、剩余天数、折算实付微元与对齐到期日；下单返回 994 订单信息。 | BR-08, BR-17 |
| FR-05 | 企业主理人处于 `ACTIVE` / `PENDING_DOWNGRADE` / `GRACE_PERIOD` 态，请求主套餐续费报价或下单 | `billingCycle`（可选切换下周期计费周期，默认沿用当前周期）、`retainedAddonIds`（可选，默认带入当前全部生效中 Add-on，允许显式移除部分）、`idempotencyKey` | 查询当前主套餐（若存在预约降级则以预约目标套餐或允许显式指定续费目标）及生效中 `subscription_addons`；对主套餐与保留的各 Add-on 分别计算下周期实付金额，合并为一张含结构化 `lineItems` 的报价/订单（`bizType = PLAN_RENEWAL`）；若移除了部分 Add-on 导致当前活跃门店/子账号超出续费后配额，在响应中返回明确的超额预警（不阻断下单，生效日按 BR-09 处理）。 | 预览返回合并总价、主套餐与各 Add-on 明细行、顺延后周期及超额预警；下单返回 994 合并订单信息。 | BR-08, BR-09 |
| FR-06 | 994 订单中心完成支付并回调 984 `OrderFulfillmentHandler.onOrderPaid` | `OrderFulfillmentContext`（含 `tx`、`order`、`traceId`） | 984 在应用启动时向 994 `OrderFulfillmentRegistry` 注册 `subscription` 域下 6 个 `bizType`（`TRIAL_PACK_PURCHASE`、`PLAN_PURCHASE`、`PLAN_UPGRADE`、`ADDON_PURCHASE`、`PLAN_RENEWAL`、`CREDIT_PACK_PURCHASE`）：<br>1. `TRIAL_PACK_PURCHASE`：创建或更新订阅为 `TRIAL`（30 天有效），调 995 发放体验积分桶（`TRIAL_GIFT`，30 天有效），记录 `sourceDomain='subscription'`、`sourceRefId=order.id`。<br>2. `PLAN_PURCHASE`：置订阅为 `ACTIVE`，设 `currentPeriodStart`/`currentPeriodEnd`，季/年付仅即时发放第 1 期月赠积分桶（当期账单月有效），年付同步发放独立年付额外赠分桶（与主订阅同日到期），写入后续月度发分计划。<br>3. `PLAN_UPGRADE`：立即切换 `planCode` 并清除 `pendingPlanCode`（如有）。同周期升级保持 `currentPeriodEnd` 不变，按 `bizSnapshot` 即时补发当月积分差额（有效至当前账单月结束）及年付额外赠分差额（如有，与主订阅同日到期），更新后续未发月度计划基数；短周期升长周期则更新 `billingCycle` 并自生效时刻重置 `currentPeriodStart`/`currentPeriodEnd`，取消原剩余月度计划、发放新周期第 1 期月赠（及年付额外赠分）并重建新周期月度计划，同步调整生效中 Add-on 到期日（见 BR-06）。<br>4. `ADDON_PURCHASE`：写入 `subscription_addons`（`expiresAt = subscription.currentPeriodEnd`）。<br>5. `PLAN_RENEWAL`：顺延主订阅周期（按 BR-07），清除 `gracePeriodEnd`，同步顺延保留的 Add-on 到期日并标记未保留的到期 Add-on，发放新周期第 1 期积分（提前续费则写入按月发分计划待新周期起始日发放）。<br>6. `CREDIT_PACK_PURCHASE`：调 995 发放付费加油包桶（`PAID_PACK`，`validDays` 有效，写入 985 算出的 `effectiveUnitValueMicros`）。<br>所有涉及订阅/Add-on 变更的履约，在同一事务内原子刷新 `tenants.status` 与 `tenants.entitlements_snapshot`。 | 订阅、Add-on、积分桶与租户权益快照全部原子生效且严格幂等；事务提交后经 `afterCommit` 钩子同步清理/刷新相关缓存。 | FR-10, BR-01 ~ BR-08 |
| FR-07 | 企业主理人处于 `ACTIVE` 态，提交「预约下周期降级」 | `targetPlanCode`（低档位 `PLAN`） | 校验 `PLAN_CODE_RANKS[targetPlanCode] < PLAN_CODE_RANKS[currentPlanCode]`（禁止降级至 `TRIAL`）；将订阅状态置为 `PENDING_DOWNGRADE` 并写入 `pendingPlanCode`；同步校验当前租户活跃门店数、活跃子账号数与目标档位配额上限，若存在超额则返回详细的超额数量与生效日自动冻结风险提示（不阻断预约）。 | 订阅进入 `PENDING_DOWNGRADE`，当期继续享受原高配权益；响应返回预约详情与超额预警清单。 | BR-09 |
| FR-08 | 企业主理人处于 `PENDING_DOWNGRADE` 态，取消预约降级 | 无（租户上下文） | 校验当前状态为 `PENDING_DOWNGRADE`，清空 `pendingPlanCode` 并将状态恢复为 `ACTIVE`，记录审计日志。 | 订阅恢复 `ACTIVE`，下周期不再自动降级。 | BR-09 |
| FR-09 | 商家端成员（按权限）或管理端管理员查询租户当前订阅、生效中 Add-on 与权益快照 | 商家端：当前租户上下文；管理端：目标 `tenantId` | 返回主订阅状态、当前套餐与版本、计费周期、当前周期起止时间、宽限期截止时间、预约降级目标套餐、生效中 Add-on 列表、合并后的配额上限与当前实际占用对比（活跃门店/子账号数）、下一次计划发分时间。 | 返回结构化订阅与权益视图 DTO。 | FR-10 |
| FR-10 | 订阅状态变更、升降级、Add-on 增减、线下开通/延期、退款回滚或到期守护任务执行时，原子刷新租户权益快照 | 事务 `tx`、`tenantId` | 聚合租户当前主订阅套餐快照（`INACTIVE` 为只读默认配额、`TRIAL` 为新手体验版、`ACTIVE`/`PENDING_DOWNGRADE`/`GRACE_PERIOD` 为当前套餐 + 全部未过期 `ACTIVE` Add-on 叠加、`FROZEN_READONLY`/`ARCHIVED` 置只读能力标记）并原子更新 `tenants.status` 与 `tenants.entitlements_snapshot`（含 `planCode`、`subscriptionStatus`、`maxStores`、`maxSubAccounts`、`maxDesktopNodes`、`maxSocialAccounts`、`maxStorageGb`、`enabledAgents`、`canExecuteActiveAiTasks`、`updatedAt`）。 | `tenants.entitlements_snapshot` 始终与订阅及 Add-on 事实 100% 一致，兼容 996 `resolveTenantQuota` 与 985 `TenantContext.entitlements`。 | BR-03, BR-08 |
| FR-11 | 平台管理员针对某笔商业订单发起「退款试算」 | `orderId`、`refundMode`（`STANDARD_REVOKE` / `GOODWILL_ALLOWANCE`）、可选 `targetLineItemIds` | 通过 `RefundPolicyRegistry` 按订单 `bizType`（及合并单 `lineItems`）路由对应退款策略：<br>1. **积分消耗比例策略**（`TRIAL_PACK_PURCHASE`、`CREDIT_PACK_PURCHASE`）：查询 995 该订单发放批次的原始积分与剩余可用积分，计算 `建议可退上限 = floor(实付额 × 剩余积分 / 原始积分)`。<br>2. **时间与月赠取低策略**（`PLAN_PURCHASE`、`PLAN_UPGRADE`、`PLAN_RENEWAL` 主套餐行）：分别计算「按剩余未用天数比例可退额」与「按当前周期已发积分剩余比例可退额」，取两者较小值作为可退上限（防刷完积分再退全款套利）。<br>3. **配额空闲前置阻断策略**（`ADDON_PURCHASE` 及续费单 Add-on 行）：查询 996 当前租户活跃门店数、活跃子账号数，判断撤销该 Add-on 后的新配额上限是否 `>= 当前实际占用量`；若超限则标记 `blocked = true` 并给出需先释放的资源明细，可退金额按剩余天数折算。<br>4. **客诉折让旁路**（`GOODWILL_ALLOWANCE`）：跳过策略折算与配额阻断，最大可退额为订单当前剩余可退实付额，并明确标注 `willRevokeEntitlements = false`。 | 返回试算结果：是否允许退款、阻断原因与超额资源清单、各明细行试算过程、建议最大可退微元、退款后将发生的权益/积分回滚预览。 | BR-10, BR-11, BR-12 |
| FR-12 | 平台管理员通过 984 商业退款入口发起真实退款 | `orderId`、`refundMode`、`amountMicros`、`reason`、`idempotencyKey`、可选 `targetLineItemIds` | 1. 校验 `refundMode`：`STANDARD_REVOKE` 必须实时重跑 FR-11 试算与门禁，若 `blocked = true` 或 `amountMicros > maxRefundableMicros` 直接拒绝并报错；`GOODWILL_ALLOWANCE` 校验 `amountMicros <= 订单剩余可退额` 且 `reason` 非空。<br>2. 将 `refundMode`、`targetLineItemIds` 与试算快照写入退款业务上下文，透传调用 994 `refundService.createRefund` 执行原路退款。 | 返回 994 退款单结果（同步成功或异步待回调），并记录商业退款审计。 | FR-11, FR-13, BR-10 ~ BR-13 |
| FR-13 | 994 退款成功终态回调 984 `OrderFulfillmentHandler.onOrderRefunded` | `OrderFulfillmentContext & { refund }` | 校验幂等与退款上下文：<br>1. 若为**客诉折让旁路**（`GOODWILL_ALLOWANCE`）：**不回收积分、不撤销订阅或 Add-on、不改 `entitlements_snapshot`**，仅落商业审计日志。<br>2. 若为**标准撤销退款**（`STANDARD_REVOKE`）：<br>   - 积分包/体验包：调 995 `revokeBySource(mode='REVOKE_REMAINING')` 回收该订单来源剩余积分；体验包撤销时若租户仍处 `TRIAL` 则退回 `FROZEN_READONLY`。<br>   - Add-on：将对应 `subscription_addons` 置为 `REVOKED` 并原子刷新 `entitlements_snapshot`。<br>   - 主套餐首购/续费单：调 995 回收该订单对应未耗尽赠分，取消后续未发月度发分计划，主套餐首购单撤销后退回 `FROZEN_READONLY`（续费单撤销回退至原到期日），原子刷新 `entitlements_snapshot`。<br>   - 主套餐升级补差单：调 995 回收本次升级补发积分，将订阅 `planCode`（及短升长前的原周期与到期日）回退至 `bizSnapshot` 记录的升级前快照（若回退后存量资源超配额，按创建时间倒序自动冻结超额门店/子账号），恢复原月度发分计划并原子刷新 `entitlements_snapshot`。 | 资金退回与权益回滚严格一致、幂等可重放；客诉折让绝对零误回滚。 | FR-10, BR-11, BR-12, BR-13 |
| FR-14 | 按月发分守护任务（周期定时调度 + 管理端手动触发） | 系统时间 `now`（支持测试注入） | 扫描所有状态为 `ACTIVE` / `PENDING_DOWNGRADE` 且到达 `scheduledAt <= now` 的待执行月度发分计划（季付第 2~3 月、年付第 2~12 月及提前续费的新周期第 1 期），基于确定性幂等键 `sub:monthly_grant:{subscriptionId}:{periodIndex}` 调用 995 `grantCredits` 发放当期套餐月赠积分（有效至下个账单日），并标记该期计划已发放。 | 季/年付租户按账单日精准获得月赠积分，任务重跑零重复发分。 | BR-04, BR-14 |
| FR-15 | 到期预约降级切换守护任务（周期定时调度 + 管理端手动触发） | 系统时间 `now` | 扫描 `status = 'PENDING_DOWNGRADE'` 且 `currentPeriodEnd <= now` 且已有新周期承接的订阅，将 `planCode` 切换为 `pendingPlanCode`、清空 `pendingPlanCode`、状态置为 `ACTIVE`；对比租户当前活跃门店与活跃子账号数与新配额上限，**按创建时间倒序自动冻结超额门店（保留最早 1 家总店）与停用超额子账号（保留 `tenant_owner`）**；原子刷新 `entitlements_snapshot` 并记录审计日志。 | 降级到期自动平滑生效，超额资源安全冻结不丢数据。 | FR-10, BR-09, BR-14 |
| FR-16 | 到期宽限、冻结只读与冷归档守护任务（周期定时调度 + 管理端手动触发） | 系统时间 `now` | 扫描并流转四类到期订阅：<br>1. `TRIAL` 且 `currentPeriodEnd <= now` → 直接置 `FROZEN_READONLY`（无宽限期）。<br>2. `ACTIVE` / `PENDING_DOWNGRADE`（未续费）且 `currentPeriodEnd <= now` → 置 `GRACE_PERIOD`，设置 `gracePeriodEnd = currentPeriodEnd + 7 天`。<br>3. `GRACE_PERIOD` 且 `gracePeriodEnd <= now` → 置 `FROZEN_READONLY`。<br>4. `FROZEN_READONLY` 且冻结满 90 天 → 置 `ARCHIVED`。<br>同时将已过期的 `subscription_addons` 标记为 `EXPIRED`，并在同一事务内原子刷新 `tenants.status` 与 `tenants.entitlements_snapshot`。 | 到期状态流转全自动闭环，冻结态即时阻断主动 AI 写任务。 | FR-10, BR-01, BR-03, BR-14 |
| FR-17 | 平台管理员发起「线下对公/人工开通」或「人工延期/赠期」 | `tenantId`、`actionType`（`MANUAL_ACTIVATE` / `MANUAL_EXTEND`）、`skuCode`/`billingCycle`（开通时）或 `extendDays`（延期时）、`offlinePaymentRef`（对公回单号/合同号，选填或按类型必填）、`reason`（必填）、`idempotencyKey` | 1. **线下对公/人工开通（`MANUAL_ACTIVATE`）**：校验管理员权限与幂等键，调用 985 读取对应 SKU 快照，直接复用 FR-06 同一套履约引擎生效主订阅/Add-on、发放首期积分（及年付赠分）、写入后续月度发分计划并原子刷新 `tenants.entitlements_snapshot`；记录线下收款凭据号与审批原因至商业审计日志。<br>2. **人工延期/赠期（`MANUAL_EXTEND`）**：对 `TRIAL` / `ACTIVE` / `PENDING_DOWNGRADE` / `GRACE_PERIOD` / `FROZEN_READONLY` 租户延长 `currentPeriodEnd`（`extendDays` 天，上限受校验），若原处 `GRACE_PERIOD` 或 `FROZEN_READONLY` 则恢复为 `ACTIVE`（若延期 `TRIAL` 则维持 `TRIAL`）并同步顺延生效中 Add-on 到期日，原子刷新 `entitlements_snapshot` 并写审计日志。 | 支持大客户对公签单与销售定向赠期交付，底层权益与积分完全统一且 100% 可审计、幂等。 | FR-06, FR-10, BR-16 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-CHG-01 | 全仓历史枚举与 Seed 彻底去 KYB 化清洗 | `packages/shared`、`packages/db`、`packages/billing`、`apps/*` | 原行为：商业订阅/租户状态与体验版套餐使用 `KYB_TRIAL` / `UNVERIFIED` / `TRIAL_KYB_990` / `认证体验版`。<br>本次行为：全仓一次性重命名为 `TRIAL`（新手体验期/新手体验版）、`INACTIVE`（未订阅）、`TRIAL_PACK_990`、`新手体验版`，配套 PG 数据迁移脚本将存量 `tenants.status`、`subscriptions.status`/`plan_code`、`catalog_skus.sku_code`/`plan_code`、`tenants.entitlements_snapshot`、`pricing_meters.plan_discount_bps` 同步迁移，并全面回归 985/993/996/997/991/992/987 既有测试。 | 全仓商业订阅与 993 企业实名认证在命名与数据层面 100% 物理正交，零 `KYB_TRIAL` / `UNVERIFIED` 残留。 | BR-01, BR-02 |
| FR-CHG-02 | 校验订阅状态跃迁（`packages/billing/src/domain/state-machine.ts`） | `from: SubscriptionStatus`, `to: SubscriptionStatus` | 原行为：仅允许 `UNVERIFIED -> KYB_TRIAL -> ACTIVE`。<br>本次行为：按新枚举更新合法跃迁表，**新增允许 `INACTIVE -> ACTIVE`**（支持新注册商家跳过 9.9 元直接购买正式套餐），同时允许退款回滚与管理端人工恢复所需的受控跃迁。 | 新商家跳过 9.9 元直购正式套餐不再被状态机拦截。 | FR-01, FR-06, BR-01 |
| FR-CHG-03 | 解析租户权益快照（`packages/billing/src/domain/quota.ts`） | `tenants.entitlements_snapshot` JSONB | 原行为：仅解析 `planCode`（兜底 `KYB_TRIAL`）与 4 项基础配额上限。<br>本次行为：更新默认兜底为 `TRIAL`，扩展解析并透出 `subscriptionStatus`、`maxStorageGb`、`enabledAgents`、`canExecuteActiveAiTasks` 等字段，供 985 `TenantContext.entitlements` 与 DSH Runtime 直接消费。 | 上层业务与鉴权上下文直接获取权威能力与配额快照。 | FR-10, BR-03 |

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **订阅状态机权威流转**：`INACTIVE` 可流转至 `TRIAL`（购 9.9 元新手体验包）或 `ACTIVE`（直购正式套餐/线下首开）；`TRIAL` 到期直接进 `FROZEN_READONLY`（不享 7 天宽限期）；`ACTIVE`/`PENDING_DOWNGRADE` 到期未续费进 `GRACE_PERIOD`（宽限 7 天），宽限期满进 `FROZEN_READONLY`，冻结满 90 天进 `ARCHIVED`；`FROZEN_READONLY` 重新购买任意正式套餐或人工延期立即恢复 `ACTIVE`。 | FR-01, FR-06, FR-16, FR-17, FR-CHG-01, FR-CHG-02 |
| BR-02 | **9.9 元体验包与 KYB 彻底正交**：购买 `TRIAL_PACK_990`（`TRIAL_PACK`）绝不依赖也不修改 `tenants.kyb_status`；其购买资格完全由 985 `eligibilityRule` 驱动（默认注册 30 天内、每租户限购 1 次、从未付费）且仅允许 `INACTIVE` 态购买。 | FR-02, FR-06, FR-CHG-01 |
| BR-03 | **AI 执行权与状态映射**：仅 `TRIAL`、`ACTIVE`、`PENDING_DOWNGRADE`、`GRACE_PERIOD` 允许执行主动 AI 写任务（`canExecuteActiveAiTasks = true`）；`INACTIVE`、`FROZEN_READONLY`、`ARCHIVED` 禁止主动 AI 写任务（`canExecuteActiveAiTasks = false`），其中 `FROZEN_READONLY` 保留只读看板与数据导出权限。`tenants.status` 与 `subscriptions.status` 同步映射（其中 `PENDING_DOWNGRADE` 映射至 `tenants.status = 'ACTIVE'`）。 | FR-10, FR-16, FR-CHG-03 |
| BR-04 | **季/年付按月逐期发分与年付赠分规则**：月付发放 1 期；季付（3 个月）与年付（12 个月）支付成功时仅即时发放第 1 期月赠积分（有效至第 1 个账单月结束，到期清零），剩余月份（第 2~3 月或第 2~12 月）生成月度发分计划由守护任务按账单日逐月发放；年付额外加赠的 1 个月基础积分（`yearlyBonusMonths`）在首月支付成功时同步发放为独立赠分桶，有效期与主订阅 `currentPeriodEnd` 同日到期。 | FR-01, FR-06, FR-14 |
| BR-05 | **价格与快照不可变（Immutable Snapshot）**：所有下单报价必须实时调用 985 动态目录与算价引擎，并将 SKU 编码、版本号、单价、折扣、明细行与积分规则完整固化进 994 订单 `bizSnapshot`；支付履约与后续退款试算严格读取订单 `bizSnapshot`，不受管理端后续调价或下架影响。 | FR-01 ~ FR-06, FR-11 |
| BR-06 | **途中升级（同周期补差 + 短周期直升长周期）与积分补足口径**：<br>1. **同周期升更高档位**：保持原 `billingCycle` 与原 `currentPeriodEnd` 不变；按剩余天数补差实付微元，按当前账单月剩余天数比例即时补发当月积分差额（有效至当前账单月结束）；**若为年付（`YEARLY`）升级，同步按剩余天数比例补发年付额外赠分差额** `floor((newYearlyBonus - oldYearlyBonus) × remainingDays / totalDays)`（独立桶，与主订阅同日到期）；后续未执行月度发分计划自动切换为新套餐月赠额度。<br>2. **短周期直升长周期（月→季/年、季→年，同档或更高档）**：旧套餐当前周期未用残值 `oldResidualMicros` 直接抵扣新长周期实付额 `payDelta = max(0, newCyclePrice - oldResidualMicros)`；若存在生效中 Add-on，其旧残值同步折抵或按新长周期顺延补齐至新 `currentPeriodEnd`（保持同日到期对齐）；升级生效时刻重置 `currentPeriodStart = now` 与新 `currentPeriodEnd`，即时发放新周期第 1 期月赠（及年付额外赠分）并重建月度发分计划。<br>严禁反向降档或长周期变短周期。金额与积分一律 BigInt 整数运算，严禁浮点。 | FR-03, FR-06 |
| BR-07 | **续费周期顺延口径**：`ACTIVE`/`PENDING_DOWNGRADE` 态提前续费时，新周期从原 `currentPeriodEnd` 无缝顺延；`GRACE_PERIOD` 宽限期内补缴续费时，新周期从原 `currentPeriodEnd` 连续顺延（确保宽限期不白嫖；若顺延后仍早于当前时间则从 `now` 起算）；`FROZEN_READONLY` 重新订阅从支付成功时刻 `now` 开启新周期。 | FR-05, FR-06 |
| BR-08 | **Add-on 同日到期对齐与合单续费**：所有途中增购的 Add-on 其 `expiresAt` 强制等于主订阅 `currentPeriodEnd`；主套餐续费时自动汇总当前生效中 Add-on 形成一张多明细行（`lineItems`）合并单，允许商家显式移除不需要续期的 Add-on；生效中 Add-on 的配额增量（门店、子账号、桌面节点、自媒体账号、存储 GB）实时叠加写入 `tenants.entitlements_snapshot`。 | FR-04, FR-05, FR-06, FR-10 |
| BR-09 | **降级防套利与超额资源自动冻结规则**：严禁当月降级退现金，降级仅支持预约下周期生效（且不允许降级至 `TRIAL`）；预约降级或续费移除 Add-on 时若当前资源超额，返回预警不阻断；在生效日自动切换时，若活跃门店数超限，按 `createdAt DESC`（创建时间倒序）自动将超额门店置为 `FROZEN`（强制保留最早创建的 1 家默认总店）；若活跃子账号数超限，按 `createdAt DESC` 自动将超额非老板子账号置为 `DISABLED`（强制保留 `tenant_owner`）。冻结不删除任何业务数据，后续升级或增购后可手动恢复。 | FR-05, FR-07, FR-15 |
| BR-10 | **退款入口与权限边界**：本期商业退款仅限管理端 `platform_admin`（具备退款权限）发起，商家端不开放自助退款；所有商业退款必须经 984 退款服务先试算/校验门禁再透传调用 994 退款服务；994 双付异常（`DUPLICATE_PAID`）独立退款由 994 自行闭环，不触发 984 权益回滚。 | FR-11, FR-12, FR-13 |
| BR-11 | **RefundPolicyRegistry 三类标准策略**：<br>1. **积分消耗比例策略**（体验包 / 算力加油包）：`maxRefundMicros = floor(linePayMicros × remainingPoints / grantedPoints)`（剩余积分取自 995 对应来源批次当前未过期可用余额）。<br>2. **时间与月赠取低策略**（主套餐首购 / 升级 / 续费主行）：`timeCap = floor(linePayMicros × remainingDays / totalDays)`；`creditCap = floor(linePayMicros × remainingGrantedPoints / totalIssuedPoints)`（仅统计该订单截至试算时刻已实际发放的积分批次）；`maxRefundMicros = min(timeCap, creditCap)`。<br>3. **配额空闲前置阻断策略**（Add-on 单购 / 续费 Add-on 行）：计算移除该 Add-on 后的租户新配额上限，逐项校验 `newMaxStores >= activeStoreCount` 且 `newMaxSubAccounts >= activeSubAccountCount`，任一项不满足即 `blocked = true` 硬阻断退款；放行时 `maxRefundMicros = floor(linePayMicros × remainingDays / totalDays)`。 | FR-11, FR-12 |
| BR-12 | **客诉折让旁路（Goodwill Allowance）**：管理员显式选择 `GOODWILL_ALLOWANCE` 模式时，跳过三类策略金额折算与配额占用阻断，仅校验 `0 < amountMicros <= 订单剩余可退微元` 且必填非空客诉原因；退款终态回调中严禁回收积分或撤销任何订阅/Add-on 权益，必须落独立审计日志标记折让金额、原因与操作人。 | FR-11, FR-12, FR-13 |
| BR-13 | **单向依赖与零跨表直查**：984 所在业务域在编译期仅单向依赖 985（Catalog/Pricing）、994（Order/Refund + `OrderFulfillmentRegistry`）、995（Credit `grantCredits`/`revokeBySource`/批次查询）、996（Tenant/Store/Team 公开 Port）；严禁反向污染 985/994/995/996 使其依赖订阅概念，严禁跨业务域直查对方底层表。 | 全局 |
| BR-14 | **守护任务幂等与多实例防重**：按月发分、预约降级切换、到期宽限/冻结/冷归档三大守护任务必须使用 Redis 分布式锁或行级乐观锁/状态条件更新防并发双执行，全部操作支持幂等重跑与审计追溯；所有查询/更新租户业务数据必须显式传入 `tenantId` 过滤（跨租户扫描类守护任务与管理端接口命名明确区分 `*Platform`）。 | FR-14, FR-15, FR-16 |
| BR-15 | **商家端与管理端操作权限**：下单（新购/体验包/加油包/升级/增购/续费）、预约降级与取消降级仅限 `tenant_owner` 执行；订阅与权益只读查询允许租户内已登录成员按 `ROLE_PERMISSIONS` 查看；退款试算、发起退款、线下对公/人工开通、人工延期、跨租户订阅查询与手动触发守护任务仅限 `platform_admin`。 | FR-01 ~ FR-17 |
| BR-16 | **线下对公/人工开通与延期风控审计**：`MANUAL_ACTIVATE` 必须传入明确 `idempotencyKey` 与审批 `reason`（线下对公收款时填写 `offlinePaymentRef` 凭据号）；`MANUAL_EXTEND` 单次延期天数须在受控正整数范围内（如 `1 ~ 365` 天），同步顺延生效中 Add-on 到期日以维持 Co-termination 不变量；所有人工操作均落不可篡改商业审计日志。 | FR-17 |
| BR-17 | **加油包与 Add-on 购买前置门禁**：算力加油包（`CREDIT_PACK`）仅限正式订阅生效中（`ACTIVE`/`PENDING_DOWNGRADE`/`GRACE_PERIOD`）购买；Add-on（`ADDON`）仅限 `ACTIVE`/`PENDING_DOWNGRADE` 购买。`INACTIVE` 与 `TRIAL` 严禁购买加油包与 Add-on，杜绝付完钱却因订阅未激活或体验到期被锁死的客诉。 | FR-02, FR-04 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **资金与积分零浮点精度漂移**：所有金额以 `BIGINT` 整数微元（`1 元 = 1,000,000 微元`）、积分以整数点计算，涉及乘除比例折算采用 `BigInt` 整数算术。 | 单元测试 + 集成测试覆盖大额与极端比例边界 |
| NFR-02 | **回调与并发强幂等**：同一订单重复触发 `onOrderPaid` / `onOrderRefunded` 或并发发起相同 `idempotencyKey` 下单/人工开通/退款，不产生重复订阅变更、重复发分、重复 Add-on 或重复回滚。 | PG + Redis 真库并发/重放集成测试 |
| NFR-03 | **事务原子性**：订单履约或人工开通（订阅/Add-on 变更 + 995 积分入账 + `tenants.entitlements_snapshot` 刷新）在同一数据库事务内原子提交，任一步骤失败整体回滚，无半成品状态。 | PG 真库故障注入/事务回滚集成测试 |
| NFR-04 | **多租户绝对隔离与审计可追溯**：所有租户侧读写强制显式 `tenantId` 过滤，关键状态流转、降级冻结、线下开通/延期、退款试算与客诉折让均记录带 `traceId`/`tenantId`/`actorId` 的结构化日志与审计记录。 | 代码静态核查 + 跨租户越权集成测试 |

## 7. 范围与边界（Scope）

- **包含**：
  - 全仓历史枚举与 Seed 去 KYB 化彻底重命名（`KYB_TRIAL -> TRIAL`、`UNVERIFIED -> INACTIVE`、`TRIAL_KYB_990 -> TRIAL_PACK_990`）及 PG 数据迁移（FR-CHG-01）。
  - 租户订阅全生命周期状态机升级与持久化服务（FR-01 ~ FR-10、FR-CHG-02 ~ FR-CHG-03）。
  - 六类商业订单（新手体验包、主套餐首购、途中同周期/短升长升级、Add-on 增购、主套餐合并 Add-on 续费、算力加油包）的报价预览、下单与 994 `OrderFulfillmentRegistry` 履约处理器注册（FR-01 ~ FR-06）。
  - 预约降级、取消预约与生效日超额门店/子账号自动冻结闭环（FR-07 ~ FR-08、FR-15）。
  - `tenants.entitlements_snapshot` 与 `tenants.status` 原子刷新及双端订阅权益只读查询接口（FR-09 ~ FR-10）。
  - `RefundPolicyRegistry` 三类退款策略试算、Add-on 占用量前置阻断门禁、客诉折让旁路、商业退款发起入口与 `onOrderRefunded` 逆向回滚闭环（FR-11 ~ FR-13）。
  - 三大后台守护任务（按月发分、预约降级切换、到期宽限/冻结/冷归档）及管理端手动触发/运维校验入口（FR-14 ~ FR-16）。
  - 管理端 B2B 线下对公/人工开通与人工延期/赠期受控入口（FR-17）。
- **不包含**：
  - 商家端前端购买页/收银台、管理端订阅与退款操作前端页面（由 992 或后续独立前端 Feature 承接；但 FR-CHG-01 枚举重命名同步涉及已有前端代码的类型与展示映射修复）。
  - 独立通讯余额账本（`telecom_ledger`）充值、SIP 外呼话单扣减与短信计费（留给后续外呼/短信业务 Feature）。
  - 微信/支付宝免密自动扣款签约（周期自动代扣）；本期续费由商家主动发起合并单支付或管理端线下录入。
  - 发票开具、电子合同签署与冷归档至 COS 的实际物理数据转储脚本（本期仅完成 `ARCHIVED` 状态流转与权益阻断）。
- **依赖**：
  - 985（已完成）：`catalog_skus` / `catalog_sku_versions` 动态目录、购买资格求值与 BigInt 算价纯函数。
  - 994（已完成）：订单创建、零元单直通、原路退款与 `OrderFulfillmentRegistry`（`onOrderPaid` / `onOrderRefunded`）。
  - 995（已完成）：`grantCredits`、`revokeBySource`（`REVOKE_REMAINING`）及按来源批次查询剩余积分接口。
  - 996（已完成）：`tenants.entitlements_snapshot`、`stores`（`ACTIVE`/`FROZEN`）与 `users`（`ACTIVE`/`DISABLED`）公开查询与冻结能力。

## 8. 研发资源（按需）

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 设计基线 | [docs/subscription-billing-design.md](../../../docs/subscription-billing-design.md) | 套餐矩阵、状态机、Proration 与 Add-on 对齐参考 | 已核验 |
| RES-02 | 现有 Schema | [packages/db/src/schema/billing.ts](../../../packages/db/src/schema/billing.ts) | `subscriptions`、`subscription_addons` 现有表定义 | 已核验 |
| RES-03 | 现有枚举与状态机 | [packages/shared/src/enums.ts](../../../packages/shared/src/enums.ts) / [state-machine.ts](../../../packages/billing/src/domain/state-machine.ts) | FR-CHG-01/02 去 KYB 化重命名与跃迁扩展基线 | 已核验 |
| RES-04 | 994 履约契约 | [apps/api/src/modules/order/order-fulfillment.registry.ts](../../../apps/api/src/modules/order/order-fulfillment.registry.ts) | `OrderFulfillmentHandler` 注册契约 | 已核验 |
| RES-05 | 995 积分契约 | [apps/api/src/modules/credit/credit-inflow.service.ts](../../../apps/api/src/modules/credit/credit-inflow.service.ts) / [credit-revoke.service.ts](../../../apps/api/src/modules/credit/credit-revoke.service.ts) | 积分发分与按来源回收契约 | 已核验 |

### 业务枚举与预置数据

| 枚举/字段 | 值 | 显示名/含义 | 默认、排序、停用或空值规则 |
|---|---|---|---|
| `PlanCode`（清洗后） | `TRIAL` / `STARTER` / `GROWTH` / `FLAGSHIP` | 新手体验版 / 单店启航版 / 全域增长版 / 连锁旗舰版 | 原 `KYB_TRIAL` 重命名为 `TRIAL`；rank 依次 0/1/2/3 |
| `SubscriptionStatus`（清洗后） | `INACTIVE` / `TRIAL` / `ACTIVE` / `PENDING_DOWNGRADE` / `GRACE_PERIOD` / `FROZEN_READONLY` / `ARCHIVED` | 未订阅 / 体验期 / 正式生效中 / 预约降级 / 宽限期 / 只读冻结 / 已归档 | 原 `UNVERIFIED -> INACTIVE`、`KYB_TRIAL -> TRIAL`；默认 `INACTIVE` |
| `TenantStatus`（清洗后） | `INACTIVE` / `TRIAL` / `ACTIVE` / `GRACE_PERIOD` / `FROZEN_READONLY` / `ARCHIVED` | 未订阅 / 体验期 / 正式生效中 / 宽限期 / 只读冻结 / 已归档 | 与订阅态同步映射，与 `kyb_status` 正交 |
| 体验包 SKU 编码（清洗后） | `TRIAL_PACK_990` | 9.9 元新手体验包 | 原 `TRIAL_KYB_990` 迁移重命名 |
| 订单 `bizDomain` | `subscription` | 订阅与商业履约域 | 注册至 994 `OrderFulfillmentRegistry` 的唯一域名 |
| 订单 `bizType` | `TRIAL_PACK_PURCHASE` / `PLAN_PURCHASE` / `PLAN_UPGRADE` / `ADDON_PURCHASE` / `PLAN_RENEWAL` / `CREDIT_PACK_PURCHASE` | 体验包 / 主套餐首购 / 途中升级 / Add-on 增购 / 合单续费 / 加油包 | 6 类商业订单唯一路由键 |
| 商业退款模式 `SubscriptionRefundMode` | `STANDARD_REVOKE` / `GOODWILL_ALLOWANCE` | 标准撤销退款 / 客诉折让旁路 | 默认 `STANDARD_REVOKE`；`GOODWILL_ALLOWANCE` 仅管理端可用 |
| Add-on 状态 `SubscriptionAddonStatus` | `ACTIVE` / `EXPIRED` / `REVOKED` | 生效中 / 已到期 / 已退款撤销 | 默认 `ACTIVE`；仅 `ACTIVE` 计入配额与续费合单 |
| 管理端人工动作 `ManualSubscriptionAction` | `MANUAL_ACTIVATE` / `MANUAL_EXTEND` | 线下对公/人工开通 / 人工延期/赠期 | 仅 `platform_admin` 可调用，强制审计 |

## 9. 验收标准（Acceptance Criteria）

### AC-01：新注册商家跳过 9.9 元直购正式套餐（含年付按月发分与年付赠分）

**关联**：FR-01, FR-06, FR-10, FR-CHG-01, FR-CHG-02, BR-01, BR-04

- **Given**：租户处于 `INACTIVE` 且 `kyb_status = 'UNSUBMITTED'`，985 中 `PLAN_GROWTH` 为 `ACTIVE`。
- **When**：企业主理人下单购买 `PLAN_GROWTH` 年付（`YEARLY`）并完成支付（994 回调 `onOrderPaid`）。
- **Then**：
  - 订阅状态直接跃迁为 `ACTIVE`（不要求先购 9.9 元或通过 KYB），`tenants.status = 'ACTIVE'`。
  - 995 立即发放第 1 期月赠积分（45,000 点，有效期 1 个账单月）+ 年付额外赠分独立桶（45,000 点，有效期与 `currentPeriodEnd` 同日到期）；同时生成第 2~12 期共 11 条待执行月度发分计划。
  - `tenants.entitlements_snapshot` 原子更新为全域增长版配额（3 门店 / 10 子账号 / 2 桌面节点 / 15 自媒体账号、`canExecuteActiveAiTasks = true`）。
- **验证方式**：PG + Redis 集成测试。

### AC-02：9.9 元新手体验包与 KYB 解耦、购买门槛拦截及 30 天到期直转冻结

**关联**：FR-02, FR-04, FR-06, FR-16, BR-01, BR-02, BR-03, BR-17

- **Given**：新注册租户处于 `INACTIVE` 且未做 KYB 实名认证。
- **When**：
  1. 在 `INACTIVE` 态尝试购买 `CREDIT_PACK_100` 或 `ADDON_EXTRA_STORE`；
  2. 购买 `TRIAL_PACK_990` 并支付成功，在 `TRIAL` 态再次尝试购买 `CREDIT_PACK_100` 与 `ADDON_EXTRA_STORE`；
  3. 将系统时间推进至 30 天到期后触发到期守护任务。
- **Then**：
  - 步骤 1、2 中对加油包与 Add-on 的购买均被前置门禁拒绝并提示先开通正式套餐。
  - 购买 `TRIAL_PACK_990` 成功后订阅变为 `TRIAL`，`tenants.kyb_status` 保持 `UNSUBMITTED` 不变，995 发放 5,000 积分（30 天有效），`canExecuteActiveAiTasks = true`。
  - 30 天到期执行守护任务后，订阅不进入 `GRACE_PERIOD`，直接变为 `FROZEN_READONLY`，`canExecuteActiveAiTasks = false`。
- **验证方式**：PG + Redis 集成测试。

### AC-03：途中升级（同周期含年付赠分差额 + 短周期直升长周期）

**关联**：FR-03, FR-06, FR-10, BR-06

- **Given**：
  - 场景 A：租户处于 `ACTIVE`，为 `STARTER` 年付（剩余 180/365 天）。
  - 场景 B：租户处于 `ACTIVE`，为 `STARTER` 月付（剩余 15/30 天）。
- **When**：
  - 场景 A 下单同周期升级至 `GROWTH` 年付并支付成功；
  - 场景 B 下单跨周期直升 `GROWTH` 年付并支付成功；
  - 场景 C 尝试从 `GROWTH` 年付反向切换为 `GROWTH` 月付。
- **Then**：
  - 场景 A：`currentPeriodEnd` 不变，实付补差与 BigInt 纯函数一致，995 除补发当月积分差额外，**同步按剩余比例补发年付额外赠分差额**（独立桶，与主订阅同日到期），后续月度发分计划切换为 `GROWTH` 额度。
  - 场景 B：旧月付未用残值准确抵扣新 `GROWTH` 年付实付额，生效时刻重置为新的 12 个月周期，即时发放新周期第 1 期月赠 + 年付额外赠分，重建第 2~12 期月度发分计划。
  - 场景 C：长周期变短周期被明确拒绝。
- **验证方式**：纯函数单测 + PG 集成测试。

### AC-04：Add-on 同日到期对齐增购与续费合单（含移除预警）

**关联**：FR-04, FR-05, FR-06, FR-10, BR-08, BR-09

- **Given**：租户处于 `ACTIVE`（`STARTER`，1 门店上限），剩余 15 天到期。
- **When**：增购 2 份 `ADDON_EXTRA_STORE`（每份 +1 门店 / +2 子账号）并支付成功；新建 1 家分店（当前共 2 家活跃门店）；再发起主套餐续费报价（分别测试「保留 Add-on」与「移除全部 Add-on」）。
- **Then**：
  - 增购后 `subscription_addons.expiresAt` 严格等于主订阅 `currentPeriodEnd`，`tenants.entitlements_snapshot.maxStores = 3`、`maxSubAccounts = 7`。
  - 续费保留 Add-on 时，合并单 `lineItems` 包含主套餐与该 Add-on，支付成功后主订阅与 Add-on 到期日同步顺延。
  - 续费移除全部 Add-on 时，报价响应返回门店超额预警（当前 2 > 续费后上限 1），但不阻断下单。
- **验证方式**：PG + Redis 集成测试。

### AC-05：预约降级与生效日超额门店/子账号倒序自动冻结

**关联**：FR-07, FR-08, FR-15, FR-10, BR-09

- **Given**：租户处于 `ACTIVE`（`GROWTH`，3 门店 / 10 子账号），当前已创建 3 家活跃门店（S1 最早、S2、S3 最晚）和 5 个活跃账号（1 个 `tenant_owner` + 4 个子账号 U1~U4）。
- **When**：提交预约降级至 `STARTER`（1 门店 / 3 子账号）；到期后触发预约降级切换守护任务。
- **Then**：
  - 提交预约时订阅变为 `PENDING_DOWNGRADE`（当期配额不变），响应明确提示超额 2 家门店与 2 个子账号。
  - 到期触发守护任务后，订阅切为 `ACTIVE`（`STARTER`）；S3、S2 按创建时间倒序自动置为 `FROZEN`（保留最早总店 S1 为 `ACTIVE`）；最晚创建的 2 个非老板子账号置为 `DISABLED`（保留 `tenant_owner`）；数据零删除，`entitlements_snapshot` 刷新为 `STARTER` 配额。
- **验证方式**：PG 集成测试。

### AC-06：RefundPolicyRegistry 三类策略试算与 Add-on 超限前置阻断

**关联**：FR-11, FR-12, FR-13, BR-10, BR-11

- **Given**：存在三笔已支付订单：① 加油包（10,000 点，已消耗 4,000 点，剩 6,000 点）；② 主套餐月付（剩余 20/30 天，但当月赠分已消耗 80% 仅剩 20%）；③ `ADDON_EXTRA_STORE`（租户当前活跃门店数 2，撤销后上限降至 1）。
- **When**：管理员依次对三笔订单执行 `STANDARD_REVOKE` 试算与发起退款。
- **Then**：
  - ① 加油包最大可退额为实付额的 60%（向下取整微元）；发起退款成功后 995 回收剩余 6,000 点。
  - ② 主套餐按时间（66.6%）与积分剩余（20%）取低，最大可退额为实付额的 20%，超额发起退款被拒绝；合规退款成功后 995 回收剩余积分且首购单退回 `FROZEN_READONLY`。
  - ③ Add-on 试算返回 `blocked = true` 及超额门店明细；直接调用发起退款接口被硬阻断，994 不会创建退款单，现有门店零受影响。
- **验证方式**：单测 + PG + Redis 集成测试。

### AC-07：客诉折让旁路只退钱不回滚任何权益

**关联**：FR-11, FR-12, FR-13, BR-12

- **Given**：租户处于 `ACTIVE` 且拥有生效中 Add-on 与 995 积分余额，管理员针对某笔已支付订单发起 `GOODWILL_ALLOWANCE` 退款（金额不超过剩余可退额，附原因）。
- **When**：994 完成原路退款并回调 `onOrderRefunded`。
- **Then**：
  - 994 退款单状态为 `SUCCEEDED`。
  - 租户订阅状态、`subscription_addons`、995 积分余额与 `tenants.entitlements_snapshot` **全部保持原样零变化**，并写入客诉折让审计日志。
- **验证方式**：PG + Redis 集成测试。

### AC-08：三大守护任务幂等与宽限→冻结→冷归档全流转

**关联**：FR-14, FR-15, FR-16, BR-14, NFR-02

- **Given**：存在待发分季付订阅、到期未续费正式订阅、宽限满 7 天订阅、冻结满 90 天订阅。
- **When**：连续两次执行按月发分、到期宽限/冻结/冷归档守护任务。
- **Then**：
  - 第 1 次执行准确完成当期月度发分（无重复）、`ACTIVE -> GRACE_PERIOD (+7d)`、`GRACE_PERIOD -> FROZEN_READONLY`、`FROZEN_READONLY -> ARCHIVED` 并刷新 `entitlements_snapshot`。
  - 第 2 次重放完全幂等，无重复发分、无重复状态变更或报错。
- **验证方式**：PG + Redis 集成测试。

### AC-09：管理端 B2B 线下对公人工开通与人工延期闭环

**关联**：FR-17, FR-10, BR-15, BR-16, NFR-02

- **Given**：某大客户处于 `INACTIVE`（或 `FROZEN_READONLY`），已完成对公转账；另有一客户处于 `ACTIVE` 且含 1 份生效中 Add-on。
- **When**：`platform_admin` 分别调用 `MANUAL_ACTIVATE`（开通 `PLAN_FLAGSHIP` 年付，带对公回单号与幂等键）并重复提交一次相同幂等键；随后对另一客户调用 `MANUAL_EXTEND`（延期 30 天，带原因）。
- **Then**：
  - `MANUAL_ACTIVATE` 首次成功激活 `FLAGSHIP` 年付、发放第 1 期月赠 + 年付赠分、生成后续 11 期计划、刷新 `entitlements_snapshot` 并写审计日志；相同幂等键重放返回幂等结果零双发。
  - `MANUAL_EXTEND` 准确顺延主订阅与生效中 Add-on 到期日 30 天并刷新权益快照与审计日志。
- **验证方式**：PG + Redis 集成测试。

### AC-10：全仓去 KYB 化枚举清洗、并发幂等与多租户权限隔离

**关联**：FR-CHG-01, FR-01 ~ FR-17, BR-15, NFR-02, NFR-03, NFR-04

- **Given**：完成全仓 `KYB_TRIAL -> TRIAL`、`UNVERIFIED -> INACTIVE`、`TRIAL_KYB_990 -> TRIAL_PACK_990` 替换与 PG 迁移；同时构造非 `tenant_owner` 越权写操作、跨租户查询与同一订单重复回调。
- **When**：执行全仓静态检索、TypeScript 编译、既有单元测试与真库集成测试。
- **Then**：
  - `packages/` 与 `apps/` 源码中不再存在 `KYB_TRIAL`、`UNVERIFIED`、`TRIAL_KYB_990` 历史命名，PG 迁移脚本在存量数据上幂等通过，全仓编译与单测零回归。
  - 非 `tenant_owner` 写操作返回 403；跨租户查询返回 404/403 零数据泄露；重复回调幂等返回零重复写入。
- **验证方式**：静态代码检索 + `pnpm typecheck` / `pnpm test` + PG 集成测试。

## 待确认事项

无（商业模式复审与核心规则已在 984 需求讨论中全部拍板确认）。

## 变更记录（维护时）

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-05 | 初版 PRD 编写：基于 `BRIEF.md` 与上下游底座事实产出初始规格 | 全文 |
| 2026-12-05 | 商业模式复审升级：① 全仓去 KYB 化枚举清洗（`KYB_TRIAL->TRIAL`、`UNVERIFIED->INACTIVE`、`TRIAL_KYB_990->TRIAL_PACK_990`）；② 加油包与 Add-on 仅限正式订阅生效中购买（BR-17）；③ 升级放开短周期直升长周期并补齐年付升级额外赠分差额（FR-03/BR-06）；④ 新增管理端线下对公/人工开通与人工延期能力（FR-17/BR-16/AC-09） | BF-01~02, FR-02~04, FR-06, FR-17, FR-CHG-01~03, BR-01~06, BR-16~17, AC-01~10 |
