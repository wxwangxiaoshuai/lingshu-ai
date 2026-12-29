# PRD：平台级官方知识库与八大行业技能体系沉淀（906）

> 状态：已评审修订 | 负责人：wangxing | Profile：`standard` | 模板：[PRD.tmpl.md](../../_templates/PRD.tmpl.md)

[返回需求简报](../BRIEF.md)

---

## 1. 背景与目标（Why）

- **背景与痛点**：
  1. 平台已完成 976/910 官方行业库（`PLATFORM_SHARED`）的预览、挂载、按行业筛选与混合检索架构，并完成了 907 的 8 位正式数字员工与 29 个全行业通用技能（`PLATFORM` 层）精修；但当前仓库内官方知识库 Seed 为 **0 条**，各数字员工的 `kbPolicy.recommendedPlatformKbIds` 全为空，三层 Skill Plane 中的行业层（`INDUSTRY`）亦为 **0 条**。
  2. 新商家注册进入畅营家后，在尚未上传自有资料前处于“知识冷启动”状态：AI 回复缺乏 2025–2026 年中国市场监管与社媒平台最新合规红线（如误导性大小字、广告引证规范、划线价欺诈、预付卡与医美/教培禁区），也不具备行业专属的高频异议原话、买单意图词母库与复购周期节奏。
  3. 仅靠通用技能无法直击各行业独有的高转化卡点（如餐饮团购核销完不复购、美业怕推销与强周期护理、教培试听后 48 小时关单、家装交房挖客与 90 天陪伴、文旅 OTA 高佣转直订、企业服务“免费体检/试用激活防沉默”）。
- **核心目标**：
  1. 沉淀 **11 个“去水高密度”平台级官方知识库**（**3 个跨行业通用底盘库 + 8 个一级行业官方知识包**，库内通过细分赛道专题文档与 `subIndustry` 元数据吃透全部 **19 个二级细分赛道**，并显式区分面向商家内部经营与面向外部顾客的受众元数据），完成幂等初始化、切片向量化索引及 8 位数字员工默认推荐绑定。
  2. 实现官方知识库 **“开箱即用”自动挂载**（新租户注册非阻塞自动挂载、存量租户离线批量补齐、切换企业主行业平滑同步，同时修复 `general` 租户目录可见性），严守 **“本企业自有知识 > 官方行业参考知识”**（RRF 与 Rerank 双阶段生效）、**“企微外客防内部方法论串台”** 与 **“仅老板手动卸载触发防回挂、系统切行业卸载切回可恢复”** 三大护栏。
  3. 按 **「行业精准截流 × 高信任破冰关单 × 周期复购/大单放大」** 三段式商业闭环，沉淀 **8 大一级行业 × 3 个王牌 SOP = 24 个 `INDUSTRY` 层行业精选技能**，联动畅营家真实原生能力包并支持 **7 位专项数字员工按租户行业自动换装**（叠加在 29 个 `PLATFORM` 通用基座之上，全行业不丢失 GEO/追爆/企微/地图等任何全量能力，且运行期与员工档案页 100% 同源）。
  4. 建立官方知识库与行业技能的 **Zero-Overwrite + 内容哈希版本检测** 幂等升级机制，确保平台持续迭代法规与话术时不覆盖管理端人工手工修订的内容。
- **成功指标**：
  - 11 个官方知识库 100% 处于 `PUBLISHED` 且切片/向量索引就绪，新租户注册完成后 100% 自动生效「3 个通用库 + 1 个所属行业库」（不因官方库未就绪阻断注册）。
  - 8 大行业 × 3 = 24 个 `INDUSTRY` 技能 100% 启用，切换租户行业后总管家、对应专项数字员工与员工档案页即时同步匹配行业的「行业精选」技能。
  - 以 **畅营家自身（`b2b_service / b2b_saas`）**、**本地餐饮（`local_food`）**、**美业口腔（`beauty_health / dental`）** 3 个样板场景跑通真实检索与员工对话验证：自有价目表在 Rerank 后仍绝对优先于官方库、企微外部客服绝不召回内部攻略/法规长文、行业高频异议与 2026 合规红线召回准确、行业技能可正常联动原生工具链。

---

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 新注册商家老板（`tenant_owner`） | 完成注册并选择主行业（含本地餐饮、美业丽人、企业服务、其他行业等全部 8 大类） | 作为刚注册的中小企业老板，我希望无需手动配置就能直接让数字员工懂本行业的合规红线、客户异议话术和买单词，以便第一天就能产出可落地的获客内容与回复 | FR-01, FR-02, FR-03, FR-06 |
| US-02 | 商家老板（`tenant_owner`） | 在知识库「官方行业库」页查看或管理本行业与通用官方库 | 作为企业老板，我希望在官方行业库目录中看到全部 3 个通用库与本主行业库（包括选择「其他行业」时也能看到对应综合库），可先预览内容、按需卸载不需要的官方库或随时重新挂载，且我手动卸载后系统绝不擅自挂回来 | FR-03, FR-09 |
| US-03 | 商家老板（`tenant_owner`） | 在企业设置中切换企业主行业（含误切后切回原行业，如 `local_food` → `b2b_service` → `local_food`） | 作为切换了行业归属的老板，我希望系统自动替换默认挂载的旧行业官方库并立刻为 8 位数字员工换上新行业的精选技能；若我不小心切错又切回原行业，系统也能正常恢复原行业官方库，同时继续尊重我此前手动卸载过的库 | FR-03, FR-05, FR-06, FR-09 |
| US-04 | 门店老板 / 店长 / 运营 | 在总管家工作台、专项数字员工或企微 24h 客服中干活 | 作为一线运营或店长，我希望在使用 GEO、追爆、企微、地图等全量功能时，既保留全部通用技能，又能在对应专项员工及其能力档案页直接看到本行业独有的高转化 SOP 技能；且 AI 永远优先遵守本店自有价目与规则，企微对外客服绝不把内部经营攻略背给顾客听 | FR-04, FR-05, FR-07, FR-10 |
| US-05 | 平台运营管理员（`platform_admin`） | 系统发版升级官方知识库法规或新增行业话术 | 作为平台管理员，我希望重复执行初始化脚本完全幂等；对纯系统托管的官方库/行业技能按内容哈希平滑更新，而我在管理端手工修改或停用的内容绝对不被覆盖 | FR-08, FR-11 |

---

## 3. 总体业务流程

### BF-01：官方知识库与行业技能冷启动与 Zero-Overwrite 升级

**参与者与起止**：平台初始化/升级流程触发，覆盖 11 个官方知识库（文档 + 标准 Q&A）与 24 个 `INDUSTRY` 技能，直至索引可用且数字员工默认绑定同步完成。

```mermaid
flowchart LR
    A["触发平台 Seed / 升级任务"] --> B["扫描 11 个官方库与 24 个行业技能清单"]
    B --> C{"库或技能是否已存在?"}
    C -->|"不存在"| D["按稳定 ID 创建 PUBLISHED 官方库 / 启用态行业技能"]
    C -->|"已存在"| E{"是否纯系统托管且未被人工改写?"}
    E -->|"人工已修改/停用/软删"| F["100% 跳过不覆盖 (Zero-Overwrite)"]
    E -->|"纯系统托管"| G{"内容哈希或元数据是否有变化?"}
    G -->|"无变化"| H["幂等跳过"]
    G -->|"有变化"| I["增量更新文档/Q&A/技能定义并重算索引"]
    D --> J["触发切片 + 中文分词 + 向量化入库"]
    I --> J
    J --> K["同步更新 8 位数字员工 recommendedPlatformKbIds"]
```

**流程说明**：官方知识库内容与技能定义以代码仓库结构化资产为单一真源；首次初始化与版本迭代均走同一条幂等管线，保证重复执行零重复文档、零脏向量、不覆盖人工编辑（关联 FR-01、FR-02、FR-08、BR-01、BR-08）。

### BF-02：租户官方知识库自动挂载与行业切换同步

**参与者与起止**：新租户注册、存量租户离线批量补齐或老板修改企业主行业时触发，自动维护 `kb_tenant_mounts` 挂载关系并严格区分卸载来源。

```mermaid
flowchart TD
    A["租户注册 / 修改主行业 / 存量离线批量补齐"] --> B["定位目标官方库: 3 通用底盘库 + 1 当前主行业库"]
    B --> C{"目标库是否存在且为 PUBLISHED 态?"}
    C -->|"否 (环境未初始化)"| D["静默跳过, 绝不阻断注册或主流程"]
    C -->|"是"| E{"该库是否存在老板手动卸载抑制标记?"}
    E -->|"曾由老板手动卸载"| F["尊重老板意愿, 严禁自动回挂"]
    E -->|"无手动卸载抑制 (含未挂载或仅系统切行业卸载)"| G["自动写入系统挂载记录"]
    E -->|"已处于活跃挂载态"| H["保持现状幂等跳过"]
    A --> I{"是否为主行业切换场景?"}
    I -->|"是"| J["仅卸载旧行业由系统自动挂载的官方库 (标记为系统切行业卸载, 不触发防回挂)"]
    I -->|"否"| K["结束"]
    J --> K
```

**流程说明**：新租户第一天即具备“3 通用 + 1 行业”完整知识底座；老板手动卸载产生防回挂抑制，而系统因切换主行业执行的自动卸载不产生防回挂抑制，保障 `A → B → A` 误切回原行业时原行业官方库可正常自动恢复（关联 FR-03、FR-09、BR-02、BR-03）。

### BF-03：运行期知识检索分层优先级、外客防串台与专项员工自动换装

**参与者与起止**：商家在工作台对话、企微 24h 客服接待、企微侧边栏或知识库试问发起请求时，运行期动态加载当前租户行业对应的技能目录与知识库范围。

```mermaid
flowchart LR
    A["商家对话 / 企微客服 / 试问"] --> B["读取租户主行业与细分赛道"]
    B --> C["技能层合并: PLATFORM(29) + 匹配 INDUSTRY(3) + TENANT"]
    C --> D{"调用角色类型?"}
    D -->|"总管家 (orchestrator)"| E["放行全部可见技能"]
    D -->|"7 位专项员工"| F["放行通用白名单 ∪ 适用本岗的行业技能 ∪ 归属私有技能"]
    B --> G["知识库检索范围解析: 自有库 + 已挂载官方库"]
    G --> H{"调用来源与 kbPolicy 模式?"}
    H -->|"kbPolicy = NONE"| I["跳过检索"]
    H -->|"wecom_cs (外部真实顾客)"| J["仅检索自有库 + 显式标记 customer_facing 的标准问答"]
    H -->|"内部 Agent / 沙箱 (ALL 或 SCOPED)"| K["ALL 全查 / SCOPED 查推荐范围 ∪ 已挂载同行业官方库"]
    J --> L["RRF + Rerank 双阶段排序: 门店专属 > 品牌通用 > 官方参考"]
    K --> L
```

**流程说明**：保证全行业保留 29 个通用技能与全量前端能力不断层，7 位专项员工按租户行业自动装备本行业王牌 SOP 与同行业官方知识包，外部微信客服严防内部经营攻略串台，且门店自有事实在精排后依然绝对优先于官方参考口径（关联 FR-04、FR-05、FR-06、FR-07、FR-10、BR-04、BR-05、BR-06）。

---

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 平台初始化或执行官方知识库 Seed/同步任务 | 仓库内 11 个官方知识库结构化资产（3 个跨行业通用底盘库 + 8 个一级行业官方知识包） | 为每个官方库以确定性稳定 ID 在平台租户下创建 `PLATFORM_SHARED` 知识库（状态 `PUBLISHED`），每库沉淀 **4~6 篇结构化核心文档**（`PLAIN_TEXT` Markdown）与 **1 组 10~15 条高频标准问答集**（`QA_SET`）；其中 8 个行业库 `bizScope` 统一为 `general`，按共性文档 + 细分赛道专题文档组织并写入 `subIndustry` 元数据，同时为全部文档与 `QA_SET` 标注受众元数据（`audience`: `internal_ops` 或 `customer_facing`），完成切片、分词与向量化就绪 | 11 个官方知识库全部可被预览、挂载与混合检索，文档数、切片数、元数据与向量状态一致 | FR-02, FR-07, FR-08 |
| FR-02 | 官方知识库完成初始化后，同步官方数字员工默认配置 | 3 个通用底盘库的稳定 ID 与 8 位正式数字员工预设配置 | 按岗位职责为 8 位正式数字员工（保留 `orchestrator` 为 `mode=ALL`）写入 `kbPolicy.recommendedPlatformKbIds`：7 位专项员工分别绑定对应跨行业通用底盘库，且沿用 907 四重 Zero-Overwrite 保护机制平滑升级官方 Preset 版本 | 8 位正式数字员工不再出现 `recommendedPlatformKbIds` 全空，能力档案与运行期检索均正确识别默认推荐官方库 | FR-01, FR-07 |
| FR-03 | ① 新租户完成注册（`POST /api/v1/merchant/auth/register`）；② 运维/升级执行存量租户离线批量补齐任务；③ 老板修改企业主行业（`PATCH /api/v1/merchant/tenant/profile`） | 租户 ID、企业当前主行业（及变更前旧主行业） | ① 自动为租户挂载「3 个通用底盘库 + 1 个匹配当前主行业的官方库」（仅挂载 `PUBLISHED` 态库）；若当前环境官方库尚未初始化完成，**静默跳过、绝不阻断租户注册或资料保存**；② 存量租户补齐走离线幂等批量同步入口（单次查询平台官方库清单后按批处理，禁逐租户 N+1）；③ 若某库存在该租户的「老板手动卸载抑制标记」则跳过不回挂；④ 切换主行业时，仅卸载旧行业由系统自动挂载的库（标记为系统切行业卸载，不产生防回挂抑制），保留 3 个通用底盘库，并挂载新行业库 | 新租户开箱即用具备 3+1 官方知识底座；注册链路零阻塞；切换行业及误切回原行业均平滑同步且不破坏老板手动卸载意愿 | FR-01, FR-09 |
| FR-04 | 平台初始化或执行官方技能 Seed/同步任务 | 仓库内 8 大一级行业 × 3 = 24 个 `INDUSTRY` 层官方技能资产 | 在平台租户下幂等创建/平滑升级 24 条 `scope='INDUSTRY'`、`industryCode` 对应 8 大一级行业的生产级技能，每条技能包含：行业化执行步骤、合规前置检查指引、高质量行业样例输出、可直接发起的 `starterPrompt`、真实 `requiredSystemPacks`（零伪造外部连接器）、以及声明其适用专项岗位的 `targetAgentCodes` | 24 条行业精选技能入库并处于启用态，商家端「技能库」按当前租户行业展示带「行业精选」标签的 3 条专属技能 | FR-05, FR-06, FR-08 |
| FR-05 | 商家在工作台、数字员工档案页或专项员工对话中解析可用技能目录，或模型调用 `skill_load` 加载技能 | 租户上下文（含当前 `industry`）、目标数字员工 `agentCode`、员工白名单 `boundSkillCodes` 与租户私有归属 | 统一升级三层技能合并与员工作用域过滤（覆盖运行期 `DbSkillCatalogAdapter` 与 API 层数字员工档案服务）：总管家（`boundSkillCodes=null`）继续自动可见全部 `PLATFORM` + 匹配当前租户行业的 `INDUSTRY` + `TENANT` 技能；7 位专项数字员工自动放行「静态 `boundSkillCodes` ∪ 适用本岗（`targetAgentCodes` 命中当前 `agentCode`）且匹配当前租户行业的 `INDUSTRY` 技能 ∪ 归属本岗的 `TENANT` 私有技能」，同时继续严格拦截 `system_ops` 分类 | 不同行业的租户点进同一专项数字员工及其档案页时自动完成“行业换装”，运行期与界面 100% 同源，且 29 个通用技能 100% 保留不丢失 | FR-04, FR-06 |
| FR-06 | 商家在企业设置切换主行业，或调用商家端技能列表、数字员工列表与员工档案详情接口（`/api/v1/merchant/agents/:agentCode/dossier`） | 租户最新 `industry`、列表与档案查询请求 | ① `listTenantSkills(includeOfficial=true)`、员工档案 `dossierSkills` 与运行期 `DbSkillCatalogAdapter` 实时按租户最新 `industry` 返回匹配的 3 条 `INDUSTRY` 技能；② 员工档案 Tab 2 知识库列表的 `isRecommendedByPolicy` 同步与 `BR-04` 对齐（已挂载同行业官方库在 `SCOPED` 专项员工档案中亦标为默认推荐） | 切换行业后刷新工作台、技能库与数字员工档案即刻生效，页面展示与运行期完全一致 | FR-04, FR-05, FR-07 |
| FR-07 | 任意数字员工（含 `kbPolicy.mode='SCOPED'` 的专项员工）、企微 24h 客服及侧边栏帮回（`wecom_cs`）或沙箱发起检索 | 检索词、租户上下文（含 `industry`/`subIndustry`/`storeId`）、`callerSource`、`bizScopes`、`recommendedPlatformKbIds` | ① `SCOPED` 检索范围升级（覆盖运行期 `kb_search` 交集校验与检索引擎）：除命中 `bizScopes` 与 `recommendedPlatformKbIds` 外，自动纳入「已挂载且 `industry === 租户主行业`」的官方行业知识包（不被 `bizScopes` 交集提前短路拦截；`mode='NONE'` 仍严格不检索）；② **企微外客防串台（仅作用于官方库）**：当 `callerSource='wecom_cs'`（覆盖微信客服 24h 自动回复与企微侧边栏 AI 帮回）时，**仅对 `PLATFORM_SHARED` 事务**限定召回文档级元数据为 `audience='customer_facing'` 的标准客户问答切片，严禁过滤租户自有库（确保商家上传的 `metadata_json={}` 自有文档 100% 正常召回），严禁召回面向内部经营的方法论/法规/爆款文档；③ 若租户配置了二级细分赛道（`subIndustry`），对行业官方库内匹配当前 `subIndustry` 或通用（`all`）的文档给予轻量加权 | 全部专项数字员工均可精准召回本行业官方知识包；细分赛道精准命中；企微 24h 客服与侧边栏帮回零内部攻略串台且零误杀企业自有文档 | FR-01, FR-02, FR-10 |
| FR-08 | 平台后续更新官方知识库文档/Q&A 或行业技能资产并再次执行 Seed/升级命令 | 更新后的仓库静态资产包与数据库现存记录 | 严格执行 Zero-Overwrite 保护与内容哈希幂等升级：① 官方库/文档/技能只要曾被管理端人工修改、手工停用或手工软删，100% 跳过不覆盖；② 纯系统托管对象通过确定性内容指纹比对：无变化则零写入零重算向量，有变化则原地更新并仅对变更文档触发增量重新切片与向量化，零积分消耗租户余额（归属 `PLATFORM` 计费域） | 多次重复执行完全幂等；平台迭代法规/话术时已挂载租户无需重新挂载即可无缝获得最新官方知识 | FR-01, FR-04 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-09 | ① 商家查看「官方行业库」目录；② 商家老板手动卸载官方库或重新手动挂载；③ 系统切换主行业自动卸载旧行业库 | `tenantId`、`tenantIndustry`、`kbId`、操作来源（商家手动 vs 系统自动） | 原行为：① 官方行业库目录过滤排除了 `tenantIndustry === 'general'`；② 卸载仅写 `deletedAt`，无法区分老板手动卸载与系统切行业卸载；本次变更：① **延续 910 行业隔离原则**（商家仅见 3 通用库 + 本主行业库 + 历史已挂载库），**修复目录过滤逻辑使 `general` 租户正常可见、可预览并可重新挂载 `kb_official_ind_general`**；② 区分卸载来源：仅老板手动卸载写入防回挂抑制标记，系统切行业自动卸载不触发防回挂，老板主动重新挂载时清除抑制并恢复活跃态 | `general` 租户不再丢失官方行业库；彻底消除“手动卸载被回挂”与“误切行业切回后原行业库失踪”两个死角 | FR-03 |
| FR-10 | 混合检索执行 RRF 融合排序、Rerank 精排输出最终 Top-K 命中，以及 Agent `kb_search` / 企微侧边栏组装返回上下文 | 租户自有库（`STORE_SCOPED`/`TENANT_GLOBAL`）与官方库（`PLATFORM_SHARED`）候选切片 | 原行为：仅对 `STORE_SCOPED` 施加 `1.15` 加权，`TENANT_GLOBAL` 与 `PLATFORM_SHARED` 同权，且 Rerank 精排直接覆盖 `rrfScore`；本次变更：① 三层优先级（**门店专属库 > 品牌通用库 > 平台官方参考库**）与同行业 `subIndustry` 匹配偏好在 **RRF 粗排与 Rerank 精排两阶段均生效**；② 通过对企业自有库正向加权实现排序优先，**不得将官方库原始相关度压破 `scoreThreshold` 导致冷启动 0 命中**；③ 在 `kb_search` 返回结构与上下文提示中显式标注每条命中的来源层级（`门店专属` / `企业自有` / `官方行业参考`），引导模型遇价格/规则冲突一律以企业自有知识为准 | 企业自有价目表与门店规则在精排后仍 100% 优先于官方参考问答，同时冷启动纯官方库检索不被阈值误杀 | FR-07 |
| FR-11 | 平台管理端查看或编辑 `INDUSTRY` 技能（既有管理端技能运维接口） | 管理端技能详情/编辑请求 | 原行为：`agent_skills` 未承载适用专项员工字段；本次变更：在技能 DTO 与管理端接口透出并支持维护 `targetAgentCodes`（可选字符串数组，为空表示不额外并入专项员工、仅总管家可见），校验仅允许引用合法非保护专项员工编码 | 管理端与 Seed 同源治理行业技能与专项岗位的映射关系 | FR-04, FR-05 |

---

## 5. UI 视觉与交互（按需）

本次 906 聚焦 **后端数据资产沉淀、运行期检索引擎与数字员工技能换装**，坚持 910 行业隔离原则，**不新增前端页面，不改动现有页面布局、视觉 Token 或交互组件结构**，100% 复用已完成验收的既有界面：

| 既有界面与路径 | 复用依据 | 906 落地后的可观察表现 | 关联需求 |
|---|---|---|---|
| 商家端「知识库 → 官方行业库」与「预览弹窗」（[KbPlatformCatalogTab.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/knowledge/components/KbPlatformCatalogTab.tsx)） | 910 已交付按租户行业过滤、未挂载只读预览与老板一键挂载/卸载 | 全部 8 大行业（含 `general` 其他行业）的新商家进入即看到「3 个跨行业通用库 + 1 个本主行业库」已默认标为「已挂载」，点开即可预览结构化文档与标准问答；老板可随时取消挂载或重新挂载 | FR-01, FR-03, FR-09 |
| 商家端「数字员工 → 技能库」与工作台 `+` 技能菜单（[SkillsLibraryTab.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/agents/SkillsLibraryTab.tsx)） | 950/907 已内置 `scope === 'INDUSTRY'` 的青蓝色「行业精选」标签与跳转 `/workbench?skillCode=...` | 任意商家按当前主行业自动展示 29 条「平台官方」+ 3 条本行业「行业精选」技能，点击即可带入工作台直接发起执行 | FR-04, FR-06 |
| 商家端「数字员工 → 员工详情与能力档案」（[agent-dossier.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-dossier.service.ts)） | 950/907 已交付员工技能清单与关联知识库标签展示 | 专项数字员工能力档案 Tab 2 同步展示自动换装后的本行业精选技能，并将已挂载的默认通用库与同行业官方库均标记为推荐库 | FR-02, FR-05, FR-06 |

> **说明**：若后续技术设计或实现阶段评估需对管理端技能编辑表单增配「适用专项员工」多选控件，须严格遵循 `.agents/skills/lingshu-ui-ux/SKILL.md`、`docs/design/lingshu-design-v4.html` 及 `web-design-guidelines` 离线审计规范并在技术设计阶段显式登记；否则本次纯后端交付零前端改动。

---

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **官方知识库“去水”与受众分级标准**：11 个官方库严禁堆砌大模型自带的泛泛行业常识；每库严格沉淀高信噪比资产（2025–2026 监管/平台合规红线与安全替换对照表、行业杀手级高频异议标准 `QA_SET`、细分赛道高转化买单词与爆款钩子母库、行业复购周期与全年节点日历），严禁虚构具体品牌真实价格；每篇文档与问答集必须标注受众元数据 `audience`（面向内部经营参考为 `internal_ops`，可用于对外客户答疑骨架为 `customer_facing`） | FR-01, FR-07 |
| BR-02 | **官方库自动挂载、非阻塞容错与精准防回挂规则**：① 自动挂载仅针对 `scope='PLATFORM_SHARED'` 且 `status='PUBLISHED'` 的官方库（3 通用 + 1 匹配 `tenant.industry`）；若环境尚未初始化官方库，新租户注册必须静默跳过、绝不阻断；② 存量租户补齐走离线幂等批量任务，禁止在在线请求热路径暗写或 N+1 查平台库；③ 严格区分卸载来源：**仅老板手动卸载产生防回挂抑制标记**（自动挂载/补齐/切行业均跳过），**系统因切行业执行的自动卸载不触发防回挂**；老板主动重新挂载则清除抑制并生效 | FR-03, FR-09 |
| BR-03 | **切换企业行业平滑同步与 `general` 目录可见规则**：① 延续 910 行业隔离（商家仅可见 3 通用库 + 当前主行业库 + 历史已挂载库），修复 `general` 租户不可见 `industry='general'` 官方库的缺陷；② 当 `tenant_owner` 修改主行业（`oldIndustry !== newIndustry`）时，仅卸载「归属 `oldIndustry` 且由系统自动挂载」的旧行业官方库（标记为系统切行业卸载，不触发防回挂）；3 个通用底盘库与老板手动挂载的其他库不受影响；随后对 `newIndustry` 官方库执行自动挂载（遵守 BR-02） | FR-03, FR-09 |
| BR-04 | **专项员工 `SCOPED` 知识库策略与企微外客防串台规则**：① `kbPolicy.mode='NONE'` 严禁检索任何知识库；② `mode='ALL'` 检索全部可见自有库与已挂载官方库；③ `mode='SCOPED'`（含员工档案 `isRecommendedByPolicy` 与运行期 `kb_search` 交集逻辑）检索范围 = 命中 `recommendedBizScopes` 的自有/官方库 ∪ 命中 `recommendedPlatformKbIds` 的已挂载官方库 ∪ 已挂载且 `industry === 当前租户主行业` 的官方行业知识包（不得被 `bizScopes` 交集提前短路拦截）；④ **外客防串台与自有库防误杀**：当 `callerSource='wecom_cs'`（覆盖微信客服 24h 自动接待与企微侧边栏 AI 帮回）检索时，**仅对 `PLATFORM_SHARED` 检索事务**强制限定文档级元数据 `audience='customer_facing'`，**严禁将该受众过滤施加于租户自有库事务**（商家自有文档无 `audience` 标签必须 100% 正常召回）；官方库文档与 `QA_SET` 均须在文档级落盘 `audience` / `subIndustry` 元数据，严禁将内部经营攻略、爆款公式、广告法判例或销冠评分表召回给外部顾客 | FR-02, FR-06, FR-07 |
| BR-05 | **企业自有知识绝对优先规则（RRF + Rerank 双阶段）**：① 混合检索排序优先级在 RRF 融合与 Rerank 精排两个阶段严格满足 **门店专属库（`STORE_SCOPED`）> 品牌通用库（`TENANT_GLOBAL`）> 平台官方库（`PLATFORM_SHARED`）**；② 官方行业库内匹配当前租户 `subIndustry` 或 `all` 的切片优先于其他细分赛道切片；③ 优先级通过正向加权实现，**严禁将纯官方库有效命中的原始分压低至 `scoreThreshold` 以下造成冷启动 0 命中**；④ `kb_search` 返回与上下文提示显式标注每条命中的来源层级，遇价格/规则冲突一律以企业自有知识为准 | FR-07, FR-10 |
| BR-06 | **三层技能叠加、全能力不缺失与档案同源规则**：`PLATFORM` 层 29 个通用技能全行业永久保留，`INDUSTRY` 层 24 个技能采用**增量叠加**（独立 `skillCode`，不删减、不屏蔽任何行业对 GEO/追爆/企微/地图/评论/销冠/经营分析的使用权）；非总管家员工继续严格过滤 `system_ops`，运行期 `skill_load` 与商家端数字员工档案（`dossierSkills`）采用同一过滤逻辑：静态白名单 ∪ 命中 `targetAgentCodes` 且匹配当前租户主行业的 `INDUSTRY` 技能 ∪ 归属本岗的 `TENANT` 私有技能 | FR-04, FR-05, FR-06 |
| BR-07 | **真实能力包绑定、907 权限真子集与零伪造连接器规则**：全部 24 个 `INDUSTRY` 技能的 `requiredConnectors` 恒为空数组，仅按需声明畅营家真实存在的 `requiredSystemPacks`；**硬不变量**：对任意一条行业技能及其声明的任一 `agentCode ∈ targetAgentCodes`，其 `requiredSystemPacks` 必须 100% 是该员工在 907 中固化的 `systemPackBindings` 合法子集（运行期加载零 `deniedPacks`），涉及跨岗联动的动作在技能步骤中明确通过既有交接机制协同或由总管家统筹；高风险外发与写操作一律遵守既有分级审批确认卡规则 | FR-04 |
| BR-08 | **Zero-Overwrite 与零租户计费规则**：官方知识库与行业技能的初始化及增量升级全部归属 `PLATFORM_TENANT_ID`，由独立系统种子操作人标识落盘；管理端人工改写、停用或软删的官方库/文档/技能 100% 跳过不覆盖；官方库切片、向量化与重建成本全部归属 `PLATFORM`（严禁扣减任何商家租户积分） | FR-01, FR-04, FR-08 |
| BR-09 | **角色权限边界不变规则**：官方行业库的手动挂载/卸载仍严格限定 `tenant_owner`；`store_manager` 与 `store_operator` 仅可只读预览与正常检索已生效官方库；所有商家端角色均可使用匹配本行业的「行业精选」技能，但技能涉及敏感写动作时仍由既有工具侧权限与审批门禁实时拦截 | FR-03, FR-05, FR-09 |
| BR-10 | **去外部品牌化与大白话口径规则**：11 个官方知识库正文、Q&A 与 24 个行业技能的标题、摘要、步骤、样例输出、引导语均采用中国中小企业老板听得懂的大白话，严禁出现研发黑话（如 Tokens/切片/向量/POI/RRF）、内部数据库 ID、竞品源码标识符或旧品牌名（统一自称「畅营家」） | FR-01, FR-04 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **幂等性**：连续重复执行官方知识库与行业技能 Seed/升级任务 ≥ 2 次，数据库记录数、活跃文档版本、活跃切片数、向量数与员工版本号保持零漂移（第二次执行新增/升级计数均为 0） | 本地真机 PG + Redis 集成测试实测验证 |
| NFR-02 | **离线/降级韧性**：当本地开发或测试环境未配置真实外部 Embedding 模型 Key 时，Seed/入库任务应给出清晰可诊断状态或支持确定性重跑，不得破坏主进程启动、租户注册或租户自有知识检索 | 本地开发与集成测试环境验证 |
| NFR-03 | **多租户绝对隔离**：`PLATFORM_SHARED` 资产严格归属 `PLATFORM_TENANT_ID`，租户挂载表与检索双事务严格遵循 `withTenantTransaction` + 显式 `tenantId` 与 FORCE RLS，严禁任何跨租户自有数据泄漏 | `pnpm check:constraints` 静态门禁 + 真机 RLS 集成测试 |
| NFR-04 | **检索与补齐性能可控**：新租户自动挂载 4 个官方库（3 通用 + 1 行业）后，数据库双事务召回与 RRF 融合排序的**本地 DB 与计算增量耗时 P95 ≤ 150ms**（不含外部 Embedding/Rerank 模型网络 RTT），且平台库元数据与存量租户批量补齐均无 N+1 查询 | 真机 PG + Redis 基准验收与查询计数核查 |
| NFR-05 | **单文件与可维护性约束**：官方知识库正文与 24 个行业技能内容按模块/行业拆分存放，严格满足项目单文件 ≤ 300 行（按行业独立拆分数据文件）与零 `any` 规范 | `pnpm check:constraints` 与 `tsc --noEmit` 全绿 |

---

## 7. 范围与边界（Scope）

- **包含**：
  - 11 个平台级官方知识库（3 通用底盘库 + 8 大一级行业官方知识包，内含覆盖 19 个二级细分赛道的专题文档与高频标准 Q&A，含受众分级元数据）的结构化资产沉淀、幂等初始化、切片/向量化入库与 Zero-Overwrite 版本升级（FR-01、FR-08）。
  - 8 位正式数字员工 `kbPolicy.recommendedPlatformKbIds` 默认绑定升级（FR-02）。
  - 新租户注册非阻塞自动挂载、存量租户离线批量补齐、切换主行业平滑同步（含 `A → B → A` 恢复与老板手动卸载防回挂）及修复 `general` 租户目录可见性（FR-03、FR-09）。
  - 8 大一级行业 × 3 = 24 个 `INDUSTRY` 层行业精选技能的结构化沉淀、Zero-Overwrite 升级、`targetAgentCodes` 专项员工自动换装及员工档案同源透出（FR-04、FR-05、FR-06、FR-11）。
  - `SCOPED` 专项员工自动纳入匹配行业官方库、企微外客（`wecom_cs`）防内部攻略串台过滤、细分赛道 `subIndustry` 轻量加权，以及 RRF + Rerank 双阶段「门店专属 > 品牌通用 > 官方参考」三层检索排序优先级与冲突裁决提示（FR-07、FR-10）。
- **不包含**：
  - 劳动用工合规、高频商业/雇佣合同模板库与独立法务工作台（归属 **905**）。
  - 外部轻量协同连接器模板与员工能力展示 UI 简化（归属 **904**）。
  - 商家端知识库或数字员工页面的新一轮 UI 改版及跨行业官方库市场化浏览（坚持 910 行业隔离，直接复用既有 910 / 950 / 907 界面）。
  - 面向商家开放自定义创建或修改 `PLATFORM_SHARED` 官方库、`INDUSTRY` 行业技能的能力（始终由平台只读维护）。
  - 19 个二级细分赛道各自拆分为 19 个独立知识库（按行业共性 + 细分专题文档在 8 个一级行业库内统一收敛）。
- **依赖**：
  - 976/910 知识库底座（`PLATFORM_SHARED` 预览、挂载、双事务检索与入库异步管线）。
  - 907 官方数字员工与三层 Skill Plane（Zero-Overwrite 升级范式与 `requiredSystemPacks` 自动解锁机制）。
  - 926 模型网关内置 `kb.embedding` / `kb.rerank` 策略可用。

---

## 8. 研发资源（按需）

### 8.1 11 个平台级官方知识库清表（稳定 ID、分类、受众标注与员工推荐绑定）

> 说明：以下稳定 ID 遵循 `KbIdSchema`（`kb_` 前缀）；8 个一级行业官方知识包 `bizScope` 统一设为 `general`（跨职能行业综合包，避免误标为商家「品牌与产品服务」），并经 BR-04 自动纳入所有 `SCOPED` 专项员工。每库沉淀 **4~6 篇结构化核心文档**（标 `audience: 'internal_ops'`）+ **1 组 10~15 条高频标准 `QA_SET`**（其中可直接支撑客户答疑的异议问答标 `audience: 'customer_facing'`，内部运营/合规判例问答标 `audience: 'internal_ops'`）。

| # | 稳定 ID | 官方库名称 | `industry` | `bizScope` | 核心资产构成（4~6 篇结构化文档 + 1 组 10~15 条高频 `QA_SET`） | 默认推荐绑定员工（`recommendedPlatformKbIds`） |
|---|---|---|---|---|---|---|
| 1 | `kb_official_compliance_redlines` | 广告法与多平台内容合规红线库 | `null`（全行业） | `compliance_legal` | 广告法极限词与疗效词红黑替换表；2026 监管新规（误导性大小字、划线价、引证规范）；预付卡/储值合规边界；小红书/抖音/视频号/企微反导流防封红线；+ 合规判例 `QA_SET`（全量 `internal_ops`） | `legal`、`acquisition`、`geo`、`wecom_basic`、`radar` |
| 2 | `kb_official_scrm_sales_playbook` | 中小企业私域承接与高转化销售方法论库 | `null`（全行业） | `sales_script` | 微信客服 24h 黄金首响与转人工标准；通用 8 大高频异议攻防原话；活码欢迎语/沉默 3-7-15 天唤醒/朋友圈真人感节奏；销冠 4 步成交与对练评分标准（`internal_ops`）；+ 通用客户异议标准答疑 `QA_SET`（`customer_facing`） | `wecom_basic`、`private_skill`、`radar` |
| 3 | `kb_official_viral_geo_guide` | 主流平台爆款结构与 AI 搜店实操指南 | `null`（全行业） | `marketing_campaign` | 抖音/小红书/视频号爆款前 3 秒钩子与结构公式；知乎/公众号/百家号评测避坑体范本；AI 搜店（豆包/DeepSeek/元宝）收录偏好与品牌名片要素；买单词四象限规划与 4 平台信息体检清单；+ 内容/GEO 实操 `QA_SET`（全量 `internal_ops`） | `acquisition`、`geo`、`multi_store_brain` |
| 4 | `kb_official_ind_local_food` | 本地餐饮获客与复购实战知识包 | `local_food` | `general` | 餐饮广告/食安/大小字/团购货盘红线；正餐/火锅烧烤/茶饮烘焙（3 细分赛道 `subIndustry` 专题）买单词与爆款选题；二十四节气上新与餐峰/非餐峰复购日历；+ 餐饮团购/等位/口味客诉高频 `QA_SET`（`customer_facing`） | 同行业租户 `SCOPED` 员工自动纳入（BR-04） |
| 5 | `kb_official_ind_beauty_health` | 美业丽人合规获客与周期复购知识包 | `beauty_health` | `general` | 医美/口腔/养生最严广告红线（禁前后对比/疗效承诺/容貌焦虑/预付卡监管）与安全替换词；医美护肤/口腔医疗/美业养生（3 细分赛道专题）买单词与信任背书要素；21 天/28 天/半年强周期护理复购节奏表；+ 怕推销/怕痛/比价/资质高频 `QA_SET`（`customer_facing`） | 同行业租户 `SCOPED` 员工自动纳入（BR-04） |
| 6 | `kb_official_ind_retail` | 零售商超选品引流与私域复购知识包 | `retail` | `general` | 零售防虚假划线价、母婴/宠物成分安全与烟酒茶礼宣传红线；品牌专卖/烟酒茶礼/母婴宠物（3 细分赛道专题）买单词与实拍选题；中秋/春节/618/双 11 礼赠与宝宝月龄/宠物驱虫洗护周期表；+ 电商比价/验真/售后高频 `QA_SET`（`customer_facing`） | 同行业租户 `SCOPED` 员工自动纳入（BR-04） |
| 7 | `kb_official_ind_education` | 教育培训合规招生与续费裂变知识包 | `education` | `general` | 教培广告高压线（禁包过/提分率/保就业/虚构名师与原价）及安全改写；职业考证/少儿素质/语言留学（3 细分赛道专题）资料包钩子与买单词库；寒暑假/开学季/考季冲刺与期中续费日历；+ 家长与成人试听后高频异议 `QA_SET`（`customer_facing`） | 同行业租户 `SCOPED` 员工自动纳入（BR-04） |
| 8 | `kb_official_ind_home_service` | 家居生活服务信任成交与周期维保知识包 | `home_service` | `general` | 家装零增项承诺与上门维修/车服明码标价合规红线；家装设计/家政维修与车服（2 细分赛道专题）避坑买单词与工地/维保实拍选题；交房季 90 天跟进轴与空调清洗/保洁/车检季节维保表；+ 怕增项/怕烂尾/怕乱加价高频 `QA_SET`（`customer_facing`） | 同行业租户 `SCOPED` 员工自动纳入（BR-04） |
| 9 | `kb_official_ind_culture_tourism` | 文旅休闲种草引流与淡季填谷知识包 | `culture_tourism` | `general` | 住宿退改政策、景区宣传与运动健身预付卡合规红线；民宿酒店/景区露营/运动健身（3 细分赛道专题）氛围种草买单词与在地攻略模板；周末波峰 vs 工作日填谷与四季出游节点日历；+ 溢价/设施/OTA 比价/退改高频 `QA_SET`（`customer_facing`） | 同行业租户 `SCOPED` 员工自动纳入（BR-04） |
| 10 | `kb_official_ind_b2b_service` | 企业服务权威获客与顾问式成交知识包 | `b2b_service` | `general` | B2B 软件/律所/财税宣传禁区（禁承诺业绩倍增/胜诉率/违规避税/无出处引证）及安全替代表述；企业软件数字化/律所财税咨询（2 细分赛道专题）高权威 GEO 买单词与“以案说法”选题库；试用 7 天激活轴与工商年报/汇算清缴/年框续签节点表；+ 老板/采购高频灵魂拷问 `QA_SET`（含“免费 AI 够用了”“怕学不会”“数据安全”“ROI 测算”，`customer_facing`） | 同行业租户 `SCOPED` 员工自动纳入（BR-04） |
| 11 | `kb_official_ind_general` | 综合本地商业与小微经营增长知识包 | `general` | `general` | 综合服务业价格/定制交付合规避坑清单；摄影/婚庆/花艺手作/小微工贸通用冷启动买单词与异业联盟互推案例库；7 天零粉丝起盘清单与全年普适节庆裂变日历；+ 非标定制报价流失与信任顾虑高频 `QA_SET`（`customer_facing`） | 同行业租户 `SCOPED` 员工自动纳入（BR-04） |

### 8.2 24 个八大一级行业专属技能（`INDUSTRY` 层）清表

> 说明：全部 24 条技能采用独立 `skillCode`（前缀 `ind_<行业缩写>_`），增量叠加在 29 条 `PLATFORM` 通用技能之上；每条显式声明 `category`、`targetAgentCodes` 与真实 `requiredSystemPacks`。**岗位裁剪说明**：`legal`（AI 法务官）深度行业法务与合同能力归 **905** 专项交付，`multi_store_brain`（经营分析大脑）经营体检/异常归因/复盘指标口径跨行业通用且通过 8 大行业知识包补齐周期与节点认知，因此两者本次不新增换皮行业技能。

| # | `industryCode` | `skillCode` | 技能标题 | `category` | 适用专项员工（`targetAgentCodes`） | 依赖能力包（`requiredSystemPacks`） |
|---|---|---|---|---|---|---|
| 1 | `local_food` | `ind_food_dish_viral` | 菜品实拍爆款与上新种草 | `content_growth` | `['acquisition']` | `['sys_assets', 'sys_viral', 'sys_compliance']` |
| 2 | `local_food` | `ind_food_groupon_scrm` | 团购防亏转企微与差评挽回 | `customer_followup` | `['wecom_basic']` | `['sys_wecom', 'sys_compliance']` |
| 3 | `local_food` | `ind_food_mealtime_wakeup` | 节气新品与饭点前社群激活 | `customer_followup` | `['wecom_basic']` | `['sys_wecom', 'sys_compliance']` |
| 4 | `beauty_health` | `ind_beauty_safe_geo_content` | 美业/口腔零踩雷科普与 GEO 建档 | `content_growth` | `['geo']` | `['sys_geo', 'sys_assets', 'sys_compliance']` |
| 5 | `beauty_health` | `ind_beauty_consult_upsell` | 防“怕推销办卡”首次面诊破冰与升单 | `sales_conversion` | `['private_skill', 'wecom_basic']` | `['sys_wecom', 'sys_kb']` |
| 6 | `beauty_health` | `ind_beauty_cycle_wakeup` | 21/28 天及半年护理周期唤醒 | `customer_followup` | `['wecom_basic']` | `['sys_wecom', 'sys_lead', 'sys_compliance']` |
| 7 | `retail` | `ind_retail_offline_seed` | 防电商比价实拍种草与成分避坑 | `content_growth` | `['acquisition']` | `['sys_assets', 'sys_viral', 'sys_compliance']` |
| 8 | `retail` | `ind_retail_member_flash` | 母婴宠物周期复购与闭门会员闪购 | `customer_followup` | `['wecom_basic']` | `['sys_wecom', 'sys_assets', 'sys_compliance']` |
| 9 | `retail` | `ind_retail_gift_lifecycle` | 节庆礼赠与周边企采大单拓客 | `customer_followup` | `['radar']` | `['sys_map', 'sys_lead', 'sys_compliance']` |
| 10 | `education` | `ind_edu_trial_magnet` | 真题测评包与体验课合规引流 | `content_growth` | `['acquisition']` | `['sys_viral', 'sys_assets', 'sys_compliance']` |
| 11 | `education` | `ind_edu_trial_48h_close` | 试听后 48h 黄金关单与家长异议 | `sales_conversion` | `['private_skill']` | `['sys_lead', 'sys_kb', 'sys_memory']` |
| 12 | `education` | `ind_edu_renewal_referral` | 期中成果外化与续费老带新裂变 | `customer_followup` | `['wecom_basic']` | `['sys_wecom', 'sys_assets', 'sys_compliance']` |
| 13 | `home_service` | `ind_home_handover_mining` | 交房季评论区挖客与量房邀约 | `customer_followup` | `['radar']` | `['open_desktop', 'sys_map', 'sys_lead', 'sys_compliance']` |
| 14 | `home_service` | `ind_home_transparent_trust` | “零增项透明报价”工地/维保信任内容 | `content_growth` | `['geo']` | `['sys_geo', 'sys_assets', 'sys_compliance']` |
| 15 | `home_service` | `ind_home_longcycle_nurture` | 家装 90 天陪伴温养与季节维保提醒 | `customer_followup` | `['wecom_basic']` | `['sys_wecom', 'sys_lead', 'sys_assets', 'sys_compliance']` |
| 16 | `culture_tourism` | `ind_ct_vibe_guide_viral` | 在地攻略与氛围感视觉爆款创作 | `content_growth` | `['acquisition']` | `['sys_assets', 'sys_viral', 'sys_compliance']` |
| 17 | `culture_tourism` | `ind_ct_ota_to_direct` | OTA 高佣客转企微零佣金直订 SOP | `customer_followup` | `['wecom_basic']` | `['sys_wecom', 'sys_compliance']` |
| 18 | `culture_tourism` | `ind_ct_offpeak_b2b` | 淡季企业团建与研学包场大单拓客 | `customer_followup` | `['radar']` | `['sys_map', 'sys_lead', 'sys_compliance']` |
| 19 | `b2b_service` | `ind_b2b_diagnostic_outbound` | B2B 目标客找客与“诊断式”破冰 | `customer_followup` | `['radar']` | `['sys_map', 'open_desktop', 'sys_lead', 'sys_compliance']` |
| 20 | `b2b_service` | `ind_b2b_authority_geo` | “避坑对比/以案说法”高权威 GEO 稿 | `content_growth` | `['geo']` | `['sys_geo', 'open_desktop', 'sys_compliance']` |
| 21 | `b2b_service` | `ind_b2b_trial_case_close` | 免费体检/试用激活与标杆案例促单 | `sales_conversion` | `['wecom_basic', 'private_skill']` | `['sys_wecom', 'sys_lead', 'sys_kb']` |
| 22 | `general` | `ind_gen_7day_coldstart` | 小微门店 7 天零粉丝冷启动起盘 | `general` | `[]`（总管家统筹调度） | `['sys_geo', 'sys_wecom', 'sys_assets']` |
| 23 | `general` | `ind_gen_3tier_quote` | 非标定制透明三档报价与成单话术 | `sales_conversion` | `['private_skill', 'wecom_basic']` | `['sys_kb', 'sys_wecom']` |
| 24 | `general` | `ind_gen_cross_promo` | 周边异业联盟零成本互推与老带新 | `customer_followup` | `['radar']` | `['sys_map', 'sys_lead', 'sys_compliance']` |

---

## 9. 验收标准（Acceptance Criteria）

### AC-01：11 个平台级官方知识库幂等初始化与检索就绪

**关联**：FR-01、FR-08、BR-01、NFR-01

- **Given**：空白或已有部分业务数据的真机 PostgreSQL + Redis 环境。
- **When**：连续执行 2 次平台官方知识库 Seed/同步任务。
- **Then**：
  1. `PLATFORM_TENANT_ID` 下存在全部 11 个指定稳定 ID 的 `PLATFORM_SHARED` 知识库（3 个 `industry=null` 通用库 + 8 个 `bizScope='general'` 行业库），状态均为 `PUBLISHED`。
  2. 每库均包含 4~6 篇结构化文档与 1 组 10~15 条高频标准 `QA_SET`，文档状态 `READY`、父子切片与分词/向量索引完整；文档与问答均携带准确的 `audience` 与（行业库内的）`subIndustry` 元数据。
  3. 第 2 次重复执行时新增与升级计数均为 0，零重复文档与零脏向量，且未扣减任何租户积分。
- **验证方式**：真机 PG + Redis 集成测试。

### AC-02：8 位数字员工默认推荐官方库绑定与 Zero-Overwrite 保护

**关联**：FR-02、FR-08、BR-08

- **Given**：8 位正式官方数字员工（既有纯系统托管员工 + 1 位模拟被管理员人工改写过的员工）。
- **When**：执行官方 Preset 升级同步。
- **Then**：
  1. 纯系统托管的 7 位专项员工的 `kbPolicy.recommendedPlatformKbIds` 按 8.1 清表精准绑定对应跨行业通用底盘库；`orchestrator` 保持 `mode='ALL'`。
  2. 被管理员手工改写或停用的员工 100% 跳过不覆盖。
- **验证方式**：真机 PG 集成测试。

### AC-03：新租户非阻塞自动挂载、防回挂契约与 `general` 目录可见性

**关联**：FR-03、FR-09、BR-02、BR-03、BR-09

- **Given**：① 环境 A（11 个官方库均已 `PUBLISHED`）；② 环境 B（官方库尚未 Seed）。
- **When**：
  1. 在环境 B 注册新租户；
  2. 在环境 A 分别注册主行业为 `b2b_service` 与 `general` 的新租户；
  3. `general` 租户老板手动卸载 `kb_official_ind_general`，查看官方库目录并执行存量补齐，再主动点击重新挂载；
  4. `store_manager` / `store_operator` 尝试调用挂载/卸载接口。
- **Then**：
  1. 环境 B 注册成功且无报错（非阻塞降级）。
  2. 环境 A 两租户注册完成即自动挂载 4 个官方库（3 通用 + 本主行业库）。
  3. `general` 租户手动卸载 `kb_official_ind_general` 后，该库在官方行业库目录中**仍然可见可预览（未挂载态）**；执行存量批量补齐时严禁回挂；老板主动重新挂载后恢复已挂载态。
  4. `store_manager` / `store_operator` 调用挂载/卸载仍返回 403。
- **验证方式**：真机 PG + API 路由集成测试。

### AC-04：切换企业主行业平滑同步与 `A → B → A` 误切恢复

**关联**：FR-03、FR-09、BR-02、BR-03

- **Given**：某租户初始主行业为 `local_food`（系统自动挂载 3 通用库 + 餐饮库），随后老板手动卸载了其中 1 个通用库（`kb_official_viral_geo_guide`）。
- **When**：
  1. 老板调用 `PATCH /api/v1/merchant/tenant/profile` 将主行业切换为 `b2b_service`；
  2. 随后老板再次调用该接口将主行业切回 `local_food`。
- **Then**：
  1. 第 1 次切换后：餐饮库被系统平滑卸载（系统切行业卸载，不产生手动卸载抑制），`kb_official_ind_b2b_service` 自动挂载生效，其余 2 个通用库保持挂载，老板曾手动卸载的 `kb_official_viral_geo_guide` 仍保持未挂载。
  2. 第 2 次切回 `local_food` 后：`kb_official_ind_b2b_service` 被系统平滑卸载，`kb_official_ind_local_food` **正常自动重新挂载**，老板曾手动卸载的 `kb_official_viral_geo_guide` 仍绝不回挂。
- **验证方式**：真机 PG + API 路由集成测试。

### AC-05：24 个 `INDUSTRY` 技能幂等初始化、全能力保留与 Zero-Overwrite 保护

**关联**：FR-04、FR-08、BR-06、BR-07、BR-08

- **Given**：仓库内 29 个 `PLATFORM` 技能与 24 个 `INDUSTRY` 技能种子（含 1 条模拟被管理端人工改写过的行业技能）。
- **When**：连续执行 2 次技能 Seed 任务。
- **Then**：
  1. 数据库存在全部 24 条启用态 `scope='INDUSTRY'` 技能，覆盖 8 大一级行业每行业 3 条，`requiredConnectors` 全为空，`requiredSystemPacks` 均为合法系统能力包，`targetAgentCodes` 与 8.2 清表一致；且自动化契约断言验证**每条技能的 `requiredSystemPacks` 100% 落入其每个 `targetAgentCode` 在 907 中的 `systemPackBindings` 合法子集（运行期零 `deniedPacks`）**。
  2. 原有 29 条 `PLATFORM` 通用技能 100% 保留不受影响；被人工改写的技能跳过不覆盖；第 2 次重复执行零变更。
- **验证方式**：真机 PG 集成测试。

### AC-06：专项数字员工自动换装与员工档案同源一致性

**关联**：FR-05、FR-06、FR-11、BR-06

- **Given**：两个租户——租户 A（`local_food`）与租户 B（`b2b_service`）。
- **When**：分别解析两租户的 `orchestrator`、`geo`、`radar`、`wecom_basic` 运行期技能目录，同时查询商家端 `/api/v1/merchant/agents/:agentCode/dossier`，并尝试调用 `skill_load` 加载跨行业技能。
- **Then**：
  1. 租户 A 的 `orchestrator` 可见 29 条通用 + 3 条餐饮技能；租户 A 的 `geo` 仍完整保留全部 5 条通用 GEO 技能；租户 A 的 `wecom_basic` 运行期与档案页 `dossierSkills` 均同步多出 `ind_food_groupon_scrm` 与 `ind_food_mealtime_wakeup`，`acquisition` 同步多出 `ind_food_dish_viral`。
  2. 租户 B 的 `geo` 运行期与档案页均多出 `ind_b2b_authority_geo`，`radar` 多出 `ind_b2b_diagnostic_outbound`，`wecom_basic` 与 `private_skill` 多出 `ind_b2b_trial_case_close`。
  3. 租户 A 尝试 `skill_load('ind_b2b_authority_geo')` 被严格拒绝（`AGENT_SKILL_NOT_FOUND`）；任何专项员工仍严禁加载 `system_ops`；租户 A 切换主行业为 `b2b_service` 后，运行期与档案页即刻同步切换。
- **验证方式**：运行时纯函数单测 + 真机 PG 与 API 集成测试。

### AC-07：`SCOPED` 员工召回、企微外客防串台与 RRF+Rerank 双阶段三层优先级

**关联**：FR-06、FR-07、FR-10、BR-04、BR-05、NFR-03、NFR-04

- **Given**：租户 B（`b2b_service / b2b_saas`）已挂载 3 通用库 + 企业服务官方库，且自行上传了一份《畅营家 2026 套餐价目表》（`TENANT_GLOBAL`）和一份门店专属优惠（`STORE_SCOPED`）；另准备一个无自有文档的冷启动租户 C（`local_food`）。
- **When**：
  1. 以 `kbPolicy.mode='SCOPED'` 的 `private_skill`、`multi_store_brain` 与 `legal` 分别查询档案 `isRecommendedByPolicy` 并发起 `kb_search`；
  2. 开启 Rerank 精排（`enableRerank=true`），询问同时命中门店优惠、企业价目表与官方参考问答的问题；
  3. 以 `callerSource='wecom_cs'`（微信客服外部顾客视角）询问涉及广告法/爆款公式/价格异议的问题；
  4. 在冷启动租户 C（零自有文档）开启 Rerank 检索餐饮合规与异议问题；
  5. 询问 B2B 选型问题检验 `subIndustry='b2b_saas'` 文档优先于 `legal_finance` 文档。
- **Then**：
  1. `multi_store_brain` 与 `legal` 的员工档案 `isRecommendedByPolicy` 将已挂载的 `kb_official_ind_b2b_service` 标为推荐，且运行期 `kb_search` 不被 `bizScopes` 交集短路、能正常命中同行业官方库；`mode='NONE'` 仍不检索。
  2. 开启 Rerank 后最终排序仍严格满足 **门店专属库 > 品牌通用库 > 官方参考库**，返回上下文清晰标注来源层级。
  3. `callerSource='wecom_cs'`（覆盖微信客服 24h 与企微侧边栏 AI 帮回）同时**正常召回无 `audience` 元数据的企业自有文档**与官方库 `audience='customer_facing'` 标准问答，**零召回** `audience='internal_ops'` 的爆款攻略、广告法条文或销冠打分表。
  4. 冷启动租户 C 正常命中官方库切片，不被 `scoreThreshold` 误杀为 0 命中。
  5. 同行业库内 `subIndustry='b2b_saas'` 切片排序高于不匹配细分赛道切片；跨租户自有数据零泄漏；本地 DB 召回与融合增量延迟满足 NFR-04。
- **验证方式**：排序纯函数单测 + 真机 PG 混合检索与 RLS 集成测试。

### AC-08：三样板端到端业务效果与质量门禁验收

**关联**：FR-01 ~ FR-11、BR-01 ~ BR-10、NFR-01 ~ NFR-05

- **Given**：完成 906 全部代码与资产沉淀。
- **When**：在本地真机环境运行约束检查、类型检查、单测、真机集成测试，并对 **畅营家自身（`b2b_service / b2b_saas`）**、**本地餐饮（`local_food`）**、**美业口腔（`beauty_health / dental`）** 3 个样板场景做检索召回与技能装载走查。
- **Then**：
  1. `pnpm check:constraints` 全绿，受影响包构建与 `tsc --noEmit` 零报错。
  2. 全部官方库与技能文本通过去黑话、去旧品牌名与零伪造连接器校验；3 个样板场景下合规红线、高频异议 Q&A 与行业技能装载均命中预期。
  3. 真机集成测试结束后测试临时数据零残留。
- **验证方式**：自动化单测 + 真机 PG/Redis 集成测试 + 静态门禁检查。

---

## 待确认事项

| 问题/假设 | 来源 | 影响的编号/范围 | 是否阻塞 | 决策人/状态 |
|---|---|---|---|---|
| 11 个官方库在本地/CI 环境执行 Seed 时的向量化触发策略（同步调用 `kb.embedding` vs 异步入队 `job-worker` vs 离线重跑） | BRIEF 开放问题 | FR-01, FR-08, NFR-02 | 否（技术设计阶段定型） | 技术设计阶段明确 |

---

## 变更记录（维护时）

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-29 | 初稿定版：基于 2025–2026 中国中小企业市场调研与畅营家自身（`b2b_service / b2b_saas`）反向压力测试，确认 11 个去水官方库、8 行业 × 3 = 24 个王牌行业技能、开箱即用自动挂载防回挂、专项员工自动换装及三层检索优先级规格 | 全文 |
| 2026-12-29 | PRD 全面评审收口（关闭 R-01 ~ R-09）：坚持 910 行业隔离并补齐 `general` 目录可见修复；区分老板手动卸载（防回挂）与系统切行业卸载（支持 `A→B→A` 切回恢复）；补齐 Rerank 后双阶段三层优先级与冷启动防阈值误杀；新增企微外客 `wecom_cs` 受众隔离防内部攻略串台；纳入员工档案 Tab 2 技能/推荐库与 `intersectKbSearchScope` 同步点；8 个行业综合包 `bizScope` 统一为 `general`；明确注册非阻塞降级、存量离线批量补齐及 NFR-04 测量口径 | US-02/03/04, BF-02/03, FR-01/03/05/06/07/09/10, BR-01~06, NFR-04, 第 5/7/8 章, AC-01/03/04/06/07 |
| 2026-12-29 | 二轮复审收口（关闭 R2-01 ~ R2-03）：按 907 专项员工 `systemPackBindings` 权限真子集重校准 8.2 表全部 24 条行业技能并新增零 `deniedPacks` 契约断言；明确 `wecom_cs` 受众过滤仅作用于 `PLATFORM_SHARED` 事务防误杀租户自有文档，且覆盖微信客服 24h 与企微侧边栏帮回双入口 | FR-07, BR-04, BR-07, 8.2 表, AC-05/06/07 |
