# PRD：模型运行时治理、会话粘滞与精细观测大盘

> 状态：草稿待评审 | 负责人：汪小帅 | Profile：standard | 模板：[PRD.tmpl.md](../../_templates/PRD.tmpl.md) | 有效需求来源：[BRIEF.md](../BRIEF.md)、[context/_INDEX.md](../context/_INDEX.md) 及 2026-12-15 需求讨论确认

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：
  1. **Prompt Cache 命中率无护航**：`agent-runtime` 已在 Feature 956 中透传 `affinityKey=sessionId`，但 `model-runtime` 尚未消费它做会话粘滞；当主备容灾短暂抖动恢复或运营调整主备顺序时，正在进行中的多轮长对话会被立即切到另一模型，导致已热起的 Prompt Cache 失效、首字延迟升高与输入成本翻倍。
  2. **观测大盘粒度偏粗**：当前管理端 `/llm-gateway` 运行大盘仅展示调用量、整体成功率、总耗时 P95、估算采购成本与在途异步数，缺少对多轮对话体验与成本最关键的 **TTFT P50/P95、输出吞吐（tokens/s）、提示词缓存命中率与净节省估算、会话粘滞命中率、`auto_tier` 升档占比与 JEV 降级率、容灾切备占比与 JSON 修复率** 等软故障量化指标，也无法按 `sessionId` / `turnId` 在调用明细中聚合对账。
  3. **上游模型下线/变更缺乏主动预警**：上游厂商静默下线或改名模型时，平台只能等到线上调用报错并触发熔断后才被动察觉，无法提前在网关就绪度与关联策略上标黄预警。
  4. **新模型上线缺少安全小流量验证**：更换核心路由策略（如 `agent.chat`）主模型只能「一步全量替换」，无法先圈内部测试商家或 5% 流量跑真实线上对比数据，上线风险高。
  5. **`auto_tier` 工具数硬升档过宽**：当前 `tier-router` 仅靠静态规则（默认 `toolCount >= 3` 即升档 `pro`），导致携带内置工具的 Agent 请求几乎全走 `pro`，缺乏可调阈值与基于 959 `jev.default` 的可选语义分流能力。
- **目标**：
  1. 交付 **Session Sticky Routing（会话粘滞路由）**，按 `(profileKey, tier, affinityKey)` 锁定健康模型并滑动续期，最大化多轮 Agent 对话的 Prompt Cache 命中率。
  2. 交付 **策略级轻量灰度分流（Canary）**，支持「测试租户白名单 + 0%～50% 百分比分流」双轨并行、同一会话固定分桶与灰度异常无缝回退主链，并提供大盘并排对比与一键全量切主/停止灰度闭环。
  3. 交付 **上游模型漂移巡检告警**，每日定时 + 手动刷新比对上游 `/models` 列表与能力元数据，上游消失穿透标黄所有关联策略并汇总顶部就绪条，能力漂移行内弱提醒，支持运营忽略降噪。
  4. 升级管理端 `/llm-gateway` **精细观测大盘与调用明细**，提供 3 层克制布局的体验/缓存/治理/灰度对比视图，以及按策略/模型筛选和按 `sessionId`/`turnId` 检索对账。
  5. 为 `auto_tier` 增加 **可选 JEV 语义复杂度分流**（复用 959 `jev.default`）与可配工具数硬升档阈值，默认关闭、超时/异常自动降级回规则引擎。
- **成功指标**：
  - 多轮 Agent 连续对话在无熔断/无升档场景下的会话粘滞命中率 ≥ 98%；
  - 灰度流量异常自动回退主链，不引起额外商家侧 5xx 报错；
  - 定时巡检 100% 覆盖 `ACTIVE` 且支持 `/models` 的渠道，上游下线模型在巡检完成后 1 分钟内透传至顶部就绪条与关联策略列表。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 平台模型运维 / 架构师 | 多轮 Agent 对话遇到上游主模型短暂抖动或运营调优主备链 | 作为平台模型运维，我希望同一会话在热窗内粘滞到已建立缓存的健康模型，以便稳定 Prompt Cache 命中率、降低首字延迟与采购成本 | FR-01 |
| US-02 | 平台模型运维 | 评估更便宜或更快的新模型能否替代现有主力模型 | 作为平台模型运维，我希望先用内部测试商家或 5% 流量灰度新模型、在大盘对比延迟/成功率/缓存命中/单次成本，确认达标后一键全量切主或异常时一键停止灰度 | FR-02、FR-06 |
| US-03 | 平台模型运维 | 上游厂商静默下线某模型或调整能力规格 | 作为平台模型运维，我希望系统每日自动巡检上游模型清单，一旦线上在用模型消失就在顶部就绪条和关联策略上标黄提醒，且可对误报项忽略降噪 | FR-03、FR-07 |
| US-04 | 平台模型运维 / 财务对账 | 日常巡检模型性能体验、缓存节省效果或排查某次对话开销 | 作为平台模型运维，我希望在大盘一眼看到 TTFT P50/P95、输出吞吐、缓存命中率与净节省估算、升档/JEV 降级/容灾与 JSON 修复率，并能在调用明细按会话或轮次检索对账 | FR-05、FR-08 |
| US-05 | 平台模型运维 | 希望降低携带内置工具的简单 Agent 请求误升 `pro` 档的比例 | 作为平台模型运维，我希望可按策略调整工具数升档阈值，并按需开启基于 JEV 轻量裁决的语义复杂度分流，且故障时自动降级回规则引擎 | FR-04 |

## 3. 总体业务流程

### BF-01：带灰度分流与会话粘滞的模型路由执行流程

**参与者与起止**：调用方（`agent-runtime` 或其他业务模块）发起模型调用，传入 `profileKey`、可选 `affinityKey`（如 `sessionId`）及 `agentTrace`；至模型完成推理并异步写入带路由观测字段的调用日志结束。

```mermaid
flowchart TD
    A["业务发起调用 (profileKey, affinityKey?, agentTrace?)"] --> B{"路由模式"}
    B -->|fixed| C["确定目标档位: fixed"]
    B -->|auto_tier| D["档位判定: 硬能力/规则 -> 可选 JEV 裁决 -> fast 或 pro"]
    C --> E{"策略是否启用 Canary 且该档配置了灰度模型?"}
    D --> E
    E -->|否| H["进入主链候选解析 (lane=primary)"]
    E -->|是| F{"命中测试租户白名单 或 分桶命中百分比?"}
    F -->|命中| G["构造候选: 灰度模型置首 + 主链作回退 (lane=canary)"]
    F -->|未命中| H
    H --> I{"开启会话粘滞 且 传入 affinityKey?"}
    I -->|是| J["查 Redis 粘滞记录 (profileKey + tier + affinityKey)"]
    J --> K{"粘滞模型仍在当前健康候选链内?"}
    K -->|是| L["粘滞模型提至候选队首 (stickyHit=true)"]
    K -->|否| M["按主链顺序执行 (stickyHit=false)"]
    I -->|否| M
    G --> N["依次尝试候选 (含熔断/超时/容灾)"]
    L --> N
    M --> N
    N --> O{"最终成功模型归属"}
    O -->|主链成功| P["更新 Redis 粘滞绑定并续期 TTL"]
    O -->|灰度成功| Q["记录 lane=canary, canaryFallback=false"]
    O -->|灰度失败并回退主链成功| R["记录 lane=canary, canaryFallback=true"]
    P --> S["写入 model_invocation_logs 观测指标"]
    Q --> S
    R --> S
```

**流程说明**：
- 灰度分桶优先于粘滞查表：命中灰度的会话固定走灰度桶（同一 `affinityKey` 按确定性哈希分桶，不会中途跳回主链）；灰度模型熔断或报错时，无缝回退到主链候选并记录 `canaryFallback=true`（见 FR-02、BR-03、BR-04）。
- 未命中灰度（或未开灰度）时，若开启会话粘滞且传入 `affinityKey`，按 `(profileKey, tier, affinityKey)` 查表；若命中且该模型仍在当前策略链中且未熔断，则提至候选队首并续期 TTL（见 FR-01、BR-01、BR-02）。

### BF-02：上游模型漂移巡检与运营收敛流程

**参与者与起止**：`apps/job-worker` 每日定时触发，或运维在 `/llm-gateway` 手动触发巡检/刷新模型；至漂移结果汇总至顶部就绪条、策略/模型列表并由运维处理或忽略结束。

```mermaid
flowchart LR
    A["每日 04:00 定时任务 / 手动刷新"] --> B["拉取 ACTIVE 渠道上游 /models 清单"]
    B --> C{"渠道是否支持 /models?"}
    C -->|不支持/探测失败| D["记录跳过原因, 不误报模型下线"]
    C -->|成功获取清单| E["逐一比对本地 ACTIVE 模型资产"]
    E --> F{"本地模型是否在上游清单中消失?"}
    F -->|消失| G["标记高优漂移: UPSTREAM_MISSING"]
    F -->|存在| H{"元数据与 L2 字典存在能力差异?"}
    H -->|有差异| I["标记弱漂移: CAPABILITY_DRIFT"]
    H -->|无差异| J["清除历史漂移状态"]
    G --> K["穿透标黄关联路由策略 + 汇总顶部就绪条"]
    I --> L["仅在模型资产行展示弱提醒徽标"]
    K --> M["运维处理: 替换/停用模型 或 忽略当前漂移"]
```

**流程说明**：
- 仅高优漂移（`UPSTREAM_MISSING`）进入顶部 `GatewayReadinessBar` 与关联路由策略标黄提示，避免能力元数据差异制造告警噪音（见 FR-03、BR-06）。
- 运维标记「忽略当前漂移」后，该漂移快照不再出现在顶部就绪条，直至下次检测到新的漂移变化才重新提醒（见 FR-07、BR-07）。

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 策略开启会话粘滞且请求传入 `affinityKey`（主链流量） | `profileKey`、`resolvedTier`（`fixed` 记为 `fixed`）、`affinityKey`、策略 `stickyTtlSeconds` | 在候选规划阶段查询 Redis 粘滞记录 `(profileKey, tier, affinityKey)`；若记录的模型仍在当前策略有效链内且未熔断，则将其提至候选队首执行；调用成功后将实际成功模型写入/续期粘滞记录（滑动 TTL，默认 900s = 15 分钟） | 同一会话热窗内持续命中同一健康模型，调用日志记录 `stickyHit: boolean`（命中/未命中/未启用） | BR-01、BR-02 |
| FR-02 | 策略启用灰度分流（Canary）且收到按策略调用请求 | 策略灰度配置（`enabled`、`percent` 0～50、`whitelistTenantIds`、灰度目标模型 `fixed`/`fast`/`pro`）、请求 `tenantId` 与可选 `affinityKey` | 按白名单优先、其次哈希分桶（有 `affinityKey` 时按 `profileKey + affinityKey` 稳定分桶；无 `affinityKey` 时按请求随机百分比分流）决定是否进入灰度；进入灰度时将对应档位灰度模型置为首候选、原主链依次接在后方作无缝回退 | 灰度请求优先走灰度模型，失败/熔断自动回退主链且不报错；日志记录 `trafficLane`（`primary`/`canary`）与 `canaryFallback` | BR-03、BR-04 |
| FR-03 | `apps/job-worker` 每日 04:00（东八区）定时触发，或运维手动触发「巡检漂移」/刷新渠道模型 | 所有 `ACTIVE` 渠道及已挂载 `ACTIVE` 模型资产、上游 `/models` 返回与 L2 `models.dev` 字典 | 加分布式防重锁（避免定时与多人手动点击并发撞车）；按有界并发与单渠道短超时（默认 8s）逐渠道拉取上游 `/models`（不支持或拉取失败的渠道记录跳过/失败原因与最近巡检时间，不误报下线）；比对本地 `ACTIVE` 模型的 `providerModelId` 是否消失（`UPSTREAM_MISSING`）以及能力/上下文元数据是否漂移（`CAPABILITY_DRIFT`）；持久化每个模型的漂移状态与检测时间，并支持基于快照指纹的「忽略当前漂移」 | 模型资产具备最新漂移状态；所有引用了未忽略 `UPSTREAM_MISSING` 模型的路由策略被穿透标记告警；`GET /readiness` 返回漂移统计；手动巡检返回汇总反馈 | BR-06、BR-07 |
| FR-04 | `auto_tier` 策略启用 JEV 语义复杂度分流且静态硬能力/规则未直接判定 `pro` | 策略 `autoTierRules`（含 `upgradeOnToolsMinCount` 可设 0 表示关闭工具数硬升档、`enableJevRouter` 默认 false、`jevTimeoutMs` 默认 800ms，可配范围 300～2000ms）、用户最新输入摘要 | 在 `resolveComplexityTier` 的 `ComplexityRouterPort` 槽位接入基于 959 `jev.default` 策略的轻量语义分类器（判别简单/复杂请求决定 `fast`/`pro`）；若 `jev.default` 未绑定、超时或报错，静默降级回规则引擎默认 `fast` 且不阻塞主请求，同时记录可观测降级标识（`custom_router_fallback`）以便大盘监控降级率 | 简单工具调用请求在 `tool_use` 未设为旗舰专属能力时可留在 `fast` 档降低成本；日志清晰区分 `custom_router`（裁决成功）与 `custom_router_fallback`（超时/异常降级） | BR-05 |
| FR-05 | 运维打开管理端 `/llm-gateway` 运行大盘并切换时间窗/流量来源/策略/模型筛选 | `window`（24h/7d/30d）、`trafficSource`（all/merchant/platform）、新增可选 `profileKey`、`modelKey` | 聚合展示 3 层精细观测视图：① 核心 KPI 与体验缓存护航条（上排 5 项总览 KPI，下排 4 项新增体验/缓存指标：TTFT P50/P95、输出吞吐 tokens/s、提示词缓存命中率与净节省估算、会话粘滞命中率，不与第二层重复）；② 趋势、模型分布与路由治理/软故障区（智能分级档位占比含 JEV 裁决与降级率、容灾切备与灰度回退、JSON 修复率 L1/L2/L3 与策略体验排行，支持点击异常指标与策略行下钻调用明细）；③ Canary 灰度对比区（按需显隐） | 大盘准确量化体验、缓存收益、JEV 降级与软故障，支持下钻调用明细排查 | UI-01、BR-08、BR-09 |
| FR-06 | 运维在运行大盘 Canary 对比区查看灰度效果，或在策略配置弹窗管理灰度 | 选定 `profileKey`（`auto_tier` 需选定档位 `fast`/`pro`）、灰度配置表单或一键操作（全量切主 / 停止灰度） | 在对比区按本轮灰度开启时间（`canaryStartedAt`）隔离历史脏数据，按档位并排展示「主链 vs 灰度」的调用量、成功率、TTFT P95、输出吞吐、缓存命中率、JSON 修复率、单次均价与灰度回退次数（点击回退次数可下钻明细）；提供「全量切主」（将当前档位灰度模型提至主链首位，**原主模型自动顺延为第一备选**以保留容灾兜底，并关闭该档/当前灰度，带 `AlertDialog` 二次确认、低样本/高回退预警、粘滞热窗过渡说明与审计）与「停止灰度」（关闭灰度并保留主链，带确认与审计） | 形成「小流量验证 → 同档精准对比 → 安全切主（保留原主兜底）或一键回滚」完整运营闭环 | UI-01、UI-02、BR-03、BR-04、BR-10 |
| FR-07 | 运维在顶部就绪条、渠道与模型页或策略列表处理漂移告警 | 漂移汇总数据、目标 `modelId` 的「立即巡检」或「忽略当前漂移」操作 | 顶部 `GatewayReadinessBar` 新增未忽略的上游下线模型汇总项（点击跳转至模型列表并自动筛选漂移模型）；渠道列表展示跳过/失败原因与最近巡检时间；模型列表展示漂移状态徽标与操作（`UPSTREAM_MISSING` 提供「忽略当前漂移」「停用模型」；`CAPABILITY_DRIFT` 提供「核对并编辑」「忽略当前漂移」——点击「核对并编辑」打开现有 `ModelAssetFormModal` 并在顶部提示上游检测差异，由运维确认保存，天然复用 958 锁定字段与策略能力契约校验，不做一键静默覆盖）；路由策略列表穿透标黄受影响策略并提示具体缺失模型名，同时展示策略的粘滞与灰度状态标签 | 运维可快速定位受影响策略并安全完成替换、核对或降噪忽略 | UI-03、BR-06、BR-07 |
| FR-08 | 运维在调用明细 Tab 按链路、会话或轮次排查消耗与链路 | 升级原 `traceId` 搜索框为统一标识检索框（支持 `traceId` / `sessionId` / `turnId` 自动识别或精确匹配）及可选 `trafficLane`（全部/主链/灰度/灰度回退） | 后端按 `trace_id` 或 `agent_trace_json` 中的 `sessionId` / `turnId` 精确筛选调用日志；当命中 `sessionId` / `turnId` 时返回聚合摘要条（总调用次数、缓存命中率、总输入/输出 Token、估算总成本与扣分）；明细表新增流量泳道（主链/灰度/灰度回退）与粘滞/缓存命中展示（灰度泳道不打粘滞标） | 支持按会话/轮次精准对账与复盘模型调用链路，且不挤压筛选栏空间 | UI-04、BR-08 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| CHG-01 | 运维编辑路由策略（`RoutingProfileFormModal`，居中大弹窗 `size="xl"`，不使用抽屉） | 策略基础参数 + 粘滞开关与 TTL + 灰度配置 + `auto_tier` 规则 | 原行为：720px Modal 仅支持主备链、超时熔断与固定 `autoTierRules`（`upgradeOnToolsMinCount` 必填 ≥ 1） → 本次行为：升级为宽版居中大弹窗（`Modal size="xl"` 分区/折叠结构，遵循全局非必要零抽屉规范），新增「会话粘滞」设置（开关 + 滑动 TTL 分钟数，默认 15 分钟）、「轻量灰度分流」配置区（开关、测试租户白名单选择器、0%～50% 占比、按 `fixed` 或 `fast`/`pro` 选择已配价灰度模型）以及智能分级「工具数阈值可设 0 + 可选启用轻量语义分流开关 + 超时毫秒数」；若 `proRequiredCapabilities` 已勾选 `tool_use` 时联动提醒「当前已将工具调用设为旗舰专属能力，带工具请求将直接走旗舰档」；灰度模型同样受 958 策略能力强一致契约校验 | 路由策略在大弹窗内完整承载粘滞、灰度与 JEV 分流配置，且符合 958 能力强一致契约与配价前置约束 | UI-02、FR-01、FR-02、FR-04、BR-03、BR-05 |
| CHG-02 | 管理端顶部 `GatewayReadinessBar` 渲染待完善项 | `GET /api/v1/admin/llm-gateway/readiness` | 原行为：展示未绑定策略、待配价模型、异常渠道、熔断策略 4 项 → 本次行为：新增第 5 项「N 个模型上游已下线（影响 M 条策略）」，仅统计未忽略的 `UPSTREAM_MISSING` 资产，点击跳转「渠道与模型」Tab 并自动过滤漂移模型 | 上游下线风险在门户首屏第一时间可见且可一键定位 | UI-03、FR-03、FR-07 |
| CHG-03 | 删除/停用模型资产时的 958 反向依赖保护（`AssetImpactGuardModal`） | 拟停用/删除的 `modelKey` | 原行为：仅检查策略的 `fixed`/`fast`/`pro` 主备链引用 → 本次行为：同步检查策略的灰度目标模型引用；若仅作为灰度模型被引用，停用/删除前弹窗明确提示并支持一键移出灰度配置 | 避免灰度配置残留指向已停用/删除模型的悬空引用 | FR-02、BR-03 |

## 5. UI 视觉与交互

> 本 Feature 涉及 `apps/web-admin` 管理端页面增量升级，严格遵循 [lingshu-ui-ux/SKILL.md](../../../.agents/skills/lingshu-ui-ux/SKILL.md)、[data-viz.md](../../../.agents/skills/lingshu-ui-ux/references/data-viz.md)、[scenarios-domain.md](../../../.agents/skills/lingshu-ui-ux/references/scenarios-domain.md) 与公用设计真源 [lingshu-design-v4.html](../../../docs/design/lingshu-design-v4.html)：三层语义 Token、彻底零紫色、业务层仅写布局与 `@lingshu/ui` 语义原语、禁止裸用原生表单控件、禁止只展示内部 ID（租户/模型/策略一律以人类可读名称为主行展示，内部 ID 仅作次行等宽小字辅助）。

### UI-01：管理端 `/llm-gateway` 运行大盘（`OverviewTab`）

**设计依据与原型**：静态高保真原型 [prototype/index.html](prototype/index.html)（复用 [PROTOTYPE_BASELINE.md](../../_ui/PROTOTYPE_BASELINE.md) 与 [base.css](../../_ui/base.css)）；宿主样式基准 `apps/web-admin/src/pages/llm-gateway/OverviewTab.tsx` 与 `packages/ui/src/tokens.css`。未核验项：原型使用系统字体栈与静态演示数据，未连真实后端。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 顶部工具栏（筛选条） | 变更 | 保留时间窗（近 24 小时 / 近 7 天 / 近 30 天）与流量来源（全部 / 商家计费 / 平台内部），新增**策略筛选**（按策略可读名称下拉，默认全部策略）与**模型筛选**（按模型可读名称下拉，默认全部模型）。**右侧操作入口**：提供「配置策略灰度与粘滞」（选定具体策略时文案可显示「编辑该策略」）与「刷新数据」；点击后**一律原地打开策略配置居中大弹窗（不跳转 Tab）**——若当前未选定具体策略，大弹窗顶部提供「目标路由策略」下拉选择器供原地切换并编辑；若已选定具体策略，则自动预选该策略。**筛选作用域**：第一/二层与在途异步任务均按全部条件联动；第三层「灰度效果对比」仅受时间窗与流量来源控制（不受顶部单模型筛选影响），确保主链与灰度双侧对比完整 | FR-05 |
| 第一层：核心 KPI 与体验缓存护航条 | 变更 | 上排保留原有 5 项核心总览 KPI（总调用次数、整体成功率、P95 总耗时、估算采购成本、在途异步任务），下排紧接 4 格本次新增的**体验与缓存护航条**（**首字延迟 TTFT P50 / P95**、**输出吞吐 tokens/s**、**提示词缓存命中率与净节省估算**、**会话粘滞命中率**），消除与第二层软故障区的指标重复；数值一律等宽字体（`.mono`） | FR-05、BR-08、BR-09 |
| 第二层：趋势、分布与路由治理区 | 变更 | 保留「调用与故障切换趋势」+「模型使用分布」双栏；新增「路由治理与软故障」卡片，包含 4 个清晰观测项：① **智能分级档位占比**（极速 / 旗舰 / 语义裁决占比条；筛选固定主备策略时展示「当前筛选无智能分级调用」）；② **轻量语义复杂度分流（JEV）专项观测**（独立观测行：裁决总次数、判极速/判旗舰占比、裁决 P95 耗时、超时/异常降级率与次数，附「查看降级明细」一键下钻）；③ **容灾切备与灰度回退**（小比例异常率采用等宽数值 + 切备/回退次数，不用失真全宽进度条，附「查看明细」下钻）；④ **结构化输出 JSON 修复率**（总修复率 + L1/L2/L3 细分占比）。右侧为「策略体验排行」表（新增 TTFT P95、缓存命中率列；**点击策略行可下钻至调用明细并预填策略筛选**） | FR-05、BR-08 |
| 第三层：灰度效果对比区 | 新增 | **按需显隐**：仅当存在启用灰度的策略或当前时间窗有灰度流量时展示。顶部支持切换灰度策略（`auto_tier` 策略同时提供**档位切换：极速档 / 旗舰档**，避免混算失真），并标注本轮灰度起始时间与当前分流规则（如 `自 12-15 09:00 起 · 10% + 2 家测试商家`）；下方两列并排对比当前档位「主链」与「灰度」核心指标（调用量、成功率、TTFT P95、输出吞吐、缓存命中率、JSON 修复率、单次均价、灰度回退次数，**点击「回退 N 次」可下钻至调用明细**），右上角提供「调整灰度」（打开该策略大弹窗并定位灰度区）、「停止灰度」（次按钮）与「全量切主」（主按钮，需 `admin.model_gateway.manage` 权限 + `AlertDialog` 二次确认） | FR-06、BR-10 |

**状态与反馈**：
- **默认态**：有数据时展示完整 3 层布局（无灰度策略时自动隐藏第 3 层，不留空白占位）；
- **空态**：所选筛选窗无调用记录时展示统一空态卡与「前往渠道与模型」主按钮；单个子指标无样本（如无流式调用时的 TTFT、无缓存计价时的节省估算）显示 `—` 并附轻提示，不展示误导性 `0`；
- **错误态**：加载失败显示顶部 `InlineCallout(tone="error")` 与「重试」按钮；
- **权限态**：只读账号隐藏或禁用「全量切主 / 停止灰度」操作按钮，悬停/旁注提示需网关管理权限。

### UI-02：路由策略配置大弹窗（`RoutingProfileFormModal`）

**设计依据与原型**：静态原型 [prototype/index.html](prototype/index.html) 切换至「策略大弹窗：粘滞与灰度配置」视图；遵循全局非必要不使用抽屉规范，在现有 `RoutingProfileFormModal.tsx` 基础上升级为 `Modal size="xl"`（宽弹窗分区/折叠布局）。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 会话粘滞配置区 | 新增 | 置于超时与熔断区块上方，包含「启用会话粘滞」开关与「粘滞热窗（分钟）」数值输入（默认 15，范围 1～120，关闭时隐藏分钟输入），一句话说明「同会话热窗内优先命中原健康模型以提升提示词缓存命中率」 | FR-01、CHG-01 |
| 智能分级规则区 | 变更 | 仅 `routingMode === 'auto_tier'` 时展示；「工具数量升档阈值」允许填 `0`（标注「填 0 表示不按工具数量硬升档」）；新增「启用轻量语义复杂度分流」开关（默认关闭，若轻量裁决策略未绑定则提示未就绪并禁用开启）与「裁决超时上限（毫秒）」输入（默认 800，范围 300～2000）；若上方能力契约已将 `tool_use` 设为旗舰专属能力，行内显示提示「当前已将工具调用设为旗舰专属能力，带工具请求将直接走旗舰档」 | FR-04、CHG-01、BR-05 |
| 轻量灰度分流区 | 新增 | 独立分组卡片，包含：①「启用灰度分流」开关；②「灰度流量占比」（0%～50% 整数，填 0 表示仅白名单生效）；③「测试租户白名单」（可搜索多选，主行展示商家名称，次行等宽展示租户 ID）；④「灰度目标模型」（固定主备选 1 个模型，智能分级分别选极速档/旗舰档灰度模型，均按 958 能力强一致过滤可选模型；开启百分比分流时要求所选灰度模型已完成配价，若灰度模型单价高于当前主模型则行内提示「灰度模型单价高于主模型，命中商家将按实际执行模型计费，建议先用测试商家白名单验证」） | FR-02、CHG-01、BR-03 |

**状态与反馈**：
- 若开启灰度但百分比为 `0` 且测试租户白名单为空，保存时行内拦截提示「请至少设置灰度流量占比或选择 1 家测试商家」；
- 若开启灰度但未选择任何灰度目标模型，保存时行内拦截提示「请至少选择 1 个灰度目标模型」；
- 若灰度模型与对应主链首模型相同，保存时提示「灰度模型不能与当前主模型相同」；
- 若开启百分比分流（`percent > 0`）但所选灰度模型尚未完成配价，保存时行内拦截提示「开启百分比灰度前请先完成灰度模型配价」。

### UI-03：上游漂移巡检与告警收敛（`GatewayReadinessBar` / `ProvidersAndModelsTab` / `RoutingProfilesTab`）

**设计依据与原型**：静态原型 [prototype/index.html](prototype/index.html) 顶部就绪条与「上游漂移告警」视图。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 顶部 `GatewayReadinessBar` | 变更 | 新增高优漂移项按钮：「{N} 个模型上游已下线（影响 {M} 条策略）」，点击跳转「渠道与模型」Tab 并自动筛选漂移模型；无未忽略下线项时不展示 | FR-03、FR-07、CHG-02 |
| 渠道与模型页（`ProvidersAndModelsTab`） | 变更 | 保持一级 Tab 名称「渠道与模型」与内部二级切换「渠道列表｜模型目录」不变。渠道列表「上游巡检状态」列展示最近巡检时间及跳过/失败原因（如「跳过巡检（无 `/models` 接口）」或「探测超时」）。在「模型目录」工具栏筛选控件中新增「上游漂移（N）」筛选项（与「全部模型」「待配价」平级可切换），右侧增加「最近巡检时间」与「立即巡检漂移」按钮（执行完 Toast 反馈巡检/跳过/新增漂移汇总）；从顶部就绪条点击下线汇总项时自动切至「模型目录」并选中「上游漂移」筛选。模型行「上游状态」列默认展示正常态，仅异常行显示 `上游已下线`（警告橙）或 `能力待核对`（中性提示），操作列按状态提供「忽略当前漂移」「停用模型」（`UPSTREAM_MISSING`）或「核对并编辑」「忽略当前漂移」（`CAPABILITY_DRIFT`，点击「核对并编辑」打开现有 `ModelAssetFormModal` 并在顶部展示上游差异说明，复用 958 锁定字段与契约拦截） | FR-03、FR-07 |
| 路由策略列表（`RoutingProfilesTab`） | 变更 | 策略卡片标题区新增状态轻标签（`粘滞 {N}m`、`灰度 {P}%` 或 `白名单灰度`）；若策略引用的任一模型存在未忽略的 `UPSTREAM_MISSING`，策略卡片/行标黄显示告警条：「依赖模型「{模型名}」已从上游列表消失，建议尽快替换」，并提供快捷「编辑策略」入口 | FR-03、FR-07 |

### UI-04：调用明细检索与会话对账（`InvocationsTab`）

**设计依据与原型**：静态原型 [prototype/index.html](prototype/index.html) 切换至「调用明细：会话对账」视图。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 顶部筛选条 | 变更 | 将现有 `traceId` 输入框升级为**统一标识检索框**（占位文案「搜索链路 / 会话 / 轮次 ID」，支持精确输入 `traceId`、`sessionId` 或 `turnId`），并新增「流量泳道」下拉（全部 / 主链 / 灰度 / 灰度回退），避免筛选条控件过多导致换行挤压 | FR-08 |
| 会话/轮次聚合摘要条 | 新增 | 当用户输入了 `sessionId` 或 `turnId` 且命中记录时，在表格上方展示单行轻摘要条：共 `N` 次模型调用、缓存命中率 `X%`、总输入/输出 Token、估算采购成本与扣分合计 | FR-08 |
| 调用明细表与详情弹窗 | 变更 | 策略/模式列新增泳道轻标签（`灰度`、`灰度回退`、`粘滞`；灰度及灰度回退记录不展示 `粘滞`）；耗时列同时展示 `TTFT / 总耗时`；详情弹窗补充展示流量泳道、粘滞命中、灰度回退及链路追踪标识（`traceId` / `sessionId` / `turnId` / `stepSeq` 均支持一键复制） | FR-08 |

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **会话粘滞键与热窗规则**：粘滞 Key 遵循多租户 Redis 规范 `ls:{tenantId}:model_sticky:{profileKey}:{tier}:{affinityKey}`（`fixed` 模式 `tier='fixed'`，`auto_tier` 模式 `tier='fast'|'pro'`）；默认滑动 TTL 为 `900s`（15 分钟），策略级可配范围 `0`（关闭）或 `60～7200s`；仅在请求实际成功完成时写入/续期粘滞绑定，失败不覆盖原绑定。 | FR-01 |
| BR-02 | **粘滞打破与恢复边界**：仅当粘滞记录的模型仍在当前策略对应档位的有效链内、且当前未处于 Redis 熔断态、且能力满足本次请求（如多模态/思考要求）时，才执行粘滞提权；若粘滞模型已熔断、已停用或已被移出策略链，则自然回退按主链顺序执行，并在新模型成功后刷新粘滞绑定。`auto_tier` 从 `fast` 升档到 `pro` 时，读写的是 `pro` 档粘滞键，不覆盖原 `fast` 档粘滞。 | FR-01 |
| BR-03 | **Canary 灰度分流配置与计费前置约束**：灰度占比仅允许 `0..50` 整数（硬上限 50%，防止误配直接全量）；测试租户白名单最多 20 家租户；灰度模型必须为 `ACTIVE` 状态且满足该策略/档位的 958 能力强一致契约（含 `thinkingPolicy`、多模态能力与 `proRequiredCapabilities`）；灰度模型不可与当前主链首模型相同。**配价前置与计费口径**：开启百分比分流（`percent > 0`）面向普通商家时，所选灰度模型必须已完成配价（未配价仅允许用于测试白名单灰度）；灰度流量统一按**实际成功执行的模型**结算商家积分（回退主链时按实际成功主链模型结算），若灰度模型单价高于主模型，配置表单须给出明确提示。 | FR-02、CHG-01、CHG-03 |
| BR-04 | **Canary 确定性分桶、隔离窗口与安全切主/回退**：请求同时配置白名单与百分比时，**白名单优先**（白名单租户 100% 进入灰度）；非白名单租户若传入 `affinityKey`，按 `FNV-1a / SHA-256(profileKey + ':' + affinityKey) % 100 < percent` 确定性分桶，保证同一会话稳定在同一泳道；未传 `affinityKey` 时按请求随机 `0..99 < percent` 分桶。灰度候选尝试失败或处于熔断期时，**自动无缝回退至主链候选列表**，不向业务抛错，且日志记录 `trafficLane='canary'`、`canaryFallback=true`。**本轮灰度隔离与安全切主**：每次开启或更换灰度模型时刷新 `canaryStartedAt`，大盘对比默认仅聚合 `createdAt >= canaryStartedAt` 且命中当前档位灰度模型的日志；执行「全量切主」时将灰度模型置为对应档位主链首位，**原主模型自动顺延为第一备选（若灰度模型原在备选链则去重提至首位）**，不丢弃原有稳定兜底；灰度样本 `< 50` 或灰度回退率 `> 5%` 时弹窗显式预警。 | FR-02、FR-06 |
| BR-05 | **JEV 语义复杂度分流、958 能力契约前置与降级规则**：在 `auto_tier` 判定链中，优先级严格遵循「958 `proRequiredCapabilities` 硬能力触发与思考分档强一致 > 调用方显式 `complexityHint` > 规则引擎（`upgradeOnToolsMinCount=0` 时跳过工具数判断）> 可选 JEV 语义分流（`enableJevRouter=true`）> 默认 `fast`」。因此仅当 `tool_use` 归属策略基础能力（`requiredCapabilities`）而非旗舰专属能力（`proRequiredCapabilities`）时，带工具请求才会进入 JEV 分流。JEV 分流调用平台内部 `jev.default` 策略（`PLATFORM_TENANT_ID` + `COST_ONLY` 计费，**绝不向商家扣积分**），硬超时默认 **`800ms`**（策略可配 `300..2000ms`）；若 `jev.default` 未配置、熔断、超时或返回异常，静默降级为 `fast`、打结构化警告日志并记录 `tierDecisionSource='custom_router_fallback'`，确保大盘可观测降级率且不阻断主请求。 | FR-04 |
| BR-06 | **上游模型漂移判定、防重与误报隔离**：巡检仅扫描 `status='ACTIVE'` 的渠道，定时与手动巡检共享 Redis 分布式防重锁（避免并发重入），采用有界并发与单渠道短超时（默认 8s）；若渠道为自定义网关且不支持 `/models`（如返回 404/405/501）或本次网络探测超时失败，记录渠道巡检跳过/失败原因与巡检时间，**严禁将旗下模型误标为 `UPSTREAM_MISSING`**。仅当成功拉取到非空上游模型列表、且本地 `ACTIVE` 模型的 `providerModelId` 不在列表内时，才标记 `UPSTREAM_MISSING`。`CAPABILITY_DRIFT` 仅作为行内弱提醒，不进入顶部 `GatewayReadinessBar`。 | FR-03、FR-07 |
| BR-07 | **漂移告警忽略收敛规则**：每个漂移状态生成确定性指纹（如 `missing:{providerModelId}` 或 `cap:{sortedDiffHash}`）。运维点击「忽略当前漂移」后，记录 `ignoredDriftFingerprint`；后续巡检只要指纹未变，保持已忽略态不告警；一旦上游恢复（自动清空漂移与忽略记录）或出现新指纹，重新触发提醒。 | FR-03、FR-07 |
| BR-08 | **观测指标计算口径（全整数/精确口径，无误导 0）**：① **TTFT P50/P95**：仅统计 `ttft_ms IS NOT NULL AND ttft_ms > 0` 的流式成功调用；② **输出吞吐（tokens/s）**：按 `(output_tokens + COALESCE(reasoning_tokens, 0)) / ((total_latency_ms - ttft_ms) / 1000)` 计算（仅统计 `output_tokens + COALESCE(reasoning_tokens, 0) >= 2` 且 `total_latency_ms - ttft_ms >= 50` 的流式成功调用，采用中位数 P50 避免极端样本拉偏）；③ **提示词缓存命中率**：`SUM(input_cached_tokens) / NULLIF(SUM(input_uncached_tokens + input_cached_tokens), 0)`；④ **缓存净节省估算**：按当前有效进价表估算，仅对已配置 `inputUncached` 与 `inputCached` 进价的调用，按 `input_cached_tokens * (uncached_rate - cached_rate) - COALESCE(cache_write_tokens * GREATEST(cache_write_rate - uncached_rate, 0), 0)` 累加（全整数微元 `micros`，零浮点，扣除显式缓存写入溢价；未配价调用不计入）；⑤ **JSON 修复率**：`COUNT(json_repair_level IN ('L1','L2','L3')) / NULLIF(COUNT(json_repair_level IS NOT NULL), 0)`。 | FR-05、FR-08 |
| BR-09 | **数据窗口与聚合性能约束**：大盘聚合严格复用 PG SQL 聚合（如 `percentile_cont(0.5/0.95)`、条件聚合 `FILTER (WHERE ...)`）在数据库侧完成统计，严禁把 30 天全量明细行拉入 Node 进程内存遍历计算；同时补充 `model_invocation_logs` 的必要查询索引（含 `agent_trace_json->>'sessionId'` / `turnId` 表达式索引或独立列索引，由技术设计定型）。 | FR-05、FR-08 |
| BR-10 | **管理端权限与高风险审计约束**：查看运行大盘、调用明细与漂移状态需 `admin.model_gateway.view`（只读放行）；修改粘滞/灰度配置、触发手动巡检、忽略漂移、执行「全量切主 / 停止灰度」必须校验 `admin.model_gateway.manage`，且所有写操作均写入 `audit_logs`（含操作前后快照与 `traceId`）。「全量切主」与「停止灰度」必须经 `AlertDialog` 二次确认，明确说明影响范围。 | FR-06、FR-07 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **路由热路径零额外慢 I/O**：会话粘滞 Redis 查询增加的延迟 P95 ≤ 3ms；Redis 不可用或超时（> 50ms）时静默降级跳过粘滞，不影响正常模型调用。 | 真机 Redis 压测 / 故障注入单测 |
| NFR-02 | **大盘聚合响应时间**：10 万级 `model_invocation_logs` 样本下，近 30 天运行大盘聚合查询接口 P95 ≤ 500ms。 | PG 执行计划（`EXPLAIN ANALYZE`）与真机集成测试 |
| NFR-03 | **多租户与隐私隔离**：粘滞 Redis Key 严格带 `ls:{tenantId}:...` 前缀；白名单租户下拉与调用明细展示以可读名称为主行，严禁泄露租户敏感密钥或未脱敏正文。 | `pnpm check:constraints`（T1/T2）与集成测试 |
| NFR-04 | **UI 工程与可访问性门禁**：全量变更通过 `pnpm check:constraints`（U1–U5/L3/T1–T2）及 `web-design-guidelines` 离线逐行审计（P0/P1 清零），无紫粉系色值、无原生表单控件、宽表操作列固定右侧。 | 静态门禁 + 离线逐行审计报告 |

## 7. 范围与边界（Scope）

- **包含**：
  - `packages/shared`：粘滞/灰度/漂移/观测大盘升级 DTO 与 Zod 契约、新增日志枚举与标签字典；
  - `packages/db`：`model_routing_profiles`（粘滞与灰度字段）、`model_assets`（漂移巡检与忽略字段）、`model_invocation_logs`（`traffic_lane`、`sticky_hit`、`canary_fallback` 及会话检索索引）增量迁移（零物理外键、全中文注释、FORCE RLS）；
  - `packages/model-runtime`：会话粘滞路由实现、策略级 Canary 确定性分桶与自动回退、可选 JEV `ComplexityRouterPort` 实现、漂移比对纯函数；
  - `apps/job-worker`：每日 04:00（东八区）上游模型漂移巡检守护任务注册与执行；
  - `apps/api`：大盘 SQL 精细聚合接口、Canary 对比与一键切主/停止灰度接口、漂移巡检与忽略接口、调用明细按 `sessionId`/`turnId`/`trafficLane` 检索与聚合摘要、`readiness` 与 958 反向依赖保护扩展；
  - `apps/web-admin`：`/llm-gateway` 运行大盘 3 层升级、Canary 对比区、策略抽屉粘滞/灰度/JEV 配置、漂移告警透传与忽略交互、调用明细会话对账。
- **不包含**：
  - 多臂老虎机（MAB）自动流量寻优或自动灰度放量（本次为人工可控的轻量百分比 + 白名单灰度）；
  - 商家端前台 UI 改动（955 为纯平台运行时治理与管理端观测能力）；
  - 外部告警通知渠道推送（如钉钉/企微 Webhook 机器人推送漂移告警，留待后续独立告警中心统一承接）；
  - 异步媒资作业（`model_async_jobs`）的会话粘滞（会话粘滞仅作用于 `chat.invoke` / `chat.stream` 同步与流式对话链路）。
- **依赖**：
  - Feature 958（统一厂商多能力发现与策略强一致契约）— 已完成；
  - Feature 956（`agent-runtime` 透传 `affinityKey=sessionId` 与 `agentTrace`）— 已完成；
  - Feature 959（`jev.default` 轻量裁决协议与系统策略）— 已完成。

## 8. 研发资源

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 静态高保真原型 | [prototype/index.html](prototype/index.html) | UI-01～UI-04 交互评审与视觉对齐 | 已生成（静态演示，未接真实接口） |
| RES-02 | 设计规范与 Token | [lingshu-ui-ux/SKILL.md](../../../.agents/skills/lingshu-ui-ux/SKILL.md)、[tokens.css](../../../packages/ui/src/tokens.css) | 零紫色、语义原语、图表色板约束 | 已核验 |
| RES-03 | 原型基线样式 | [PROTOTYPE_BASELINE.md](../../_ui/PROTOTYPE_BASELINE.md)、[base.css](../../_ui/base.css) | 静态原型样式复用 | 已核验 |

### 最终文案

| 文案 ID | 位置/触发状态 | 最终文字 | 变量与格式规则 |
|---|---|---|---|
| COPY-01 | 顶部就绪条 · 上游下线模型 | `{missingCount} 个模型上游已下线（影响 {affectedProfilesCount} 条策略）` | 均为等宽整数；`affectedProfilesCount=0` 时展示 `{missingCount} 个模型上游已下线` |
| COPY-02 | 路由策略列表 · 穿透标黄条 | `依赖模型「{modelDisplayName}」已从上游列表消失，建议尽快替换` | 多于 1 个时展示 `「{modelDisplayName}」等 {count} 个模型` |
| COPY-03 | 策略抽屉 · 会话粘滞说明 | `同会话在热窗内优先命中原健康模型，提升提示词缓存命中率` | 无变量 |
| COPY-04 | 策略抽屉 · 灰度校验拦截（无流量目标） | `请至少设置灰度流量占比或选择 1 家测试商家` | 无变量 |
| COPY-05 | 策略抽屉 · 灰度校验拦截（与主模型重复） | `灰度模型不能与当前主模型相同` | 无变量 |
| COPY-06 | 大盘灰度对比 · 全量切主确认弹窗 | `确认将「{canaryModelName}」设为「{profileDisplayName}」{tierLabel}的主模型？原主模型「{currentPrimaryName}」将顺延为第一备选用于容灾兜底，并关闭当前灰度。进行中会话将在粘滞热窗内平滑过渡，新会话立即生效。` | 固定主备模式 `{tierLabel}` 为空，智能分级为「极速档」或「旗舰档」；若灰度样本 < 50 或回退率 > 5%，上方叠加橙色风险提示条；确认按钮文字：`确认全量切主` |
| COPY-07 | 大盘灰度对比 · 停止灰度确认弹窗 | `确认停止「{profileDisplayName}」的灰度分流？停止后全部流量将立即回归主链。` | 确认按钮文字：`确认停止灰度` |
| COPY-08 | 模型列表 · 忽略漂移成功提示 | `已忽略「{modelDisplayName}」当前漂移提醒，后续有新变化将重新提示` | 无变量 |
| COPY-09 | 调用明细 · 会话聚合摘要条 | `当前检索共 {calls} 次调用 · 缓存命中率 {cacheHitRate} · 总输入 {inputTokens} / 输出 {outputTokens} Token · 估算成本 ¥{costYuan} · 消耗 {points} 点` | 数值统一等宽格式化；无缓存样本时命中率显示 `—` |

### 业务枚举与预置数据

| 枚举/字段 | 值 | 显示名/含义 | 默认、排序、停用或空值规则 |
|---|---|---|---|
| `ModelTrafficLane` | `primary` / `canary` | 主链 / 灰度 | 默认 `primary`；历史存量日志按 `primary` 处理 |
| `ModelDriftStatus` | `NORMAL` / `UPSTREAM_MISSING` / `CAPABILITY_DRIFT` | 正常 / 上游已下线 / 能力待核对 | 默认 `NORMAL`；巡检跳过渠道不改写原状态 |
| `ModelRoutingProfile.stickyTtlSeconds` | `0` 或 `60..7200` | 会话粘滞滑动热窗（秒） | 系统与新建策略默认 `900`（15 分钟）；`0` 表示关闭 |
| `ModelRoutingProfile.canaryConfig` | `{ enabled, percent, whitelistTenantIds, fixedModelKey?, fastModelKey?, proModelKey?, startedAt? }` | 策略级轻量灰度配置 | 默认 `null`（未启用）；`percent` 范围 `0..50`；`startedAt` 记录本轮灰度开启或变更时间用于隔离对比窗口 |
| `AutoTierRules.enableJevRouter` | `boolean` | 启用轻量语义复杂度分流 | 默认 `false`；`jevTimeoutMs` 默认 `800`（范围 `300..2000`）；`upgradeOnToolsMinCount` 放宽为 `0..50`（`0` 表示关闭工具数硬升档） |

## 9. 验收标准（Acceptance Criteria）

### AC-01：会话粘滞命中、滑动续期与熔断/升档打破边界

**关联**：FR-01、BR-01、BR-02、NFR-01

- **Given**：路由策略 `agent.chat` 配置主备链 `[模型 A, 模型 B]` 且开启会话粘滞（TTL 900s）；第 1 轮因模型 A 熔断实际由模型 B 成功响应，Redis 已记录该 `sessionId` 粘滞至模型 B。
- **When**：① 模型 A 恢复健康后，同一 `sessionId` 发起第 2 轮调用；② 随后模型 B 触发熔断，发起第 3 轮调用；③ 在 `auto_tier` 策略下，同一 `sessionId` 第 4 轮触发深度思考升档至 `pro`。
- **Then**：
  1. 第 2 轮优先命中模型 B（`stickyHit=true`），不因 A 恢复而跳回打断 Prompt Cache，且 Redis TTL 重新续期；
  2. 第 3 轮因 B 熔断自动切回 A（`stickyHit=false`），成功后刷新粘滞绑定为 A；
  3. 第 4 轮按 `pro` 档粘滞键路由，不覆盖原 `fast` 档粘滞记录；
  4. Redis 超时不可用时静默降级跳过粘滞，主调用正常成功。
- **验证方式**：`@lingshu/model-runtime` 单元测试 + 真机 Redis 集成测试。

### AC-02：Canary 白名单/百分比确定性分桶与故障自动回退主链

**关联**：FR-02、CHG-01、BR-03、BR-04

- **Given**：路由策略启用灰度（`percent=10`、`whitelistTenantIds=[测试商家 T1]`、灰度模型 X，主链 `[A, B]`）。
- **When**：① T1 发起调用；② 普通商家 T2 携带同一 `sessionId` 连续发起 5 轮调用；③ 模型 X 返回 500 或处于熔断期时，T1 发起调用。
- **Then**：
  1. T1 100% 命中灰度模型 X，日志 `trafficLane='canary'`、`canaryFallback=false`；
  2. T2 同一 `sessionId` 5 轮全部稳定落在同一泳道（全主链或全灰度），无中途跳变；
  3. 模型 X 故障时自动回退至主链模型 A 成功响应，商家侧零报错，日志 `trafficLane='canary'`、`canaryFallback=true`；
  4. 灰度配置校验拦截 `percent > 50`、灰度模型不满足策略能力契约或与主模型重复的非法保存。
- **验证方式**：单元测试 + 真机 PG/Redis 集成测试。

### AC-03：上游模型漂移定时巡检、穿透标黄与忽略降噪

**关联**：FR-03、FR-07、CHG-02、BR-06、BR-07

- **Given**：渠道 P1（支持 `/models`）挂载了模型 M1（被策略 S1 引用）和 M2；渠道 P2（自定义网关不支持 `/models` 返回 404）挂载了模型 M3。
- **When**：① 执行漂移巡检，P1 上游返回仅含 M2（M1 消失），P2 返回 404；② 运维在管理端对 M1 点击「忽略当前漂移」；③ 再次执行巡检，M1 仍缺失。
- **Then**：
  1. M1 标记 `UPSTREAM_MISSING`，S1 在策略列表穿透标黄，`GET /readiness` 返回 `1 个模型上游已下线（影响 1 条策略）`；
  2. P2 记录跳过态，M3 保持 `NORMAL` 不误报；
  3. 忽略 M1 后，`GET /readiness` 不再计入 M1，且再次巡检（指纹未变）保持静默；若后续 M1 重新出现在上游清单则自动清除漂移与忽略状态。
- **验证方式**：`job-worker` 处理器单测 + 真机 PG 集成测试 + 管理端交互验证。

### AC-04：`auto_tier` 可选 JEV 语义复杂度分流与静默降级

**关联**：FR-04、CHG-01、BR-05

- **Given**：`auto_tier` 策略设置 `upgradeOnToolsMinCount=0` 且开启 `enableJevRouter=true`。
- **When**：① 携带 5 个内置工具的简单问候请求进入路由（策略 `tool_use` 归属 `requiredCapabilities` 而非 `proRequiredCapabilities`）且 `jev.default` 判定为简单；② 模拟 `jev.default` 超时（> 800ms）或未绑定模型。
- **Then**：
  1. 简单请求留在 `fast` 档执行，日志记录 `tierDecisionSource='custom_router'`，且该 JEV 裁决调用记为 `PLATFORM_TENANT_ID` + `COST_ONLY`（不扣商家积分）；
  2. `jev.default` 异常/超时时静默降级回 `fast`，日志记录 `tierDecisionSource='custom_router_fallback'`，大盘可观测降级率，不阻塞或报错主请求。
- **验证方式**：`@lingshu/model-runtime` 单元测试 + 真机集成测试。

### AC-05：管理端精细观测大盘、Canary 对比与一键切主/停止灰度

**关联**：FR-05、FR-06、UI-01、BR-08、BR-09、BR-10

- **Given**：存在包含流式调用（带 `ttft_ms`、`input_cached_tokens`、`json_repair_level`、`sticky_hit`）及某策略的主链/灰度双泳道日志。
- **When**：① 运维打开 `/llm-gateway` 运行大盘并切换策略/模型筛选；② 在 Canary 对比区查看主链 vs 灰度指标；③ 具备 `admin.model_gateway.manage` 权限的管理员点击「全量切主」并二次确认；④ 只读账号访问同一页面。
- **Then**：
  1. 大盘准确展示 TTFT P50/P95、输出吞吐（含思考 Token 与极值保护）、提示词缓存命中率与扣写入溢价后的微元精算净节省、粘滞命中率、升档与 JEV 降级占比、容灾占比与 JSON 修复率，无样本项诚实展示 `—`；
  2. 对比区按本轮灰度起始时间与档位并排展示主链 vs 灰度指标；点击「全量切主」经 `AlertDialog` 确认后，灰度模型提至对应档位主链首位、原主模型顺延为第一备选、灰度关闭并写入 `audit_logs`；
  3. 只读账号可见数据但不可触发切主/停止灰度等写操作；
  4. 大盘聚合经 PG SQL 完成，不拉全量明细进 Node 内存。
- **验证方式**：API 集成测试（验证指标口径与权限）+ 前端组件测试 + 真机浏览器走查。

### AC-06：调用明细按 `sessionId` / `turnId` 检索对账与双 UI 门禁

**关联**：FR-08、UI-04、NFR-03、NFR-04

- **Given**：同一 Agent 会话（`sessionId=S1`）下包含 3 次不同 `turnId` 的模型调用（含粘滞命中与灰度回退记录）。
- **When**：运维在调用明细 Tab 输入 `S1` 检索并按流量泳道筛选，点开单条调用详情弹窗。
- **Then**：
  1. 精确返回 `S1` 下 3 条记录，顶部摘要条准确汇总调用次数、缓存命中率、总 Token、估算成本与扣分；
  2. 列表与详情以可读名称为主行展示策略/模型/租户，泳道/粘滞标签清晰，无裸 ID 替代名称；
  3. 全仓执行 `pnpm check:constraints`（L3/U1–U5/T1–T2）0 违例，且前端变更通过 `web-design-guidelines` 离线逐行审计（P0/P1 清零）。
- **验证方式**：真机 PG 集成测试 + `pnpm check:constraints` + `web-design-guidelines` 离线审计。

## 待确认事项

无（全部产品逻辑、体验交互与边界决策已于 2026-12-15 确认并落入正文）。

## 变更记录

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-15 | 初稿成稿（对齐会话粘滞 1A+15m、Canary 2A+2C+会话分桶、每日漂移巡检降噪、3 层精细大盘与 JEV 可选分流） | 全文 |
| 2026-12-15 | 业务/产品/体验/闭环复审修订：策略配置改回居中大弹窗（全局非必要零抽屉）；`auto_tier` 灰度对比与切主按档位拆分、全量切主原主模型顺延备选并加 `canaryStartedAt` 隔离；补齐灰度配价前置与商家扣费口径；更正输出吞吐口径与缓存写入溢价；明确 `proRequiredCapabilities` 与 JEV 冲突及 800ms 超时/降级可观测；大盘去重与下钻明细、明细合并统一标识检索框、巡检防重锁；`CAPABILITY_DRIFT` 确定采用「核对并编辑」（方案 A）复用 958 锁定字段与契约校验 | FR-03～08、CHG-01、UI-01～04、BR-03～08、COPY-06、AC-04～05 |
