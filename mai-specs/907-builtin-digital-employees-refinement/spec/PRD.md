# PRD：内置数字员工精修、原生能力装配与入口收口

> 状态：待评审 | 负责人：wangxing | Profile：`standard` | 模板：[PRD.tmpl.md](../../_templates/PRD.tmpl.md) | 有效需求来源：[BRIEF.md](../BRIEF.md)、[素材索引](../context/_INDEX.md) 及 2026-12-29 需求对齐结论

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

### 1.1 背景与中小企业痛点

当前畅营家已建成覆盖内容追爆（931）、AI 搜店获客（934）、企微私域全闭环（930/928/927）、线索中心（944）、地图拓客与 POI 雷达（923）、公域评论挖掘（924）、创意素材库与桌面同步（932/922）、桌面智能执行底座（925）及经营驾驶舱（908）的 **18 个原生业务能力包（`sys_*` / `open_*`）**，但内置数字员工体系仍停留在早期占位形态，与真实业务能力严重脱节：

1. **专项员工“手无寸铁”**：Runtime（`packages/agent-runtime/src/core/engine-prepare.ts`）目前将 18 个原生能力包硬限制为仅 `orchestrator`（总管家）可用；除总管家与 `geo`（934）外，其余官方数字员工的提示词仅有 1~2 句占位，被总管家委派后只能泛泛聊天，无法直接调取素材库、发起追爆、查企微私域、扫地图/评论区或反哺知识库。
2. **通用技能空泛不落地**：现有 33 个官方技能多为 3 步教科书式文字提纲，未绑定真实工具链路，也未贴合中国中小企业老板“要马上见效、直接给可发可抄交付物”的真实诉求。
3. **旧“按套餐锁人”与新“业务配额阶梯”自相矛盾**：最新 `PLAN_CATALOG` 已在各业务域实现精细化四档配额（如 `LITE` 已含 30 次/月地图找客与企微侧边栏 AI 辅聊，`TRIAL` 已含 1 次 GEO 首诊与 2 次地图首探），但旧员工编制仍锁死专项员工并要求“按次临时雇佣”，既制造理解与付费阻力，又迫使冗余的替身员工 `growth_trial` 存在。
4. **未落地入口分散心智**：`live_host`（数字人直播场控）、`voice_outbound`（AI 外呼专员）与商家端企业认证（KYB）当前暂无实际业务闭环，暴露在导航、订阅页或主流程拦截中会造成小微商家体验断裂与流失。
5. **种子升级断层**：现有官方员工与技能种子为“存在即跳过”，已初始化环境无法平滑获取精修版本。

### 1.2 核心赋能目标

围绕中国中小企业**“老板一肩挑无暇配置、重真实生意马上见效、销冠经验难复制、怕违规封号乱群发、反感套路锁人”**的五大特性，本期交付以下业务目标：

1. **精修 7 位核心实战员工 + 保留 1 位法务官（共 8 位正式员工）**：落地统一 **6 段式生产级提示词规范**，完成「企微私域管家」「全域拓客雷达」「AI 销冠教练」「经营分析大脑」岗位重塑与命名统一。
2. **18 个原生能力包按岗隐形装配**：解除专项员工能力包隔离，让每一位被委派/交接的专项员工都能直接调用所属原生能力包并吐出标准 A2UI 确认卡/结果卡，继续严守租户套餐配额、RBAC 权限与分级 HITL 审批红线。
3. **打造「AI 销冠教练」标杆闭环**：通过“话术萃取沉淀、异议攻防手册、聊单救急复盘、新人实战对练”四步赋能，并经 L2 确认卡直接反哺企业私有技能、团队规范与知识库，把老板/老销冠的个人手艺转化为企业永久资产。
4. **重写通用生产级技能**：为 7 位精修员工沉淀 **26 个**绑定真实工具链路的通用生产级技能（`legal` 保留原有 3 个留待 905 专项展开）。
5. **全套餐放开全部 8 位正式数字员工并退役 `growth_trial`**：去除“按套餐锁员工”和 `TEMP_HIRE` 心智噪音，商业化分档完全收口到真实业务配额、自动化巡检托管、门店数与积分；彻底退役删除 `growth_trial`。
6. **入口级收口与种子平滑升级**：入口级隐藏 `live_host`、`voice_outbound` 与商家端 KYB（解除主流程强拦截），并建立 Zero-Overwrite 官方种子平滑升级机制，升级未改写种子、绝不覆盖管理端人工定制。

---

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 实体门店老板（单店/多店） | 在总管家工作台提出获客或经营需求 | 作为老板，我希望直接说生意目标，由总管家无缝派给真正能调素材库、追爆、地图、企微和数据的专项员工并弹出确认卡，以便我不用学配置、点一下就落地。 | FR-01, FR-02 |
| US-02 | 老板 / 门店店长 | 新招销售不会聊单、老销冠经验全在脑子里 | 作为店长，我希望把优秀成交聊天记录交给「AI 销冠教练」萃取成标准话术和异议手册，并一键沉淀进企业技能与知识库，以便新人和企微 AI 客服都能直接用上。 | FR-03, FR-05 |
| US-03 | 新入职门店销售 / 运营 | 上岗前练手或正在微信聊单卡壳 | 作为新销售，我希望在工作台把卡壳聊天发给「AI 销冠教练」3 秒拿到回复建议，或直接开启多轮“新人实战对练”模拟挑剔顾客，以便快速提升成交率。 | FR-03, FR-05 |
| US-04 | 本地服务/小微 B2B 运营 | 想主动找周边客户或抢评论区意向客 | 作为运营，我希望找「全域拓客雷达」既能扫抖音/小红书评论区高意向客户，又能搜官方地图商机和周边同行弱点并一键入线索池，以便不再漏掉意向客。 | FR-01, FR-02, FR-05 |
| US-05 | 单店老板 / 连锁老板 | 周末复盘经营或排查客流下滑 | 作为单店老板，我希望「经营分析大脑」直接给我做单店渠道漏斗体检和周复盘（自动折叠多店概念）；开分店后自动解锁跨店标杆对比，以便随时掌握生意健康度。 | FR-04, FR-05 |
| US-06 | 9.9 元体验版 / 199 元轻量版商家 | 刚注册开通畅营家，想快速体验真实获客效果 | 作为中小商家，我希望一进来就能用全部 8 位正式数字员工（无按人头解锁/临时雇佣套路），也不被企业认证或未上线的直播/外呼入口打断，以便 10 分钟体验到真实商机。 | FR-07, FR-08, FR-09, FR-10 |
| US-07 | 平台运营管理员 | 平台发布 907 新版官方提示词与技能 | 作为平台管理员，我希望执行种子升级时，所有未人工修改过的官方员工与技能自动升级到生产级新版，而我之前手工定制过的版本与软删记录绝不被覆盖。 | FR-06 |

---

## 3. 总体业务流程

### BF-01：单一总管家 Hub + 按岗能力包装配与多轮协同流程

**参与者与起止**：商家成员（老板/店长/运营）在商家端工作台（`/`）或从 `/agents` 团队卡片带入引导语发起对话 → 总管家编排委派专项员工执行（或驱动多轮沉浸对练）→ 产出交付物/审批卡结束。

```mermaid
flowchart LR
    A[商家在总管家工作台提诉求 / 从团队卡带入] --> B[总管家 orchestrator 理解意图]
    B --> C{常规单轮委派还是多轮沉浸对练?}
    C -->|常规任务 delegate| D[委派对应专项员工]
    C -->|多轮沉浸如销冠对练| E[工作台同会话连续多轮驱动销冠教练]
    D --> F[Runtime 按岗挂载专属原生能力包与只读过滤]
    E --> F
    F --> G[按租户套餐配额 + RBAC 权限 + HITL 治理实时剪枝]
    G --> H{是否涉及 L2/L3 写操作或外发?}
    H -->|只读查询/诊断/起草| I[原位输出业务结果卡/大白话交付物]
    H -->|L2/L3 写操作| J[原位弹出标准 A2UI 确认卡]
    J --> K[老板/店长一键拍板生效]
```

**流程说明**：全系统坚持**单一对话 Hub（总管家）+ 嵌入式业务轻工作台 + 同会话多轮协同**，不新增多员工独立聊天窗口。专项员工被委派执行时，Runtime 读取该员工声明的岗位原生能力包清单，从 `systemPackRegistry` 中仅剪枝挂载该岗位专属能力包（并对标注只读的能力包强制过滤写工具），全程受租户套餐配额、操作人 RBAC 权限与 HITL 红线约束（关联 FR-01、FR-02、BR-01~BR-04）。

### BF-02：AI 销冠教练（`private_skill`）四步赋能与资产反哺闭环

**参与者与起止**：老板/店长/销售在工作台或 `/agents` 触发 AI 销冠教练 → 完成萃取/攻防/救急/多轮对练 → 经 L2 确认卡反哺企业资产并赋能企微私域管家。

```mermaid
flowchart TD
    A[输入：成交聊天截图/记录、928私域盲区、卡壳对话或对练请求] --> B[AI 销冠教练 private_skill]
    B --> C1[话术萃取沉淀]
    B --> C2[异议攻防手册]
    B --> C3[聊单救急与复盘]
    B --> C4[新人实战对练 · 同工作台连续多轮]
    C2 -.拉取只读盲区.-> W[(928 企微盲区与流失抗拒点)]
    C1 & C2 & C3 & C4 --> D[提炼结构化本店话术 / 禁忌 / 问答]
    D --> E{老板/店长触发资产沉淀?}
    E -->|沉淀为私有技能| F1[sys_agent_ops L2 确认卡 → 分配企微私域管家/获客官]
    E -->|沉淀为团队规范| F2[sys_memory L2 确认卡 → 写入团队话术与禁忌]
    E -->|补充标准问答| F3[sys_kb L2 确认卡 → 写入企业知识库]
    F1 & F2 & F3 --> G[自动反哺企微私域管家与全员对话]
```

**流程说明**：复用平台现有 `sys_agent_ops`、`sys_memory`、`sys_kb`、`sys_wecom`（只读复盘）工具与 L2 确认卡，**零新建物理表**即可形成“销冠经验 → 企业数字资产 → AI 客服与新人复用”的完整闭环（关联 FR-03、BR-05）。

### BF-03：官方数字员工与通用技能种子平滑升级流程

**参与者与起止**：系统启动/运维执行种子脚本 → 逐项比对官方员工 Preset 与官方技能 → 仅升级未人工改写的系统种子，保护人工修改。

```mermaid
flowchart LR
    A[执行 seedOfficialAgentCapabilities] --> B{记录是否已存在?}
    B -->|不存在| C[插入新官方种子 v1 并发布]
    B -->|已存在| D{是否属于退役/隐藏项?}
    D -->|growth_trial| E[平滑软删退役]
    D -->|live_host / voice_outbound| F[仅系统未改写时置为停用/未上架]
    D -->|8 位正式员工或官方技能| G{当前生效版本是否仍为系统种子且未人工改写?}
    G -->|是且种子版本落后| H[自动生成并发布新种子版本 / 更新种子正文]
    G -->|已被管理端人工改写或软删| I[跳过覆盖并记录保护日志]
```

**流程说明**：升级过程严格幂等，可重复执行；对已被管理员手工修改、新建人工版本或主动软删的记录零覆盖，保障线上运营配置安全（关联 FR-06、BR-07）。

---

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 官方数字员工初始化、种子升级或运行时装配 System Prompt | 8 位正式数字员工规格（含 7 位精修员工 + `legal` 保留基础形态） | 按统一 **6 段式生产级提示词规范**（① 角色定位与经营使命 ② 核心工作流与工具纪律 ③ 零编造与合规红线 ④ 分级确认与权限边界 ⑤ 大白话去黑话与交付物规范 ⑥ 跨岗协作与资产反哺）重写 7 位核心实战员工的 `systemPrompt`、`description` 与 `delegationPrompt`；完成 `wecom_basic`→「企微私域管家」、`radar`→「全域拓客雷达」、`private_skill`→「AI 销冠教练」、`multi_store_brain`→「经营分析大脑」名称与定位更新；`legal` 保持现有基础形态不被破坏且保留被 `handoff` 能力。 | 7 位核心员工均具备完整 6 段式生产级提示词与清晰业务人设；对外文案与引导语全部去研发黑话。 | FR-02, FR-05 |
| FR-02 | 总管家委派（`delegate_to_agent`）或跨会话交接（`handoff_to_agent`）至任意官方专项数字员工执行 | 员工 `Preset` 岗位能力包装配清单（具体存储形态由技术设计选型）、`TenantContext`、`PlanCode`、操作人权限与 `systemPackRegistry` | 解除 `engine-prepare.ts` 仅允许 `orchestrator` 挂载 `systemPackRegistry` 的硬限制；支持官方专项员工按 §8.1 声明的岗位能力包清单挂载所属原生能力包；**对标注“只读”或“子能力”的能力包必须由 Runtime 剪枝层强制过滤写工具/非授权子工具**（不依赖提示词口头约束）；挂载前必须经 `pruneForContext` 执行套餐权益、操作人 RBAC 权限与只读模式剪枝；涉及写操作/外发工具继续强制走 `toolGovernanceRegistry` 的 L2/L3 HITL 审批流与自定义 A2UI 卡片构建器；同步将 `geo` 员工历史手写在 `allowedTools` 中的重复 `geo_*` 工具收口至 `sys_geo` 能力包单一真源。 | 8 位正式员工均能直接调用自身岗位所需的真实原生能力包（详见 §8.1 装配矩阵），并在同一工作台对话流中产出标准 A2UI 确认卡与结果卡；只读边界硬强制、越权或超套餐工具自动剪枝不可见/不可调用。 | FR-01, FR-07 |
| FR-03 | 商家在工作台或 `/agents` 触发「AI 销冠教练（`private_skill`）」执行销售赋能任务 | 成交/卡壳聊天截图或文本、928 私域盲区复盘数据、商品/门店知识库或新人对练指令 | 为 `private_skill` 装配 `sys_agent_ops`、`sys_memory`、`sys_kb`、`sys_lead`（只读）、`sys_wecom`（只读盲区/会话复盘）与 `sys_nav` 能力包，支持四大实战模式：① **话术萃取沉淀**（拆解破冰/挖需求/塑价值/促单并提炼标准模板）；② **异议攻防手册**（结合 928 私域高频盲区与流失抗拒点输出“先认同-再拆解-给方案”攻防卡）；③ **聊单救急复盘**（3 秒给出可直接复制的“下一句怎么回”与事后成单/丢单诊断）；④ **新人实战对练**（在同一工作台会话内支持连续多轮模拟对练：AI 扮演嫌贵/比价/犹豫的挑剔顾客，员工逐轮应答，AI 逐轮点评给分与纠偏，用户说“结束对练”后输出总评与短板总结；不破坏现有跨会话 `handoff_to_agent` 协议，具体同会话多轮驱动机制由技术设计选型）。萃取或演练沉淀出的好话术支持经 L2 确认卡一键写入企业私有技能（分配给企微私域管家/获客官）、团队话术规范或企业知识库。 | 老板/店长/销售零配置即可在同一工作台内完成话术萃取、救急与连续多轮对练，并经 L2 确认卡一键反哺企微私域与团队知识资产。 | FR-01, FR-02, FR-05 |
| FR-04 | 单店或多店商家向「经营分析大脑（`multi_store_brain`）」询问经营概况、渠道效果、趋势异常或周/月复盘 | 门店列表、908 经营概览、944 线索漏斗、934 GEO ROI、931 追爆 ROI、928 私域复盘数据 | 为 `multi_store_brain` 装配 `sys_overview`、`sys_lead`、`sys_geo`（ROI 只读）、`sys_viral`（ROI 只读）、`sys_wecom`（复盘只读）、`sys_store_team`（门店只读）、`sys_routine` 与 `sys_nav`；运行时按租户有效门店数自动适配：**单店租户**默认折叠“跨店对比”概念，聚焦单店核心漏斗体检、各渠道获客 ROI 对比、异常波动归因与可落地周/月复盘；**多店租户**自动解锁跨门店标杆与短板横向对比及最佳实践跨店复制建议。严禁编造无数据源的指标，无数据时明示“数据接入中”或引导先产生业务数据。 | 单店与多店老板均可直接获得基于真实数据的经营参谋报告与下一步行动建议，零违和感。 | FR-01, FR-02, FR-05 |
| FR-05 | 官方技能种子初始化或平滑升级 | 7 位核心精修员工对应的 **26 个通用生产级技能**（`legal` 原有 3 个技能保持不变，共 29 个有效官方技能） | 全面重写 7 位精修员工的通用官方技能（`title`、`summary`、`content`、`sampleOutputTitle`、`sampleOutputContent`、`starterPrompt`、`requiredTools` 声明），要求每项技能贴合中国中小企业口语场景、明确真实工具调用顺序与 L2/L3 审批节点、提供拿来即用的高质量示例产出与一键起手 Prompt；同时为各员工同步更新 `featuredSkillCodes` 与 `boundSkillCodes`。 | 商家在 `/agents` 与工作台看到的全部官方技能均为真实可执行的生产级招式，点击即可在工作台触发对应真实能力。 | FR-01, FR-03, FR-04, FR-06 |
| FR-06 | 执行 `seedOfficialAgentCapabilities` 或套餐商品目录平滑升级（服务启动、迁移脚本或运维命令） | 官方员工、官方技能与 4 个套餐 SKU 最新种子清单及数据库既有记录 | 建立 Zero-Overwrite 种子平滑升级机制：① 新增官方员工/技能按现行幂等逻辑创建并发布；② 对已存在的官方员工 Preset，仅当当前生效版本（最新 `PUBLISHED` 版本）的 `createdBy === SYSTEM_SEED_ACTOR_ID` 且不存在管理端人工创建的更高版本或人工软删记录，且种子版本/内容已变更时，自动创建并发布新种子版本（更新 `systemPrompt`、`allowedTools`、岗位能力包装配、`featuredSkillCodes`、`boundSkillCodes`、`delegateTargetCodes`、`handoffTargetCodes` 及 Preset 元信息 `name`/`description`/`delegationPrompt`）；③ 对已存在的官方技能，仅当记录仍由 `SYSTEM_SKILL_SEED_ACTOR_ID` 维护且未被管理端人工改写或软删、且内容已变更时，平滑更新技能正文与示例；④ 已被管理端人工改写或软删的记录一律跳过不覆盖，并输出结构化日志记录跳过/升级统计；⑤ 同步幂等刷新数据库 `catalog_skus` 中 4 个套餐 SKU（`TRIAL_PACK_990`/`PLAN_LITE`/`PLAN_PRO`/`PLAN_ENTERPRISE`）的 `payload.features`（全量 8 位正式员工）、`allowTempHire: false` 及描述文案（去除“按次临时雇佣”并统一“积分”口径），确保在役老租户实时生效。 | 老环境无缝升级到 907 精修版官方员工、技能与套餐 SKU；管理端所有人工定制 100% 受保护不被覆盖；重复执行严格幂等。 | FR-01, FR-05, FR-07, FR-08, FR-09 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-07 | 商家查询团队名录、订阅套餐详情、或总管家/专项员工运行时鉴权 | 租户当前 `PlanCode`（`TRIAL`/`LITE`/`PRO`/`ENTERPRISE`）与 DB `catalog_skus` 策略 | **原行为**：`TRIAL` 仅含 `orchestrator` + `growth_trial`，`LITE` 仅含 4 位员工并启用 `allowTempHire` 按次临时雇佣高阶员工，`PRO`/`ENTERPRISE` 才含全员；且 `catalog_skus` 表中持久化了旧的 `features` 与 `allowTempHire`。<br>**本次行为**：代码 `PLAN_CATALOG`、`DEFAULT_CATALOG_SKUS` 与数据库 `catalog_skus` 同步升级，四档套餐（`TRIAL`/`LITE`/`PRO`/`ENTERPRISE`）统一放开全部 **8 位正式数字员工**（`orchestrator`、`acquisition`、`geo`、`wecom_basic`、`radar`、`private_skill`、`multi_store_brain`、`legal`），所有套餐（含在役老租户）下 8 位员工均返回 `INCLUDED`；关闭 `allowTempHire` 并移除商家端及套餐描述中的“按次临时雇佣/未包含解锁”表述（同时将受影响套餐描述中的旧词“能量点”统一为“积分”）；商业化分档完全由 `PLAN_CATALOG` 中各业务域真实配额（`geo`/`viral`/`wecom`/`mapRadar`/`desktopAssetSync`）、自动化巡检、门店数上限与月赠积分承载。 | 任意新老套餐商家一进入即可使用全部 8 位正式数字员工，无按人头锁人与临时雇佣心智噪音；底层业务超限时由各业务域平滑给出配额/升级提示。 | FR-02, FR-06, FR-08 |
| FR-08 | 种子升级、套餐加载、代码编译与前后端渲染 | 既有 `growth_trial` 定义与历史数据 | **原行为**：`growth_trial` 作为体验版替身员工存在于种子、套餐目录、共享枚举、UI 图标/机甲画布与技能库中。<br>**本次行为**：彻底退役并删除 `growth_trial` 及其 3 个占位体验技能（`trial_lead_diagnosis`、`trial_viral_breakdown`、`trial_growth_preview`）；清理 `PLAN_CATALOG`、`DEFAULT_CATALOG_SKUS`、共享目录、前端展示、机甲图标与引导语中的 `growth_trial` 活跃引用；对已初始化数据库中残留的 `growth_trial` 预设及 3 个技能在种子升级时执行平滑软删退役；历史会话/审计回放遇到已退役 `agentCode` 时走宽容字符串与兜底展示名，不反序列化报错。 | 团队列表纯粹聚焦 8 位正式员工，零“替身体验员工”冗余；历史会话回放平滑降级不崩溃。 | FR-06, FR-07 |
| FR-09 | 商家访问 `/agents`、订阅页、工作台委派、或管理员查看官方员工列表 | `live_host`（数字人直播场控）与 `voice_outbound`（AI 外呼专员） | **原行为**：`live_host` 与 `voice_outbound` 在商家端团队列表、订阅套餐对比、总管家委派名单及 `ReachEntryPage` 中可见。<br>**本次行为**：执行**入口级隐藏**（保留底层表结构与业务代码不破坏）：① 从 `PLAN_CATALOG`、`DEFAULT_CATALOG_SKUS` 活跃员工列表、总管家 `delegateTargetCodes`/`handoffTargetCodes`、商家端团队名录、订阅套餐展示与 `ReachEntryPage` 中全面移除/隐藏 `live_host` 与 `voice_outbound`；② 种子升级时将未人工改写的 `live_host`、`voice_outbound` 预设状态置为停用/未上架（管理端列表保留可见且标记为停用，方便后续阶段重新启用），其对应 6 个占位技能同步置为未启用。 | 商家端任何入口均不出现直播场控与 AI 外呼占位功能；底层架构资产完整保留。 | FR-06, FR-07 |
| FR-10 | 商家访问侧边栏设置菜单、直访 `/settings/kyb`、触发旧弹窗/触达页、或触发站内深链 | 商家会话与 `kybStatus` 状态 | **原行为**：商家端设置栏展示「企业认证」（`/settings/kyb`），`ReachEntryPage`、`KybGateModal` 与 `merchant-session`（`openKybPrompt`）暴露认证入口与状态提示，深链白名单含 `settings_kyb`。<br>**本次行为**：执行**商家端入口级隐藏与主流程彻底解耦**（保留底层 KYB 数据库表、后端 KYB 服务、既有 `/kyb/verification-check` 探测接口及管理端 KYB 历史审核只读菜单不破坏）：① 商家端导航与设置菜单隐藏「企业认证」入口，全面移除前端业务流程中对 `KybGateModal` / `openKybPrompt` 的触发；② 商家直访 `/settings/kyb` 与无剩余有效入口的 `ReachEntryPage` 时自动重定向回工作台 `/`；③ 从 `MERCHANT_DEEP_LINK_REGISTRY`（及总管家 `sys_nav` 可见页面清单）移除 `settings_kyb` 防止 AI 吐出死链；④ 核查确认所有商家端主流程业务接口（含订阅购买/升级/工作台/内容/私域/地图）均无 `requireKyb` 阻断，未做 KYB 的中小微商家 100% 畅通使用全站核心能力。 | 商家端零 KYB 入口暴露、零弹窗打断、零死链、零主流程认证拦截；管理端可继续查阅历史 KYB 记录且既有探测测试不被破坏。 | FR-09 |

---

## 5. UI 视觉与交互（入口收口与文案刷新）

**设计依据与范围**：本期无新增独立业务页面、无新增抽屉/弹窗布局，严格沿用公用设计稿真源 [`docs/design/lingshu-design-v4.html`](../../../docs/design/lingshu-design-v4.html) 与 [`lingshu-ui-ux`](../../../.agents/skills/lingshu-ui-ux/SKILL.md) 视觉规范（零紫色、明亮科技蓝、白色画布、业务层仅写布局类、零原生表单控件、可读名称为主）。以下仅列既有页面的入口收口、名称文案与状态变更：

| 页面/模块 | 新增/变更 | 功能与交互说明 | 关联需求 |
|---|---|---|---|
| 商家端「数字员工团队」（`/agents` → `AgentsPresetsTab`） | 变更 | 仅展示 **8 位正式数字员工**（总管家 + 7 位专项员工），使用最新中文名称与业务定位文案；移除 `growth_trial`、`live_host`、`voice_outbound` 卡片；全套餐下所有员工均展示为可用状态（移除“按次雇佣”角标与锁态升级弹窗）；点击员工档案展示重写后的精选招式与起手 Prompt，点击一键带入总管家工作台。 | FR-01, FR-05, FR-07, FR-08, FR-09 |
| 商家端「订阅与积分」（`/settings/billing` 及套餐卡片组件） | 变更 | 四档套餐对比中统一体现「全员 8 位数字员工随时待命」（移除旧的按套餐区分员工人头数、移除 `live_host` / `voice_outbound` / `growth_trial` 文案、移除“按次临时雇佣”行），突出各档位在门店数、业务配额（GEO/追爆/企微/地图/素材同步）、自动巡检托管与月赠积分上的真实阶梯差异。 | FR-07, FR-08, FR-09 |
| 商家端「设置导航与 `/settings/kyb` 路由」（`routes.tsx` / `App.tsx`） | 变更 | 设置子菜单隐藏「企业认证」项；直访 `/settings/kyb` 自动重定向至 `/`（工作台）；移除主流程中触发 `KybGateModal` 的入口，避免未认证租户被弹窗打断。 | FR-10 |
| 商家端 `ReachEntryPage`（外呼/直播旧入口页，如仍有路由可达） | 变更 | 隐藏外呼/直播入口卡片与 KYB 状态栏；若该路由已无剩余有效触达入口，访问时重定向回 `/`（工作台）或 `/scrm`（私域中心），确保零空壳页与零死链。 | FR-09, FR-10 |
| 商家端「工作台对话流」（`/`） | 变更 | 当总管家委派或交接给专项员工执行工具时，步骤轨与卡片署名展示更新后的中文岗位名（如「AI 销冠教练」「企微私域管家」「全域拓客雷达」「经营分析大脑」）；无新增独立多员工聊天 Tab。 | FR-01, FR-02, FR-03 |
| 管理端「数字员工预设」与「企业认证审核」（`web-admin`） | 变更 | 官方预设列表同步反映 8 位正式员工最新名称与版本；`live_host`/`voice_outbound` 标记为停用/未上架且可随时由运营查看；`growth_trial` 软删后默认不展示；管理端 KYB 审核菜单保持保留（用于历史记录查验）。 | FR-06, FR-08, FR-09, FR-10 |

**状态与反馈**：
- **无权限 / 超套餐配额**：员工本身不再锁死，但当员工尝试调用超出当前套餐配额（如 `TRIAL` 已用完 1 次 GEO 首诊或企微处于沙箱态）或超出当前操作人 RBAC 权限（如 `store_operator` 尝试修改团队规范或建门店）的工具时，由现有能力包与审批门禁原位返回大白话说明与升级/联系老板指引，绝不暴露后端错误码或工具标识。
- **空数据 / 单店状态**：「经营分析大脑」在单店租户下自动隐藏跨店维度；在冷启动零数据时给出清晰的起步动作建议，不编造指标。

---

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **最小必要能力包与强制只读裁剪原则**：除总管家（`orchestrator`）保留全局编排与全量能力包按需调度外，其余 7 位专项员工仅挂载各自岗位明确声明的原生能力包清单；**凡在 §8.1 标注“只读”或“子能力”的能力包，必须由 Runtime 剪枝层强制过滤写工具与非授权子工具**，严禁仅靠提示词口头约束，也严禁向专项员工无差别开放全部 18 个能力包。 | FR-02 |
| BR-02 | **权限、套餐与 HITL 三重剪枝不可绕过**：专项员工挂载能力包后，必须与总管家经过完全一致的 `pruneForContext`（租户 `PlanCode` + 操作人 `ROLE_PERMISSIONS` + `unattendedReadOnlyMode`）与 `toolGovernanceRegistry`（L2/L3 审批、硬红线禁降级、最前置只读积分预检），严禁因委派/交接绕过任何安全或计费门禁。 | FR-02, FR-07 |
| BR-03 | **零编造与合规红线**：所有 8 位数字员工严禁编造门店价格、地址、营业时间、资质证书或经营数据；对外发布、群发、朋友圈、名片上线等高风险写动作必须先过合规检查并触发 L2/L3 交互确认卡，且不得在参数齐全时先用纯文字反问确认。 | FR-01, FR-02 |
| BR-04 | **大白话去黑话与零内部 ID 泄漏**：所有数字员工最终回复严禁输出内部数据库 ID（如 `agt_`、`kb_`、`usr_`、`lead_`）、工具标识名（如 `sys_wecom_*`、`open_desktop`）、英文裸枚举（如 `PENDING_APPROVAL`、`L2_INLINE_CONFIRM`）或研发术语（如 `Tokens`、`切片`、`向量`、`POI` 裸缩写）。 | FR-01, FR-05 |
| BR-05 | **AI 销冠教练反哺权限隔离**：`private_skill` 在执行话术萃取、救急、对练时所有门店角色（含 `store_operator` 销售）均可使用；但将沉淀结果写入企业私有技能（`sys_agent_ops`）、团队规范（`sys_memory`）或企业知识库（`sys_kb`）时，受现有 `agent.config.manage` / `kb.manage` 权限与 L2 确认卡约束，运营专员无权直接改写企业级资产时应给出“话术已整理好，可转发店长/老板一键沉淀”的温和提示。 | FR-03 |
| BR-06 | **单店/多店自适应规则**：`multi_store_brain`（经营分析大脑）调用门店查询发现租户仅 1 家有效门店时，自动以“门店经营分析”口径输出，禁止提及“多店对比/跨店排名/分店”；拥有 ≥2 家有效门店时自动开启跨店对比与标杆复制分析。 | FR-04 |
| BR-07 | **种子升级 Zero-Overwrite 铁律**：种子升级仅允许更新满足以下全部条件的既有记录：① Preset 最新 `PUBLISHED` 版本的 `createdBy === SYSTEM_SEED_ACTOR_ID` 且不存在任何非系统 `actor` 创建的草稿/已发布版本，且未被人工软删；② 官方技能的 `updatedBy`（或最近修改人）仍为 `SYSTEM_SKILL_SEED_ACTOR_ID` 且未被人工软删。任何经管理端人工改写过的员工或技能必须跳过并保留原状。 | FR-06 |
| BR-08 | **退役与隐藏兼容性规则**：`growth_trial` 活跃目录/种子/套餐/UI 彻底移除（老库平滑软删退役），历史会话与审计只读回放遇到已退役或未知 `agentCode` 时必须走宽容字符串与兜底显示名（如「历史体验员工」），严禁因枚举收紧导致反序列化崩溃；`live_host`/`voice_outbound` 与 KYB 入口隐藏均不得破坏既有数据库表结构、后端 `/kyb/verification-check` 既有探测路由或管理端历史 KYB 审核列表；所有受影响的前端路由与站内深链必须零死链。 | FR-08, FR-09, FR-10 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **多租户绝对隔离**：所有新增或调整的仓储/查询与种子升级逻辑严格遵守 `TenantTx` / `PlatformTx` 隔离规范与 `pnpm check:constraints`（30/30 + T1/T2 + U1–U8 全绿）。 | 全量单测、静态门禁与本地真机 PG + Redis 集成测试（零残留）。 |
| NFR-02 | **专项员工工具列表体量可控**：每位专项员工单次运行时实际注入模型的工具数量保持精简（通过按岗裁剪 + 按需包加载，避免单员工一次注入全量 18 个包导致上下文膨胀与工具误选）。 | 单元测试验证各员工 `pruneForContext` 后的工具数与白名单边界。 |
| NFR-03 | **种子升级幂等性**：连续执行 `seedOfficialAgentCapabilities` 两次及以上，第二次 `createdCount === 0` 且 `upgradedCount === 0`，不产生重复版本号或多余脏数据。 | 本地真机 PG 集成测试连续执行 2 次验证。 |
| NFR-04 | **前端可访问性与视觉合规**：所有涉及 `apps/web-merchant`、`apps/web-admin`、`packages/ui` 的改动通过 `lingshu-ui-ux` 核查及 `web-design-guidelines` 离线逐行审计（P0/P1 清零）。 | 编码自检与代码评审阶段执行离线审计并记录 `file:line`。 |

---

## 7. 范围与边界（Scope）

- **包含**：
  - 7 位核心实战数字员工的 6 段式生产级提示词重写与岗位重塑（FR-01），`legal` 保持基础形态不破坏。
  - Runtime 18 个原生能力包按岗声明式装配与权限/套餐/HITL 剪枝打通（FR-02）。
  - AI 销冠教练（`private_skill`）四步成交赋能、同工作台连续多轮对练与资产反哺闭环（FR-03）。
  - 经营分析大脑（`multi_store_brain`）单店/多店自适应分析能力（FR-04）。
  - 7 位精修员工对应的 26 个通用生产级官方技能重写（FR-05）。
  - 官方员工与官方技能的 Zero-Overwrite 种子平滑升级机制（FR-06）。
  - 全套餐放开全部 8 位正式员工编制与去 `TEMP_HIRE`（FR-07），彻底退役删除 `growth_trial`（FR-08）。
  - 入口级隐藏 `live_host`、`voice_outbound`（FR-09）与商家端 KYB 企业认证并解除主流程强拦截（FR-10）。
- **不包含**：
  - AI 法务官（`legal`）的合同审查/起草深度能力与独立法务工作台（归属 905 专项 Feature）。
  - 平台级 11 个官方知识库与八大一级行业专属技能沉淀（归属 906 专项 Feature）。
  - 官方轻量连接器模板（飞书/钉钉/企微 Webhook 等）与员工能力展示卡片重设计（归属 904 专项 Feature）。
  - 为每位专项员工新建独立聊天窗口/多员工聊天 Hub（已确认坚持单一总管家 Hub + 业务页嵌入 + 同工作台连续多轮协同）。
  - 物理删除 `live_host`、`voice_outbound` 或 KYB 的底层数据库表与后端服务代码（仅做入口级收口）。
- **依赖**：
  - 复用平台已交付的 18 个原生能力包（`apps/agent-worker/src/system-packs/`）、`toolGovernanceRegistry`、`PLAN_CATALOG` 四档业务域配额与 909/929 工作台 A2UI 卡片渲染底座。

---

## 8. 研发资源

### 8.1 8 位正式数字员工编制与 18 个原生能力包精准装配矩阵

> 所有 4 档套餐（`TRIAL` / `LITE` / `PRO` / `ENTERPRISE`）统一包含以下 8 位正式数字员工；`growth_trial` 退役删除；`live_host` / `voice_outbound` 入口级隐藏。

| `agentCode` | 对外名称 | 岗位分类 | 交互模式 | 模型策略 | 对话流合规自检 | 装配的原生能力包与只读/子能力边界 | 协作目标（`delegate` / `handoff`） |
|---|---|---|---|---|---|---|---|
| `orchestrator` | **AI 经营总管家** | `ORCHESTRATION` | `orchestrator_hub` | `chat.standard` | `OFF`（工具侧强闸门） | 全量 18 个能力包（沿用预载 + 按需 `system_pack_load` 机制） | `delegate`/`handoff`：其余 7 位正式员工 |
| `acquisition` | **获客官** | `CONTENT_GROWTH` | `orchestrator_delegated` | `chat.standard` | 默认开启 | `sys_viral`、`sys_assets`、`open_media`、`open_desktop`（站内搜爆款/单条深挖/图文发布）、`open_web`、`sys_compliance`、`sys_nav` | `handoff`：`legal`、`wecom_basic` |
| `geo` | **GEO 增长专员** | `CONTENT_GROWTH` | `orchestrator_delegated` | `chat.standard` | 默认开启 | `sys_geo`（统一收口，清理历史重复手写工具）、`sys_map`（POI 竞品雷达）、`sys_assets`、`open_desktop`（AI 搜店实测/图文发布）、`open_web`、`sys_compliance`、`sys_nav` | `handoff`：`legal`、`acquisition` |
| `wecom_basic` | **企微私域管家** | `CUSTOMER_FOLLOWUP` | `orchestrator_delegated` | `chat.fast` | 默认开启 | `sys_wecom`、`sys_lead`、`sys_assets`（强制只读选图）、`sys_kb`、`sys_compliance`、`sys_nav` | `handoff`：`private_skill`、`acquisition` |
| `radar` | **全域拓客雷达** | `CUSTOMER_FOLLOWUP` | `orchestrator_delegated` | `chat.standard` | `OFF`（内部研判，外发走工具闸门） | `sys_map`、`open_desktop`（公域评论巡检与预填）、`sys_lead`、`open_web`、`sys_compliance`、`sys_nav` | `handoff`：`wecom_basic`、`acquisition` |
| `private_skill` | **AI 销冠教练** | `SALES_CONVERSION` | `orchestrator_delegated`（支持同工作台连续多轮对练） | `chat.standard` | `OFF`（内部教练与对练，入库/外发走闸门） | `sys_agent_ops`（私有技能沉淀与分配）、`sys_memory`（团队规范沉淀）、`sys_kb`（知识库问答补充）、`sys_lead`（强制只读查单复盘）、`sys_wecom`（强制只读拉取 928 私域盲区复盘）、`sys_nav` | `handoff`：`wecom_basic`、`orchestrator` |
| `multi_store_brain` | **经营分析大脑** | `BUSINESS_ANALYTICS` | `orchestrator_delegated` | `chat.deep` | `OFF`（内部分析参谋） | `sys_overview`、`sys_lead`（强制只读漏斗/ROI）、`sys_geo`（强制只读 ROI）、`sys_viral`（强制只读 ROI）、`sys_wecom`（强制只读复盘）、`sys_store_team`（强制只读门店）、`sys_routine`、`sys_nav` | `handoff`：`acquisition`、`wecom_basic`、`geo` |
| `legal` | **AI 法务官** | `COMPLIANCE_RISK` | `orchestrator_delegated` | `chat.deep` | 默认开启 | 本期保持基础形态（`compliance_check` / `compliance_rewrite` + `sys_compliance`、`sys_nav`），深度法务工作台留待 905 | `handoff`：`acquisition`、`geo` |

> 注：所有员工均默认保留基础内置工具 `kb_search`、`read_attachment`、`skill_load`（按需含 `compliance_check` / `compliance_rewrite` / `connector_load` / `handoff_to_agent`）。表中标注“强制只读”或“子能力”的能力包，必须由 Runtime 剪枝层硬过滤非授权工具（BR-01），严禁仅靠提示词约束。

### 8.2 统一 6 段式生产级提示词结构规范

7 位核心精修员工的 `systemPrompt` 必须严格遵循以下 6 段式结构（中文撰写，精炼高密度、无空话套话）：

1. **【角色定位与经营使命】**：明确“你是畅营家 XX”，服务中国中小企业老板/店长/运营，一句话说清核心商业价值与目标。
2. **【核心工作流与工具纪律】**：明确遇到典型诉求时先查哪些真实数据/素材/知识库、再调用哪个原生能力包工具，**严禁不查事实直接瞎编或空泛写方案**。
3. **【业务红线与零编造原则】**：严禁编造门店价格、优惠、资质、地址或统计数据；严格遵守《广告法》与社媒/企微平台防封防打扰规范；无数据时诚实告知并给一步补齐路径。
4. **【分级确认与权限边界】**：L2/L3 写操作、对外发布、群发或沉淀企业资产时，参数齐全直接调工具弹出交互审批卡，不要先文字追问确认；遇到无权限或超出套餐配额时，用大白话给出原因与联系老板/升级建议。
5. **【表达风格与去黑话规范】**：说中小企业老板听得懂的人话，结论先行、直接给可复制/一键执行的交付物；严禁输出内部 ID、工具标识、英文裸枚举、Tokens/切片/向量等研发术语。
6. **【跨岗协作与资产反哺】**：明确何时把高风险文案/合同转交 AI 法务官、何时把高意向线索交接给企微私域管家、何时引导老板将好经验沉淀进企业知识库或私有技能。

### 8.3 26 个重写通用生产级技能清单（7 位精修员工）

| 归属员工 | `skillCode` | 技能标题 | 绑定核心能力/场景 | 中小企业赋能目标 |
|---|---|---|---|---|
| `orchestrator`（3） | `orch_goal_breakdown` | 经营目标拆解 | `sys_overview` + `sys_lead` + 多岗委派 | 把老板一句营收/新客目标拆成可落地周计划并派给对应员工 |
| `orchestrator` | `orch_cross_role_dispatch` | 跨岗活动闭环编排 | 规划白板 + 委派获客/法务/私域 | 一键串联“出稿 → 合规审核 → 企微承接话术”全链路 |
| `orchestrator` | `orch_daily_briefing` | 1 分钟老板早晚报 | `sys_overview` + `sys_approval` + `sys_routine` | 1 分钟看完今日线索、待拍板审批与异常预警，支持设定时简报 |
| `acquisition`（4） | `acq_viral_clone` | 同城爆款拆解仿写 | `open_desktop`/`open_web` + `sys_viral` + `sys_assets` | 搜同城高互动爆款并结合本店实拍素材直接改出多平台成稿 |
| `acquisition` | `acq_campaign_plan` | 门店引流活动策划 | `sys_assets` + `sys_compliance` + `sys_viral` | 按工作日错峰/节假日设计低门槛钩子品与线上线下核销方案 |
| `acquisition` | `acq_promo_copy` | 多平台合规种草稿 | `sys_assets` + `open_media` + `sys_compliance` | 结合实拍图一键生成小红书/抖音/朋友圈合规配图种草稿 |
| `acquisition` | `acq_invite_script` | 私信与老客邀约短句 | `kb_search` + `sys_compliance` | 60 字内高回复率短话术，结尾带二选一时间推进到店 |
| `geo`（5） | `geo_ai_diagnosis` | AI 搜店首诊与竞品拆解 | `sys_geo` + `open_desktop` | 实测豆包/DeepSeek/元宝提及率并一体生成预览名片页 |
| `geo` | `geo_anchor_page_architect` | 官方品牌名片页保鲜 | `sys_geo` + `sys_assets` + `sys_compliance` | 零编造沉淀门店事实锚点并经审批上线 |
| `geo` | `geo_syndicate_content_writer` | 高权重信源合规寄生稿 | `sys_geo` + `open_desktop` + `sys_compliance` | 针对失分词产出知乎/公众号/百家号客观对比稿并一键派发 |
| `geo` | `geo_intent_keyword_strategy` | 买单意图词规划与换词 | `sys_geo`（ROI 漏斗） | 筛选高转化买单词，淘汰高曝光零线索的虚荣词 |
| `geo` | `geo_poi_consistency_audit` | 门店 4 平台信息体检 | `sys_geo` + `sys_map` | 核查高德/百度/点评/抖音信息偏差并给一键复制整改包 |
| `wecom_basic`（4） | `wecom_consult_reply` | 微信客服 24h 接待优化 | `sys_wecom` + `sys_kb` + `sys_assets` | 优化客服接待话术、实拍图召回与转人工关键词防漏客 |
| `wecom_basic` | `wecom_channel_code_setup` | 获客活码与欢迎语搭建 | `sys_wecom` + `sys_compliance` | 一步生成分渠道好友活码/客户群活码与高通过率欢迎语 |
| `wecom_basic` | `wecom_silence_wakeup` | 沉默老客分梯队唤醒 | `sys_wecom` + `sys_lead` + `sys_compliance` | 针对 3/7/15 天未回复客户按顾虑分组起草低打扰唤醒群发 |
| `wecom_basic` | `wecom_moments_nurture` | 合规朋友圈养熟排期 | `sys_wecom` + `sys_assets` + `sys_compliance` | 挑选本店实拍素材起草真实不硬广的企微朋友圈并派发员工确认 |
| `radar`（3） | `radar_comment_mining` | 公域评论区高意向挖客 | `open_desktop`（评论巡检）+ `sys_lead` | 扫描抖音/小红书/视频号/知乎评论区，筛出问价问地址客户与防吞评回复 |
| `radar` | `radar_map_prospecting` | 官方地图精准找客扫街 | `sys_map` + `sys_lead` | 按城市/商圈/行业拉取真实商户线索、防撞单入池与生成破冰话术 |
| `radar` | `radar_competitor_scout` | 周边同行弱点雷达 | `sys_map`（POI 雷达）+ `open_web` | 摸底周边 3~5 公里竞品评分与差评痛点，反哺本店差异化获客切入点 |
| `private_skill`（4） | `sales_script_extract` | 销冠话术萃取沉淀 | `sys_agent_ops` + `sys_kb` + `sys_memory` | 从老板/销冠成交聊天中萃取破冰/挖需求/报价/促单模板，一键沉淀为企业技能反哺企微 |
| `private_skill` | `sales_objection_playbook` | 本店异议攻防手册 | `sys_wecom`（928 盲区）+ `sys_kb` + `sys_memory` | 结合私域真实流失抗拒点生成“先认同-再拆解-给方案”攻防卡并沉淀进知识库 |
| `private_skill` | `sales_chat_rescue` | 聊单救急与成败复盘 | `sys_lead` + `kb_search` + `sys_memory` | 粘贴卡壳聊天 3 秒给“下一句怎么回”（3 种风格），事后对比成单/丢单定位卡点 |
| `private_skill` | `sales_newbie_roleplay` | 新人实战模拟对练 | 同工作台连续多轮对练 + `sys_kb` | AI 扮演嫌贵/比价/犹豫的挑剔顾客与新员工多轮实战演练，逐轮打分纠偏并汇总短板 |
| `multi_store_brain`（3） | `bi_business_health_check` | 经营体检与渠道对比 | `sys_overview` + `sys_lead` + `sys_geo`/`sys_viral`/`sys_wecom` | 单店查各渠道转化漏斗与投产比；多店自动对比各门店标杆与短板 |
| `multi_store_brain` | `bi_trend_anomaly_alert` | 客流与线索异常归因 | `sys_overview` + `sys_lead` + `sys_routine` | 识别近 7/30 天咨询/到店异常下滑并定位原因，支持设 0 积分阈值预警 |
| `multi_store_brain` | `bi_periodic_review` | 周度/月度经营复盘 | 全域只读数据 + `sys_routine` | 输出“目标达成—亮点—短板—下周 Top 3 动作”经营简报并明确落到对应员工 |

> 注：`legal`（AI 法务官）保留既有 3 个技能（`legal_copy_audit`、`legal_contract_review`、`legal_safe_rewrite`），本期不展开，留待 905 专项升级。

### 8.4 最终文案（关键变更）

| 文案 ID | 位置/触发状态 | 最终文字 | 变量与格式规则 |
|---|---|---|---|
| COPY-01 | `wecom_basic` 名称与简介 | 名称：`企微私域管家`<br>简介：`承接微信客服 24 小时咨询、获客活码、客户群、沉默唤醒与朋友圈养熟` | 全端统一称呼，替换旧「企微基础客服」 |
| COPY-02 | `radar` 名称与简介 | 名称：`全域拓客雷达`<br>简介：`扫描公域评论区高意向留言与官方地图商机，摸底周边同行并一键入线索池` | 全端统一称呼，替换旧「评论截流雷达」 |
| COPY-03 | `private_skill` 名称与简介 | 名称：`AI 销冠教练`<br>简介：`萃取本店销冠成交话术、沉淀异议攻防手册、聊单 3 秒救急与新人实战对练` | 全端统一称呼，替换旧「销冠私有技能专员」 |
| COPY-04 | `multi_store_brain` 名称与简介 | 名称：`经营分析大脑`<br>简介：`实时体检门店线索漏斗与渠道转化，定位异常波动，多店自动对比标杆短板` | 全端统一称呼，替换旧「多店经营大脑」 |
| COPY-05 | 专项员工默认引导语（`delegationPrompt`） | `wecom_basic`：`帮我安排企微私域管家，处理一下私域接待、活码或老客唤醒：`<br>`radar`：`帮我安排全域拓客雷达，找一批高意向评论客户或周边地图商机：`<br>`private_skill`：`帮我安排 AI 销冠教练，帮我萃取话术、做聊单救急或开始新人对练：`<br>`multi_store_brain`：`帮我安排经营分析大脑，体检一下近期门店线索转化与经营情况：` | 用于 `/agents` 卡片一键带入工作台 |
| COPY-06 | 订阅页数字员工权益说明 | `全员 8 位专业数字员工随时待命` | 替换旧“按套餐解锁 N 位员工 / 按次临时雇佣”表述 |

---

## 9. 验收标准（Acceptance Criteria）

### AC-01：7 位核心员工 6 段式提示词与岗位重塑就绪

**关联**：FR-01, BR-03, BR-04

- **Given**：系统完成 907 官方种子初始化或升级。
- **When**：查询 `orchestrator`、`acquisition`、`geo`、`wecom_basic`、`radar`、`private_skill`、`multi_store_brain` 的生效版本与元信息。
- **Then**：7 位员工均包含完整 6 段式生产级中文提示词（角色使命、工具纪律、零编造合规、分级确认、去黑话、跨岗反哺）；4 位更名员工的 `name`、`description`、`delegationPrompt` 与 §8.4 完全一致；`legal` 保持原有基础形态与可用状态。
- **验证方式**：单元测试 + 本地真机 PG 种子集成测试校验字段与提示词结构断言。

### AC-02：18 个原生能力包按岗声明式装配与权限/套餐/HITL 剪枝

**关联**：FR-02, BR-01, BR-02, NFR-02

- **Given**：商家在总管家工作台发起需要委派或交接给专项员工的任务（如委派 `acquisition` 查素材库并追爆、委派 `radar` 搜地图商机、委派 `wecom_basic` 起草沉默唤醒）。
- **When**：Runtime 进入 `engine-prepare` 准备专项员工运行上下文并执行工具。
- **Then**：专项员工仅挂载 §8.1 声明的岗位专属能力包（不泄露其他岗位能力包）；`store_operator` 调用需 `agent.config.manage`/`content.publish` 的写工具时被剪枝或拦截；`TRIAL` 租户调用超配额工具时触发业务域配额提示；L2/L3 写工具正常在工作台吐出对应自定义 A2UI 确认卡并可审批执行。
- **验证方式**：`agent-runtime` & `agent-worker` 单元测试 + 本地真机 PG + Redis 集成测试（覆盖至少 3 个专项员工跨角色/跨套餐剪枝与 L2 卡片产出）。

### AC-03：AI 销冠教练四步赋能与资产反哺闭环

**关联**：FR-03, FR-05, BR-05

- **Given**：老板/店长与运营专员分别在工作台触发「AI 销冠教练（`private_skill`）」。
- **When**：① 老板输入一段成交聊天要求萃取并沉淀为企业私有技能分配给企微私域管家；② 老板要求结合私域盲区生成异议攻防手册；③ 销售输入卡壳聊天求救急并开启“新人实战对练”。
- **Then**：① 老板侧成功触发 `sys_agent_ops` / `sys_memory` / `sys_kb` 的 L2 确认卡，确认后真实写入对应企业资产并分配生效；② 可只读拉取 928 私域盲区作为攻防素材（且 `private_skill` 对 `sys_wecom`/`sys_lead` 的写工具已被 Runtime 强制过滤不可调用）；③ 新人实战对练在同一工作台内可连续多轮对话演练并逐轮给分纠偏，说“结束对练”后输出总评与短板总结；④ 运营专员无写权限时仅获得文本话术并收到“可转发店长/老板一键沉淀”的温和提示，不越权写库。
- **验证方式**：`agent-worker` 集成测试（含权限正反例）+ 人工工作台对话走查。

### AC-04：经营分析大脑单店/多店自适应

**关联**：FR-04, BR-06

- **Given**：存在单店租户（1 家有效门店）与多店租户（≥2 家有效门店）。
- **When**：分别向「经营分析大脑（`multi_store_brain`）」请求经营体检与周度复盘。
- **Then**：单店租户自动基于真实只读数据输出单店漏斗与渠道转化复盘，回复中不出现“跨店对比/分店排名”冗余内容；多店租户自动解锁跨门店横向对比与标杆复制建议；无数据时诚实提示而不编造数字。
- **验证方式**：`agent-worker` 单测/集成测试（构造单店与多店 Fixture 断言工具调用与提示词约束）。

### AC-05：26 个通用生产级官方技能重写到位

**关联**：FR-05, BR-04

- **Given**：系统执行官方技能种子初始化/升级。
- **When**：查询 `PLATFORM` 官方技能库及各员工 `featuredSkillCodes`/`boundSkillCodes`。
- **Then**：7 位精修员工对应的 26 个技能（加上 `legal` 保留的 3 个，共 29 个启用态官方技能）全部就位，每个技能均含非空的 `summary`、`content`、`sampleOutputTitle`、`sampleOutputContent`、`starterPrompt`，且无研发黑话或未实现连接器占位。
- **验证方式**：本地真机 PG 集成测试全量扫描断言。

### AC-06：种子平滑升级 Zero-Overwrite 与严格幂等

**关联**：FR-06, BR-07, NFR-03

- **Given**：本地真机 PG 中已存在旧版官方种子，且人为通过管理端身份修改了其中 1 位官方员工的提示词（新建人工版本）与 1 个官方技能的正文，并软删了 1 个官方技能。
- **When**：连续执行 2 次 `seedOfficialAgentCapabilities`。
- **Then**：第 1 次执行后，其余未人工改写的官方员工与技能全部平滑升级为 907 新版，而被人工修改或软删的记录 100% 保持原状未被覆盖；第 2 次执行返回新增 0、升级 0，无重复版本产生。
- **验证方式**：本地真机 PG 集成测试（执行后彻底清理测试数据，零残留）。

### AC-07：全套餐放开 8 位正式员工（含在役老租户 DB SKU 同步）与 `growth_trial` 彻底退役

**关联**：FR-06, FR-07, FR-08, BR-08

- **Given**：本地真机 PG 中存在已初始化的旧版 `catalog_skus` 与 `TRIAL`、`LITE`、`PRO`、`ENTERPRISE` 四档在役租户。
- **When**：执行平滑升级后，分别以四档套餐登录商家端访问 `/agents`、`/settings/billing`，并调用 `GET /api/v1/merchant/agent/presets` 与 `checkAgentAccess()`。
- **Then**：DB `catalog_skus` 4 个套餐 SKU 的 `payload.features` 已刷新为全部 8 位正式员工且 `allowTempHire === false`、描述已去除“按次临时雇佣”与“能量点”；四档在役租户下 8 位正式员工均返回 `INCLUDED`，无 `TEMP_HIRE_ALLOWED` 或锁定拦截；`growth_trial` 及其 3 个旧技能在代码活跃配置中已清除，老库中已软删退役；历史包含 `growth_trial` 的会话记录仍可正常打开回放不崩溃。
- **验证方式**：`billing` / `api` 单测 + 本地真机 PG 集成测试（构造老库 SKU Fixture 验证刷新生效）+ 前端单测。

### AC-08：`live_host`、`voice_outbound` 与商家端 KYB 入口收口零死链

**关联**：FR-09, FR-10, BR-08

- **Given**：未完成企业认证（`kybStatus !== 'APPROVED'`）的普通商家登录商家端。
- **When**：浏览全站导航、设置菜单、订阅页、团队页，直接访问 `/settings/kyb` 与 `ReachEntryPage`，并在工作台及核心业务页触发主流程操作。
- **Then**：商家端任何菜单、弹窗与卡片均不出现「数字人直播场控」「AI 外呼专员」「企业认证」入口与 `KybGateModal` 触发；直访 `/settings/kyb` 与 `ReachEntryPage` 自动重定向至 `/`；总管家 `sys_nav` 不吐出 `settings_kyb` 深链；主流程接口不因未做 KYB 报 403/拦截；管理端仍可正常查看已停用的 `live_host`/`voice_outbound` 预设及历史 KYB 审核记录，且后端 `/kyb/verification-check` 既有探测测试保持通过。
- **验证方式**：后端集成测试（含未认证租户调用主流程路由 + 保留 `/kyb/verification-check` 回归）+ 前端路由与组件单测 + 静态死链检索。

### AC-09：工程红线与 UI 双门禁全绿

**关联**：NFR-01, NFR-04

- **Given**：907 全部代码与前端文案/路由收口实现完毕。
- **When**：执行 `pnpm check:constraints`、受影响包 `typecheck` 与单测，并对所有修改的前端/UI 文件执行 `web-design-guidelines`（`.agents/skills/web-design-guidelines/references/command.md`）离线逐行审计。
- **Then**：`pnpm check:constraints`（30/30 + T1/T2 + U1–U8）全绿；`web-design-guidelines` 离线审计 P0/P1 清零；真机 PG + Redis 集成测试全绿且零测试脏数据残留。
- **验证方式**：CI/本地命令输出 + 审计记录。

---

## 待确认事项

无（5 项核心产品与商业化决策均已于 2026-12-29 讨论确认并合入正文）。

## 变更记录

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-29 | 初稿定稿：结合中国中小企业赋能思想完成 8 位正式员工重塑、18 个能力包按岗装配、AI 销冠教练闭环、全套餐放开并退役 `growth_trial`、入口收口及种子平滑升级规格定义。 | 全文（FR-01~FR-10, AC-01~AC-09） |
| 2026-12-29 | 对照代码库首轮审查修订（R-01~R-06）：补充 DB `catalog_skus` 同步刷新与“积分”口径统一、修正销冠多轮对练与跨会话 `handoff_to_agent` 边界、明确 Runtime 强制只读裁剪与 `geo` 工具收口、精确化 KYB 前后端收口范围及 `growth_trial` 历史回放宽容降级规则。 | BF-01, BF-02, FR-02, FR-03, FR-06~FR-10, BR-01, BR-08, §8.1, §8.3, AC-03, AC-07, AC-08 |
