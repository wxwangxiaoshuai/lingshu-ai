# 需求路线图

## 规划中

| 需求 | 标题 | 规格 | 优先级 | 说明 |
|---|---|---|---|---|
| 983 | [管理端商品目录与计价引擎工作台](983-admin-catalog-pricing-ui/BRIEF.md) | standard | P1 | 承接 985 商品目录、计价引擎与用量计量底座的管理端运营配置工作台：复用管理端 /billing（「订阅与计费」）入口，页内采用双 Tab（「商品目录 SKU」与「计量与计价规则」），完整交付四类 SKU（套餐/体验包/加油包/Add-on）可视化配置、上下架与版本快照追溯，以及双轨计量规则（LLM 四维 Token + 峰谷时段 / 通用按量工具）编辑、红利归属开关、改价前高低谷毛利试算与红线预警闭环。 |

## 进行中

| 需求 | 标题 | 规格 | 优先级 | 说明 |
|---|---|---|---|---|

## 已完成

| 需求 | 标题 | 规格 | 优先级 | 说明 |
|---|---|---|---|---|
| 984 | [订阅生命周期、商业履约与权益中心](984-subscription-entitlement-fulfillment/BRIEF.md) | standard | P1 | 顶层商业编排与权益中台（消费 985/994/995/996）：完成全仓历史枚举去 KYB 化清洗与 PG `0010` 幂等迁移（`KYB_TRIAL -> TRIAL`、`UNVERIFIED -> INACTIVE`、`TRIAL_KYB_990 -> TRIAL_PACK_990`），落地 `subscription_credit_schedules` 与 `subscription_refund_records`（零物理外键 + FORCE RLS）；升级 `@lingshu/billing` 状态机、配额快照、BigInt 同周期（含年付赠分差额）/短升长升级算价、Add-on 对齐及 `RefundPolicyRegistry` 三类策略+客诉折让旁路；扩展 994 `beforeRefundCreate`/`afterCommit` 退款钩子与 996 租户/门店/团队非老板子账号窄端口；交付 `apps/api/src/modules/subscription/` 报价下单、6 类 `bizType` 统一幂等履约、权益快照原子同步、商业退款逆向回滚、B2B 线下对公开通/延期、三大守护任务及双端物理隔离 API，已通过代码复评（P1-1~P1-4 & P2-1/P2-2 全部闭环）、PG+Redis 真库全链路集成验收与全仓工程门禁。 |
| 985 | [商品目录、计价引擎与用量计量中心](985-catalog-pricing-metering/BRIEF.md) | standard | P1 | 商业化规则与计量中台底座：清除旧占位表 `pricing_rate_cards`，落地 4 张版本化 PG 表（`catalog_skus`/`catalog_sku_versions`/`pricing_meters`/`pricing_meter_versions` + 同 `planCode` 唯一 `ACTIVE` 部分唯一索引）与 11 SKU + 4 规则幂等 Seed；沉淀 `packages/shared` 零浮点 `yuanStringToMicros`/`microsToYuanString`/bps 纯函数与 `TenantContext.entitlements` 只读扩展；实现 `packages/billing` BigInt 单次向上取整动态算价、双轨用量计量（LLM 四维 Token + 峰谷时段 + 红利归属）、毛利试算与声明式购买资格求值器；落地 Redis 5 分钟 TTL + 写后主动失效热缓存、双端物理隔离 API（`/api/v1/admin/{catalog,pricing}/*` 与 `/api/v1/merchant/catalog/*`）及单向串联 995 积分中心的 `MeteringService` 四方法门面，已通过代码评审闭环（P1/P2 全修复）、PG16 + Redis 7 真机全链路验收与全仓工程门禁。 |
| 987 | [企业实名认证（KYB）与通用文件直传双端前端工作台](987-kyb-verification-ui/BRIEF.md) | standard | P1 | 承接 993 后端底座的双端前端闭环：沉淀 `@lingshu/ui` 业务无关 `FileUploader`（Presign→PUT→Confirm、内嵌原图直显预览与失效刷新、替换安全保护）与横向 `StepRail`；商家端 `/settings/kyb` 宽屏双栏与「认证信息 / 认证流水」双 Tab（状态总览触发进入横向 3 步自动核验、2.5s 刷脸轮询、人工复审撤回回填、短信解除、门禁抽屉原位闭环、全生命周期流水 Modal 与店长温和协作引导）；管理端 `/kyb` 筛选工作台（带右侧操作列）与独立详情页 `/kyb/:kybId`（双 Tab、原件直显、常用驳回原因快选、按单据聚合全生命周期流水与原位 Modal 查看），已通过代码复评、U1–U5 工程门禁、双端生产构建及本地真库浏览器全流程走查验收。 |
| 991 | [独立积分中心双端前端工作台](991-credit-center-ui/BRIEF.md) | standard | P1 | 承接 995 独立积分中心底座的双端前端闭环：商家端 `/settings/billing` 双账本物理分区（算力积分资产总览、净可用/暂扣/透支/7天临期预警与一键定位、近 7/30 天按日消耗与入账趋势图及全列悬浮 Tooltip、独立活跃桶占比条、扣减顺位分桶表、变动流水东八区闭区间筛选、多店联动单店折叠与积分桶扣减明细抽屉，头像菜单摘要卡同步实时净可用）；管理端按去 ERP 化原则收拢至 `/tenants` 租户详情抽屉「算力积分」Tab（4 格资产、分桶/变动流水含财务成本与收入/在途冻结、静默幂等防穿仓人工调账、风控冻结解冻、前置说明「校准余额」）及右上角「手动账务校准」抽屉；沉淀 `@lingshu/ui` L2 组件（`ChartTrend`、`ChartDistributionBar`、`ScrollArea`）并登记画廊，通过三轮代码评审、U1–U5 门禁、`web-design-guidelines` 离线逐行审计与 PG17+Redis7 真库双端验收。 |
| 992 | [支付订单中心与商业化收银台前端](992-payment-order-billing-ui/BRIEF.md) | standard | P1 | 承接 994 真实支付与订单中心底座的双端前端闭环：商家端订单与账单中心（`/settings/orders`）与双形态极简高定通用收银台（`OrderCashierModal` + `/cashier/:orderId`，支持微信扫码离线二维码、多渠道扩展位、5s 节流查单、刷新复用、零元单直通与主动关单），管理端跨租户订单与退款运维工作台（`/orders`，支持异常快捷视图、显式查询提交、冲突人工处置、按支付流水精准原路退款与双付专属退还）；补齐后端日期闭区间筛选、`hasDuplicatePaid` 单条 SQL 标记与可读订单号 `LS{YYYYMMDDHHmmss}{6位防重码}`；沉淀 `@lingshu/ui` L2 组件（`Accordion`、`DatePicker`、`DateRange`、收银台套件、表格固定列、抽屉遮罩与顶栏多主题切换）并完成二轮代码评审、PG17+Redis7 真库集成与浏览器走查验收。 |
| 988 | [共享 UI 组件样式体系对齐、UI Skill 生命周期集成与登录/工作台门面重构](988-ui-design-system-and-shell-redesign/BRIEF.md) | standard | P1 | 以飞书视觉语言（参考 https://www.feishu.cn/?from_site=lark）为审美基准，全面对齐 @lingshu/ui 共享组件库样式体系；基于新组件体系升级 lingshu-ui-ux 技能并将其显式嵌入 mai SDD 全生命周期流程；以设计总监级审美彻底重构登录页与工作台框架（AppShell）两块核心门面。 |
| 989 | [代码目录规范治理与 Radix+shadcn UI 组件体系升级](989-code-hygiene-radix-shadcn-ui/BRIEF.md) | simple | P1 | 清理 apps/api 散落 infra 与测试文件、隔离 in-memory-db 出生产目录并实现 buildApp 缺中间件 Fail-Fast；按 Radix UI + shadcn/ui 范式全面升级 @lingshu/ui 并清零双端原生 HTML 交互控件；全仓去外部品牌化（FeishuButton→Button、LarkCard→Card）；将目录归属、零原生 UI 控件与去外部品牌化写入 AI Coding 规范与 L3 自动化静态门禁。 |
| 993 | [企业实名认证（KYB）与通用 COS 直传底座](993-kyb-enterprise-verification/BRIEF.md) | standard | P1 | 拆分自原规划 002（推进顺序 3/3，依赖 994）。物理拆分为彻底业务无关的通用对象存储直传中心（`storage_files` + `FileScenePolicyRegistry` + `StorageProviderPort`/腾讯云 COS mock/prod + Presign→Upload→Confirm + 孤儿对象定时清扫）与独立企业实名认证中心（`tenants.kyb_status` 并行状态、生效单据单租户 1:1 与多历史单据归档、全局已认证信用代码唯一、阿里云四要素 V2 与腾讯慧眼含 PC 扫码轮询与回跳、994 付费准入门槛、2 次免费自动核验 + 人工复审审批、商家撤回/短信二次确认自助解除与管理端合规撤销、`auth-guard` `requireKyb` 改造），已完成代码复评与 PG + Redis 真机集成验证。 |
| 995 | [独立积分中心（Credit Center）](995-kyb-billing-pg-persistence/BRIEF.md) | standard | P1 | 彻底业务无关、防资损闭环的平台级独立积分资产底座：PG 五表复式账本（`BIGINT` + `FORCE RLS`）、属性驱动多优先级桶、PG + Redis 7 Lua `{ avail, ver }` 双层防穿仓与冷启动自愈、跨桶分摊整数毛利、透支先还债、原桶/7天补偿桶回冲、来源双模式回收、Late Commit、三大守护任务与双端控制面 API，已完成二轮代码复评与 PG 17.12 + Redis 7.4.12 真机全量业务验收（TC-01 ~ TC-10）。 |
| 990 | [API 业务域模块化重构与语义统一](990-api-domain-modularization/BRIEF.md) | standard | P1 | 消除按端建域的 admin 模块与占位 billing 模块，沉淀 tenant/auth/store/team/kyb/platform-overview 清晰业务域边界、单向 Port 依赖与物理分端路由，统一 `/api/v1/admin/auth/*` 与 `/api/v1/merchant/kyb/verification-check` 接口语义，并通过全仓前后端静态检查、构建与单测回归。 |
| 999 | [前端设计 Token 与共享组件](999-ui-design-tokens-system/BRIEF.md) | standard | P1 | 来源为 Phase 1 产品规划项 003，已完成语义 Token、共享基础组件、四级反馈与工程门禁交付。 |
| 998 | [管理端与商家端页面框架](998-dual-web-app-shell/BRIEF.md) | standard | P1 | 为管理端和商家端建立各自的页面框架，定义全局导航、场景路由、页面容器和通用状态，为后续场景提供稳定的接入方式。管理端围绕平台运营组织入口，商家端以 AI 总管家工作台为默认入口，按角色和权益组织场景入口。 |
| 997 | [认证、自助注册、短信与多租户 RLS 底座](997-auth-session-tenant-rls/BRIEF.md) | standard | P1 | 建立 PG16+Redis 真库鉴权、商家手机号自助注册（自动建 UNVERIFIED 租户与默认总店）、区分 dev/prod 的短信验证码体系、双端隔离登录与 Redis Session 强踢、X-Store-Id 门店切换及跨租户 RLS 隔离验证。 |
| 996 | [租户治理与门店/团队管理](996-tenant-store-team-management/BRIEF.md) | standard | P1 | 实现商家端门店 CRUD/冻结保护、团队成员直接建号与邀请链接/二维码审批、entitlements_snapshot 套餐配额强校验、同名企业注册排重，以及管理端租户多条件筛选/详情/独立风控冻结解冻与审计日志闭环。 |
| 994 | [独立支付与订单中心模块](994-payment-order-center/BRIEF.md) | standard | P1 | 拆分自原规划 002（推进顺序 1/3），已完成业务无关的 `orders` / `payment_transactions` / `refund_orders` 1:N 三表模型（`FORCE RLS`）、正交双状态机、`PaymentChannelRegistry`（微信 `mock`/`prod` + `ZERO_AMOUNT`）、`OrderFulfillmentRegistry`、`OrderQueryPort`、极端双付隔离（`DUPLICATE_PAID`）、主动查单节流、超时自动关单与管理端异常处置/原路退款闭环，并通过二轮代码复评与 PG16 + Redis 7 全量业务验收（TC-01~TC-09）。 |
| 986 | [AI-Native 视觉语言 v4 与组件体系全面升级](986-ui-visual-language-v4/BRIEF.md) | standard | P1 | 以 docs/ui 设计稿为品质下限，重建 Token 与设计语言真源，重做双端登录页与 AppShell 壳层，交付 L1 组件体系与全组件画廊，并以评审清单和扩展门禁防止后续 UI 走偏。 |
