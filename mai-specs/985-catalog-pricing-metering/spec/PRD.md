# PRD：商品目录、计价引擎与用量计量中心

> 状态：草稿（待评审） | 负责人：汪小帅 | Profile：`standard` | 模板：`mai-specs/_templates/PRD.tmpl.md` | 有效需求来源：[BRIEF.md](../BRIEF.md) + 2026-12-04 需求设计对齐结论

[返回需求简报](../BRIEF.md)

---

## 1. 背景与目标（Why）

- **背景/痛点**：
  - 994（独立支付与订单中心）与 995（独立积分中心）两大业务无关底座已完成交付，其中 995 已提供复式积分账本、多桶优先级扣减、预冻结/结算/释放/直扣能力，并在 `credit_ledger` 中预留了 `cost_cny_micros`（平台进价成本）与自动归因的 `revenue_cny_micros`（确认收入）。
  - 当前四档套餐目录仍写死在 `packages/billing/src/domain/plans.ts` 的静态常量 `PLAN_CATALOG` 中，缺少数据库持久化、管理端热更新及版本化价格快照；`packages/db/src/schema/billing.ts` 中仅有初版单维度占位表 `pricing_rate_cards`，无法承接大模型多维 Token（输入未命中 / 缓存命中 / 缓存写入 / 输出）与峰谷时段（Peak / Off-Peak）真实成本核算。
  - 上游 AI Agent Runtime（DSH）与高耗能工具（GEO 探针、视频混剪、视觉 RPA 等）缺少统一的“物理用量 → 算分与算成本 → 串联 995 扣积分”一站式计量门面。
- **目标**：
  1. 建设 PG 持久化、版本化、支持管理端秒级热更新的**商品 SKU 目录**（覆盖四档套餐、9.9 元认证体验包、积分加油包、同日对齐 Add-on），为下游订阅中心与商家端提供统一商品与周期算价真源。
  2. 废弃原初版 `pricing_rate_cards` 占位表，重建**双轨解耦的用量计价引擎**（真实进价成本 COGS 轨道 + 对外积分定价轨道），扎实覆盖 LLM 四维 Token、Prompt Cache、峰谷时段与通用按量工具计费，并提供管理端改价前毛利试算与红线预警。
  3. 建设单向串联 995 积分中心的一站式 **`MeteringService` 计量扣费门面**，严格零依赖 994 订单中心与下游订阅中心，支撑未来 DSH Agent 与高耗能 Worker 零侵入接入。
- **成功指标**：
  - 管理端修改商品标价或计价倍率后，Redis 缓存主动失效，新请求 **≤ 1 秒**生效；历史订单与在途预冻结单（`Hold`）严格按当时锁定版本结算，零账务错乱。
  - 全链路金额、进价成本、倍率、折扣均采用整数（微元 `*_micros` / 基点 `*_bps`）运算，零浮点精度漂移。
  - 985 模块代码对 `modules/order` 及未来订阅模块零导入、零查表依赖，单向架构边界可经静态检查与集成测试验证。

---

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 平台运营管理员 | 调整套餐标价、周期折扣或增购项定价 | 作为平台运营，我希望在后台热更新商品 SKU 价格与权益并保留历史版本快照，以便新购与续费按最新公开价生效且不影响存量已履约订单。 | FR-01, FR-08, FR-09 |
| US-02 | 平台运营管理员 | 上游模型调价或新增高耗能 AI 工具 | 作为平台运营，我希望配置 LLM 的输入/输出/缓存/峰谷进价与积分折算策略，并在保存前进行毛利试算与红线预警，以便防止配置失误导致亏本。 | FR-03, FR-05, FR-06, FR-08 |
| US-03 | 商家（企业主理人/店长） | 浏览套餐与加油包选配、评估升级或增购费用 | 作为商家，我希望查看当前在售套餐、体验包、加油包与 Add-on 目录，并试算月/季/年周期价、途中升级补差或 Add-on 同日对齐折算价，以便清晰决策。 | FR-02, FR-04 |
| US-04 | 下游订阅履约中心（内部调用方） | 商家新购、续费、途中升级或增购 Add-on | 作为订阅中心，我希望按商品编码查询最新生效快照或历史锁定版本快照并计算实付价格与应赠积分，以便解耦定价规则、避免重复维护。 | FR-01, FR-04 |
| US-05 | AI Agent Runtime / 高耗能 Worker（内部调用方） | 发起大模型推理或执行 GEO/视频/RPA 工具 | 作为执行端，我希望通过统一的 `MeteringService` 传入物理用量完成预冻结、精确结算、失败免扣释放或轻量直扣，以便无需关心底层费率公式与 995 账本细节。 | FR-05, FR-07, FR-CHG-01 |

---

## 3. 总体业务流程

### BF-01：管理端商品与计价规则热更新（含毛利试算）

**参与者与起止**：平台运营管理员（持 `admin.pricing.manage` 权限）发起配置或调价，以 PG 写入新版本快照并主动失效 Redis 缓存结束。

```mermaid
flowchart LR
    A["平台管理员发起配置/调价"] --> B{"是否为计价规则调价?"}
    B -->|是| C["调用毛利试算接口模拟高峰/低谷毛利率"]
    C --> D{"毛利率是否低于预警红线?"}
    D -->|是| E["返回红线告警提示，由管理员确认调整"]
    E --> C
    D -->|否| F["提交更新请求至管理端 API"]
    B -->|否| F
    F --> G["PG 事务：主表 version+1 并写入不可变历史快照表"]
    G --> H["事务提交后主动删除对应 Redis 平台级缓存 Key"]
    H --> I["写入结构化审计日志，返回最新生效版本"]
```

**流程说明**：管理端所有写操作均采用“保存即生效 + 不可变快照留痕”（FR-01、FR-03、BR-02）；改价前可通过纯函数试算接口提前评估毛利安全性（FR-06、BR-09）；事务提交后主动删除 `ls:sys:catalog:*` / `ls:sys:pricing:*` 缓存（FR-08、NFR-02）。

---

### BF-02：商品目录查询与动态算价流程

**参与者与起止**：商家端（持 `billing.view` 权限）或下游订阅中心发起商品查询/价格试算，以返回脱敏后的在售商品或精确整数算价结果结束。

```mermaid
flowchart LR
    A["商家端 / 下游订阅中心发起查询或试算"] --> B["读取 Redis 平台级目录缓存"]
    B --> C{"缓存命中?"}
    C -->|否| D["回源查询 PG catalog_skus 并回填缓存（5分钟TTL）"]
    C -->|是| E["获取目标 SKU 生效配置（或指定历史版本快照）"]
    D --> E
    E --> F{"请求类型"}
    F -->|在售目录列表| G["过滤仅 ACTIVE 状态且剔除内部字段，返回公开 DTO"]
    F -->|价格试算| H["调用纯函数算价引擎：周期价 / 升级 Proration / Add-on Co-termination"]
    H --> I["返回微元级实付金额、折算明细与应赠积分"]
```

**流程说明**：商家端与管理端严格区分独立接口入口（FR-02、BR-10）；续费与新购默认拉取最新 `ACTIVE` 版本，历史账单或已生效订单可按 `(skuCode, version)` 追溯不可变快照（FR-01、FR-04、BR-03）。

---

### BF-03：AI Agent / Worker 全链路计量扣费流程

**参与者与起止**：DSH Agent Runtime 或高耗能 Worker 发起计量拦截，经 `MeteringService` 单向串联 995 积分中心完成预冻结、结算、释放或直扣。

```mermaid
sequenceDiagram
    participant Caller as Agent / Worker 调用方
    participant Meter as 985 MeteringService
    participant Pricing as 985 计价规则与纯函数引擎
    participant Credit as 995 CreditService

    alt 异步/高耗能任务（两阶段 Hold -> Commit/Release）
        Caller->>Meter: estimateAndHold（TenantContext, meterKey, 预估用量, idempotencyKey）
        Meter->>Pricing: 读取生效计量规则（Redis 缓存优先）并计算预估积分
        Pricing-->>Meter: estimatedPoints + 规则版本与费率快照
        Meter->>Credit: credit.hold（estimatedPoints, meta 写入规则版本与费率快照）
        alt 余额不足
            Credit-->>Meter: INSUFFICIENT_CREDITS
            Meter-->>Caller: 返回余额不足错误（附引导充值语义）
        else 预冻结成功
            Credit-->>Meter: holdId
            Meter-->>Caller: 返回 holdId 与预估信息
            Caller->>Caller: 执行 LLM 推理 / 工具调用
            alt 调用成功
                Caller->>Meter: settleCommit（TenantContext, holdId, 真实物理用量, occurredAt）
                Meter->>Pricing: 读取 Hold.meta 锁定的费率快照，双轨计算 actualPoints 与 costCnyMicros
                Pricing-->>Meter: actualPoints + costCnyMicros + 计算明细
                Meter->>Credit: credit.commit（holdId, actualPoints, costCnyMicros, meta 明细）
                Credit-->>Meter: 实扣流水（995 自动按 Bucket 归因 revenueCnyMicros）+ 释放差额
                Meter-->>Caller: 返回结算结果
            else 调用失败或取消
                Caller->>Meter: releaseHold（TenantContext, holdId, failureReason）
                Meter->>Credit: 若规则允许失败免扣则 credit.release 全额退回
                Credit-->>Meter: RELEASED
                Meter-->>Caller: 返回释放结果
            end
        end
    else 轻量同步工具（单阶段直扣）
        Caller->>Meter: meterAndConsume（TenantContext, meterKey, 真实物理用量, idempotencyKey）
        Meter->>Pricing: 读取生效计量规则，双轨计算 actualPoints 与 costCnyMicros
        Meter->>Credit: credit.consume（actualPoints, costCnyMicros, idempotencyKey）
        Credit-->>Meter: 扣减流水（含 995 归因 revenueCnyMicros）
        Meter-->>Caller: 返回扣减结果
    end
```

**流程说明**：`MeteringService` 仅从 `TenantContext.entitlements?.planCode` 读取只读身份标签（缺失按原价兜底），严禁反查订阅表（FR-CHG-01、BR-11）；两阶段结算严格按 `Hold` 时锁定的费率快照核算，杜绝任务运行中途管理员改价引发前后不一致（FR-07、BR-08）。

---

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 平台管理员（持 `admin.pricing.manage`）调用管理端商品目录接口 | 商品编码 `skuCode`、商品分类（`PLAN / TRIAL_PACK / CREDIT_PACK / ADDON`）、展示名、描述、展示元数据（单条主推角标 `badgeText` 限 ≤ 8 字、是否高亮主推 `highlight`、通用展示排序 `sortOrder`）、状态（`DRAFT / ACTIVE / ARCHIVED`）、基础定价（微元，允许 `>= 0` 以支持 0 元体验包）、周期折扣配置（月/季/年 `bps` 及年付赠分规则）、积分/权益配置 payload、可选声明式购买资格规则 `eligibilityRule`（如 `maxDaysSinceRegistration` 注册后可购天数、`maxPurchasesPerTenant` 限购次数、`requireNeverPaid`、`requireKybApproved`）、变更备注 | 支持新增商品、编辑配置、上下架状态切换、列表查询、按 `skuCode` 查当前态与历史版本列表、按 `(skuCode, version)` 查不可变快照。每次实质变更在 PG 事务内递增 `version` 并追加写入不可变快照表 `catalog_sku_versions`；变更即刻生效；同一 `planCode` 同时最多仅允许 1 条 `ACTIVE` 状态的 `PLAN` / `TRIAL_PACK` SKU（BR-02、BR-03、BR-13、BR-15）。 | 返回最新商品记录与版本号；历史快照永久只读可追溯。 | FR-02, FR-04, FR-08, FR-09 |
| FR-02 | 商家（持 `billing.view`）调用商家端目录与价格试算接口 | 商家端筛选参数（如 `skuType`）；或价格试算请求（新购周期价 / 升级补差 / Add-on 折算入参） | 通过独立商家端路由 `/api/merchant/catalog/*` 提供在售商品查询（按 `sortOrder ASC` 排序，含 `badgeText`、`highlight` 与公开 `eligibilityRule` 声明）与价格试算；严格仅返回 `ACTIVE` 状态商品及对外公开字段，严禁暴露平台内部成本或草稿/已下架商品（BR-10、BR-15）。 | 返回脱敏后的在售商品列表、详情或精确整数试算结果。 | FR-01, FR-04 |
| FR-03 | 平台管理员（持 `admin.pricing.manage`）调用管理端计量计价配置接口 | 计量项标识 `meterKey`、展示名、计费形态（`LLM_TOKEN` / `FLAT_UNIT`）、状态（`DRAFT / ACTIVE / ARCHIVED`）、成本侧配置（LLM 四维每百万 Token 进价微元 + 峰谷时段规则；或通用工具单位进价与粒度）、扣分侧配置（`COST_MARKUP` 加成倍率与单点基准面值，或 `FIXED_POINTS` 固定点数；峰谷与缓存红利归属开关 `PASS_THROUGH` / `PLATFORM_ARBITRAGE`）、失败免扣开关 `freeOnFailure`、可选套餐折扣映射 `planDiscountBps`（默认全档位 `10000`）、变更备注 | 彻底清除初版 `pricing_rate_cards` 占位表，建设版本化计量计价主表 `pricing_meters` 与不可变快照表 `pricing_meter_versions`。支持新增、更新（递增 `version` 并写不可变快照）、启停、查列表与查历史版本快照。校验进价 ≥ 0、倍率与基点在合法范围、峰谷时段格式有效（BR-01、BR-04、BR-05、BR-06）。 | 返回最新计量计价规则与版本号；历史快照永久不可变。 | FR-05, FR-06, FR-07, FR-08, FR-09 |
| FR-04 | 商家端试算、管理端预览或下游订阅中心调用商业化纯函数算价引擎 | 动态商品 SKU 快照（来自 `CatalogService`）及业务参数：计费周期 `billingCycle`、升降级源/目标 SKU 与剩余/总天数、Add-on 数量与主订阅剩余天数；或 `eligibilityRule` 与租户事实快照 `tenantFacts` | 在 `packages/billing` 提供零 I/O 纯函数算价与资格判定引擎：① **周期实付价**：按 SKU 自身月价与周期折扣 `bps` 计算月/季/年实付微元及年付额外赠分（`TRIAL_PACK` 固定一次性标价，允许 `0` 微元）；② **途中升级补差（Proration）**：基于 `PlanCode` 权威等级序（`KYB_TRIAL < STARTER < GROWTH < FLAGSHIP`）校验升级方向，计算 `max(0, 新套餐周期价按剩余天数折算 - 旧套餐周期价按剩余天数残值)` 并按比例补发月赠积分差额；③ **Add-on 同日对齐折算（Co-termination）**：按 Add-on 月单价 × 数量 × `(剩余天数 / 周期基准天数)` 计算首期微元；④ **积分包单点折算价值**：针对 `CREDIT_PACK` 统一计算并输出 `effectiveUnitValueMicros = floor(实付微元 / 发放积分点数)`，供 995 积分桶入账统一财务口径；⑤ **声明式购买资格判定（`evaluateSkuEligibility`）**：基于 SKU 的 `eligibilityRule` 与调用方传入的 `tenantFacts`（`registeredAt`、`purchasedCount`、`hasEverPaid`、`kybApproved`）及显式时间 `now`，零 I/O 返回是否可购及明确拒绝原因码。全程整数运算，向后兼容既有旧函数签名（BR-01、BR-03、BR-15）。 | 返回纯整数微元实付金额、补发积分、`effectiveUnitValueMicros`、透明计算因子明细或资格判定结果。 | FR-01, FR-02, FR-09 |
| FR-05 | `MeteringService` 或毛利试算接口调用双轨计量算分与成本核算纯函数 | 计量计价规则快照、物理用量（LLM：`inputUncachedTokens`、`inputCachedTokens`、`cacheWriteTokens`、`outputTokens`、`occurredAt`；通用工具：`quantity`）、可选 `planCode` | 在 `packages/billing` 提供零 I/O 纯函数双轨算价引擎：<br>1. **COGS 进价轨道**：依据 `occurredAt` 判定是否命中峰谷低谷时段，精确汇总实际采购进价 `costCnyMicros`（全整数微元，向上取整防少计成本）。<br>2. **积分扣减轨道**：按 `COST_MARKUP`（根据红利归属开关决定以实际成本还是标准高峰/无缓存成本 × 加价倍率 ÷ 单点基准面值）或 `FIXED_POINTS`（按维/按量直算）得出原始点数，再乘以可选 `planDiscountBps`（默认 `10000` 原价），最终**向上取整（`Math.ceil`）**，有真实正向用量时最低扣 **1 积分**；零用量时扣 0 积分（BR-01、BR-05、BR-06、BR-07）。 | 返回 `{ points, costCnyMicros, isOffPeak, breakdown }`（含各维度分项成本与分项点数，便于落账 `meta` 审计与对账）。 | FR-03, FR-06, FR-07 |
| FR-06 | 平台管理员（持 `admin.pricing.manage`）调价前调用毛利试算接口 | 目标 `meterKey` 或待提交的新规则草稿、模拟物理用量（如 100 万 Token、缓存命中率、输入/输出比例，或工具次数）、模拟单点折算收入基准（默认 `100 点 = ¥1`，即 `10,000 微元/点`）、毛利率红线阈值（默认 `5000 bps` = 50%） | 调用纯函数算价引擎分别计算**高峰场景**与**低谷场景**下的应扣积分、平台进价成本 `costCnyMicros`、理论标价收入 `estimatedRevenueMicros` 及毛利率 `grossMarginBps`；若任一场景毛利率低于红线阈值，返回明确告警标记与差值（BR-09）。 | 返回高峰/低谷对比试算报告与是否触发红线告警（`belowThreshold: boolean`）。 | FR-03, FR-05 |
| FR-07 | AI Agent Runtime 或高耗能 Worker 调用 `MeteringService` 执行计量扣费 | 不可变 `TenantContext`（含可选 `entitlements.planCode`）、`meterKey`、预估或真实物理用量、`idempotencyKey`、可选 `holdId`、`allowOverdraft`、`bizRefId`、`occurredAt`、`failureReason` | 提供 4 个统一门面方法，单向调用 995 `CreditService`：<br>1. `estimateAndHold`：读取当前生效规则 → 计算预估积分（未显式传缓存命中数时按无缓存保守估算）→ 调用 `credit.hold` 冻结积分，并将 `{ meterKey, rateCardVersion, pricingSnapshot }` 写入 `credit_holds.meta`。<br>2. `settleCommit`：读取目标 Hold 记录中锁定的 `pricingSnapshot`（若为旧数据无快照则兜底读当前规则）→ 调用 FR-05 计算真实 `points` 与 `costCnyMicros` → 若 `points === 0` 则自动转调 `credit.release`（原因 `ZERO_USAGE`）不写 0 分扣款流水；若 `points > 0`（含 `actualPoints > estimatedPoints` 超预估场景）则调用 `credit.commit` 透传 `actualPoints`、`costCnyMicros` 及明细 `meta`，由 995 原子完成实扣/差额补扣与多退释放。<br>3. `releaseHold`：校验规则 `freeOnFailure`（或显式取消标志）→ 调用 `credit.release` 全额释放预冻结点数。<br>4. `meterAndConsume`：读取当前生效规则 → 计算 `points` 与 `costCnyMicros` → 调用 `credit.consume` 一步直扣。<br>（BR-08、BR-09、BR-11、BR-14）。 | 返回标准化计量结果（`holdId` / `ledgerId`、`points`、`costCnyMicros`、995 返回的 `revenueCnyMicros` 与账户余额快照）；余额不足时透传标准错误码。 | FR-03, FR-05, FR-08, FR-CHG-01 |
| FR-08 | 读取商品目录/计价规则，或管理端提交写变更 | 查询键（`skuCode` / `meterKey` / 在售列表）；或管理端写事务完成事件 | 读路径优先查平台级 Redis 缓存（`ls:sys:catalog:*`、`ls:sys:pricing:*`，TTL 5 分钟兜底），未命中时回源 PG 并回填；管理端写变更在 PG 事务提交成功后主动删除关联缓存 Key（单条 Key + 列表 Key），确保秒级热更新且无脏读（NFR-02、NFR-03）。 | 热读低延迟命中 Redis；写后新请求立即读取最新 PG 版本。 | FR-01, FR-02, FR-03, FR-07 |
| FR-09 | 系统初始化、数据库迁移后执行幂等 Seed 脚本 | 预置商品与计价规则初始化数据集（见第 8 节） | 提供幂等 Seed 能力：若目标 `skuCode` 或 `meterKey` 尚未落库，则初始化写入 `version = 1` 及对应不可变快照；若已存在则跳过，严禁覆盖管理端已热修改的线上配置。原 `packages/billing` 中 `PLAN_CATALOG` 保留作为 Seed 数据源与纯函数单测默认夹具。 | 新环境一键启动后即具备完整可售商品与主力计量规则。 | FR-01, FR-03, FR-04 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-CHG-01 | 请求入口/Worker 构造 `TenantContext` 并透传至 `MeteringService` | 原 `TenantContext` 字段（`traceId, tenantId, storeId?, userId, role`）+ 可选只读 `entitlements` | 原行为：`TenantContext` 仅包含身份与角色基础字段 → 本次行为：在 `packages/shared` 中为 `TenantContext` 扩展可选只读字段 `entitlements?: TenantEntitlements`（本期定义 `{ readonly planCode?: PlanCode }`），由外层入口按需注入；985 仅只读消费该字段，缺省时按无套餐折扣（`10000 bps`）兜底，严禁反向查表依赖订阅中心（BR-11）。 | `TenantContext` 类型向后兼容所有既有模块；985 可零耦合获取租户套餐身份标签。 | FR-05, FR-07 |

---

## 5. UI 视觉与交互（省略）

本期 985 聚焦商业化中台底座与双端后端 API（`packages/shared`、`packages/db`、`packages/billing`、`apps/api`），**不包含管理端或商家端前端页面开发**，故本节省略。管理端可视化商品/计价配置界面与商家端选配界面将在后续前端 Feature 中严格遵循 `lingshu-ui-ux` 规范建设。

---

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **全整数精确运算**：所有金额、进价成本一律采用整数微元（`1 元 = 1,000,000 微元`，`BIGINT`）；所有折扣、倍率、毛利率一律采用整数基点（`10000 bps = 100% / 1.0x`，`15000 bps = 1.5x`，`5000 bps = 50%`）；所有积分一律采用整数点数（`BIGINT`）。核心算价路径严禁浮点数精度漂移。 | FR-01, FR-03, FR-04, FR-05, FR-06 |
| BR-02 | **商品与计价规则热更新语义（保存即生效 + 版本留痕）**：管理端更新 `catalog_skus` 或 `pricing_meters` 后，当前版本立即生效，同时在对应 `*_versions` 快照表追加一条永久不可变记录；本期不引入预约未来时间生效（`effective_from`）。 | FR-01, FR-03 |
| BR-03 | **续费按最新公开价，历史订单锁快照**：新购与续费算价默认读取目标 SKU 当前最新的 `ACTIVE` 版本；已生成订单或已生效订阅通过 `(skuCode, version)` 追溯当时快照，管理端后续调价不影响存量周期已成交金额。非 `ACTIVE` 状态 SKU 禁止作为新购目标算价，但允许按历史 `(skuCode, version)` 查询快照。 | FR-01, FR-02, FR-04 |
| BR-04 | **废弃初版 `pricing_rate_cards` 占位表**：清掉 `packages/db/src/schema/billing.ts` 中原有单维度 `pricing_rate_cards` 表定义，以全新的版本化双轨模型（`pricing_meters` + `pricing_meter_versions`）取而代之。 | FR-03 |
| BR-05 | **LLM 四维 Token 与峰谷时段成本核算规则**：`LLM_TOKEN` 形态必须支持 `inputUncached`（输入未命中）、`inputCached`（缓存命中）、`cacheWrite`（缓存写入，默认 0 可配）、`output`（输出）四个维度的独立每百万 Token 进价；峰谷时段规则按配置时区（默认 `Asia/Shanghai`）、星期与时间窗口判定是否命中低谷折扣倍率（例如工作日 `09:00-12:00`、`14:00-18:00` 为高峰，其余时段低谷 `5000 bps` = 5 折；法定节假日日历留扩展位，本期默认按周几+时段窗判定）。 | FR-03, FR-05 |
| BR-06 | **双轨解耦与红利归属开关**：对外扣分支持 `COST_MARKUP`（成本加成）与 `FIXED_POINTS`（固定标价）两种策略；在 `COST_MARKUP` 模式下，通过独立的峰谷红利归属（`offPeakBenefitMode`）与缓存红利归属（`cacheBenefitMode`）开关控制是 `PASS_THROUGH`（按实耗低成本加成让利商家）还是 `PLATFORM_ARBITRAGE`（按标准高峰/未命中口径加成、平台保留差价，峰谷默认 `PLATFORM_ARBITRAGE`，缓存默认 `PASS_THROUGH` 可调）。 | FR-03, FR-05 |
| BR-07 | **向上取整与防白嫖兜底 + 套餐折扣扩展位**：单次计量算出的积分若为小数一律向上取整（`Math.ceil`），凡实际产生正向物理用量时最低扣除 **1 积分**，零用量时扣 **0 积分**。计价规则保留可选 `planDiscountBps` 映射（本期默认全档位 `10000` 即统一标价不打折，避免与套餐赠分及阶梯加油包产生折上折）。 | FR-03, FR-05 |
| BR-08 | **Hold → Commit 期间锁费率快照**：`estimateAndHold` 必须在 995 `credit_holds.meta` 中写入当前命中的 `rateCardVersion` 及不可变费率快照；`settleCommit` 必须优先基于该锁定快照计算最终实扣积分与 `costCnyMicros`，保证单次长任务执行期间管理员调价不会导致前后计价口径撕裂。 | FR-07 |
| BR-09 | **985 与 995 账务毛利职责边界**：985 负责计算并向 995 透传 `points`（应扣积分）与 `costCnyMicros`（平台真实进价成本），并提供管理端改价前理论毛利试算；真实落账收入 `revenueCnyMicros` 继续由 995 按实际命中的积分桶 `unitValueMicros` 精确归因，严禁 985 重复计算或篡改 995 桶价值归因。 | FR-05, FR-06, FR-07 |
| BR-10 | **双端接口与权限绝对隔离**：管理端入口 `/api/admin/catalog/*`、`/api/admin/pricing/*` 必须校验平台管理员身份及 `admin.pricing.manage` 权限；商家端入口 `/api/merchant/catalog/*` 必须校验商家身份及 `billing.view` 权限，且严禁返回草稿/归档 SKU 或任何进价成本字段。两端严禁复用同一路由。 | FR-01, FR-02, FR-03, FR-06 |
| BR-11 | **严格单向依赖与零反向耦合**：985 仅允许单向依赖 995 `CreditService`（通过显式工厂注入或 Port 接口），**严禁引入或查询 994 订单中心及下游订阅中心任何表或服务**；套餐身份标签仅通过不可变 `TenantContext.entitlements?.planCode` 透传，缺失时自动按无折扣兜底。 | FR-07, FR-CHG-01 |
| BR-12 | **数据库与工程铁律**：所有新建表禁止使用物理外键 `FOREIGN KEY` / `REFERENCES`，逻辑关联列须建索引；每张表与业务字段必须具备中文 `COMMENT`；严禁引入 `in-memory` 假库替代 PG / Redis（纯函数 `domain/` 单元测试除外）。 | FR-01, FR-03, FR-08 |
| BR-13 | **套餐 `planCode` 生效唯一性与展示序解耦**：同一 `planCode` 同时最多仅允许 1 条 `ACTIVE` 状态的 `PLAN` / `TRIAL_PACK` SKU（管理端创建或启用时强校验，防查价歧义）。套餐升降级业务等级序由 `PlanCode` 枚举权威固定（`KYB_TRIAL=0 < STARTER=1 < GROWTH=2 < FLAGSHIP=3`），不依赖人工录入；`sortOrder` 仅作全品类（含加油包、Add-on）前端展示排序权重，`badgeText` 限单条 ≤ 8 字短角标文案，`highlight` 控制主推高亮态。 | FR-01, FR-02, FR-04 |
| BR-14 | **预冻结保守估算与结算边界语义**：`estimateAndHold` 未显式传入预估缓存命中数时，一律按无缓存（`inputUncachedTokens`）保守估算预冻结点数，结算时多退少补；`settleCommit` 算得 `actualPoints === 0` 时自动转调 995 `credit.release`（原因 `ZERO_USAGE`），不写入 0 分扣款流水；算得 `actualPoints > estimatedPoints` 时透传给 995 `credit.commit` 原子执行差额补扣与透支边界校验。 | FR-07 |
| BR-15 | **SKU 声明式购买资格与 0 元体验边界**：`catalog_skus` 可选声明无状态 `eligibilityRule`（`maxDaysSinceRegistration` / `maxPurchasesPerTenant` / `requireNeverPaid` / `requireKybApproved`）并允许 `basePriceMicros >= 0`（以天然支持 0 元体验包搭配 994 `ZERO_AMOUNT` 通道）；985 仅负责存储规则声明与提供零 I/O 纯函数求值器 `evaluateSkuEligibility`，严禁反查 `tenants` / `orders` / `subscriptions` 表，事实采集与下单拦截归属下游订阅/商业化编排中心。 | FR-01, FR-02, FR-04, BR-11 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **纯函数零 I/O 可测性**：`packages/billing` 中商品算价、双轨计量算分、峰谷判定、毛利试算必须为纯函数，无任何 DB / Redis / 系统时钟隐式依赖（时间通过 `occurredAt` 参数显式注入）。 | 单元测试覆盖 100% 正常/边界/峰谷/缓存/取整分支，无需外部中间件即可毫秒级执行。 |
| NFR-02 | **缓存热更新时效与兜底**：管理端写事务提交后主动失效对应 Redis Key，同时所有平台级缓存 Key（`ls:sys:catalog:*`、`ls:sys:pricing:*`）必须设置 5 分钟 TTL 兜底；Redis 缓存失效操作失败不得回滚已提交的 PG 事务，须记录告警日志依赖 TTL 自动收敛。 | 真实 PG + Redis 集成测试验证改价后紧邻下一次读取立即返回新版本。 |
| NFR-03 | **服务无状态**：`apps/api` 进程内存中严禁保存商品目录或计价倍率本地缓存（防多实例脑裂），统一外置 PostgreSQL + Redis。 | 代码静态检查与架构评审确认无进程内 `Map` 业务状态缓存。 |
| NFR-04 | **幂等透传**：`MeteringService` 的 `estimateAndHold`、`settleCommit`、`releaseHold`、`meterAndConsume` 必须强制要求调用方传入 `idempotencyKey`（或 `holdId`）并原样透传给 995，重复调用返回一致结果，绝不双扣。 | 真实 PG + Redis 集成测试验证同幂等键重放不重复扣分。 |
| NFR-05 | **结构化日志与脱敏**：管理端调价、计量拦截失败、缓存失效异常等关键节点必须使用 `createLogger` 输出带 `traceId`、`tenantId`（管理端含 `actorId`）的结构化日志，禁止 `console.log`。 | 代码静态检查与日志断言测试。 |

---

## 7. 范围与边界（Scope）

- **包含**：
  - 版本化商品 SKU 目录数据模型、仓储、服务、Redis 热缓存与管理端/商家端 API（FR-01、FR-02、FR-08、FR-09）。
  - 全新双轨计量计价规则数据模型（清除旧 `pricing_rate_cards`）、服务、Redis 热缓存、管理端 API 与改价前毛利试算接口（FR-03、FR-06、FR-08、FR-09）。
  - `packages/billing` 纯函数商业化算价引擎（动态 SKU 驱动）与双轨计量算分/进价成本核算引擎（FR-04、FR-05）。
  - 单向串联 995 `CreditService` 的 `MeteringService` 计量扣费门面及 `TenantContext.entitlements` 只读扩展（FR-07、FR-CHG-01）。
  - 幂等初始化种子数据（四档套餐、9.9 元体验包、三档加油包、四项 Add-on 及首批主力 LLM/工具计价规则）（FR-09）。
- **不包含**：
  - 管理端运营配置 UI（`apps/web-admin`）与商家端选配/套餐页 UI（`apps/web-merchant`）。
  - 订阅生命周期状态机、续费编排、升降级履约与下单支付串联（归属后续独立订阅中心 Feature）。
  - 事件驱动的营销激励（如新注册自动送积分、KYB 通过自动赠分、拉新奖励、兑换码与活动预算风控；归属独立营销激励域 `modules/promotion` 或注册后置钩子直调 995 `creditService.grantCredits`，不进入 985）。
  - 独立通讯余额账本（`telecom_ledger`）及外呼/短信计费（按 YAGNI 原则待外呼/短信业务域启动时独立建设）。
  - 单租户单日异常消耗超过历史均值 5 倍自动预警/限流（归属后续监控与 Agent 风控治理 Feature）。
  - 未来预约定时生效调价（`effective_from`）及复杂法定节假日自动同步服务（本期仅保留节假日扩展位，默认按周几+时段窗判定峰谷）。
  - 994 支付订单中心与 995 独立积分中心的既有核心改造（985 仅复用 995 公开服务契约）。
- **依赖**：
  - 995 独立积分中心（`apps/api/src/modules/credit`）已就绪并对外暴露 `CreditService`（`hold` / `commit` / `release` / `consume` 及 `credit_holds.meta` 存取能力）。
  - PostgreSQL 16 与 Redis 真实中间件环境已就绪（无内存假库）。

---

## 8. 研发资源（业务枚举与预置 Seed 数据）

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 商业化基线文档 | [subscription-billing-design.md](../../../docs/subscription-billing-design.md) | 四档套餐、加油包、Add-on 及主力计费项基准参考（FR-01, FR-03, FR-09） | 已核验 |
| RES-02 | 现有静态套餐基线 | [plans.ts](../../../packages/billing/src/domain/plans.ts) | 保留为 Seed 数据源与纯函数算价演进基线（FR-04, FR-09） | 已核验 |
| RES-03 | 995 积分中心契约 | [credit.service.ts](../../../apps/api/src/modules/credit/credit.service.ts)、[credit.types.ts](../../../apps/api/src/modules/credit/domain/credit.types.ts) | `MeteringService` 单向串联接口依据（FR-07） | 已核验 |
| RES-04 | 权限与上下文 SSOT | [permissions.ts](../../../packages/shared/src/permissions.ts)、[tenant.ts](../../../packages/shared/src/tenant.ts) | 复用 `admin.pricing.manage` / `billing.view`，扩展 `TenantContext.entitlements`（FR-01, FR-02, FR-CHG-01） | 已核验 |

### 业务枚举定义（落盘至 `packages/shared`）

| 枚举/字段 | 值 | 显示名/含义 | 默认、排序、停用或空值规则 |
|---|---|---|---|
| `CatalogSkuType` | `PLAN` | 订阅主套餐 | 按 `sortOrder ASC` 展示；需绑定 `planCode` 与月/季/年周期折扣 |
| `CatalogSkuType` | `TRIAL_PACK` | 认证体验包 | 一次性定价（如 ¥9.9 认证体验礼包），不参与季/年周期折扣 |
| `CatalogSkuType` | `CREDIT_PACK` | 算力积分加油包 | 一次性定价，配置发放积分点数与有效期天数（默认 365 天） |
| `CatalogSkuType` | `ADDON` | 同日对齐增购项 | 按月单价配置，首期按主订阅剩余天数 Co-termination 折算 |
| `CatalogStatus` / `PricingMeterStatus` | `DRAFT` | 草稿 | 仅管理端可见，不可对外售卖或用于新计量 |
| `CatalogStatus` / `PricingMeterStatus` | `ACTIVE` | 生效中 | 对外可售/可用于计量扣费 |
| `CatalogStatus` / `PricingMeterStatus` | `ARCHIVED` | 已归档停用 | 不可用于新购或新计量，历史快照永久可读 |
| `PricingMeterMode` | `LLM_TOKEN` | 大模型多维 Token 计费 | 启用四维 Token 进价 + 峰谷时段配置 |
| `PricingMeterMode` | `FLAT_UNIT` | 通用按量/按次计费 | 启用单位进价、计量单位与取整策略 |
| `ChargingStrategy` | `COST_MARKUP` | 成本加成折算积分 | 需配 `markupBps`（如 `25000` = 2.5x）与单点基准面值（默认 `10000` 微元 = ¥0.01） |
| `ChargingStrategy` | `FIXED_POINTS` | 固定标价扣分 | 直接按配置的固定点数扣减，与上游进价脱钩 |
| `BenefitAllocationMode` | `PASS_THROUGH` | 让利商家 | 按实际峰谷/缓存后成本折算积分（缓存默认推荐） |
| `BenefitAllocationMode` | `PLATFORM_ARBITRAGE` | 平台保留差价 | 按标准高峰/未命中口径折算积分（峰谷默认推荐，保障商家账单稳定） |

### 预置初始化数据（FR-09 幂等 Seed 基线）

#### 1. 预置商品 SKU 目录（初始均为 `ACTIVE`、`version = 1`）

| `skuCode` | 类型 | 显示名称 | 展示配置（`sortOrder` / `badgeText` / `highlight`） | 基础标价（微元） | 周期折扣 / 核心权益配置 |
|---|---|---|---|---|---|
| `TRIAL_KYB_990` | `TRIAL_PACK` | 认证体验版 | `10` / `"限时体验"` / `false` | `9,900,000`（¥9.9） | 一次性礼包；`planCode=KYB_TRIAL`；1 门店 / 1 账号 / 1 桌面节点 / 2 自媒体账号；赠 5,000 点（30 天有效）；默认资格规则：`maxDaysSinceRegistration=30, maxPurchasesPerTenant=1, requireNeverPaid=true` |
| `PLAN_STARTER` | `PLAN` | 单店启航版 | `20` / 无 / `false` | `299,000,000`（¥299/月） | 季付 `9000 bps`（9 折）、年付 `8000 bps`（8 折且额外加赠 1 个月基础积分）；1 门店 / 3 子账号 / 1 桌面节点 / 5 自媒体账号；月赠 15,000 点 |
| `PLAN_GROWTH` | `PLAN` | 全域增长版 | `30` / `"最推荐"` / `true` | `699,000,000`（¥699/月） | 季付 `9000 bps`、年付 `8000 bps` + 赠 1 月积分；3 门店 / 10 子账号 / 2 桌面节点 / 15 自媒体账号；月赠 45,000 点 |
| `PLAN_FLAGSHIP` | `PLAN` | 连锁旗舰版 | `40` / 无 / `false` | `1,699,000,000`（¥1,699/月） | 季付 `9000 bps`、年付 `8000 bps` + 赠 1 月积分；10 门店 / 30 子账号 / 5 桌面节点 / 50 自媒体账号；月赠 150,000 点 |
| `CREDIT_PACK_100` | `CREDIT_PACK` | 算力加油包（1 万点） | `10` / 无 / `false` | `100,000,000`（¥100） | 发放 `10,000` 点，365 天有效（`effectiveUnitValueMicros = 10,000`） |
| `CREDIT_PACK_500` | `CREDIT_PACK` | 算力加油包（5.5 万点） | `20` / `"热销"` / `true` | `500,000,000`（¥500） | 发放 `55,000` 点，365 天有效（`effectiveUnitValueMicros = 9,090`） |
| `CREDIT_PACK_2000` | `CREDIT_PACK` | 算力加油包（24 万点） | `30` / `"最划算"` / `false` | `2,000,000,000`（¥2,000） | 发放 `240,000` 点，365 天有效（`effectiveUnitValueMicros = 8,333`） |
| `ADDON_EXTRA_STORE` | `ADDON` | 额外门店席位 | `10` / 无 / `false` | `99,000,000`（¥99/月/门店） | 每份 `+1 门店 / +2 子账号`，同日到期对齐 |
| `ADDON_EXTRA_DESKTOP` | `ADDON` | 额外桌面执行节点 | `20` / 无 / `false` | `79,000,000`（¥79/月/台） | 每份 `+1 桌面执行端节点`，同日到期对齐 |
| `ADDON_EXTRA_SOCIAL_5` | `ADDON` | 自媒体账号扩展包（+5） | `30` / 无 / `false` | `49,000,000`（¥49/月） | 每份 `+5 自媒体账号槽位`，同日到期对齐 |
| `ADDON_EXTRA_STORAGE_50G` | `ADDON` | 品牌知识库与素材扩容（+50GB） | `40` / 无 / `false` | `39,000,000`（¥39/月） | 每份 `+50GB COS 存储额度`，同日到期对齐 |

#### 2. 预置主力计量计价规则（初始均为 `ACTIVE`、`version = 1`、`planDiscountBps` 全档位默认 `10000`）

| `meterKey` | 形态 | 展示名 | 进价成本基准（微元） | 扣分策略与默认参数 | 失败免扣 |
|---|---|---|---|---|---|
| `llm.deepseek-chat` | `LLM_TOKEN` | DeepSeek 主力对话模型 | 高峰每 1M Token：未命中输入 `2,000,000`（¥2）、缓存命中 `40,000`（¥0.04）、缓存写入 `0`、输出 `8,000,000`（¥8）；低谷（非工作日 9-12/14-18 CST）`5000 bps`（5 折） | `COST_MARKUP`：加价 `25000 bps`（2.5x）、基准面值 `10,000` 微元/点；峰谷 `PLATFORM_ARBITRAGE`、缓存 `PASS_THROUGH` | 是 |
| `llm.vision-rpa` | `FLAT_UNIT` | 视觉多模态 RPA 定位 | 每次 `10,000`（¥0.01） | `FIXED_POINTS`：`3 点 / 次` | 是 |
| `geo.probe` | `FLAT_UNIT` | GEO 全引擎品牌探测 | 每次 `15,000`（¥0.015） | `FIXED_POINTS`：`5 点 / 次` | 是 |
| `media.video-remix` | `FLAT_UNIT` | 弹性 GPU 视频混剪渲染 | 每分钟 `60,000`（¥0.06） | `FIXED_POINTS`：`20 点 / 分钟`（按分钟向上取整） | 是 |

---

## 9. 验收标准（Acceptance Criteria）

### AC-01：商品 SKU 版本化更新与历史快照不可变
**关联**：FR-01, BR-01, BR-02, BR-03
- **Given**：数据库中已存在 `PLAN_GROWTH`（`version = 1`，月价 `699,000,000` 微元，状态 `ACTIVE`）。
- **When**：平台管理员调用管理端接口将 `PLAN_GROWTH` 月价更新为 `799,000,000` 微元、季付折扣改为 `8500 bps`。
- **Then**：`catalog_skus` 中 `PLAN_GROWTH` 变为 `version = 2` 且价格立即生效；`catalog_sku_versions` 同时保留 `version = 1`（原价 `699,000,000`）与 `version = 2`（新价 `799,000,000`）两条不可变快照；按 `(PLAN_GROWTH, 1)` 查询仍返回旧价，按当前态查询返回新价。
- **验证方式**：自动化集成测试（真实 PG）+ 断言快照表双版本记录。

### AC-02：双端接口与权限绝对隔离
**关联**：FR-01, FR-02, FR-03, BR-10
- **Given**：存在 `ACTIVE` 商品与 `DRAFT`/`ARCHIVED` 商品，以及配置了内部进价的 `pricing_meters`。
- **When**：
  1. 商家（`tenant_owner` / `store_manager`）调用 `/api/merchant/catalog/*`；
  2. 商家尝试调用 `/api/admin/catalog/*` 或 `/api/admin/pricing/*`；
  3. 门店执行专员（`store_operator`，无 `billing.view`）调用 `/api/merchant/catalog/*`。
- **Then**：
  1. 商家端仅返回 `ACTIVE` 商品与公开字段，不包含 `DRAFT`/`ARCHIVED` 商品及任何内部进价字段；
  2. 商家访问管理端接口返回 `403 Forbidden`；
  3. 无 `billing.view` 角色访问商家端目录接口返回 `403 Forbidden`。
- **验证方式**：API 路由权限集成测试。

### AC-03：动态 SKU 纯函数商业化算价（周期 / 升级补差 / Add-on 同日对齐）
**关联**：FR-04, BR-01, BR-03, NFR-01
- **Given**：传入动态 SKU 快照（含改价后的 `PLAN_STARTER`、`PLAN_GROWTH`、`ADDON_EXTRA_STORE`）。
- **When**：分别计算：① 季付/年付周期实付价与年付赠分；② 从启航版中途升级至增长版（如剩余 15/30 天）的补差金额与补发积分；③ Add-on 增购 2 个门店席位剩余 12 天的同日对齐费用。
- **Then**：全部结果基于传入动态 SKU 配置精确计算，全整数微元无浮点误差；原有静态参数调用方式仍保持兼容通过。
- **验证方式**：`packages/billing` 单元测试。

### AC-04：LLM 四维 Token + 峰谷时段 + 双轨红利归属精准算价
**关联**：FR-03, FR-05, BR-01, BR-05, BR-06, BR-07, NFR-01
- **Given**：`llm.deepseek-chat` 配置了高峰/低谷（5 折）及四维 Token 进价，采用 `COST_MARKUP`（2.5x，基准 `10,000` 微元/点）。
- **When**：传入同一组物理用量（未命中输入 10,000、缓存命中 50,000、输出 2,000 Token），分别在**工作日 10:00 CST（高峰）**与**工作日 23:00 CST（低谷）**执行计算，并对比 `offPeakBenefitMode = PLATFORM_ARBITRAGE` 与 `PASS_THROUGH`、`cacheBenefitMode = PASS_THROUGH` 与 `PLATFORM_ARBITRAGE`。
- **Then**：
  1. COGS 轨道 `costCnyMicros` 在低谷时段严格等于高峰时段的 50%（精确到微元）；
  2. `offPeakBenefitMode = PLATFORM_ARBITRAGE` 时，高峰与低谷扣减给商家的 `points` 完全一致；切换为 `PASS_THROUGH` 时，低谷 `points` 相应减半；
  3. 极小正向用量（如 10 Token）折算不足 1 点时向上取整扣 **1 点**；全 0 用量扣 **0 点**；
  4. 显式传入 `planCode` 且配置 `planDiscountBps` 时按基点精确折算，默认 `10000` 为原价。
- **验证方式**：`packages/billing` 纯函数单元测试矩阵。

### AC-05：通用按量工具计费与固定标价模式
**关联**：FR-03, FR-05, BR-01, BR-07, NFR-01
- **Given**：`geo.probe`（`FIXED_POINTS`，5 点/次，进价 15,000 微元/次）与 `media.video-remix`（`FIXED_POINTS`，20 点/分钟，按分钟向上取整）。
- **When**：分别传入 `geo.probe` 数量 3 次、`media.video-remix` 时长 61 秒（1.017 分钟）。
- **Then**：`geo.probe` 返回 `points = 15`、`costCnyMicros = 45,000`；`media.video-remix` 向上取整按 2 分钟计费，返回 `points = 40`、`costCnyMicros = 120,000`。
- **验证方式**：`packages/billing` 单元测试。

### AC-06：管理端改价前毛利试算与红线预警
**关联**：FR-06, BR-09
- **Given**：管理员构造一组调价草稿（例如将 `llm.deepseek-chat` 加价倍率误设为 `11000 bps` = 1.1x，毛利率约 9.1%，低于默认红线 `5000 bps` = 50%）。
- **When**：调用管理端毛利试算接口。
- **Then**：接口返回高峰与低谷两个场景的 `points`、`costCnyMicros`、`estimatedRevenueMicros`、`grossMarginBps`，且 `belowThreshold = true` 并给出明确告警原因；调整为 `25000 bps`（2.5x，毛利率 60%）后 `belowThreshold = false`。
- **验证方式**：管理端 API 集成测试。

### AC-07：`MeteringService` 全链路两阶段计量（Hold → Commit）与中途改价锁费率
**关联**：FR-07, BR-08, BR-09, NFR-04
- **Given**：租户积分账户有 1,000 点（其中 500 点来自 `unitValueMicros = 10,000` 的付费桶），`llm.deepseek-chat` 当前为 `version = 1`。
- **When**：
  1. 调用 `estimateAndHold`（预估冻结 50 点）；
  2. 在 `Commit` 之前，管理员将 `llm.deepseek-chat` 涨价至 `version = 2`（倍率翻倍）；
  3. 调用 `settleCommit` 传入真实 Token 用量。
- **Then**：
  1. `credit_holds.meta` 记录了 `version = 1` 的费率快照；
  2. `settleCommit` 严格按 `version = 1` 快照算出 `actualPoints` 与 `costCnyMicros`，而非涨价后的 `version = 2`；
  3. 995 `credit_ledger` 成功写入一条 `CONSUME` 流水，`costCnyMicros` 等于 985 计算值，`revenueCnyMicros` 由 995 按实际扣减桶精确归因，多余预冻结点数已释放；
  4. 同幂等键重放 `estimateAndHold` 返回同一 `holdId`，不重复冻结。
- **验证方式**：真实 PG + Redis 集成测试（串联真实 995 `CreditService`）。

### AC-08：调用失败免扣释放、零用量结算转释放、超预估补扣与轻量同步直扣
**关联**：FR-07, BR-14, NFR-04
- **Given**：`llm.deepseek-chat` 配置 `freeOnFailure = true`，`geo.probe` 配置 5 点/次；租户积分充足。
- **When**：
  1. 执行 `estimateAndHold`（未传缓存命中数）后模拟上游超时，调用 `releaseHold`；
  2. 执行 `estimateAndHold` 后调用 `settleCommit` 传入全 0 物理用量；
  3. 执行 `estimateAndHold`（预估冻结 10 点）后调用 `settleCommit` 传入高用量（算出实耗 25 点 > 预估 10 点）；
  4. 调用 `meterAndConsume` 执行一次 `geo.probe`（带 `idempotencyKey`），再以同 `idempotencyKey` 重放一次。
- **Then**：
  1. `estimateAndHold` 按无缓存保守估算冻结，`releaseHold` 将预冻结点数全额释放，账户可用余额完全恢复；
  2. 全 0 用量 `settleCommit` 自动转调 995 `credit.release`（原因 `ZERO_USAGE`），不产生 0 分扣款流水；
  3. 超预估 `settleCommit` 透传 25 点给 995 `credit.commit`，完成差额补扣，账户净扣 25 点；
  4. `meterAndConsume` 首次扣 5 点并写入 `costCnyMicros = 15,000`，二次重放返回原流水且不重复扣分。
- **验证方式**：真实 PG + Redis 集成测试。

### AC-09：Redis 平台级缓存热更新与失效收敛
**关联**：FR-08, NFR-02, NFR-03
- **Given**：已读取一次 `PLAN_STARTER` 与 `llm.deepseek-chat`，Redis 存在对应 `ls:sys:catalog:*` 与 `ls:sys:pricing:*` 缓存 Key 且设置了 5 分钟 TTL。
- **When**：管理端更新 `PLAN_STARTER` 标价或 `llm.deepseek-chat` 倍率。
- **Then**：PG 事务提交后对应 Redis Key 被主动删除，紧随其后的查询立即返回最新版本号与价格，无需等待 TTL 过期。
- **验证方式**：真实 PG + Redis 集成测试。

### AC-10：幂等初始化 Seed 与旧占位表清除验证
**关联**：FR-03, FR-09, BR-04, BR-12
- **Given**：全新迁移后的数据库，原 `pricing_rate_cards` 占位表已清除。
- **When**：连续执行两次 Seed 初始化，随后管理员修改其中一个 SKU 价格，再执行第三次 Seed。
- **Then**：首次执行写入全部预置 SKU 与计量规则（`version = 1` 及对应快照）；二次与三次执行均幂等跳过，管理员已修改的 SKU 价格保持不被覆盖；迁移 SQL 中无任何 `FOREIGN KEY` / `REFERENCES`，所有新表与字段均带中文 `COMMENT`。
- **验证方式**：迁移与 Seed 集成测试 + SQL 静态检查。

### AC-11：单向架构依赖与 `TenantContext.entitlements` 兜底验证
**关联**：FR-CHG-01, BR-11
- **Given**：调用 `MeteringService` 时分别传入：① 无 `entitlements` 的 `TenantContext`；② 含 `entitlements: { planCode: 'FLAGSHIP' }` 的 `TenantContext`。
- **When**：执行计量扣费并静态扫描 985 模块源码导入路径。
- **Then**：两种上下文均正常运行（缺省时按无折扣 `10000 bps` 兜底）；985 模块中零导入 `modules/order`、零查询 `subscriptions` 表。
- **验证方式**：集成测试 + 源码导入静态检查。

### AC-12：`planCode` 生效唯一性、SKU 展示角标排序与加油包单点价值口径
**关联**：FR-01, FR-02, FR-04, BR-13
- **Given**：数据库中已存在 `ACTIVE` 状态的 `PLAN_GROWTH`（`planCode = 'GROWTH'`）及三档 `ACTIVE` 加油包。
- **When**：
  1. 管理端尝试新建或启用第二条 `planCode = 'GROWTH'` 且状态为 `ACTIVE` 的 SKU；
  2. 管理端更新 `PLAN_GROWTH` 的 `badgeText = "最推荐"`、`highlight = true`，或提交超过 8 字的 `badgeText`；
  3. 商家端查询 `CREDIT_PACK` 列表并调用算价引擎计算 `CREDIT_PACK_500`（¥500 / 55,000 点）。
- **Then**：
  1. 同 `planCode` 重复启用被管理端强校验拦截并返回明确业务错误；
  2. ≤ 8 字角标保存成功且商家端按 `sortOrder ASC` 返回含 `badgeText` / `highlight` 的公开 DTO；超 8 字角标校验失败；
  3. `CREDIT_PACK_500` 算价输出 `effectiveUnitValueMicros = 9090`。
- **验证方式**：API 集成测试 + 纯函数单元测试。

### AC-13：SKU 声明式购买资格规则与 0 元体验包支持
**关联**：FR-01, FR-02, FR-04, BR-15
- **Given**：`TRIAL_KYB_990` 配置 `eligibilityRule = { maxDaysSinceRegistration: 30, maxPurchasesPerTenant: 1, requireNeverPaid: true }`，并支持管理端将体验包 `basePriceMicros` 设为 `0`。
- **When**：
  1. 管理端更新 `eligibilityRule.maxDaysSinceRegistration` 为 `15` 并保存；
  2. 调用纯函数 `evaluateSkuEligibility` 分别传入：① 注册第 10 天且未购未付费；② 注册第 31 天；③ 已购 1 次；④ 曾付费租户；⑤ `requireKybApproved = true` 但未认证；
  3. 管理端将体验包价格更新为 `0` 微元并调用周期算价。
- **Then**：
  1. 规则随 SKU 版本快照留痕且商家端公开 DTO 可见；
  2. `evaluateSkuEligibility` 分别返回 `eligible = true`、`REGISTRATION_WINDOW_EXPIRED`、`PURCHASE_LIMIT_REACHED`、`PAID_TENANT_EXCLUDED`、`KYB_REQUIRED`；
  3. `basePriceMicros = 0` 保存与算价均正常通过（`payAmountMicros = 0`），且 985 源码依然零导入 `tenants`/`orders`/`subscriptions`。
- **验证方式**：`packages/billing` 单元测试 + API 集成测试。

---

## 待确认事项

无（核心边界、版本化方案、双轨计价模型、985/995 毛利分工、`TenantContext.entitlements` 解耦语义、SKU 展示角标与审查补丁均已确认完毕）。

---

## 变更记录（维护时）

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-04 | 初始版本：基于 BRIEF 与需求设计讨论结论产出标准版 PRD | 全文（FR-01 ~ FR-09、FR-CHG-01、AC-01 ~ AC-11） |
| 2026-12-05 | PRD 评审修订：新增 SKU 展示字段（`badgeText` / `highlight` / `sortOrder`）、明确 `PlanCode` 权威等级序与生效唯一性约束、补齐加油包 `effectiveUnitValueMicros` 口径、`estimateAndHold` 保守估算与 `settleCommit` 零用量/超预估语义 | FR-01, FR-02, FR-04, FR-07, BR-13, BR-14, 第 8 节 Seed 表, AC-08, AC-12 |
| 2026-12-05 | 架构边界补充：新增 SKU 声明式购买资格规则 `eligibilityRule` 与纯函数求值器 `evaluateSkuEligibility`、支持 `basePriceMicros >= 0`（0 元体验包），明确新注册自动送分等营销激励归属独立 `promotion` 域 | FR-01, FR-02, FR-04, BR-15, 第 7 节不做范围, 第 8 节 Seed 表, AC-13 |
