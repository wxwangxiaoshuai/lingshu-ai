# PRD：模型网关内置策略体系重构与多模态契约极简化

> 状态：已自审修订 · 待定稿 | 负责人：wangxing | Profile：standard | 模板：`mai-specs/_templates/PRD.tmpl.md` | 有效来源：[`BRIEF.md`](../BRIEF.md) 与需求讨论/审查确认结论

[返回需求简报](../BRIEF.md)

---

## 1. 背景与目标（Why）

- **背景/痛点**：
  1. **策略定位重叠且碎片化**：当前模型网关存在 `chat.default` 与 `chat.general` 两套高度重叠的系统对话策略，同时开放了「自定义策略」维护，导致运营易建出碎片化策略，且与数字员工的绑定关系难以治理。
  2. **配置表单契约重复且语义冲突**：路由策略弹窗中同时并存「多模态履行契约」「基础必填能力手勾选框」「强链专属附加能力手勾选框」三套控件。运营既容易勾出冲突条件导致选不出模型，又无法用单一契约表达“快链走低价纯文本模型、强链走多模态模型，用户发图时自动升档走强链”——此前若在强链勾选 `vision` 而多模态表保持 `OFF`，商家端能力自省会误判不支持图片并隐藏上传入口，前后端割裂。
  3. **后台非对话调用缺乏能力保证**：知识库图片理解与企微客户发图描述当前硬编码调用 `chat.general`，但该策略不保证具备视觉能力；企微客服/养熟/线索抽取/GEO 改写散落调用 `chat.default`，成本与时延无法分层治理。
  4. **双档智能分级（`auto_tier`）实际未生效**：默认规则中 `upgradeOnToolsMinCount = 3`（数字员工默认自带 8~15+ 个内置工具）、`totalInputChars >= 4000` 把 `system` 提示词与记忆全部计入输入字数，且旧规则 `upgradeOnVision` 会把全链原生视觉模型也强切到旗舰档，导致几乎 100% 的对话从第一句起就被锁死在旗舰强链。
- **目标**：
  1. 收敛模型网关为 **固定 17 条系统内置策略（4 档数字员工对话策略 + 13 条系统专用功能策略）**，彻底移除自定义策略维护；
  2. 以 **多模态履行契约四态（关闭 / 全链原生 / 仅强链原生 / 桥接）+ 深度思考契约** 作为对话策略唯一能力真源，彻底删除重复冲突的能力手勾选框与废弃列；
  3. 重构双档智能分级分流规则，使快链真正承接日常轻量纯文本对话与全链原生视觉场景，强链按需承接深思、`PRO_NATIVE` 多模态与长文/复杂任务；
  4. 收口数字员工仅关联 4 档内置对话策略，完成后台业务调用归口、存量零丢失回迁，并坚持**零技术债原则**：不做历史兼容壳，物理清理全部废弃代码、接口、枚举与数据库表结构列。
- **成功指标**：
  - 管理端与数据库策略总数严格收敛为固定 17 条（4 对话 + 13 系统专用），自定义策略入口、接口、枚举与废弃列清零；
  - 对话策略配置表单能力控件减少 ≥ 60%（彻底移除两排重复勾选框），前后端多模态能力自省 100% 一致；
  - 开启双档智能分级的策略在常规短文本问答场景下，快链实际命中率可观测且不再被系统提示词、静态工具数或旧视觉硬规则误杀至强链；
  - 存量已绑定模型链与数字员工策略引用回迁后零配置丢失，且全仓零旧 Key/废弃字段兼容残留。

---

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 平台网关运维管理员 | 初始化或日常调整平台模型路由 | 作为平台网关管理员，我希望路由策略页清晰按「数字员工对话（4）」与「系统专用功能（13）」分组呈现，且每条策略一眼可见生效能力与关联使用方，以便快速完成模型绑定并评估改动影响。 | FR-01, FR-02, FR-08 |
| US-02 | 平台网关运维管理员 | 为对话策略配置多模态与双档省钱策略 | 作为平台网关管理员，我希望直接通过“关闭 / 全链原生 / 仅强链原生 / 桥接”四态表配置图文音视能力，无需再勾选重复的能力复选框，以便用“纯文本低价快链 + 多模态旗舰强链”的组合兼顾体验与成本。 | FR-03, FR-04, FR-08 |
| US-03 | 平台网关运维管理员 | 核查双档智能分级的真实成本收益 | 作为平台网关管理员，我希望双档智能分级仅按硬能力、用户真实输入正文长度与可选轻量语义分流判定档位，不再被系统提示词长度、静态工具数或旧视觉硬规则误判，以便日常简单对话真正命中极速省钱档。 | FR-05, FR-08 |
| US-04 | 数字员工配置管理员 | 创建或编辑数字员工版本 | 作为数字员工配置管理员，我希望在给数字员工选配对话模型路由时，只能从 4 档清晰定位的内置对话策略中选择，并直接看到每档的能力摘要与是否已绑模型，以便选对档位且避免选到未就绪空链。 | FR-06, FR-07 |
| US-05 | 商家端工作台用户 | 在工作台发图/语音/文档或开关深度思考 | 作为商家端用户，我希望工作台的附件上传入口与深度思考开关与平台真实路由能力严格一致，发图或深思时自动平滑路由到有能力的模型，日常问候快速响应且节省积分。 | FR-04, FR-05 |

---

## 3. 总体业务流程

### BF-01：对话策略四态契约配置与即时防呆流程

**参与者与起止**：平台网关管理员在管理端「模型网关 → 路由策略」点击「配置」开始，至保存策略并刷新全局快照/能力自省结束。

```mermaid
flowchart LR
    A["打开策略配置弹窗"] --> B["选择路由模式\n固定主备 / 双档智能分级"]
    B --> C["配置四模态四态契约\n关闭 / 全链原生 / 仅强链原生 / 桥接"]
    C --> D["配置深度思考契约\n关闭 / 用户可控 / 强制开启"]
    D --> E{"模式与契约联动校验"}
    E -->|"由分级切固定且含仅强链原生"| F["自动转为全链原生并轻提示"]
    E -->|"选桥接"| G["默认匹配内置辅助策略\n未绑定时展示去配置引导"]
    E -->|"合规"| H["实时筛选快链/强链/固定链候选模型"]
    F --> H
    G --> H
    H --> I{"提交保存"}
    I -->|"链上模型均满足契约"| J["落库并失效自省缓存"]
    I -->|"存在不达标模型或空桥接"| K["行内标红缺失能力并阻断保存"]
```

**流程说明**：弹窗取消所有重复的能力手勾选框，系统按「内置锁定基础能力 ∪ 多模态四态推导能力 + 深度思考契约」实时计算每条链的要求（FR-03 / BR-01~BR-04）。

### BF-02：双档智能分级（`auto_tier`）真智能路由与自省闭环流程

**参与者与起止**：商家端用户发送消息（纯文本或带附件）触发 Agent 对话，至模型网关选定主备候选链执行完成。

```mermaid
flowchart TD
    A["收到对话请求"] --> B{"是否有显式 complexityHint?"}
    B -->|"是"| C["按显式档位路由"]
    B -->|"否"| D{"触发硬能力升档?\n1. messages 含 PRO_NATIVE 模态原生块\n2. 开启深度思考且快链不支持"}
    D -->|"是"| E["强制升档：旗舰强链 pro"]
    D -->|"否"| F{"仅本轮用户正文长度\n>= 阈值?"}
    F -->|"是"| E
    F -->|"否"| G{"开启 JEV 语义分流\n且 jev.default 就绪?"}
    G -->|"是"| H["调用 jev.default 判别\n800ms 超时降级 fast"]
    H -->|"复杂任务"| E
    H -->|"简单任务/超时"| I["命中极速省钱档 fast"]
    G -->|"否"| I
```

**流程说明**：彻底删除 System Prompt 字数污染、静态工具数升档与旧 `upgradeOnVision` 硬规则，确保硬能力 100% 确定升档、`NATIVE` 全链原生允许快链处理、日常短文本真正落入快链（FR-04 / FR-05 / BR-05~BR-06）。

---

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 系统初始化 Seed 或运行态加载策略目录 | 无（平台内置规格） | 固化 17 条系统内置策略：4 档数字员工对话策略（`chat.standard`、`chat.deep`、`chat.fast`、`chat.multimodal`）+ 13 条系统专用功能策略；同步将全系统后台非对话调用按语义收口至对应内置策略（见 8.2 节）。 | 数据库与运行时仅存在 17 条固定内置策略，全仓零 `chat.default` / `chat.general` 业务调用与常量残留。 | BR-01, BR-08 |
| FR-02 | 管理端进入路由策略页，或外部调用策略写接口 | 管理端操作或 API 请求 | 彻底移除自定义策略维护：前端删除「系统内置 / 自定义」子 Tab、「新建自定义策略」按钮、删除按钮及相关 API client；后端物理删除自定义策略创建与删除路由及服务代码，仅允许对固定 17 条内置策略执行查询、更新配置、熔断重置与灰度操作。 | 网关无任何自定义策略代码与入口，非 17 条内置 Key 的写请求直接拒绝。 | FR-01, FR-09, BR-08 |
| FR-03 | 运营在对话策略弹窗中配置多模态与深度思考，或调用策略保存接口 | 四模态四态配置（`OFF` / `NATIVE` / `PRO_NATIVE` / `BRIDGE`）、桥接目标、深度思考契约、模型链 | 以「系统锁定基础能力 + 四模态四态 + 深度思考契约」作为唯一能力真源：彻底删除 `proRequiredCapabilities` 与前端基础/强链两排能力手勾选框；按 BR-02 推导各链必填能力并同步更新 958 反向依赖影响保护（编辑/停用/删除强链模型或清空桥接目标模型链时准确阻断）。 | 表单零冲突项；`PRO_NATIVE` 仅要求强链具备对应模态能力，快链可自由选低价纯文本模型；反向保护无盲区。 | BR-02, BR-03, BR-04 |
| FR-04 | 运行时发起对话调用，或工作台请求 `/api/v1/merchant/agent/capabilities` | 策略 Key、实际发往模型的 `messages`、深度思考意图 | ① **能力自省闭环**：`PRO_NATIVE` 模态对外投影为 `NATIVE`（工作台正常开放上传），健康检查仅核查**强链**（含启用中的强链灰度）具备该模态能力的活跃节点熔断态，全熔断时降级为 `DEGRADED`；② **运行时强制升档**：只要实际发往模型的 `messages` 中包含任一处于 `PRO_NATIVE` 状态的模态原生块（含多轮保留的历史原生多模态块），强制路由至强链原生直通；当多轮历史原生块被清理后，纯文本轮次恢复正常分级；③ **`PRO_NATIVE` 优先于思考关闭态**：当强链模型为 `always_on` 且用户关闭思考时，仍优先走强链看图，且协议层严禁向 `always_on` 模型下发 `enable_thinking: false`。 | 商家端工作台上传入口、降级提示与实际模型路由 100% 一致，无多轮历史原图落纯文本快链 400 或思考参数冲突错误。 | FR-03, BR-05 |
| FR-05 | 双档智能分级策略执行路由决策或管理员配置分级规则 | 用户消息、原生多模态块、思考意图、分级规则（正文长度阈值、JEV 开关） | 重构 `auto_tier` 分级引擎（方案 A）：① **彻底删除 `upgradeOnToolsMinCount` 与 `upgradeOnVision`** 字段、表单项及路由分支（模态升档完全交由 `PRO_NATIVE` 契约驱动，`NATIVE` 全链原生允许走快链）；② 输入长度判定改为**仅统计本轮最新用户消息正文字符数**（剔除 `system` 提示词、工具定义与历史消息），默认阈值 `1500` 字；③ 保留可选 JEV 语义复杂度分流（`jev.default`，800ms 超时降级 `fast`）；④ 严格按 BR-06 漏斗优先级路由。 | 日常短文本与全链原生视觉请求可真实命中快链；管理端观测区直观可见快/强链分流占比。 | FR-04, FR-09, BR-06 |
| FR-06 | 管理员在数字员工管理页创建员工或编辑员工版本 | 员工档案/版本保存请求 | 数字员工的 `modelProfileKey` 严格限定为 4 档内置对话策略之一；前后端均拒绝绑定 13 条系统专用策略或非法 Key；前端选择器展示每档的定位文案、生效能力摘要与就绪状态（未绑定模型时显示提醒并提供跳转模型网关链接）。 | 数字员工与对话策略形成强约束闭环，杜绝误绑系统专用策略或不知情绑定空链。 | FR-01, BR-07 |
| FR-07 | 升级部署执行数据库迁移脚本 | 存量 `model_routing_profiles` 与 `agent_preset_versions` 数据 | 执行一次性幂等存量回迁与结构清理：① 初始化 4 档新对话策略；② 若 `chat.standard` 尚为空链，优先从旧 `chat.default` 继承已绑定模型链/粘滞/灰度/多模态配置，若 `chat.default` 为空则回退继承 `chat.general`；③ 将所有绑定 `chat.default`、`chat.general` 或历史自定义策略的 `agent_preset_versions` 回迁至 `chat.standard`（官方预设按 8.2 节默认映射对齐），并修改 `agent_preset_versions.model_profile_key` 列 DDL 默认值为 `'chat.standard'`；④ 物理删除旧 `chat.default`、`chat.general` 与历史自定义策略行，并清理 `model_routing_profiles` 废弃列（见 FR-09）。 | 升级后已有租户与数字员工零中断、历史路由配置零丢失、数据库无垃圾行与废弃列。 | FR-01, FR-09, BR-09 |
| FR-08 | 平台网关管理员浏览或编辑路由策略页 | 页面浏览、筛选、编辑与桥接配置操作 | 优化管理端易用性：① 路由策略页改为清晰的两大分组：「数字员工对话策略（4）」与「系统专用功能策略（13）」；② 每条策略行展示生效能力摘要徽章（如 `图·仅强链原生`、`音·桥接`、`思考·可控`）与**关联使用方**（如“已关联 6 位数字员工 · 含 GEO 长文改写”或系统触发场景）；③ 配置桥接时自动默认选中匹配的内置辅助策略（音频→`speech.asr`、文档→`doc.ocr`、图片→`doc.ocr`），目标未绑定模型时原位展示提示与「去配置」快捷跳转；④ 就绪度引导条按 17 条内置策略统计待绑定项。 | 运营配置路径线性直观，减少理解成本与跨页迷路。 | FR-01, FR-02, FR-03, UI-01, UI-02 |
| FR-09 | 代码与数据库重构交付 | 全仓代码与迁移 SQL | **零技术债彻底清理（不做历史兼容逻辑）**：① 数据库 `model_routing_profiles` 物理 `DROP COLUMN pro_required_capabilities`、`DROP COLUMN profile_type`（及关联索引 `idx_mprf_type_status`）；② 物理删除 `SYSTEM_ROUTING_PROFILE_KEYS.CHAT_DEFAULT` / `CHAT_GENERAL`、`RoutingProfileTypeSchema`、`AutoTierRules.upgradeOnToolsMinCount` / `upgradeOnVision` 及全部旧 Key 回退兼容分支；③ 物理删除自定义策略后端创建/删除接口、Service、Repo 与前端 Tab/按钮/API 方法；④ 迁移脚本同步清洗存量 `auto_tier_rules_json` 中的废弃键。 | 全仓零废弃列、零死代码、零旧策略兼容包袱。 | FR-01~FR-07, BR-10 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| 958-FR-07（变更） | 策略能力契约校验、候选模型过滤与反向依赖影响保护 | 策略配置与模型资产 | 原行为：校验 `requiredCapabilities`（基础手勾）与 `proRequiredCapabilities`（强链手勾）并与 `modalityPolicyJson`（三态）叠加 → 本次行为：物理删除 `proRequiredCapabilities` 与基础能力手勾选框，统一由系统锁定基础能力 + `modalityPolicyJson`（四态含 `PRO_NATIVE`）+ `thinkingPolicy` 推导各链能力要求，反向保护同步覆盖 `PRO_NATIVE` 强链与桥接目标清空模型链。 | 消除重复配置与语义冲突，前后端推导唯一真源。 | FR-03, FR-09 |
| 956-FR-01（变更） | 商家端能力自省 `resolveEffectiveCapabilities` | 策略 Key 与熔断态 | 原行为：仅处理 `OFF / NATIVE / BRIDGE` 三态，`NATIVE` 检查主链所有节点 → 本次行为：新增 `PRO_NATIVE` 分支，对外投影为 `NATIVE`，熔断健康检查仅针对强链具备对应模态能力的活跃节点。 | 支持“快链纯文本 + 强链多模态”端到端自省闭环。 | FR-04 |
| 955-FR-04（变更） | `auto_tier` 双档复杂度分流 | 请求消息与分级规则 | 原行为：含 `upgradeOnToolsMinCount`（默认 3）、`upgradeOnVision`（默认 true）与全量消息 `totalInputChars`（默认 4000，含 `system`） → 本次行为：物理删除 `upgradeOnToolsMinCount` 与 `upgradeOnVision`；长度仅统计本轮最新用户消息正文（默认 1500 字）。 | 修复智能分级恒命中旗舰档及全链原生视觉被误升档缺陷。 | FR-05, FR-09 |
| 953-FR-03（变更） | 数字员工档案/版本绑定模型路由 | `modelProfileKey` | 原行为：可选任意活跃对话类策略（含自定义策略及 `chat.default`/`chat.general`），DDL 默认 `'chat.default'` → 本次行为：严格限定仅可选 4 档内置对话策略，DDL 默认值迁为 `'chat.standard'`，并联动展示就绪态与能力摘要。 | 彻底收口数字员工与网关策略映射。 | FR-06, FR-07 |

---

## 5. UI 视觉与交互

### UI-01：管理端「模型网关 → 路由策略」列表页

**设计依据与原型**：
- 高保真静态原型：[`prototype/index.html`](prototype/index.html)（含默认 4+13 分组、配置弹窗 `PRO_NATIVE`/桥接未绑定引导、`chat.multimodal` 图片锁定原生、模式切换自动降级、数字员工选档联动、只读权限态）
- 宿主设计规范：[`.agents/skills/lingshu-ui-ux/SKILL.md`](../../../.agents/skills/lingshu-ui-ux/SKILL.md) 与公用视觉真源 [`docs/design/lingshu-design-v4.html`](../../../docs/design/lingshu-design-v4.html)（V4 灵动版 + 明亮科技蓝、零紫色、居中 `Modal`、单层聚焦环、文案去研发化、业务层零原生表单控件）
- 生产组件复用：`@lingshu/ui`（`Modal`、`SegmentedControl`、`SelectInput`、`Switch`、`Tag`、`StatusBadge`、`InlineCallout`、`TextInput`、`Button`、`Text`、`Heading`、`EmptyState`），严禁在 `apps/web-admin` 中使用原生 `<button>` / `<input>` / `<select>` / `<textarea>`。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 顶部就绪度引导条 | 变更 | 统计口径收敛为 17 条内置策略（4 对话 + 13 系统专用），点击「N 条策略未绑定」直接定位并打开首条待绑定策略配置弹窗。 | FR-01, FR-08 |
| 策略分组导航（移除自定义子 Tab） | 变更 | 彻底移除「系统内置 / 自定义策略」Tab 与「新建自定义策略」按钮；改为「全部（17）/ 数字员工对话（4）/ 系统专用功能（13）」分段筛选，默认按两块标题分组白底平铺展示，零灰底块。 | FR-02, FR-08 |
| 策略行身份与摘要列 | 变更 | 主行展示策略中文名称 + 状态胶囊（已就绪/待绑定/熔断/灰度/粘滞）；次行展示定位简述 + **关联使用方**（对话策略显示“已关联 N 位数字员工”及后台调用；系统策略显示触发场景）；`profileKey` 仅作次行等宽小字辅助展示。 | FR-08 |
| 生效能力与轨道链列 | 变更 | 对话策略展示多模态徽章（如 `图·仅强链原生`、`音·桥接`、`思考·可控`）与极速档/旗舰档可读模型链；系统策略展示固定主备模型链与能力域标签。 | FR-03, FR-08 |
| 操作列 | 变更 | 仅保留「配置」「试跑」「恢复主通道（熔断时）」，彻底移除「删除」按钮。无网关管理权限时只读展示并禁用「配置」。 | FR-02, FR-08 |

**状态与反馈**：
- **默认态**：按「数字员工对话策略（4）」在上、「系统专用功能策略（13）」在下分组展示；
- **待绑定态**：行内显示柔和琥珀色「待绑定」徽章，轨道链显示「未配置模型」，主动作「配置」引导绑链；
- **熔断态**：标红熔断节点并提供「恢复主通道」一键重置；
- **只读权限态**：禁用「配置」与「恢复主通道」，保留查看与试跑。

---

### UI-02：「配置路由策略」居中大弹窗（`Modal`）

**设计依据与原型**：[`prototype/index.html`](prototype/index.html)。遵循全局约束使用居中大弹窗 `Modal`（不使用 `Drawer`）；弹窗内所有表单项（含 JEV 语义分流开关）在生产代码中一律使用 `@lingshu/ui` 的 `Switch` / `SegmentedControl` / `SelectInput` / `TextInput`。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 弹窗头部与生效能力预览条 | 变更 | 标题固定展示策略中文名与只读策略键及系统锁定基础能力；顶部轻量信息条实时汇总生效能力。 | FR-03, FR-08 |
| 路由模式切换（对话策略专属） | 变更 | `SegmentedControl` 切换「双档智能分级 / 固定主备链」；系统专用策略固定为「固定主备链」不展示切换。若某模态当前为「仅强链原生」，切回「固定主备链」时自动将该模态转为「全链原生」并弹出一条 `toast` 轻提示。 | FR-03, BR-03 |
| 多模态履行契约四态表（对话策略专属） | 变更 | 四行（图片/音频/视频/文档），履行方式升级为四态分段控件：`关闭 / 全链原生 / 仅强链原生 / 桥接`。固定链下「仅强链原生」置灰；视频行「桥接」置灰；**`chat.multimodal` 的图片行「关闭」与「桥接」置灰锁定（必须保持原生视觉）**。**彻底删除原「基础必填能力」与「强链专属附加能力」两排勾选框**。 | FR-03, BR-02 |
| 深度思考契约（对话策略专属） | 变更 | `SegmentedControl` 选择「关闭 / 用户可控 / 强制开启」；**`chat.fast` 禁用「强制开启」**（保障高频客服与摘要回退时延）。 | FR-01, BR-01 |
| 桥接辅助策略列 | 变更 | 选「桥接」时自动默认选中匹配的内置系统策略（音频→`speech.asr`、文档→`doc.ocr`、图片→`doc.ocr`）。若目标辅助策略未绑定模型，行内显示柔和警告“辅助策略「{displayName}」尚未绑定模型”并提供「去配置」快捷跳转。 | FR-08, BR-04 |
| 智能分级规则区（`auto_tier` 专属） | 变更 | **彻底删除「工具数量阈值」输入框**；保留「用户正文长度升档阈值（字）」（明确标注“仅统计本轮用户消息正文，不含系统提示词与工具定义”，默认 `1500`）与 `Switch`「启用轻量语义复杂度分流（复用通用轻量裁决）」（未绑定 `jev.default` 时禁用并提示）。 | FR-05 |
| 模型链编排与候选防呆 | 变更 | `PRO_NATIVE` 生效时，快链下拉照常可选低价纯文本模型，强链下拉自动按对应模态能力校验；不达标模型统一折叠在下方「查看不满足当前契约的模型（N）」中，逐条列出缺失模态或思考模式不匹配原因。 | FR-03, FR-08 |

---

### UI-03：数字员工档案/版本编辑 — 对话模型路由选择联动

**设计依据与原型**：[`prototype/index.html`](prototype/index.html)（底部切换「员工选档：4 档联动」）。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 对话模型路由下拉选择器 | 变更 | 仅列出 4 档内置对话策略（`chat.standard` / `chat.deep` / `chat.fast` / `chat.multimodal`），按固定业务序排列；每项展示「策略名 · 一句话定位 · 能力摘要 · 就绪态」。 | FR-06 |
| 未绑定模型提醒 | 新增 | 当管理员选中一个当前尚未绑定模型的对话策略时，下拉下方展示 `InlineCallout`「该策略在模型网关尚未绑定模型，发布或试跑前请先完成绑定」并提供「前往模型网关配置」链接。 | FR-06, FR-08 |

---

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **固定 17 条策略与核心约束不变量**：平台仅允许存在 4 档内置对话策略（`chat.standard`、`chat.deep`、`chat.fast`、`chat.multimodal`）与 13 条系统专用功能策略；禁止新建、禁止删除、禁止修改 `profileKey` 与系统锁定基础能力。其中：<br>• **`chat.multimodal` 图片模态强制原生**：`image` 仅允许 `NATIVE` 或 `PRO_NATIVE`（`fixed` 模式下锁定 `NATIVE`），禁止 `OFF` 或 `BRIDGE`，确保知识库图片理解与企微发图描述永远具备原生视觉通道；<br>• **`chat.fast` 禁止强制深思**：`thinkingPolicy` 仅允许 `off` 或 `user_controlled`（默认 `off`），禁止设为 `always_on`，保障企微客服 3 秒防抖响应与摘要回退时延。 | FR-01, FR-02 |
| BR-02 | **四模态四态能力推导唯一真源**：系统锁定基础能力 `baseLocked`（4 档对话策略锁定 `['chat', 'tool_use']`；系统专用策略按 8.2 节锁定，如 `compliance.rewrite` / `compliance.semantic_review` 锁定 `['chat', 'structured']`）。各链生效必填能力按以下规则确定性推导：<br>• `OFF` / `BRIDGE`：不向主链追加模态能力；<br>• `NATIVE`：向固定链，或同时向快链与强链追加对应模态能力（`image→vision`、`audio→audio_in`、`video→video_in`、`document→file_in`）；<br>• `PRO_NATIVE`：仅允许在 `routingMode = 'auto_tier'` 下使用，仅向**强链（`pro` 及强链灰度）**追加对应模态能力，快链无此模态要求。 | FR-03 |
| BR-03 | **路由模式切换平滑兼容**：前端将路由模式从 `auto_tier` 切换为 `fixed` 时，自动把所有处于 `PRO_NATIVE` 的模态转换为 `NATIVE` 并给出轻提示；后端校验若 `routingMode = 'fixed'` 仍传入 `PRO_NATIVE`，返回 `400` 明确契约错误。 | FR-03 |
| BR-04 | **桥接目标与反向依赖保护约束**：① 视频模态禁止 `BRIDGE`（仅支持 `OFF` / `NATIVE` / `PRO_NATIVE`）；图片/音频/文档选 `BRIDGE` 时，目标策略必须为有效内置系统策略且非自身（图片可选 `doc.ocr`；音频默认 `speech.asr`；文档默认 `doc.ocr`）；保存 `ACTIVE` 且含 `BRIDGE` 的策略时要求目标辅助策略已绑定至少 1 个活跃模型（冷启动空链草稿态除外）。② 反向依赖影响保护同步覆盖：`PRO_NATIVE` 强链模型被编辑移除必备模态能力或删空最后一个合规节点时必须阻断；被活跃对话策略 `BRIDGE` 引用的辅助策略被停用或清空模型链时必须阻断。 | FR-03, FR-08 |
| BR-05 | **`PRO_NATIVE` 运行时升档、多轮残留与深度思考并发规则**：① 强制升档判定以**实际发往模型的 `messages` 中是否包含任一处于 `PRO_NATIVE` 状态的模态原生内容块（含 956 方案 C 多轮保留的历史原生多模态块）**为准，确保带历史原图的后续轮次不会误落纯文本快链触发上游 400；当历史原生多模态块被清理出上下文后，纯文本轮次自动恢复正常分级。② **`PRO_NATIVE` 硬能力升档优先于思考关闭态**：当策略思考契约为 `user_controlled`、用户关闭深度思考但触发 `PRO_NATIVE` 升档时，仍路由至强链；若强链模型为 `toggleable` 则透传 `enableThinking: false`，若强链模型为 `always_on` 则按模型固有思考特性运行，**协议层严禁向 `always_on` 模型下发 `enable_thinking: false`**。③ 能力自省中 `PRO_NATIVE` 对外投影为 `NATIVE`，健康检查仅检测强链具备该模态能力的活跃节点，全熔断时降级为 `DEGRADED`。④ 会话粘滞（955）按 `tier`（`fast`/`pro`）物理隔离，且命中前校验模型仍在当前候选链内，不跨档干扰。 | FR-04 |
| BR-06 | **双档智能分级（`auto_tier`）确定性漏斗（方案 A）**：优先级严格按：① 显式 `complexityHint` → ② 硬能力升档（`messages` 含 `PRO_NATIVE` 模态原生块；或开启深度思考且快链含 `none` 模型）→ ③ 本轮最新用户消息正文字符数 `>= inputCharThreshold`（剔除 `system` 消息、工具定义与历史消息；默认 `1500` 字，可配范围 `200..50000`）→ ④ 可选 JEV 语义复杂度分流（`enableJevRouter = true` 且 `jev.default` 就绪且非内部 `COST_ONLY` 调用，800ms 超时静默降级 `fast`）→ ⑤ 默认命中 `fast`。物理移除静态工具数升档（`upgradeOnToolsMinCount`）与旧视觉硬升档（`upgradeOnVision`），使 `NATIVE` 全链原生视觉场景可正常命中便宜视觉快链。 | FR-05 |
| BR-07 | **数字员工策略绑定白名单**：`agent_preset_versions.model_profile_key` 仅允许取值 `['chat.standard', 'chat.deep', 'chat.fast', 'chat.multimodal']`；新建/更新员工档案或版本草稿时服务端强制白名单校验，非法值返回 `400`。 | FR-06 |
| BR-08 | **权限与操作边界**：策略配置编辑、熔断重置、灰度操作需 `admin.model_gateway.manage`；只读角色仅可查看策略列表、能力摘要与引用关系；所有写操作需记录平台审计日志并带 `traceId`。 | FR-02, FR-08 |
| BR-09 | **存量平滑回迁幂等性**：迁移与 Seed 均须幂等可重入；仅当 `chat.standard` 尚为空链时优先继承旧 `chat.default`（若 `chat.default` 为空再回退继承 `chat.general`）已绑定的模型链、粘滞与灰度配置；`agent_preset_versions.model_profile_key` 列默认值迁为 `'chat.standard'`；历史 `model_invocation_logs` 仅存逻辑字符串 `profile_key`，物理删除旧策略行不影响历史调用日志查询。 | FR-07 |
| BR-10 | **零技术债彻底清理原则**：严禁在业务代码、Schema、API 或数据库表中保留任何已废弃字段、旧策略 Key 别名/回退兼容逻辑、自定义策略死代码或弃用表列；一切清理在本次 926 一次性闭环到位。 | FR-09 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | 能力自省 P95 延迟 ≤ 15ms（命中 2s 微缓存 ≤ 2ms），策略保存后全局配置快照与自省缓存在 5s 内完成失效同步。 | 本地真机 PG 16 + Redis 7 集成测试验证缓存失效与自省一致性。 |
| NFR-02 | 商家端能力自省 DTO 严格脱敏，严禁泄漏 `profileKey`、`modelKey`、`provider`、`bridgeProfileKey` 或 `PRO_NATIVE` 内部路由实现细节（前端仅感知 `OFF/NATIVE/BRIDGE/DEGRADED`）。 | 单测与接口响应快照断言。 |
| NFR-03 | UI 严格遵守 `lingshu-ui-ux`（零紫色、居中 `Modal`、零裸原生表单控件、`apps/*` 零颜色/圆角/阴影类）与 `pnpm check:constraints` 全绿。 | `pnpm check:constraints` 静态门禁全量通过。 |
| NFR-04 | 所有新增与改动的前端页面/弹窗必须通过 `web-design-guidelines`（`.agents/skills/web-design-guidelines/references/command.md`）离线逐行审计，P0/P1 可访问性（键盘导航、ARIA、单层焦点环、表格语义）清零。 | 代码提交前与代码评审阶段逐行核对并输出 `file:line` 审计结论。 |

---

## 7. 范围与边界（Scope）

- **包含**：
  - 固化 17 条内置策略（4 档对话 + 13 条系统专用）及全仓后台非对话调用归口（FR-01）；
  - 前后端彻底移除自定义策略 CRUD（FR-02）；
  - 多模态履行契约四态（新增 `PRO_NATIVE`）、单一真源校验与反向依赖保护同步（FR-03）；
  - 运行时 `PRO_NATIVE` 强制升档（含多轮原生块与 `always_on` 思考防冲突）与能力自省闭环（FR-04）；
  - 双档智能分级规则重构（物理删除 `upgradeOnToolsMinCount` 与 `upgradeOnVision`、仅统计本轮用户正文、保留可选 JEV 分流）（FR-05）；
  - 数字员工策略选择收口至 4 档对话策略与未绑定引导（FR-06）；
  - 存量策略与数字员工绑定幂等平滑回迁与 DDL 默认值更新（FR-07）；
  - 管理端路由策略页与弹窗 UX 精简升级（FR-08）；
  - 零技术债彻底清理废弃表列（`pro_required_capabilities`、`profile_type`）、旧策略行、废弃枚举与兼容代码（FR-09）。
- **不包含**：
  - 模型厂商接入、模型四层发现、计价目录与费用结算逻辑重构；
  - 新增第 14 条系统专用功能策略或开放租户级自定义策略；
  - 商家端工作台附件上传交互与 UI 改版（商家端继续消费既有 `AgentCapabilitiesDto` 契约，透明受益）。
- **依赖**：
  - 现有 `@lingshu/shared`、`@lingshu/db`、`@lingshu/model-runtime`、`@lingshu/agent-runtime`、`@lingshu/kb`、`@lingshu/core-domains`、`apps/api`、`apps/job-worker`、`apps/agent-worker`、`apps/web-admin`；
  - 已有 958（统一厂商与强一致契约）、956（全模态能力自省）、955（治理与 JEV 语义分流）基础设施。

---

## 8. 研发资源

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 高保真静态原型 | [`prototype/index.html`](prototype/index.html) | 管理端策略页分组、四态契约弹窗、图片锁定原生、桥接未绑定引导与员工选档联动（FR-08 / UI-01~03） | 已随审查同步修订 |
| RES-02 | 设计规范真源 | [`docs/design/lingshu-design-v4.html`](../../../docs/design/lingshu-design-v4.html) | V4 视觉阶梯、明亮科技蓝、控件与弹窗规范 | 已核验（项目真源） |
| RES-03 | 原型基线样式 | [`mai-specs/_ui/base.css`](../../_ui/base.css) | 静态原型复用样式基线 | 已核验 |

### 8.1 最终文案

| 文案 ID | 位置/触发状态 | 最终文字 | 变量与格式规则 |
|---|---|---|---|
| COPY-01 | 策略页分段筛选 | `全部（17）` / `数字员工对话（4）` / `系统专用功能（13）` | 括号内数字固定反映当前内置策略数 |
| COPY-02 | 多模态四态分段控件 | `关闭` / `全链原生` / `仅强链原生` / `桥接` | 固定链下「仅强链原生」置灰；视频行「桥接」置灰；`chat.multimodal` 图片行「关闭」「桥接」置灰 |
| COPY-03 | 切回固定链自动降级轻提示 | `已将「仅强链原生」模态自动切换为「全链原生」` | `toast.info`，仅当存在 `PRO_NATIVE` 模态时触发 |
| COPY-04 | 桥接目标未绑定提示 | `辅助策略「{displayName}」尚未绑定模型` + 操作链接 `去配置` | `{displayName}` 为目标辅助策略中文名 |
| COPY-05 | 智能分级正文阈值说明 | `仅统计本轮用户消息正文，不含系统提示词与工具定义` | 位于正文长度阈值输入框下方辅助说明 |
| COPY-06 | 策略行关联使用方文案（对话策略） | `已关联 {count} 位数字员工`（若有后台业务叠加：`· 含{bizDesc}`） | `{count}` 使用等宽数字；0 位时显示 `暂未关联数字员工` |
| COPY-07 | 数字员工选档未绑定提醒 | `该策略在模型网关尚未绑定模型，发布或试跑前请先完成绑定` + 操作链接 `前往模型网关配置` | 选中空链对话策略时原位展示 |
| COPY-08 | `chat.multimodal` 图片锁定提示 | `多模态对话策略承接图片理解任务，图片模态须保持原生（全链原生或仅强链原生）` | 图片行辅助列说明 |

### 8.2 业务枚举与预置数据

#### 1) 多模态履行方式枚举（`ModalityFulfillmentMode`）

| 值 | 中文显示名 | 适用路由模式 | 含义与约束 |
|---|---|---|---|
| `OFF` | 关闭 | 固定 / 双档分级 | 不支持该模态，工作台隐藏入口（`chat.multimodal` 图片禁用） |
| `NATIVE` | 全链原生 | 固定 / 双档分级 | 固定链或快/强双链均须具备对应原生模态能力；`auto_tier` 下快链可直接原生处理，不强制升档 |
| `PRO_NATIVE` | 仅强链原生 | 仅双档分级 | 仅强链须具备对应模态能力，实际发往模型的 `messages` 含该模态原生块时强制升档走强链 |
| `BRIDGE` | 桥接 | 固定 / 双档分级（视频与 `chat.multimodal` 图片禁用） | 由指定内置辅助策略预处理为文本后再入主链 |

#### 2) 固定 4 档数字员工对话策略（`BUILTIN_CHAT_PROFILE_KEYS`）

| 排序 | `profileKey` | 显示名 | 定位说明 | 默认路由模式 | 思考契约约束 | 多模态契约约束 | 系统锁定基础能力 |
|---|---|---|---|---|---|---|---|
| 1 | `chat.standard`（默认档） | 标准经营对话 | 面向日常经营对话与多步协作的主力档，兼顾响应速度与复杂分析质量 | `auto_tier` | 默认 `user_controlled`（三态可选） | 默认全 `OFF`（按需开四态） | `['chat', 'tool_use']` |
| 2 | `chat.deep` | 深度决策对话 | 面向法务审核、经营参谋与复杂策略推演，默认开启深度推理 | `fixed` | 默认 `always_on`（三态可选） | 默认全 `OFF`（按需开原生/桥接） | `['chat', 'tool_use']` |
| 3 | `chat.fast` | 极速轻量对话 | 面向高频短对话、企微客服自动回复与轻量后台生成，低延迟低成本 | `fixed` | 默认 `off`（**禁止 `always_on`**） | 默认全 `OFF`（按需开原生/桥接） | `['chat', 'tool_use']` |
| 4 | `chat.multimodal` | 多模态对话 | 面向图文/音视频理解、创意内容与图片语义识别，保障原生视觉理解能力 | `auto_tier` | 默认 `user_controlled`（三态可选） | 默认 `image: PRO_NATIVE`（**`image` 锁定仅 `NATIVE`/`PRO_NATIVE`**） | `['chat', 'tool_use']` |

#### 3) 固定 13 条系统专用功能策略（`SYSTEM_SPECIALIZED_PROFILE_KEYS`）

| 排序 | `profileKey` | 显示名 | 归属域 | 路由模式 | 系统锁定基础能力 |
|---|---|---|---|---|---|
| 1 | `compliance.rewrite` | 合规文案改写 | 合规治理 | `fixed` | `['chat', 'structured']` |
| 2 | `compliance.semantic_review` | 合规语义复核 | 合规治理 | `fixed` | `['chat', 'structured']` |
| 3 | `compliance.candidate_scorer` | 合规改写候选裁决 | 合规治理 | `fixed` | `['jev']` |
| 4 | `kb.embedding` | 知识库向量化 | 品牌知识库 | `fixed` | `['embedding']` |
| 5 | `kb.rerank` | 检索结果重排 | 品牌知识库 | `fixed` | `['rerank']` |
| 6 | `doc.ocr` | 文档解析与识别 | 品牌知识库 | `fixed` | `['ocr']` |
| 7 | `safety.moderation` | 内容安全审核 | 内容安全 | `fixed` | `['moderation']` |
| 8 | `media.image_gen` | 图像生成与编辑 | 内容与媒资 | `fixed` | `['image_gen']` |
| 9 | `media.video_gen` | AI 视频生成 | 内容与媒资 | `fixed` | `['video_gen']` |
| 10 | `speech.asr` | 离线语音转写 | 语音与媒资 | `fixed` | `['asr']` |
| 11 | `speech.tts` | 语音合成配音 | 语音与媒资 | `fixed` | `['tts']` |
| 12 | `jev.default` | 通用轻量裁决 | 平台通用 | `fixed` | `['jev']` |
| 13 | `agent.utility` | Agent 轻量辅助任务 | Agent 运行时 | `fixed` | `['chat']` |

#### 4) 11 位官方数字员工默认对话策略映射（Seed 默认值）

| 默认对话策略 | 关联官方数字员工（`agentCode`） |
|---|---|
| `chat.standard` | `orchestrator`（AI 经营总管家）、`acquisition`、`geo`、`growth_trial`、`radar`、`private_skill` |
| `chat.deep` | `legal`（法务合规顾问）、`multi_store_brain`（多店经营参谋） |
| `chat.fast` | `wecom_basic`（企微基础客服）、`voice_outbound`（语音外呼专员） |
| `chat.multimodal` | `live_host`（直播与内容创意） |

#### 5) 全系统后台非对话调用收口映射

| 业务调用方 | 原策略 Key | 新策略 Key |
|---|---|---|
| 企微客服自动回复（`generateKfReply`）、线索意向抽取（`extractLeadEnrichment`）、企微沉默唤醒/朋友圈/复盘文案（`wecom-model-nurture.adapter`） | `chat.default` | `chat.fast` |
| GEO 一稿多态渠道改写（`model-content-rewriter.adapter`） | `chat.default` | `chat.standard` |
| 知识库图片理解（`describeImageViaVlm`）、企微客户发图描述（`wecom describeImage`） | `chat.general` | `chat.multimodal` |
| 素材解析/预估报价适配器（`asset-encoder.ts`：`VISION` / `SUMMARY`） | `chat.default` | `VISION` → `chat.multimodal`、`SUMMARY` → `chat.fast` |
| Agent 上下文摘要（Compaction）与首轮标题回退 | `agent.utility`（空链回退 `chat.default`） | `agent.utility`（空链回退 `chat.fast`） |

---

## 9. 验收标准（Acceptance Criteria）

### AC-01：固定 17 条内置策略、核心锁定约束与自定义策略彻底移除
**关联**：FR-01, FR-02, BR-01, BR-08
- **Given**：系统完成迁移与 Seed 初始化，管理员登录管理端「模型网关 → 路由策略」
- **When**：查看列表；尝试创建自定义策略或删除任意内置策略；尝试将 `chat.multimodal` 图片设为 `OFF`/`BRIDGE` 或将 `chat.fast` 思考设为 `always_on`
- **Then**：页面仅按「数字员工对话（4）」与「系统专用功能（13）」分组展示 17 条内置策略，无自定义策略入口与删除操作；API 拒绝自定义策略创建/删除及违反 `chat.multimodal`/`chat.fast` 锁定约束的请求（返回 400/404/405）。
- **验证方式**：集成测试 + 管理端 UI 测试。

### AC-02：多模态四态契约唯一真源、表单去重与反向依赖保护
**关联**：FR-03, BR-02, BR-03, BR-04, UI-02
- **Given**：管理员打开 `chat.standard`（`auto_tier`）配置弹窗
- **When**：① 将图片设为 `PRO_NATIVE`、快链绑纯文本模型、强链绑视觉模型并保存；② 切回「固定主备链」；③ 在模型页移除强链视觉模型的 `vision` 能力，或清空被 `BRIDGE` 引用的 `speech.asr` 模型链
- **Then**：① 弹窗无基础/强链两排能力手勾选框，快链允许纯文本、强链校验视觉并保存成功；② 切回固定链自动将 `PRO_NATIVE` 转为 `NATIVE` 并弹出轻提示（后端直传 `fixed + PRO_NATIVE` 返回 400）；③ 反向依赖影响保护均准确阻断并指明受影响策略与链路。
- **验证方式**：单测 + 真机集成测试 + 前端组件测试。

### AC-03：`PRO_NATIVE` 运行时强制升档（含多轮与 `always_on`）及能力自省闭环
**关联**：FR-04, BR-05, NFR-01, NFR-02
- **Given**：`chat.standard` 配置纯文本快链与视觉强链，图片为 `PRO_NATIVE`，思考为 `user_controlled`
- **When**：① 请求 `/api/v1/merchant/agent/capabilities`；② 用户关思考发图（第 1 轮）及携带历史原图的第 2 轮纯文本追问；③ 强链绑 `always_on` 视觉模型时用户关思考发图；④ 强链视觉模型全熔断后再次请求自省
- **Then**：① 自省返回 `image.status = 'NATIVE'` 且严格脱敏；② 第 1 轮与含历史原图的第 2 轮均走强链不报 400，历史原图清理后恢复正常分级；③ 强链为 `toggleable` 时透传 `enableThinking: false`，为 `always_on` 时严禁下发 `enable_thinking: false` 且正常看图；④ 强链全熔断时自省实时返回 `image.status = 'DEGRADED'`。
- **验证方式**：本地真机 PG + Redis 集成测试。

### AC-04：双档智能分级真智能分流（修复恒命中旗舰档与全链原生误升档）
**关联**：FR-05, BR-06
- **Given**：`chat.standard` 为 `auto_tier`，正文长度阈值 `1500`，关闭 JEV 分流；总管家带 10 个工具与 5000 字 System Prompt
- **When**：① 用户发 20 字短文本无附件且关思考；② 用户发 1800 字长文本；③ 将图片设为 `NATIVE`（快链为视觉小模型）并发送 20 字+单图；④ 开启 JEV 分流且 `jev.default` 就绪后发送复杂分析问题
- **Then**：① 命中 `fast`（不被工具数与 System Prompt 误杀）；② 命中 `pro`；③ 命中视觉快链 `fast`（不再被旧 `upgradeOnVision` 强切 `pro`）；④ 走 `jev.default` 判定并按结果路由，800ms 超时静默降级 `fast`。
- **验证方式**：`tier-router` 与 `candidate-planner` 单测 + 真机集成测试。

### AC-05：数字员工策略绑定收口与就绪态引导
**关联**：FR-06, BR-07, UI-03
- **Given**：管理员在数字员工管理页创建或编辑员工版本
- **When**：展开「对话模型路由」下拉并选中空链策略；或通过 API 提交 `doc.ocr` / `chat.default` 作为 `modelProfileKey`
- **Then**：下拉仅展示 4 档内置对话策略及能力摘要与就绪态；选中空链策略时展示未绑定提示与「前往模型网关配置」链接；API 对非 4 档对话策略 Key 返回 `400`。
- **验证方式**：API 集成测试 + 前端组件测试。

### AC-06：存量零丢失回迁、DDL 更新与后台调用归口
**关联**：FR-01, FR-07, BR-09
- **Given**：存量库存在 `chat.default`（空链或已绑链）、`chat.general`（已绑链）、自定义策略 `custom.legacy` 及绑定它们的数字员工版本
- **When**：执行升级迁移与 Seed（含重复执行验证幂等）
- **Then**：`chat.standard` 按 `chat.default → chat.general` 优先级继承已有路由配置；所有数字员工版本回迁至有效 4 档策略且 `agent_preset_versions.model_profile_key` 列默认值为 `'chat.standard'`；旧策略行物理删除且不影响历史 `model_invocation_logs` 查询；后台企微/GEO/KB 均命中 8.2 节指定新策略。
- **验证方式**：真机 PG 迁移回迁集成测试。

### AC-07：零技术债彻底清理验证
**关联**：FR-09, BR-10
- **Given**：926 全部代码与数据库迁移交付完成
- **When**：检查 `model_routing_profiles` 表结构与全仓源码静态检索
- **Then**：数据库表中已彻底删除 `pro_required_capabilities` 与 `profile_type` 列（及 `idx_mprf_type_status` 索引）；全仓业务与测试代码中零 `chat.default` / `chat.general` / `proRequiredCapabilities` / `upgradeOnToolsMinCount` / `upgradeOnVision` / 自定义策略 CRUD 残留。
- **验证方式**：真机 PG Schema 校验 + 全仓静态 grep 检查。

### AC-08：桥接默认匹配、未绑定引导、权限隔离与 UI/a11y 门禁
**关联**：FR-08, BR-04, BR-08, NFR-03, NFR-04, UI-01~03
- **Given**：`speech.asr` 尚未绑定模型；分别以网关管理员与只读运营账号登录；编码完成
- **When**：管理员在 `chat.standard` 中将音频切为「桥接」；只读账号访问路由策略页；运行 `pnpm check:constraints` 与 `web-design-guidelines` 离线逐行审计
- **Then**：音频桥接自动默认选中 `speech.asr` 并展示未绑定提示与「去配置」跳转；只读账号禁用写操作；`pnpm check:constraints` 全绿且 `web-design-guidelines` 离线逐行审计 P0/P1 清零。
- **验证方式**：前端组件测试 + 静态约束门禁 + 离线逐行审计报告。

---

## 待确认事项

无（所有关键业务决策、审查发现 R-01~R-07 及零技术债彻底清理原则均已确认并落入正文）。

---

## 变更记录

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-26 | 首版 PRD 定稿（基于 926 BRIEF 与需求讨论确认结论） | 全文 |
| 2026-12-26 | 自审修订（R-01~R-07）与零技术债彻底清理原则落地：锁定 `chat.multimodal` 图片必须原生、`chat.fast` 禁 `always_on`；物理删除 `upgradeOnVision`/`upgradeOnToolsMinCount`/`pro_required_capabilities`/`profile_type` 及旧 Key 兼容代码；明确多轮历史原生多模态块升档、`always_on` 思考防冲突、反向保护与 DDL 默认值迁移 | FR-01~09, BR-01~10, UI-01~02, AC-01~08 |
