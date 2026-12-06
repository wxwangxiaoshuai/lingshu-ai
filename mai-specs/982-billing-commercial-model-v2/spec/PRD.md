# PRD：商业模式 v2 底座重构与业务扩展点位预留

> 状态：draft | 负责人：wangxing | Profile：standard | 模板：`mai-specs/_templates/PRD.tmpl.md` | 有效需求来源：[BRIEF.md](../BRIEF.md) + [subscription-billing-design.md](../../../docs/subscription-billing-design.md) + 需求讨论已确认决策

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：
  - 平台最新商业模式已定稿为**“雇佣 AI 增长小队”极简订阅 + 真人/门店/电脑/自媒体全免费（零月付 Add-on）+ 统一能量点弹性消耗 + 独立通讯余额账本**（详见 [subscription-billing-design.md](../../../docs/subscription-billing-design.md)）。
  - 已结项的 985（商品目录与计量计价）、984（订阅生命周期与商业履约）、996（门店与团队治理）仍基于旧版商业模型构建：套餐编码为 `STARTER(¥299) / GROWTH(¥699) / FLAGSHIP(¥1699)`、存在 4 类月付 Add-on 与 `subscription_addons` 表、对门店与员工子账号按套餐档位做硬拦截并在降级时倒序冻结门店/禁用子账号、缺少 `ENTERPRISE` 大客户联系销售渠道与人工定制覆写、缺少 `LITE` 首月转正特惠 `¥99` 防套利机制、缺少 `PRO` 加油包 85 折、缺少月赠能量点 50% 单周期结转。
  - 同时，架构文档 `docs/subscription-billing-design.md` 中仍残留旧版 `UNVERIFIED -> KYB_TRIAL`（KYB 与 9.9 元强耦合）及旧占位表名 `pricing_rate_cards` 等不一致表述；未来 DSH Agent Runtime 所需的 AI 员工在编/跨档按次临时雇佣、素材超额日扣、知识库解析计量与独立通讯余额边界也尚未在商业底座预留统一契约与规则模板。
  - 983（双端订阅与计价前端工作台）即将启动，必须在前端对接前一次性零技术债压实后端、共享契约、数据库与全局文档。
- **目标**：
  - 一次性重构 `PlanCode` 为 `TRIAL / LITE / PRO / ENTERPRISE`，落地大客户 `CONTACT_SALES` 销售渠道（含仅管理端可见的内部默认指导价与按租户人工定制覆写）。
  - 彻底删除月付 `ADDON` 体系与 `subscription_addons` 表；将真人/门店/桌面/自媒体改为全免费 + 防滥用软上限，降级全链路无损不冻结门店与子账号。
  - 补齐商业模式 v2 核心转化与留存机制：`LITE` 首月转正特惠 `¥99` 及升档/退款防套利、`PRO/ENTERPRISE` 算力加油包档位折扣（默认 85 折）、正式订阅原始月赠能量点 50% 单周期结转。
  - 预留清晰、即插即用的未来业务接入扩展点位（AI 员工在编/按次临时雇佣判定与计量规则、素材超额日扣计量规则、知识库解析计量规则、独立通讯余额物理隔离边界），并同步压实全局文档，使 KYB 与商业订阅 100% 正交。
- **成功指标**：
  - 全仓旧枚举（`STARTER` / `GROWTH` / `FLAGSHIP`）、`ADDON` SKU、`ADDON_PURCHASE`、`subscription_addons` 表及降级冻结门店/子账号代码归零，全仓 typecheck、单测与真库集成测试 100% 通过。
  - `ENTERPRISE` 内部默认指导价在所有商家端 API 响应中 100% 脱敏不可见，仅管理端可见并支持人工定制覆写开通。
  - 首月特惠 `¥99` 升档补差严格按实付残值折算、加油包 85 折与月赠 50% 单周期结转（防二次滚存）在真库全链路验收通过。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 企业主理人（`tenant_owner`） | 新商家首购轻量获客组 | 作为未订阅过正式套餐的商家，我希望首次购买「轻量获客组（`LITE`）」月付时自动享受首月特惠 `¥99`（次月恢复 `¥199`），以便低门槛启动 AI 获客。 | FR-02, FR-CHG-01 |
| US-02 | 企业主理人（`tenant_owner`） | 购买算力加油包 | 作为「全能增长小队（`PRO`）」或大客户（`ENTERPRISE`）订阅商家，我希望购买算力加油包时自动按档位享受 85 折（或定制折扣），以便高频使用算力更具性价比。 | FR-03 |
| US-03 | 企业主理人（`tenant_owner`） | 淡季月赠积分未用完 | 作为正式订阅商家，我希望当月套餐赠送的能量点未用完部分按 50% 自动结转到下一账期且优先消耗，避免月底清零焦虑。 | FR-04 |
| US-04 | 企业主理人（`tenant_owner`） | 加门店/加员工/预约降级 | 作为商家老板，我希望免费新增门店和真人员工账号（仅受系统防滥用软上限保护），且降级套餐时绝不冻结我的门店或禁用员工账号，以便安心扩张团队。 | FR-CHG-02, FR-CHG-03 |
| US-05 | 平台管理员（`platform_admin`） | 大客户线下签单开通 | 作为平台管理员/销售运营，我希望在后台看到企业定制版（`ENTERPRISE`）的内部默认指导价（客户不可见），并在线下签约后按合同为指定租户覆写权益配额与实收金额开通订阅。 | FR-01, FR-CHG-04 |
| US-06 | 上层业务模块 / DSH Runtime | 运行时鉴权与按量计量 | 作为 Agent Runtime、素材库或知识库模块，我希望通过统一的权益快照、AI 员工准入判定函数和预置计量规则直接校验“在编 / 允许按次临时雇佣 / 拒绝”及扣减能量点，无需重复写商业逻辑。 | FR-05, FR-06 |
| US-07 | 研发与产品团队 | 查阅商业与架构文档 | 作为团队成员，我希望全局架构与计费文档与最新商业模式 v2 及 KYB 正交设计 100% 一致，消除历史冲突表述。 | FR-07 |

## 3. 总体业务流程

### BF-01：首月转正特惠 ¥99 与防套利升档流程

**参与者与起止**：未购买过正式套餐的企业主理人发起 `LITE` 月付报价/下单 → 支付履约生效 → 途中如需升级 `PRO`，按实付金额折算残值补差。

```mermaid
flowchart LR
    A[商家请求 PLAN_LITE 月付报价] --> B{是否从未购买正式套餐?}
    B -->|是| C[命中首月特惠: 实付 ¥99<br/>固化 actualPaidMicros=99元]
    B -->|否| D[按原价/周期折扣: 月付 ¥199]
    C --> E[支付履约生效 ACTIVE<br/>发首月 15,000 点]
    E --> F{当月途中申请升档 PRO?}
    F -->|是| G[旧残值按实付 ¥99 × 剩余天数/总天数 折算<br/>杜绝按原价 ¥199 套利 ¥100]
    F -->|否| H[下周期续费恢复标准价 ¥199]
```

**流程说明**：
- 租户只要历史上从未支付过任何正式主套餐（`LITE`/`PRO`/`ENTERPRISE`），无论之前是否买过 `¥9.9` 体验包，首次购买 `PLAN_LITE` **月付（`MONTHLY`）** 均自动命中首月特惠 `¥99`（每租户终身限 1 次）。
- 若首月特惠订单发生全额撤销退款，**不恢复**该租户的首月特惠资格。
- 关联规则：FR-02、BR-03 ~ BR-05。

### BF-02：月赠能量点 50% 单周期结转流程

**参与者与起止**：正式订阅原始月赠桶到达到期时刻 → 995 惰性过期或定时过期写下不可变 `EXPIRE` 核销流水（记录真实过期余量）→ 984 结转守护任务扫描未结转记录（或在过期前/后原子联动）→ 校验订阅状态与未结转标记 → 生成单周期结转桶。

```mermaid
flowchart LR
    A[原始月赠桶到期<br/>isCarryover=false] --> B[995 核销过期余量<br/>写入不可变 EXPIRE 流水]
    B --> C{过期余量 > 0 且订阅为<br/>ACTIVE / PENDING_DOWNGRADE?}
    C -->|否: 已耗尽/宽限/冻结/已退款| D[不结转, 标记已处理]
    C -->|是| E[计算 carryover = floor 过期余量 × carryoverRateBps / 10000]
    E --> F{carryover > 0?}
    F -->|否| D
    F -->|是| G[幂等发放结转桶: 继承 sourceRefId<br/>有效期 30 天 - 1 秒, isCarryover=true]
    G --> H[下周期结转桶到期<br/>因 isCarryover=true 不再二次结转]
```

**流程说明**：
- **杜绝与 995 惰性过期竞态**：结转计算以不可变 `EXPIRE` 核销流水中的实际过期未用余量为权威依据（若结转任务先于 995 过期扫到到期桶，则先触发该租户桶过期再读取核销余量），确保无论谁先执行，50% 结转均 100% 确定性生效、绝不丢失。
- 结转仅针对正式订阅的**原始月赠桶**（`PLAN_MONTHLY_GRANT`）；`TRIAL` 9.9 体验包、年付额外赠分桶、付费加油包、已结转桶均不参与结转。
- 结转桶继承原订单 `sourceRefId = sourceOrderId`（原单发生 `STANDARD_REVOKE` 退款时连带回收未用结转分），且优先于当月新发月赠桶被扣减。
- 关联规则：FR-04、BR-07、BR-08。

### BF-03：大客户 `ENTERPRISE` 内部指导价隔离与人工定制开通流程

**参与者与起止**：商家浏览商品目录看到 `ENTERPRISE` 为“联系销售”（价格脱敏） → 线下签约 → 管理员在管理端参考内部默认指导价并录入定制配额与实收金额 → 复用统一履约引擎原子生效；合约期内大客户可自助买加油包（享定制折扣），但续约与降级统一由管理端处理。

```mermaid
flowchart LR
    A[商家浏览商品目录] --> B[ENTERPRISE 标记 CONTACT_SALES<br/>脱敏隐藏内部指导价<br/>禁自助新购/升级/续费/降级]
    C[管理员配置/查看 PLAN_ENTERPRISE] --> D[可见内部默认指导价 basePriceMicros<br/>用于报价参考与后续核算]
    D --> E[线下签约后发起 MANUAL_ACTIVATE]
    E --> F[传入定制权益覆写 + 合同实收金额 + 对公凭据]
    F --> G[统一幂等履约引擎<br/>写入订阅快照/发分/刷新 entitlements_snapshot]
    G --> H[在期大客户可自助购买加油包<br/>自动应用定制 creditPackDiscountBps]
```

**流程说明**：
- 商家端商品目录与订阅接口对 `purchaseChannel === 'CONTACT_SALES'` 的 SKU 严格脱敏，禁止在 HTTP 响应体中返回 `basePriceMicros` 或周期价，且**禁止商家端发起 `ENTERPRISE` 自助新购、升档至 `ENTERPRISE`、自助续费与自助预约降级**（杜绝续费算价泄露指导价或私自清除大客户定制覆写）。
- `ENTERPRISE` 在期租户允许在商家端自助购买 `CREDIT_PACK_*` 加油包，自动按其定制覆写的 `creditPackDiscountBps` 折算。
- 管理端人工开通支持在 `ENTERPRISE` 默认基线上按租户定制覆写关键权益（月赠能量点、免费素材空间、云端并发上限、加油包折扣、AI 员工清单、防滥用软上限）并记录合同实收金额（`customContractAmountMicros`），后续可基于定制项自动核算真实价格。
- 关联规则：FR-01、FR-03、FR-CHG-04、BR-01、BR-02。

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 管理端配置/查询商品目录，或商家端查询商品目录与发起自助报价/下单/续费/降级 | `PLAN_ENTERPRISE` SKU 配置（含 `purchaseChannel: 'CONTACT_SALES'` 与内部默认指导价 `basePriceMicros`） | 1）在商品目录 SKU 模型中新增 `purchaseChannel`（`SELF_SERVE` \| `CONTACT_SALES`，默认 `SELF_SERVE`）。<br>2）管理端可读写 `PLAN_ENTERPRISE` 的 `basePriceMicros` 作为**内部默认指导价**，供销售报价参考及后续按人工配置核算真实价格。<br>3）商家端目录查询对 `CONTACT_SALES` SKU 强制脱敏，返回 `basePriceMicros: null` 且不返回周期试算价。<br>4）商家端**禁止对 `CONTACT_SALES` 套餐发起自助新购、升档至 `ENTERPRISE`、自助续费与自助预约降级**（均返回明确业务拒绝错误码，引导联系销售/管理端处理）；`ENTERPRISE` 在期租户仍可自助购买 `CREDIT_PACK` 加油包。 | 管理端可维护大客户默认指导价与基线；商家端零指导价泄露且合约变更受控，加油包自助不断档 | FR-03, FR-CHG-01, FR-CHG-04 |
| FR-02 | 租户发起 `PLAN_LITE` 月付报价或下单 | `skuCode='PLAN_LITE'`, `billingCycle='MONTHLY'`，及租户历史付费主套餐与待支付订单记录 | 1）在 `PLAN` SKU 扩展声明式首月特惠字段 `firstMonthPromoPriceMicros`（`PLAN_LITE` 预置 `99_000_000`，即 ¥99）。<br>2）报价与建单时校验：目标为 `MONTHLY` 且该租户历史上从未支付过任何正式主套餐（`LITE`/`PRO`/`ENTERPRISE`）时，自动按 `firstMonthPromoPriceMicros` 计价并在报价/订单快照中显式标记 `isFirstMonthPromo: true`、`listPriceMicros: 199_000_000`、`payableAmountMicros: 99_000_000`。<br>3）**并发待支付单防刷**：建单时若该租户已存在 `UNPAID` 的首月特惠订单，拒绝重复创建第二笔首月特惠单（提示复用原单或关单后再试）；履约 `onOrderPaid` 时二次校验，若已非首购则路由至 994 `CONFLICT` 人工处置。<br>4）升档补差（含升档 `PRO` 及同档短升长转 `LITE` 季/年付）严格以当前周期订单的**实际实付金额**（如 ¥99）而非目录原价（¥199）计算旧档位未用残值。 | 首月特惠 ¥99 自动生效；并发防刷、升档防套利、退款不恢复特惠资格 | FR-CHG-01 |
| FR-03 | 处于 `ACTIVE` / `PENDING_DOWNGRADE` / `GRACE_PERIOD` 状态的租户（含 `ENTERPRISE` 大客户）发起 `CREDIT_PACK` 加油包报价或下单 | `skuCode`（`CREDIT_PACK_*`）、`quantity` 及租户当前有效权益快照中的 `creditPackDiscountBps` | 1）读取租户当前有效订阅档位对应的 `creditPackDiscountBps`（`LITE=10000`、`PRO=8500`、`ENTERPRISE` 默认 `8500` 或定制值）。<br>2）基于 BigInt 单次向上取整计算实付：`ceil(basePriceMicros * quantity * discountBps / 10000)`。<br>3）在报价与订单 `bizSnapshot` 中固化原价、折扣 bps 与实付金额；非正式有效订阅态仍禁止购买加油包。 | `PRO` 与 `ENTERPRISE` 在期租户自助购买加油包自动按档位/定制折扣计价并固化到订单快照 | FR-01, FR-CHG-01 |
| FR-04 | 正式订阅原始月赠积分桶到期后由守护任务触发结转（或与 995 惰性过期联动） | 到期的 `SUBSCRIPTION` 原始月赠桶（`meta.isCarryover !== true` 且 `sourceType === 'PLAN_MONTHLY_GRANT'`）、对应 `EXPIRE` 核销流水中的实际过期余量、租户当前订阅状态及 `carryoverRateBps` | 1）新增订阅月赠结转处理逻辑（集成至订阅生命周期守护任务，支持管理端手动触发与测试时间注入）。<br>2）**防 995 惰性过期竞态**：扫描到期原始月赠桶时，若桶仍为 `ACTIVE` 则先触发 995 过期核销，随后统一读取该桶不可变 `EXPIRE` 流水记录的真实过期余量 `expiredPoints`（无论 995 惰性过期是否已抢先执行，均可准确读出过期余量）。<br>3）若 `expiredPoints > 0`、尚未执行过结转且租户当前订阅为 `ACTIVE` 或 `PENDING_DOWNGRADE`，按 `floor(expiredPoints * carryoverRateBps / 10000)` 计算结转点数。<br>4）结转点数 `> 0` 时，通过 995 `grantCredits` 以确定性幂等键 `carryover:{sourceBucketId}` 发放新桶（`bucketCategory: 'SUBSCRIPTION'`、`sourceType: 'PLAN_MONTHLY_CARRYOVER'`、**继承原桶 `sourceRefId = sourceOrderId`**、`expiresAt = 原桶到期时刻 + 30 天 - 1 秒` 确保早于新月赠桶优先扣减、`meta: { isCarryover: true, sourceBucketId }`）。<br>5）若原桶已标记 `isCarryover: true` 或订阅已进入 `GRACE_PERIOD`/`FROZEN_READONLY`/已退款，则跳过不结转。 | 原始月赠未用积分 50% 确定性结转 1 个周期、优先消耗、退款可连带回收、严防竞态丢失与二次滚存 | BR-07, BR-08 |
| FR-05 | 订阅履约、升级、降级、人工开通或读取租户权益时 | 主套餐快照（含人工定制覆写）与订阅状态 | 1）扩展 `TenantEntitlementsSnapshot`（同步更新 `tenants.entitlements_snapshot` 与 `TenantContext.entitlements`）：**将既有 `maxStorageGb` 统一重命名为 `freeStorageGb`**（避免双字段并存，语义为免费素材额度而非硬拦截上限），并新增 `allowTempHire: boolean`、`cloudConcurrencyLimit: number`、`creditPackDiscountBps: number`、`carryoverRateBps: number`；`maxStores / maxSubAccounts / maxDesktopNodes / maxSocialAccounts` 语义明确为防滥用软上限。<br>2）在 `@lingshu/billing` 沉淀纯函数 `checkAgentAccess(entitlements, agentCode)`，返回 `'INCLUDED'`（在编直用）\| `'TEMP_HIRE_ALLOWED'`（未在编但允许跨档按次临时雇佣，且订阅可执行 AI 任务）\| `'DENIED'`（不可用，附带原因码）。 | 无双字段技术债；DSH Agent Runtime 及上层业务可直接消费标准权益快照与 AI 员工准入判定 | FR-06, FR-CHG-01 |
| FR-06 | 系统初始化 Seed 或管理端查询计量规则列表 | 预置计量规则基线 | 在 985 现有 4 条规则（`llm.deepseek-chat`、`llm.vision-rpa`、`geo.probe`、`media.video-remix`）基础上，新增 3 条业务扩展点位预置规则（`ACTIVE` / `v1`）：<br>1）`kb.ingest`（知识库深度解析，`FLAT_UNIT`，`页`，默认 `2 点 / 页`）；<br>2）`storage.overage`（超额素材空间日扣，`FLAT_UNIT`，`GB·天`，默认 `10 点 / GB·天`）；<br>3）`agent.temp_hire`（跨档按次临时雇佣高阶 AI 员工，`FLAT_UNIT`，`次`，默认 `20 点 / 次`）。<br>同时保留 `telecom_ledger` 表并明确与 `credit_ledger` 物理隔离边界。 | 7 条预置计量规则即插即用，未来知识库/素材日扣/临时雇佣可直接复用 `MeteringService` | FR-05 |
| FR-07 | 本次重构交付时同步更新全局文档 | `docs/subscription-billing-design.md` 及相关架构文档 | 1）压实 [subscription-billing-design.md](../../../docs/subscription-billing-design.md)：补齐 `ENTERPRISE` 大客户档位说明、清洗残留的 `UNVERIFIED -> KYB_TRIAL` / `认证礼包` 表述为 `INACTIVE -> TRIAL` 且明确与 KYB 100% 正交、将旧占位表名 `pricing_rate_cards` 更新为 985 现网 `pricing_meters` / `catalog_skus`。<br>2）检索并清理 `docs/phase1-engineering-architecture.md`、`docs/system-technical-architecture.md` 中冲突的旧档位名与 Add-on 描述。 | 全局架构与计费文档与商业模式 v2 及现网实现 100% 一致 | FR-CHG-01, FR-CHG-02 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-CHG-01 | 全仓使用 `PlanCode`、套餐目录、预置 SKU 与计量规则 | 原 `TRIAL / STARTER / GROWTH / FLAGSHIP` 枚举与价格配额 | 原行为：四档为 `TRIAL(¥9.9) / STARTER(¥299) / GROWTH(¥699) / FLAGSHIP(¥1699)`，预置 11 个 SKU。<br>本次行为：全仓（`packages/shared`、`packages/billing`、`packages/db`、`apps/api` 及 `apps/web-*` 既有引用与单测）重构为 `TRIAL(0) / LITE(1, ¥199) / PRO(2, ¥599) / ENTERPRISE(3, 内部默认指导价 ¥1999)`；预置 7 个 SKU（1 个 `TRIAL_PACK` + 3 个 `PLAN` + 3 个 `CREDIT_PACK`）；同步更新 4 条已有计量规则的 `planDiscountBps` 键名；通过幂等 PG 迁移脚本将存量 `STARTER -> LITE`、`GROWTH/FLAGSHIP -> PRO`。 | 全仓枚举与目录数据 100% 对齐商业模式 v2，无历史档位残留 | FR-01, FR-02, FR-03, FR-05 |
| FR-CHG-02 | 任何涉及 Add-on 的商品目录、订阅下单、合单续费、退款与数据库表操作 | 原 `CATALOG_SKU_TYPES` 中的 `ADDON`、`ADDON_PURCHASE`、`subscription_addons` 表及相关接口/服务 | 原行为：支持 4 类月付 Add-on 增购、同日到期对齐、合单续费、Add-on 资源占用退款门禁与 `subscription_addons` 持久化表。<br>本次行为：彻底删除 `ADDON` 枚举值、`ADDON_PURCHASE` 业务类型、4 个 Add-on 预置 SKU、`/subscriptions/quotes/addon` 与 `/subscriptions/orders/addon` 路由、续费入参 `retainedAddonIds`、人工开通入参 `addons`、`RefundPolicyRegistry` 中的 Add-on 策略分支与门店/子账号超限退款阻断门禁（`RefundBlockReason`），以及 `subscription_addons` 表（PG 迁移执行 `DROP TABLE IF EXISTS subscription_addons`）。 | 零月付 Add-on，商业下单与退款链路大幅简化且无死代码与过期门禁 | FR-CHG-01, FR-CHG-03 |
| FR-CHG-03 | 商家创建/启用门店、新增/审批子账号，或订阅到期执行预约降级切换 | 996 门店/团队配额校验与 984 `runDowngradeSwitchJob` | 原行为：门店与子账号按套餐严格限制（如 1 门店 / 3 子账号），超限提示“请升级套餐或增购配额”；预约降级生效日倒序冻结超额门店并禁用超额非老板子账号。<br>本次行为：1）门店/子账号/桌面端/自媒体改为**防滥用软上限**（`TRIAL`: 3/10/2/10；`LITE` 与 `PRO`: 50/200/20/100；`ENTERPRISE`: 200/1000/100/500 且可人工覆写）；<br>2）996 触顶错误文案改为“已达系统防滥用上限，如需扩容请联系客服”；<br>3）彻底移除 984 预约降级守护任务中调用 `freezeExcessStoresDesc` 与 `disableExcessSubAccountsDesc` 的逻辑，降级时仅收回高阶 AI 员工编制、并发上限、加油包折扣与免费素材空间额度，绝不冻结门店或禁用员工账号。 | 真人/门店/桌面/自媒体实现无感免费与降级无损体验 | FR-CHG-02, FR-05 |
| FR-CHG-04 | 管理端发起 `MANUAL_ACTIVATE`（B2B 线下对公/人工开通） | `skuCode`、`billingCycle`、`offlinePaymentRef`、`reason`、`idempotencyKey`，新增可选 `customContractAmountMicros` 与 `customEntitlementsOverride` | 原行为：仅按 SKU 目录标准价与标准权益开通，且接受 `addons` 数组。<br>本次行为：1）移除 `addons` 参数；<br>2）支持开通 `PLAN_ENTERPRISE`（以及任意正式 `PLAN`）；<br>3）新增可选 `customContractAmountMicros`（实收合同金额，微元，未传时默认取 SKU 周期价或内部指导价折算）与 `customEntitlementsOverride`（支持覆写 `monthlyGrantPoints`、`freeStorageGb`、`cloudConcurrencyLimit`、`creditPackDiscountBps`、`carryoverRateBps`、`enabledAgents`、`maxStores`、`maxSubAccounts`、`maxDesktopNodes`、`maxSocialAccounts`），固化至订阅 `planSnapshot` 与审计记录，供后续续约与真实价格核算扩展使用。 | 完整支撑大客户线下定制交付与人工覆写 | FR-01, FR-05 |

## 5. UI 视觉与交互（按需）

> 本需求（982）为纯后端底座、共享契约与文档重构，**不新增或改版任何前端页面与视觉交互**（商业模式 v2 的双端工作台 UI 统一归属 983）。仅同步更新 `apps/web-merchant` 与 `apps/web-admin` 中因 `PlanCode` 枚举改名受影响的既有引用与单测，保持全仓编译与单测通过，故本节省略。

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **大客户内部指导价严格脱敏与合约受控**：`PLAN_ENTERPRISE` 的 `purchaseChannel` 固定为 `CONTACT_SALES`，其 `basePriceMicros`（默认指导价 ¥1,999/月）仅管理端接口返回；任何商家端公开或登录态商品目录/订阅接口必须将 `basePriceMicros` 及周期价置为 `null`（严禁在响应 JSON 中泄露内部指导价）；商家端**禁止自助新购、升档至 `ENTERPRISE`、自助续费与自助预约降级**（统一由管理端人工处置）；`ENTERPRISE` 在期租户允许自助购买 `CREDIT_PACK` 并享定制折扣。 | FR-01, FR-03 |
| BR-02 | **大客户人工定制覆写边界**：管理端 `MANUAL_ACTIVATE` 传入的 `customEntitlementsOverride` 必须通过严格 Zod 范围校验（如 `creditPackDiscountBps` ∈ `[1000, 10000]`、`carryoverRateBps` ∈ `[0, 10000]`、各配额为正整数），且覆写仅作用于当前租户的 `subscriptions.plan_snapshot` 与 `tenants.entitlements_snapshot`，绝不污染全局 `catalog_skus` 基线。 | FR-CHG-04 |
| BR-03 | **首月转正特惠 `¥99` 资格判定与并发防刷**：仅当 `skuCode === 'PLAN_LITE'` 且 `billingCycle === 'MONTHLY'`，且该租户在 994 订单与人工开通历史中**从未有过已支付/已开通的正式主套餐记录**（`PLAN_PURCHASE` 或正式 `PLAN` 人工开通，不含 `TRIAL_PACK_PURCHASE`）时生效；每租户终身限享 1 次。若同租户已存在 `UNPAID` 首月特惠订单，禁止创建第二笔并发特惠单；履约阶段二次校验防并发双享，异常转 `CONFLICT`。 | FR-02 |
| BR-04 | **首月特惠升档与退款防套利**：1）处于首月特惠周期的租户中途升档（含升档 `PRO` 及同档短升长转 `LITE` 季/年付），旧套餐未用残值必须按**实际实付金额（`actualPaidMicros = ¥99`）**折算，禁止按目录标价 ¥199 折算；2）首月特惠订单发生全额撤销退款后，历史已购记录仍视为已使用特惠资格，不恢复首月 ¥99 资格。 | FR-02 |
| BR-05 | **升档补差实付口径统一**：所有在期订阅的途中升档补差，旧周期残值统一优先读取当前周期生效订单的实付金额（兼容首月特惠、大客户合同价等非标价格），兜底再回退目录周期价。 | FR-02, FR-CHG-04 |
| BR-06 | **加油包档位折扣规则**：购买 `CREDIT_PACK` 时，仅允许 `ACTIVE` / `PENDING_DOWNGRADE` / `GRACE_PERIOD` 租户（含 `ENTERPRISE`）购买；实付金额按当前有效权益快照中的 `creditPackDiscountBps` 使用 BigInt 单次向上取整计算（`PRO` 默认 8500 bps 即 85 折，`LITE` 为 10000 bps 即原价，`ENTERPRISE` 默认 8500 bps 或定制值）。 | FR-03 |
| BR-07 | **月赠能量点 50% 单周期结转边界与防竞态**：1）仅 `sourceType === 'PLAN_MONTHLY_GRANT'` 且 `meta.isCarryover !== true` 的原始月赠桶参与结转；2）结转基数以该桶不可变 `EXPIRE` 流水记录的真实过期余量 `expiredPoints` 为准（杜绝 995 惰性过期抢先清零导致结转丢失）；3）`TRIAL` 9.9 体验包、年付额外赠分（`PLAN_YEARLY_BONUS`）、付费加油包、人工调账桶与已结转桶均不结转；4）仅在结转触发时刻订阅仍为 `ACTIVE` 或 `PENDING_DOWNGRADE` 时结转，若已进入 `GRACE_PERIOD`/`FROZEN_READONLY`/`ARCHIVED` 或桶已被退款撤销（`REVOKED`）则不结转；5）结转计算公式为 `Math.floor(expiredPoints * carryoverRateBps / 10000)`，结果为 0 时不发空桶。 | FR-04 |
| BR-08 | **结转桶消耗顺位、退款联动与防二次滚存**：结转桶固定写入 `meta.isCarryover = true`、`sourceType = 'PLAN_MONTHLY_CARRYOVER'`，并**继承原订单 `sourceRefId = sourceOrderId`**（确保原单执行 `STANDARD_REVOKE` 退款时连带回收未用结转分）；有效期为 `原桶 expiresAt + 30 天 - 1 秒`（确保同优先级 `priority=2` 下按 `expires_at ASC` 严格优先于当月新发月赠桶消耗）；结转幂等键为 `carryover:{sourceBucketId}`，重复扫描零双发。 | FR-04 |
| BR-09 | **防滥用软上限、降级无损与退款无阻断**：门店、子账号、桌面端、自媒体槽位均为免费权益，仅保留系统级防滥用软上限（见第 8 节枚举表）；预约降级生效日绝不冻结门店、绝不禁用子账号、绝不强踢在线成员会话，仅更新 `entitlements_snapshot` 收回高阶 AI 员工权限、并发上限、加油包折扣与免费素材空间额度；商业退款同步移除旧 Add-on 门店/子账号超限阻断门禁。 | FR-CHG-02, FR-CHG-03 |
| BR-10 | **AI 员工准入判定规则（`checkAgentAccess`）**：1）当 `canExecuteActiveAiTasks === false`（`INACTIVE` / `FROZEN_READONLY` / `ARCHIVED`）时，任何非只读 AI 员工一律返回 `DENIED`；2）当 `agentCode` 在 `enabledAgents` 列表内时返回 `INCLUDED`；3）当不在 `enabledAgents` 内但 `allowTempHire === true` 且 `agentCode` 属于平台合法可临时雇佣的高阶员工集合时返回 `TEMP_HIRE_ALLOWED`；4）其余返回 `DENIED`。 | FR-05 |
| BR-11 | **KYB 与商业订阅 100% 正交**：全仓代码、Seed、状态机与全局文档均不得将 `TRIAL` / `TRIAL_PACK_990` 与企业实名认证（KYB）绑定；未实名租户可正常购买体验包、正式套餐与加油包。 | FR-07 |
| BR-12 | **独立通讯余额物理隔离**：`telecom_ledger` 仅用于未来 AI 外呼 SIP 语音分钟费与短信通道费，与 `credit_ledger`（能量点）在表结构、余额、扣减与退款上保持 100% 物理隔离；982 保留表结构与架构边界声明，不提前实现通讯充值/扣费业务。 | FR-06, FR-07 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **资金与积分零浮点精度漂移**：所有首月特惠、加油包 85 折、升档残值折算、月赠 50% 结转均使用整数/BigInt 运算，严禁出现浮点小数误差。 | 单元测试覆盖边界金额与奇数积分结转场景 |
| NFR-02 | **迁移与 Seed 100% 幂等**：PG 迁移脚本与 985 Seed 脚本在空库和含旧 985/984 数据的存量库上重复执行均无报错，且不丢失既有租户订阅与积分账本数据。 | 本地真实 PG 16/17 迁移与重复 Seed 验证 |
| NFR-03 | **多租户隔离与权限门禁不退化**：所有新增/变更 Repository 与 Service 方法保持显式必填 `tenantId` 参数与 SQL `WHERE tenant_id = ?` 过滤，管理端与商家端路由保持物理隔离。 | 代码审查 + 真库集成测试跨租户隔离用例 |
| NFR-04 | **信息安全（防内部指导价泄露）**：对 `PLAN_ENTERPRISE` 发起商家端目录查询时，HTTP 响应 JSON 经递归断言不含内部指导价数值或非空 `basePriceMicros`。 | 自动化集成测试断言商家端响应体 |

## 7. 范围与边界（Scope）

- **包含**：
  - `PlanCode` 四档重构（`TRIAL / LITE / PRO / ENTERPRISE`）与存量数据幂等迁移（FR-CHG-01）。
  - `ENTERPRISE` 大客户 `CONTACT_SALES` 渠道、仅管理端可见内部默认指导价、商家端脱敏与 `MANUAL_ACTIVATE` 人工定制覆写（FR-01、FR-CHG-04）。
  - 彻底删除月付 `ADDON` SKU、`ADDON_PURCHASE`、`subscription_addons` 表及所有 Add-on 报价/下单/续费/退款/冻结逻辑（FR-CHG-02、FR-CHG-03）。
  - 真人/门店/桌面/自媒体全免费 + 防滥用软上限 + 996 触顶文案更新 + 降级无损（FR-CHG-03）。
  - `LITE` 首月转正特惠 `¥99` 与升档/退款防套利（FR-02）。
  - 算力加油包按档位折扣（`PRO` 85 折、`ENTERPRISE` 默认 85 折或定制值）（FR-03）。
  - 原始月赠能量点 50% 单周期结转守护机制与优先消耗（FR-04）。
  - 租户权益快照扩展、`checkAgentAccess` 纯函数与 3 条扩展点位预置计量规则（`kb.ingest`、`storage.overage`、`agent.temp_hire`）（FR-05、FR-06）。
  - 全局文档压实（`docs/subscription-billing-design.md` 等）与 `apps/web-*` 既有 `PlanCode` 引用的最小编译/单测同步（FR-07、FR-CHG-01）。
- **不包含**：
  - 商家端与管理端商业模式 v2 完整可视化页面与收银台交互（归属 983）。
  - DSH Agent Runtime 真实拦截器接入、跨档按次临时雇佣完整对话流卡片（仅预留权益快照、判定函数与 `agent.temp_hire` 计量规则）。
  - COS 每日素材容量真实扫描 Cron 与知识库 PDF/音视频解析业务流水线（仅预留 `freeStorageGb` 与 `storage.overage` / `kb.ingest` 计量规则）。
  - 独立通讯余额充值订单、SIP 拨号预冻结、话单结算与外呼合规备案流程（仅保留 `telecom_ledger` 表与边界文档）。
  - 大客户基于人工定制项的自动公式定价计算器 UI（本次预留内部默认指导价与合同实收金额字段，后续按实际销售报价体系迭代）。
- **依赖**：
  - 994（独立支付与订单中心）、995（独立积分中心）、996（门店与团队管理）、985（商品目录与计量计价）、984（订阅生命周期与商业履约）均已结项并运行正常。

## 8. 研发资源（按需）

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 商业模式定稿文档 | [subscription-billing-design.md](../../../docs/subscription-billing-design.md) | 商业模式 v2 定价与规则依据（FR-07 同步压实） | 已核验 |
| RES-02 | 共享枚举与契约 | [enums.ts](../../../packages/shared/src/enums.ts)、[catalog-pricing.ts](../../../packages/shared/src/catalog-pricing.ts)、[subscription.ts](../../../packages/shared/src/subscription.ts) | 枚举与 Zod Schema 重构基线 | 已核验 |
| RES-03 | 计费领域与 Seed | [plans.ts](../../../packages/billing/src/domain/plans.ts)、[quota.ts](../../../packages/billing/src/domain/quota.ts)、[catalog-seed-data.ts](../../../packages/billing/src/domain/catalog-seed-data.ts) | 套餐目录、权益快照与 Seed 重构基线 | 已核验 |
| RES-04 | 订阅与配额后端模块 | `apps/api/src/modules/subscription/*`、`apps/api/src/modules/catalog-pricing/*`、`apps/api/src/modules/store/*`、`apps/api/src/modules/team/*` | 报价、履约、结转守护任务与软上限校验 | 已核验 |

### 业务枚举与预置数据（按需）

#### 1. `PlanCode` 四档矩阵与默认基线

| 枚举值 | 排序 rank | 显示名 | 销售渠道 | 月基准价 / 内部指导价 | 月赠能量点 | 免费素材空间 | 云端并发上限 | 加油包折扣（bps） | 月赠结转（bps） | 允许跨档临时雇佣 | 防滥用软上限（店/人/桌面/社媒） |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `TRIAL` | 0 | 面试体验版 | `SELF_SERVE` | `¥9.9`（一次性 30 天） | 5,000（一次性） | 2 GB | 1 | 10,000（不适用） | 0（不结转） | `false` | 3 / 10 / 2 / 10 |
| `LITE` | 1 | 轻量获客组 | `SELF_SERVE` | `¥199 / 月`（首月特惠 `¥99`） | 15,000 / 月 | 20 GB | 3 | 10,000（原价） | 5,000（50%） | `true` | 50 / 200 / 20 / 100 |
| `PRO` | 2 | 全能增长小队 | `SELF_SERVE` | `¥599 / 月` | 55,000 / 月 | 100 GB | 10 | 8,500（85 折） | 5,000（50%） | `false`（全员在编） | 50 / 200 / 20 / 100 |
| `ENTERPRISE` | 3 | 企业定制版 | `CONTACT_SALES` | 内部默认指导价 `¥1,999 / 月`（**客户不可见**） | 默认 200,000 / 月（可覆写） | 默认 500 GB（可覆写） | 默认 30（可覆写） | 默认 8,500（可覆写） | 默认 5,000（可覆写） | `false`（全员在编） | 默认 200 / 1000 / 100 / 500（可覆写） |

#### 2. 预置商品 SKU 清单（7 个，`ACTIVE` / `v1`）

| `skuCode` | `skuType` | `planCode` | `purchaseChannel` | 显示名 | 基准价（微元） | 关键 Payload / 规则 |
|---|---|---|---|---|---|---|
| `TRIAL_PACK_990` | `TRIAL_PACK` | `TRIAL` | `SELF_SERVE` | 面试体验礼包 | `9_900_000` | `grantPoints: 5000, validDays: 30, freeStorageGb: 2`；注册 30 天内、限购 1 次、未付费过（与 KYB 无关） |
| `PLAN_LITE` | `PLAN` | `LITE` | `SELF_SERVE` | 轻量获客组 | `199_000_000` | `firstMonthPromoPriceMicros: 99_000_000`；季付 9 折 / 年付 8 折 + 赠 1 月点；`monthlyGrantPoints: 15000`；`allowTempHire: true` |
| `PLAN_PRO` | `PLAN` | `PRO` | `SELF_SERVE` | 全能增长小队 | `599_000_000` | 季付 9 折 / 年付 8 折 + 赠 1 月点；`monthlyGrantPoints: 55000`；`creditPackDiscountBps: 8500` |
| `PLAN_ENTERPRISE` | `PLAN` | `ENTERPRISE` | `CONTACT_SALES` | 企业定制版 | `1_999_000_000`（仅管理端可见） | 季付 9 折 / 年付 8 折 + 赠 1 月点（内部核算基线）；商家端脱敏禁购；管理端人工开通可覆写 |
| `CREDIT_PACK_100` | `CREDIT_PACK` | `null` | `SELF_SERVE` | 能量点加油包（1 万点） | `100_000_000` | `grantPoints: 10000, validDays: 365`；购买时叠加租户 `creditPackDiscountBps` |
| `CREDIT_PACK_500` | `CREDIT_PACK` | `null` | `SELF_SERVE` | 能量点加油包（5.5 万点） | `500_000_000` | `grantPoints: 55000, validDays: 365`；购买时叠加租户 `creditPackDiscountBps` |
| `CREDIT_PACK_2000` | `CREDIT_PACK` | `null` | `SELF_SERVE` | 能量点加油包（24 万点） | `2_000_000_000` | `grantPoints: 240000, validDays: 365`；购买时叠加租户 `creditPackDiscountBps` |

#### 3. 预置计量计价规则清单（7 条，`ACTIVE` / `v1`）

| `meterKey` | 归属 | `mode` | 显示名 | 收费策略与默认值 |
|---|---|---|---|---|
| `llm.deepseek-chat` | 既有更新 | `LLM_TOKEN` | DeepSeek 主力对话模型 | 沿用 985 配置，`planDiscountBps` 键更新为 `TRIAL/LITE/PRO/ENTERPRISE` |
| `llm.vision-rpa` | 既有更新 | `FLAT_UNIT` | 视觉多模态 RPA 定位 | `FIXED_POINTS`，`3 点 / 次` |
| `geo.probe` | 既有更新 | `FLAT_UNIT` | GEO 全引擎品牌探测 | `FIXED_POINTS`，`5 点 / 次` |
| `media.video-remix` | 既有更新 | `FLAT_UNIT` | 弹性视频混剪渲染 | `FIXED_POINTS`，`20 点 / 分钟` |
| `kb.ingest` | **本次新增** | `FLAT_UNIT` | 知识库深度解析（OCR/转写/向量化） | `FIXED_POINTS`，`2 点 / 页`（进价参考 `5_000` 微元/页） |
| `storage.overage` | **本次新增** | `FLAT_UNIT` | 超额素材空间按天抵扣 | `FIXED_POINTS`，`10 点 / GB·天`（进价参考 `4_000` 微元/GB·天） |
| `agent.temp_hire` | **本次新增** | `FLAT_UNIT` | 跨档按次临时雇佣高阶 AI 员工 | `FIXED_POINTS`，`20 点 / 次`（进价参考 `30_000` 微元/次） |

#### 4. AI 员工编码约定（`enabledAgents` 基线）

| 档位 | 在编 AI 员工编码列表 |
|---|---|
| `TRIAL` | `['orchestrator', 'growth_trial']` |
| `LITE` | `['orchestrator', 'acquisition', 'geo', 'wecom_basic']` |
| `PRO` / `ENTERPRISE` | `['orchestrator', 'acquisition', 'geo', 'wecom_basic', 'radar', 'voice_outbound', 'legal', 'live_host', 'multi_store_brain', 'private_skill']` |

## 9. 验收标准（Acceptance Criteria）

### AC-01：四档 `PlanCode` 重构与存量迁移幂等
**关联**：FR-CHG-01、FR-05、NFR-02
- **Given**：数据库中存在旧版 `STARTER`/`GROWTH`/`FLAGSHIP` 订阅与 `ADDON` SKU 数据，或全新空库
- **When**：执行最新 PG 迁移脚本与 985 Seed 初始化（重复执行 2 次）
- **Then**：
  - 存量 `STARTER` 映射为 `LITE`、`GROWTH`/`FLAGSHIP` 映射为 `PRO`；
  - `subscription_addons` 表已不存在；
  - 预置目录恰好包含 7 个 `ACTIVE` SKU（无 `ADDON`）与 7 条 `ACTIVE` 计量规则；
  - 全仓代码静态检索无 `STARTER`、`GROWTH`、`FLAGSHIP`、`ADDON_PURCHASE`、`subscription_addons`、`maxStorageGb` 残留，且 `pnpm typecheck` 与单测全通过。
- **验证方式**：真库迁移回归脚本 + 静态检索 + 全仓 `typecheck` / `test`。

### AC-02：`ENTERPRISE` 内部指导价严格脱敏、合约受控与人工定制覆写开通
**关联**：FR-01、FR-03、FR-CHG-04、BR-01、BR-02、NFR-04
- **Given**：目录中存在 `ACTIVE` 状态的 `PLAN_ENTERPRISE`（`purchaseChannel='CONTACT_SALES'`，内部指导价 `¥1,999/月`）
- **When**：
  1. 商家端调用商品目录查询接口，并尝试对 `PLAN_ENTERPRISE` 发起自助报价与下单；
  2. 管理端查询 `PLAN_ENTERPRISE`，并对租户 E 发起 `MANUAL_ACTIVATE`（传入 `customContractAmountMicros` 与定制 `monthlyGrantPoints: 300000`、`freeStorageGb: 1000`、`creditPackDiscountBps: 8000`、`maxStores: 500`）；
  3. 租户 E 开通后，在商家端分别尝试发起自助续费、自助预约降级与自助购买 `CREDIT_PACK_100`
- **Then**：
  - 商家端目录响应中 `PLAN_ENTERPRISE` 的 `basePriceMicros` 与周期价均为 `null`，响应体中不包含 `1999000000`；商家端自助新购/升档/续费/预约降级均返回明确业务拒绝错误；
  - 管理端可正常看到 `PLAN_ENTERPRISE` 的内部指导价 `1999000000`；
  - 管理端人工开通成功后，租户 E 进入 `ACTIVE`，首月按覆写值发放 `300,000` 点，`tenants.entitlements_snapshot` 精确反映覆写后的配额与 `8000` bps 加油包折扣，且全局 `PLAN_ENTERPRISE` 目录基线未被修改；
  - 租户 E 在商家端自助购买 `CREDIT_PACK_100` 成功，并按定制 8 折（`¥80`）计价。
- **验证方式**：PG + Redis 集成测试。

### AC-03：`LITE` 首月转正特惠 ¥99、并发防刷与升档/退款防套利
**关联**：FR-02、BR-03、BR-04、BR-05、NFR-01
- **Given**：新注册租户 A（可已购买过 ¥9.9 体验包，但从未购买过正式主套餐）
- **When**：
  1. 租户 A 创建第一笔 `PLAN_LITE` 月付 `UNPAID` 订单后，在未支付前尝试并发创建第二笔 `PLAN_LITE` 月付订单；
  2. 租户 A 完成第一笔支付，在当周期剩余一半天数时分别请求升档 `PLAN_PRO` 月付及同档短升长转 `PLAN_LITE` 年付报价；
  3. 另一新租户 B 购买 `PLAN_LITE` 首月特惠 ¥99 后，管理员对其发起全额撤销退款，租户 B 再次请求 `PLAN_LITE` 月付报价
- **Then**：
  - 第二笔并发 `UNPAID` 首月特惠建单被阻断；
  - 租户 A 首单实付为 `¥99`（`99_000_000` 微元），标记 `isFirstMonthPromo: true`；
  - 租户 A 升档 `PRO` 或同档转 `LITE` 年付时，旧档位残值均严格按实付 `¥99` 折算而非原价 `¥199`；
  - 租户 B 退款后再次购买 `PLAN_LITE` 月付不再享受 ¥99 特惠，按标准价 `¥199` 计价；
  - 租户 A 续费时按标准周期价计算，不触发首月特惠。
- **验证方式**：纯函数单测 + PG + Redis 集成测试。

### AC-04：算力加油包按档位 85 折
**关联**：FR-03、BR-06、NFR-01
- **Given**：租户 A 为 `LITE`（`ACTIVE`），租户 B 为 `PRO`（`ACTIVE`），租户 C 为 `TRIAL`（体验中）
- **When**：三者分别发起 `CREDIT_PACK_100`（标价 ¥100）报价与下单
- **Then**：
  - 租户 A 实付 `¥100`（`100_000_000` 微元）；
  - 租户 B 实付 `¥85`（`85_000_000` 微元），订单快照记录 `creditPackDiscountBps: 8500`；
  - 租户 C 被拦截拒绝（体验期不可购买加油包）。
- **验证方式**：PG + Redis 集成测试。

### AC-05：月赠能量点 50% 单周期结转、防 995 惰性过期竞态与退款连带回收
**关联**：FR-04、BR-07、BR-08、NFR-01
- **Given**：`LITE` 在期租户（`ACTIVE`）第 1 月原始月赠桶 15,000 点在到期时剩余 5,001 点；另有一 `GRACE_PERIOD` 租户月赠桶到期剩余 4,000 点
- **When**：
  1. 推进时间至原始月赠桶过期后，**先触发 995 惰性过期/过期清扫任务将原桶核销为 `EXPIRED`**，再触发 984 订阅结转守护任务（并幂等重跑 1 次）；
  2. `ACTIVE` 租户在下一周期继续消耗 1,000 点，随后推进时间至该结转桶到期，再次触发结转守护任务；
  3. 另测一在期季付租户首月已生成结转桶后，管理员对原订单发起 `STANDARD_REVOKE` 退款
- **Then**：
  - 尽管 995 惰性过期抢先执行，`ACTIVE` 租户仍准确收到 1 个结转桶，点数为 `floor(5001 * 50%) = 2500` 点（`isCarryover: true`），重跑守护任务不重复发放；
  - 下一周期消耗 1,000 点时优先扣减结转桶（而非新月赠桶）；
  - 结转桶到期剩余 1,500 点时，因 `isCarryover: true` **不再二次结转**，直接过期清零；
  - `GRACE_PERIOD` 租户到期不结转，直接过期清零；`TRIAL` 9.9 体验包到期不结转；
  - 原订单发生 `STANDARD_REVOKE` 退款时，该订单衍生出的未用结转桶一并被逆向回收。
- **验证方式**：PG + Redis 集成测试（注入模拟时间）。

### AC-06：防滥用软上限与降级无损
**关联**：FR-CHG-02、FR-CHG-03、BR-09
- **Given**：`PRO` 租户已创建 5 家营业中门店与 12 名启用中子账号
- **When**：该租户预约降级至 `LITE` 且推进时间至下周期生效日，触发 `downgrade_switch` 守护任务
- **Then**：
  - 订阅平滑切换为 `LITE`，`entitlements_snapshot` 收回高阶 AI 员工、并发上限降至 3、加油包折扣恢复原价、免费素材空间降至 20GB；
  - **5 家门店全部保持 `ACTIVE`，12 名子账号全部保持 `ACTIVE` 且未被踢下线**；
  - 若某 `TRIAL` 租户尝试创建第 4 家门店（超过防滥用软上限 3），拦截并返回“已达系统防滥用上限，如需扩容请联系客服”文案（不含升级/增购 Add-on 字样）。
- **验证方式**：PG + Redis 集成测试。

### AC-07：AI 员工准入判定与扩展点位预置计量规则
**关联**：FR-05、FR-06、BR-10、BR-12
- **Given**：`TRIAL`、`LITE`、`PRO`、`FROZEN_READONLY` 四类租户权益快照，以及 7 条预置计量规则
- **When**：分别调用 `checkAgentAccess(snapshot, agentCode)` 并对 `kb.ingest`、`storage.overage`、`agent.temp_hire` 发起 `MeteringService` 预冻结与结算试算
- **Then**：
  - `LITE` 对 `acquisition` 返回 `INCLUDED`，对 `voice_outbound` 返回 `TEMP_HIRE_ALLOWED`；`TRIAL` 对 `voice_outbound` 返回 `DENIED`；`PRO` 对 `voice_outbound` 返回 `INCLUDED`；`FROZEN_READONLY` 一律返回 `DENIED`；
  - 新增 3 条计量规则均可通过 `MeteringService` 正常完成 Hold + Commit 扣点与成本毛利记账；
  - `telecom_ledger` 表保持独立存在且与 `credit_ledger` 无交叉写入。
- **验证方式**：单元测试 + PG + Redis 集成测试。

### AC-08：全局文档压实与 KYB 正交一致性
**关联**：FR-07、BR-11
- **Given**：重构完成后的仓库文档目录
- **When**：人工及静态检索核查 `docs/subscription-billing-design.md` 及其他核心架构文档
- **Then**：
  - 文档完整体现 `TRIAL / LITE / PRO / ENTERPRISE`、零月付 Add-on、内部指导价与人工定制、首月 ¥99 防套利、50% 单周期结转、7 条计量规则与通讯余额物理隔离边界；
  - 文档中不存在 `KYB_TRIAL`、`UNVERIFIED`、`pricing_rate_cards` 及将 9.9 元体验与 KYB 强绑定的过时表述。
- **验证方式**：静态检索 + 人工走查。

## 待确认事项

无。

## 变更记录（维护时）

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-06 | 基于最新商业模式 v2 定稿与 6 项需求确认决策编写首版 PRD | 全文 |
| 2026-12-06 | 复审补齐 5 项边界：995 惰性过期与 50% 结转防竞态、ENTERPRISE 禁自助续费/降级但可买加油包、首月特惠并发防刷与同档短升长、结转桶继承 sourceRefId 随退款回收及移除 Add-on 退款阻断门禁、`maxStorageGb` 统一重命名为 `freeStorageGb` | BF-02/03, FR-01~05, FR-CHG-02, BR-01/03/04/06~09, AC-01~03/05 |
