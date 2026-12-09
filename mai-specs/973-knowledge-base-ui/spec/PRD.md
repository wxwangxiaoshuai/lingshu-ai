# PRD：企业级知识库双端前端工作台（973）

> 状态：已通过评审 | 负责人：wangxing | Profile：`standard` | 模板：`mai-specs/_templates/PRD.tmpl.md` | 有效需求来源：[BRIEF.md](../BRIEF.md) + Stage 0 需求对齐决策（2026-12-08）

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：
  - Wave 2 底座 976（`@lingshu/kb`）已完整交付多租户三层知识库、多源文档/图文解析、Parent-Child 父子切片、混合检索与平滑 Re-index 后端能力（商家端 23 端点 + 管理端 10 端点），但前端工作台尚未上线，商家端 `/knowledge` 仍为占位页（且残留“违禁词清单”旧文案），管理端缺少知识库运营入口。
  - 同时，核查 976 管理端路由发现：管理端虽已有平台官方行业库文档与 Q&A 提交端点，但缺少平台库文档/Q&A 列表查询、删除/重试及管理端文件直传端点，导致平台运营无法在页面闭环维护官方行业资料。
- **目标**：
  - **商家端（`/knowledge`）**：激活去 ERP 化的知识库工作台，让老板与店长能够以最少操作完成“资料入库（文件/图片/纯文本/标准 Q&A）→ 切片微调 → 挂载平台行业库 → 图文溯源召回测试 → 从高频零命中问题一键补齐 Q&A”的完整知识运营闭环。
  - **管理端（`/kb`）**：在「AI 能力与运行」下紧邻「模型网关」新增运营台，支持平台运营维护官方行业知识库（`PLATFORM_SHARED`），并在**严格不接触任何租户私域原文**的隐私红线下完成跨租户异常排查、一键重试与知识库级平滑 Re-index。
- **成功指标**：
  - 商家老板/店长完成“新建知识库 → 上传文档/图片或批量 Q&A → 召回测试命中带图溯源”全流程核心操作步数 ≤ 4 步，无须跳转二级路由。
  - 商家端高频零命中问题可在效果洞察页 1 次弹窗内直接转化为标准 Q&A 并入库生效（`sourceChannel = zero_hit_convert`）。
  - 管理端跨租户监控视图 100% 满足隐私红线：页面与接口均不返回、不渲染任何租户文档原文、切片文本或 Q&A 正文。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 商家老板 / 店长 | 首次启用数字员工或上新品牌/门店资料 | 作为老板，我希望按「品牌通用」与「门店专属」管理全部知识库（单店时免去多余门店选择）；作为店长，我希望查阅品牌通用库并维护本门店专属知识库，以便数字员工在不同门店都能准确引用对应资料。 | FR-01, CHG-01 |
| US-02 | 商家老板 / 店长 | 上传价目表 PDF、宣传海报图片或粘贴话术文本 | 作为老板或店长，我希望直接拖拽上传文档/图片或粘贴纯文本，并自动看到解析进度与失败原因，以便资料尽快生效且出错能一键重试。 | FR-02, FR-03 |
| US-03 | 商家老板 / 店长 | 价格/活动更新或发现某段切片表述不准 | 作为老板或店长，我希望零停机覆盖文档新版本，或直接点开切片抽屉原位微调某段话术与有效期，以便线上客服与内容生成不中断、立刻按新口径作答。 | FR-03, FR-05 |
| US-04 | 商家老板 / 店长 | 沉淀高频客服标准问答或迁移历史 FAQ | 作为老板或店长，我希望单条或批量录入标准 Q&A（含相似问与参考配图）并支持 JSON/CSV 导出，以便高频问题获得高置信度精准直答。 | FR-04 |
| US-05 | 商家老板 / 店长 | 希望开箱即用平台整理的行业知识 | 作为老板，我希望浏览平台官方行业知识库并一键挂载/卸载；作为店长，我希望查看已挂载的行业知识库内容，以便快速复用行业通用常识与话术。 | FR-06 |
| US-06 | 商家老板 / 店长 | 怀疑数字员工答偏，或复盘近 7/30 天知识盲区 | 作为老板或店长，我希望在召回测试沙箱模拟提问并看到带图溯源与诊断分值，同时在效果洞察里把高频零命中问题一键转为标准 Q&A，以便持续提升回答准确率。 | FR-07, FR-08 |
| US-07 | 平台运营管理员 | 建设并维护全平台通用的官方行业知识库 | 作为平台运营，我希望在管理端创建/发布/归档官方行业库，并上传行业文档、图片与标准 Q&A，查看解析状态与清理旧资料，以便所有合规商家一键挂载使用。 | FR-09, FR-10, CHG-02, CHG-03 |
| US-08 | 平台运维 / AI 平台运营 | 排查租户文档入库异常或升级底层向量模型 | 作为平台运维，我希望在不查看租户任何原文的前提下，查看全平台文档解析健康度、筛选失败文档一键重试，并按知识库触发平滑 Re-index 与观测进度，以便保障检索底座稳定升级。 | FR-09, FR-11, FR-12 |

## 3. 总体业务流程

### BF-01：商家端多源入库、静默轮询与覆盖/微调闭环

**参与者与起止**：商家老板/店长在 `/knowledge` 发起入库，经前端直传 COS（文件/图片）或直提（纯文本/Q&A）后进入异步解析管线，直至文档 `READY` 并可浏览微调切片。

```mermaid
flowchart LR
    A[选择目标知识库] --> B{入库方式}
    B -->|文件/图片| C[直传 COS Presign-PUT-Confirm]
    B -->|纯文本| D[填写标题与正文]
    B -->|标准 Q&A| E[单条/批量录入问答与配图]
    C --> F[提交入库请求]
    D --> F
    E --> F
    F --> G{存在解析中文档?}
    G -->|是| H[每 4 秒静默轮询状态]
    H --> G
    G -->|全部终态| I{终态结果}
    I -->|可用 READY| J[查看切片抽屉 / 原位微调 / 零停机覆盖]
    I -->|失败 FAILED| K[展示失败原因 + 一键重试]
    I -->|合规拦截 REJECTED_UNSAFE| L[提示安全审核未通过 + 删除/重传]
```

**流程说明**：上传文件/图片复用 993 通用直传（`kb/document` ≤ 50MB，`kb/image` ≤ 20MB）。入库后若列表存在 `QUEUED / PARSING / MODERATION / EMBEDDING` 状态文档，页面自动启动 4 秒静默轮询（不出现整表 Loading 闪烁），全部到达终态后自动停止（关联 FR-02、FR-03、FR-05、BR-03）。

### BF-02：商家端图文溯源召回测试与零命中转 Q&A 闭环

**参与者与起止**：商家老板/店长在「召回测试」或「效果洞察」排查知识盲区，定位缺口后直接补齐为标准 Q&A。

```mermaid
flowchart LR
    A[效果洞察: 查看近 7/30 天统计] --> B[定位 Top 10 高频零命中问题]
    B --> C[点击 转为标准 Q&A]
    C --> D[弹窗选择目标库 + 填写标准答/相似问]
    D --> E[提交入库 sourceChannel=zero_hit_convert]
    E --> F[前往 召回测试 输入同一问题]
    F --> G[展示命中卡片 + 匹配依据 + 附图溯源 + 为什么找到这条]
```

**流程说明**：零命中问题一键转 Q&A 自动携带原问题作为 `question` 与 `sourceChannel: 'zero_hit_convert'`；随后可在召回沙箱验证是否命中及是否触发高置信 Q&A 直答标记（关联 FR-07、FR-08、BR-05）。

### BF-03：管理端官方行业库维护与跨租户脱敏运维闭环

**参与者与起止**：平台管理员在管理端 `/kb` 维护平台官方行业库，或在「跨租户运维与重建」Tab 排查租户失败文档并执行平滑 Re-index。

```mermaid
flowchart LR
    A[管理端 /kb] --> B[Tab1 平台官方行业库]
    A --> C[Tab2 跨租户运维与重建]
    B --> B1[创建/编辑/发布/归档官方库]
    B --> B2[直传文件/图片或录入纯文本/Q&A]
    B --> B3[查看官方库文档与 Q&A / 重试 / 删除]
    C --> C1[脱敏总览指标卡 + 异常文档筛选]
    C1 --> C2[仅看状态与错误码 严禁看原文]
    C2 --> C3[失败文档一键重试]
    C1 --> C4[触发指定知识库平滑 Re-index + 查看任务进度]
```

**流程说明**：Tab 1 仅操作 `PLATFORM_TENANT_ID` 下的 `PLATFORM_SHARED` 资产；Tab 2 与后端共同执行跨租户绝对隐私隔离（关联 FR-09 ~ FR-12、CHG-02、CHG-03、BR-06）。

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 拥有 `kb.manage` 权限的商家用户访问 `/knowledge` | 选中的顶层 Tab、左侧知识库、门店上下文、新建/编辑表单（名称、说明、作用域、所属门店、业务标签） | 顶层展示 4 个轻量 Tab：`知识库`、`平台行业库`、`召回测试`、`效果洞察`。在「知识库」Tab 采用左栏（260px）+ 右栏主工作区 Master-Detail 布局：左栏按「品牌通用」「门店专属」（单店且为老板时默认折叠此分组）「已挂载平台库」分组展示知识库列表及文档数/状态；支持新建知识库弹窗、编辑元信息与归档/删除（删除前 `AlertDialog` 确认）。**角色边界**：老板（`tenant_owner`）可维护全部自有库；店长（`store_manager`）仅可新建与维护本门店 `STORE_SCOPED` 知识库，查看「品牌通用」库时展示只读提示并隐藏写按钮。新建达租户上限（`403 KB_QUOTA_EXCEEDED`）时展示原位提示与直达 `/settings/billing` 升级入口。 | 切换知识库无页面跳转；单店老板不展示冗余门店选择；店长操作严格对齐后端权限边界不触发 403；新建/编辑/删除后左侧列表与右栏即时同步。 | US-01, BR-01, BR-02 |
| FR-02 | 用户在可写自有知识库右栏点击「上传资料」 | 入库类型（`FILE` 文件 / `IMAGE` 独立图片 / `PLAIN_TEXT` 纯文本）、标题、本地文件或正文、PDF 强制 OCR 开关（`forceOcr`）、图片解析模式（`STANDARD_VLM` 标准理解 / `HIGH_DENSITY_OCR` 高密票据合同）、可选生效/失效时间 | 打开 640px 右侧抽屉完成资料提交（**不常驻「重复文件处理」下拉框**）：文件/图片先走 993 直传（`kb/document` ≤ 50MB，`kb/image` ≤ 20MB）并展示上传进度，再默认以 `duplicatePolicy: 'REJECT'` 调用 `POST /kb/:kbId/documents`。文档列表支持按状态与标题关键词（`keyword`，消费 CHG-04）筛选。提交后文档进入列表并显示处理中状态；当当前库列表存在任意 `QUEUED / PARSING / MODERATION / EMBEDDING` 文档时，每 4 秒静默轮询刷新列表，全部到达终态后自动停止。仅当系统检测到重复文档（`409 KB_DUPLICATE_DOCUMENT`，返回 `existingDocumentId` 与 `existingDocumentTitle`）时，原位弹出冲突提示并展示已有文档标题，由用户选择「零停机覆盖已有文档」（复用已上传 `storageFileId` 以 `OVERWRITE` 秒级重提，无需重传）或「取消保留原文档」。 | 新文档入库并实时推进状态；正常上传零打扰；静默轮询期间不清空列表、不打断用户当前筛选或抽屉操作；算力不足与重复文档均提供原位一键恢复动作。 | US-02, BR-03, BR-04, CHG-04 |
| FR-03 | 用户在自有知识库文档列表操作单条文档 | 目标 `docId` 及操作类型（覆盖新版本 / 编辑元信息与有效期 / 重试 / 下载原件 / 删除） | 1）**零停机覆盖**：打开抽屉上传新文件/图片或新正文调用 `POST /kb/:kbId/documents/:docId/override`，提示“新版本解析完成前旧版本持续提供服务”；<br>2）**编辑元信息**：弹窗修改标题与生效/失效时间调用 `PATCH /kb/:kbId/documents/:docId`（免重算向量）；<br>3）**失败重试**：`FAILED` 行透出可读失败原因并提供「重试」按钮调用 `POST /kb/:kbId/documents/:docId/retry`；<br>4）**安全拦截**：`REJECTED_UNSAFE` 行展示安全审核未通过提示与删除/重传入口；<br>5）**下载原件**：文件/图片型文档调用 `GET /kb/:kbId/documents/:docId/download-url` 新窗口下载；<br>6）**删除**：`AlertDialog` 确认后调用 `DELETE /kb/:kbId/documents/:docId`。 | 各操作即时反馈 L1 `toast` 并刷新列表；文档版本覆盖过程线上检索不中断。 | US-02, US-03, BR-03 |
| FR-04 | 用户在知识库右栏切换至「标准 Q&A」子视图 | 单条或批量 Q&A（标准问、相似问 ≤ 20 条、标准答、参考配图 ≤ 10 张、有效期）、导出格式（`json` / `csv`） | 右栏支持「文档资料 / 标准 Q&A」分段切换。Q&A 视图展示问答列表（标准问、相似问数量、回答摘要、启停状态、有效期、命中数）；支持在 640px 抽屉中新增单条或多条批量 Q&A（单次上限 500 条，支持 CSV/JSON 粘贴或表单逐条添加，配图走 `kb/image` 直传）调用 `POST /kb/:kbId/qa`；支持点击「导出」按 JSON 或 CSV 下载（`GET /kb/:kbId/qa/export`）。 | Q&A 入库后可立即在列表浏览、微调启停并参与检索；导出文件下载成功。 | US-04, BR-04 |
| FR-05 | 用户在文档列表点击「查看切片」或在 Q&A 列表点击「编辑」 | `kbId`、`docId`、切片分页参数、编辑后的切片正文/标准问/相似问/标准答/启停开关/有效期 | 打开 640px 右侧抽屉分页加载该文档父切片（`GET /kb/:kbId/documents/:docId/chunks`，消费 CHG-04 附带 `assets` 列表），每张切片卡片展示类型标签（文本/表格/图注/Q&A）、章节路径、页码、字符数、启停 `Switch` 及关联图片缩略图（走 `/kb/assets/:assetId/download-url` 预览）。对当前角色可写的自有库支持点击「编辑」原位修改文案/问答或切换启停并调用 `PATCH /kb/:kbId/chunks/:chunkId`；已挂载平台官方库及店长视角下的品牌通用库仅展示只读切片，隐藏所有编辑与开关控件。 | 切片修改后即刻保存并重新计算向量；已停用切片不再参与召回。 | US-03, BR-02, CHG-04 |
| FR-06 | 用户切换至商家端顶层「平台行业库」Tab | 挂载/卸载操作目标 `kbId` | 调用 `GET /kb/platform-catalog` 展示平台已发布（`PUBLISHED`）官方行业知识库卡片列表（名称、行业/业务标签、说明、文档数、挂载状态）。**老板（`tenant_owner`）**未挂载显示主操作「一键挂载」（`POST /kb/platform-catalog/:kbId/mount`），已挂载显示「已挂载」标记与「取消挂载」（`DELETE /kb/platform-catalog/:kbId/mount`，二次确认）；**店长（`store_manager`）**仅展示只读目录与挂载状态，隐藏挂载/卸载按钮并轻提示「仅企业老板可挂载或卸载平台行业库」。 | 老板挂载后左侧「已挂载平台库」分组立即新增该库且在召回测试中生效；店长浏览不误触 403。 | US-05, BR-01, BR-02 |
| FR-07 | 用户切换至商家端顶层「召回测试」Tab 并提交测试问题 | 提问内容、模拟门店（多店可见）、指定知识库范围（默认全部）、是否包含已挂载平台库、TopK（1–20，默认 5）、最低相关度阈值（0–1，默认 0.25）、是否开启重排（默认开启） | 调用 `POST /kb/sandbox/search` 返回命中结果并展示耗时（等宽 `ms`）与「高置信 Q&A 直答」提示标记（当 `highConfidenceQaMatch=true`）。每条命中结果卡片展示：来源知识库名、作用域标签、文档标题、章节路径与页码、**面向商家的匹配度定性标签（`≥80%` 高度匹配 / `50%~79%` 相关参考 / `<50%` 弱相关，附最终匹配度百分比）与人话命中依据胶囊**（如 `标准 Q&A 直答`、`当前门店优先`、`关键词 + 语义双命中`）、正文内容、**内嵌图缩略图**（通过 `GET /kb/assets/:assetId/download-url` 加载，点击放大查看原图与图注）、以及默认折叠的**「为什么找到这条？」**（展开后展示真正触发命中的原文片段 `matchedChildSnippet`、一句自然语言归因总结，以及「微调该片段」/「转为标准 Q&A」快捷纠偏入口；**商家端不展示向量分、全文分、RRF、重排分等原始算法分值**）。 | 用户可直观验证“是否召回正确内容与配图”、理解命中原因并在不满意时一键调优；空结果时给出放宽阈值或补充 Q&A 的明确引导。 | US-06, BR-04, BR-05 |
| FR-08 | 用户切换至商家端顶层「效果洞察」Tab | 时间窗口（近 7 天 / 近 30 天）、零命中问题「转为标准 Q&A」表单（目标可写自有库、标准问预填、相似问、标准答） | 调用 `GET /kb/analytics/overview?days=7\|30` 渲染 4 张概览指标卡（总检索次数、零命中次数、零命中率%、**P95 检索耗时**）与双栏榜单：左栏「高频零命中问题（Top 10）」每行带「转为标准 Q&A」操作按钮，点击打开快捷弹窗预填该问题并仅列出当前角色**可写**的自有知识库（若店长尚无本门店专属库则提示先创建），提交时强制传入 `sourceChannel: 'zero_hit_convert'` 调用 `POST /kb/:kbId/qa`；右栏「高频命中文档（Top 10）」展示文档标题、所属库（前端通过知识库列表 `kbId → name` 映射展示）、命中次数与最近命中时间。 | 高频盲区问题 1 次弹窗即可沉淀为标准 Q&A；提交后 `toast` 提示可前往召回测试验证。 | US-06, BR-01, BR-05 |
| FR-09 | 拥有 `admin.kb.read` 权限的平台管理员访问管理端 `/kb` | 路由跳转、Tab 切换 | 在管理端「AI 能力与运行」分组下紧邻「模型网关」新增「知识库」（`/kb`）一级导航。页面顶部提供 2 个 Tab：`平台官方行业库`、`跨租户运维与重建`。所有写操作（新建/编辑/上传/删除/重试/触发 Re-index）按 `admin.kb.manage` 控权，无写权限时隐藏或禁用并提示原因。 | 管理端导航入口、权限守卫与页面结构与管理端既有模块保持一致。 | US-07, US-08, BR-06 |
| FR-10 | 平台运营在管理端「平台官方行业库」Tab 维护官方库 | 官方库创建/编辑表单（名称、行业/业务标签、说明、状态 `ACTIVE`/`PUBLISHED`/`ARCHIVED`）、文档/图片/纯文本上传表单、批量 Q&A 表单、Q&A 微调/启停 | 采用 Master-Detail 双栏：左栏展示所有 `PLATFORM_SHARED` 官方库（`GET /kb/platform`），支持新建（`POST /kb/platform`）、编辑与切换发布/归档状态（`PATCH /kb/platform/:kbId`，仅 `PUBLISHED` 对商家目录可见）；右栏支持切换文档/Q&A 列表（消费 CHG-02）、直传文件/图片或录入纯文本（消费 CHG-03 + `POST /kb/platform/:kbId/documents`）、批量录入 Q&A（`POST /kb/platform/:kbId/qa`）、Q&A 原位编辑与启停（消费 CHG-02）、失败重试与删除文档，并支持解析中文档 4 秒静默轮询。文档内容更新通过删除后重传完成。 | 平台运营可在界面独立完成官方行业库的建库、传资料、维护 Q&A、查状态、发布上线与下线归档闭环。 | US-07, CHG-02, CHG-03 |
| FR-11 | 平台运维在管理端「跨租户运维与重建」Tab 排查全平台状态 | 筛选条件（租户名称或租户 ID 筛选、文档状态筛选、分页参数）、失败文档「重试」点击 | 顶部展示脱敏健康概览卡（`GET /kb/tenants/overview`，消费 CHG-02 补齐跨租户汇总统计：全平台知识库总数、文档总数、解析中文档数、失败文档数）；下方展示跨租户脱敏文档状态表（`GET /kb/tenants/documents`，消费 CHG-02 补齐 `tenantName`、`kbName` 脱敏元信息与 `keyword` 检索，列含：租户（主行租户名称 + 次行等宽租户 ID）、知识库（主行知识库名称 + 次行等宽知识库 ID）、文档标题、来源类型、状态、文件大小/页数、错误码与脱敏错误摘要、更新时间、操作列固定右侧）。**绝对严禁展示或拉取任何租户文档原文、切片正文、Q&A 内容或原件下载链接**。对 `FAILED` 行提供「重试」按钮调用 `POST /kb/tenants/:tenantId/documents/:docId/retry`。 | 运维无需对照 ID 即可快速识别异常租户与知识库并一键重跑，同时严格守住租户正文数据隐私边界。 | US-08, BR-06, CHG-02 |
| FR-12 | 平台运维在管理端触发平滑 Re-index 或查看任务进度 | 目标 `kbId`（可从平台官方库或跨租户文档行快捷发起）、目标向量模型 Key（`targetModelKey`，下拉自管理端模型网关已启用 `EMBEDDING` 模型 + 默认项 `embedding.default`）、目标维度（`targetDimensions`，如 `1024`/`1536`）、计费归属（`PLATFORM` 平台承担 / `TENANT` 租户承担） | 打开 640px 抽屉：上半区提供平滑 Re-index 触发表单（目标模型优先下拉选取已启用向量模型并联动提示推荐维度，附带零停机双版本切换说明）并调用 `POST /kb/:kbId/reindex`；下半区展示该知识库的历史与进行中 Re-index 任务列表（`GET /kb/:kbId/reindex-jobs`，含目标模型、维度、计费归属、进度/状态、失败原因与起止时间），存在 `QUEUED / RUNNING` 任务时自动静默轮询刷新。 | 平台向量模型升级可可视化触发与观测，避免手填模型 Key 出错，平台承担模式免扣租户积分。 | US-08, BR-07 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| CHG-01 | 商家端侧边栏渲染与访问 `/knowledge` | 路由注册表 [apps/web-merchant/src/router/routes.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/router/routes.tsx) | 原行为：`/knowledge` 指向 `ComingSoonState` 占位页，且描述与 `capabilities` 包含“违禁词清单 / 行业违禁词清单”残余文案 → 本次行为：移除占位页挂载并接入真实 `KnowledgePage`，将描述更新为「维护品牌资料、门店知识、标准 Q&A 与平台行业库，为数字员工提供精准检索依据」，彻底清除“违禁词”残余文案。 | 商家端点击侧栏「知识库」进入完整工作台，文案与 `/settings/compliance` 语义彻底边界清晰。 | FR-01, US-01 |
| CHG-02 | 管理端运营维护平台官方行业库及查看跨租户健康汇总 | `kbId`（校验属于 `PLATFORM_TENANT_ID` 且 `scope = PLATFORM_SHARED`）、分页/筛选参数、`docId`、`chunkId` | 原行为：[admin-kb.routes.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/kb/admin-kb.routes.ts) 仅有平台库 `POST` 提交接口，无列表/微调/删除/重试接口，`GET /kb/tenants/overview` 仅返回租户维度列表不含解析中/失败汇总数，且 `GET /kb/tenants/documents` 仅返回裸 `tenantId`/`kbId` 不含可读名称 → 本次行为：1）补齐 5 个严格限定 `PLATFORM_TENANT_ID` 的平台库薄路由：`GET /kb/platform/:kbId/documents`、`GET /kb/platform/:kbId/qa`（`admin.kb.read`）、`PATCH /kb/platform/:kbId/chunks/:chunkId`、`DELETE /kb/platform/:kbId/documents/:docId`、`POST /kb/platform/:kbId/documents/:docId/retry`（`admin.kb.manage`），直接复用 `KbManagementService`；2）在 `GET /kb/tenants/overview` 返回体增加 `summary: { totalKbs, totalDocs, processingDocCount, failedDocCount }`（保留既有租户明细字段向后兼容）；3）在 `GET /kb/tenants/documents` 关联 `tenants` 与 `knowledge_bases` 补齐 `tenantName`、`kbName` 脱敏元信息，并在 `AdminListTenantKbDocsQuerySchema` 新增 `keyword`（支持按租户名称模糊匹配或租户 ID 精确匹配，保留 `tenantId` 向后兼容）。 | 管理端可完整浏览、微调 Q&A、重试与清理官方行业库资料；跨租户概览卡与文档表直接可读租户/知识库名称并支持按名称或 ID 检索；越权访问租户私域库返回 404/403。 | FR-10, FR-11, BR-06 |
| CHG-03 | 管理端运营向平台官方行业库上传 PDF/Office 文档或独立图片 | 直传预签请求（限定 `bizDomain='kb'` 且 `bizScene ∈ {'document','image'}`）、文件元信息、`fileId` | 原行为：仅商家端存在 `/api/v1/merchant/files/presign` 与 `/confirm`，且 [app.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/app.ts#L736-L760) 中 `kb/document`、`kb/image` 策略绑定了单个 `requiredPermission: 'kb.manage'`，导致 `FileService.presignUpload` 对 `platform_admin` 返回 403 → 本次行为：1）扩展 `FileScenePolicy` 支持 `requiredPermissions?: readonly PermissionCode[]`（任一权限命中即可），为 `kb/document` 与 `kb/image` 配置 `['kb.manage', 'admin.kb.manage']`；2）在 `apps/api/src/modules/file/` 新增管理端受控直传薄路由 `/api/v1/admin/files/presign` 与 `/api/v1/admin/files/:fileId/confirm`（绑定 `PLATFORM_TENANT_ID` 与 `admin.kb.manage`，白名单仅放行 `kb/document` 与 `kb/image`）。 | 管理端可复用 `@lingshu/ui` `FileUploader` 将官方文档与图片直传至平台 COS 空间并提交入库，且不破坏商家端原有权限校验。 | FR-10, BR-06 |
| CHG-04 | 商家端查看切片关联图片、按关键词搜索文档及提交东八区有效期 | `docId`、文档列表 `keyword`、`effectiveFrom`/`expiresAt` ISO 时间串 | 原行为：1）`listDocChunks` 仅返回父切片行未附带 `kb_chunk_assets`；2）`listDocuments` 忽略了 `KbPaginationQuerySchema.keyword`；3）[kb.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/kb.ts#L160-L161) 等 5 处有效期字段使用 `z.string().datetime()` 不接受 `+08:00` 偏移 → 本次行为：1）`listDocChunks` 批量调用 `kbDocumentRepository.listAssetsByParentIds` 为每个父切片附加 `assets`（零 N+1）；2）`listDocuments` 补齐 `keyword` 标题 `ilike` 过滤；3）`@lingshu/shared` 5 处有效期字段放宽为 `z.string().datetime({ offset: true })`。 | 切片抽屉可真实展示内嵌图缩略图，文档搜索与东八区有效期提交全链路无契约报错。 | FR-02, FR-03, FR-04, FR-05 |

## 5. UI 视觉与交互（按需）

> 视觉与交互规范遵循 [`.agents/skills/lingshu-ui-ux/SKILL.md`](../../../.agents/skills/lingshu-ui-ux/SKILL.md)、[`docs/design/lingshu-design-v4.html`](../../../docs/design/lingshu-design-v4.html) 与 [`mai-specs/_ui/PROTOTYPE_BASELINE.md`](../../_ui/PROTOTYPE_BASELINE.md)。严禁紫粉系色值；`apps/*` 严禁手写颜色/字阶/圆角/阴影类与原生 HTML 交互控件，全部通过 `@lingshu/ui` 语义原语与组件封装；编码与评审须叠加 `web-design-guidelines` 离线逐行审计。

### UI-01：商家端 `/knowledge` 知识库工作台

**设计依据与原型**：静态高保真原型 [prototype/index.html](prototype/index.html)（默认视图：商家端 `/knowledge`，支持底部 `.proto-bar` 切换 4 个 Tab、单/多店模式、平台只读态、空态、解析中/失败/拦截态、上传/切片抽屉与零命中转 Q&A 弹窗）；复用基线 `mai-specs/_ui/base.css` 与 `packages/ui/src/tokens.css`。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 顶层页头与 4 Tab 栏 | 新增 | 使用 `UnderlineTabs` 提供 `知识库` / `平台行业库` / `召回测试` / `效果洞察` 4 个平级页签；遵循同屏唯一主操作原则（NFR-02），页头右侧不重复放 `primary` 按钮（左栏顶部用 `variant="secondary"` 放置「新建知识库」，页面唯一 `variant="primary"` 聚焦右栏当前核心动作如「上传资料」或「新增 Q&A」，空态无库时聚焦「新建首个知识库」）。 | FR-01, FR-06, FR-07, FR-08, NFR-02 |
| 左侧知识库列表栏（260px） | 新增 | 在「知识库」Tab 左侧分组列出「品牌通用」「门店专属」（单店且为老板时隐藏此组）「已挂载平台库」；顶部提供轻量次按钮「新建知识库」；每项展示库名称、文档数（等宽数字）及只读标识；选中态使用品牌浅蓝底 + 品牌蓝文字；组项旁提供轻量操作菜单。 | FR-01, BR-01 |
| 右侧文档/Q&A 工作区 | 新增 | 顶栏展示当前库名称、作用域 `Tag`、向量规格摘要、分段控件 `SegmentedControl`（文档资料 / 标准 Q&A）及唯一主操作按钮（「上传资料」或「新增 Q&A」`variant="primary"`；平台只读库与店长视角下的品牌通用库均隐藏写按钮并展示对应只读提示条）。下方 `DataTable` 宽表首列标题 `sticky: 'left'`、操作列 `sticky: 'right'`，行内操作统一 `variant="text"`，删除/归档用 `variant="danger-outline"`。 | FR-02, FR-03, FR-04, BR-02 |
| 上传资料 / 覆盖版本抽屉（640px `Drawer`） | 新增 | 顶部 `SegmentedControl` 切换「上传文件 / 上传图片 / 粘贴纯文本」；文件与图片复用 `@lingshu/ui` `FileUploader`（拖拽 + 点击、显示大小/格式限制与进度）；高级选项折叠收纳 PDF 强制 OCR、图片解析模式与有效期 `DateRange`；**不常驻「重复文件处理」下拉框**，仅在提交命中 `409 KB_DUPLICATE_DOCUMENT` 时原位弹出冲突提示（展示已有文档标题）供用户选择「零停机覆盖已有文档」（免重传）或取消。 | FR-02, FR-03 |
| 切片浏览与原位微调抽屉（640px `Drawer`） | 新增 | 分页展示父切片卡片列表，每卡显示切片类型 `Tag`、章节路径/页码、启停 `Switch`、正文及关联图片缩略图；点击「编辑」在卡片内原位展开 `Textarea` / Q&A 表单与保存按钮（不二次套弹窗）。 | FR-05 |
| 召回测试沙箱（Tab 3） | 新增 | 左侧/顶部精简参数区（提问输入框 + 主按钮「开始测试」`variant="primary"`，门店/库范围/TopK/阈值/重排收纳于折叠筛选条）；结果区展示耗时与命中卡片列表（含匹配度定性标签与人话命中依据胶囊），内嵌图直接缩略展示并支持点击弹 `Modal` 放大；每卡底部默认折叠 `Accordion`「为什么找到这条？」，展示触发命中的原文片段、自然语言归因总结及「微调该片段」「转为标准 Q&A」纠偏入口，不暴露 RRF 等原始算法分值。 | FR-07 |
| 效果洞察与零命中转 Q&A（Tab 4） | 新增 | 右上 `SegmentedControl` 切换「近 7 天 / 近 30 天」；4 张 `StatCard`（等宽数字）；下方双栏 `Card` 分别展示 Top 10 零命中问题（每行「转为标准 Q&A」`variant="text"`，点开 `Modal` 快捷入库）与 Top 10 命中文档。 | FR-08 |

**状态与反馈**：
- **加载态**：首次加载使用 `PageSkeleton` / 表格骨架；静默轮询仅平滑更新状态列，禁止整表闪烁。
- **空态**：无知识库时展示 `EmptyState` + 1 个主行动「新建首个知识库」与次行动「挂载平台行业库」；空库引导「上传首份资料」；无检索记录展示「暂无检索数据，前往召回测试试跑」。
- **异常与降级**：文档 `FAILED` 在状态旁以 `Tooltip`/`InlineCallout` 展示可读失败原因 + 行内「重试」；`REJECTED_UNSAFE` 提示安全审核未通过；重复文档（`409 KB_DUPLICATE_DOCUMENT`）仅在提交检测到重复时原位弹出冲突提示（展示 `existingDocumentTitle`），支持一键「零停机覆盖已有文档」（复用已上传 `storageFileId` 免重传）或取消保留原文档；知识库达上限（`403 KB_QUOTA_EXCEEDED`）或算力不足（`INSUFFICIENT_CREDITS` / 算力冻结）弹出 `InlineCallout` 附直达 `/settings/billing` 链接；删除知识库/文档/取消挂载均走 `AlertDialog`。

### UI-02：管理端 `/kb` 知识库运营台

**设计依据与原型**：静态高保真原型 [prototype/index.html](prototype/index.html)（底部 `.proto-bar` 切换至「管理端 · 平台官方行业库」与「管理端 · 跨租户运维与重建」及「Re-index 抽屉」）。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 管理端侧栏入口 | 新增 | 在「AI 能力与运行」分组紧邻「模型网关」新增「知识库」（`/kb`，`BookOpen` 图标）。 | FR-09 |
| Tab 1：平台官方行业库 | 新增 | Master-Detail 双栏：左栏展示官方库列表与状态 `StatusBadge`（草稿/已发布/已归档）及次按钮「新建官方库」（`variant="secondary"`）；右栏支持切换文档/Q&A、上传文件/图片/纯文本（唯一 `variant="primary"`）、批量 Q&A 与单条 Q&A 原位微调/启停、发布/归档切换、失败重试、删除及发起 Re-index。 | FR-10, CHG-02, CHG-03 |
| Tab 2：跨租户运维与重建 | 新增 | 顶部 `InlineCallout` 轻提示隐私红线（COPY-07）+ 4 张脱敏概览 `StatCard`（全平台知识库数、文档总数、解析中文档、失败待处理）；下方筛选条（租户名称或 ID 输入 + 状态下拉 + 查询/重置）与跨租户脱敏文档 `DataTable`（租户/知识库列主行展示可读名称、次行等宽小字展示 ID；右侧固定操作列：`重试` 仅 `FAILED` 可点、`重建索引` 打开 640px Re-index 抽屉）。 | FR-11, FR-12 |
| 平滑 Re-index 抽屉（640px `Drawer`） | 新增 | 上半区提交表单（目标向量模型下拉：复用模型网关已启用 `EMBEDDING` 模型 + `embedding.default` 默认路由项、目标向量维度下拉 `1024 / 1536`、计费归属 `RadioGroup`：平台承担免扣租户积分 / 租户承担）；下半区展示该库 Re-index 任务历史表（状态、模型/维度、进度、错误信息与时间）。 | FR-12 |

**状态与反馈**：与 UI-01 保持统一四级反馈规范；所有写按钮在仅具备 `admin.kb.read` 时隐藏或禁用；Re-index 属于高影响操作，提交前在按钮文案或确认区明确标注计费归属与双版本零停机切换说明。

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **商家端角色权限与单/多店自适应**：`/knowledge` 路由受 `kb.manage` 控权（`tenant_owner` 与 `store_manager` 可进入，`store_operator` 不展示导航且路由拦截）。**严格对齐 976 后端权限模型**：1）`tenant_owner` 可管理全部自有库及挂载/卸载平台行业库；单店时默认折叠「门店专属」分组与新建库门店选择器（默认创建 `TENANT_GLOBAL`），多店（≥ 2 家）显式按「品牌通用 / 门店专属」分组；2）`store_manager` 仅可新建与写操作本门店 `STORE_SCOPED` 知识库（即使单店也自动以本门店 `STORE_SCOPED` 提交，不暴露冗余选店控件），对「品牌通用（`TENANT_GLOBAL`）」与「平台官方库」均为只读，不可挂载/卸载平台库。 | FR-01, FR-06, FR-07, FR-08 |
| BR-02 | **三层作用域只读与删除保护**：`PLATFORM_SHARED` 平台官方库在商家端对全部角色严格只读（可看文档、看切片、参与召回测试，不可修改/删除；仅 `tenant_owner` 可挂载/取消挂载）。`TENANT_GLOBAL` 品牌通用库仅 `tenant_owner` 可写，对 `store_manager` 严格只读（展示 COPY-09 并隐藏全部写按钮）。 | FR-01, FR-05, FR-06 |
| BR-03 | **文档入库格式、体积与静默轮询边界**：文件支持 PDF/DOCX/XLSX/CSV/MD/TXT（≤ 50MB，PDF ≤ 200 页）；图片支持 PNG/JPG/WEBP（≤ 20MB）；纯文本 ≤ 500,000 字；批量 Q&A 单次 ≤ 500 条（单条相似问 ≤ 20、配图 ≤ 10）。仅当列表存在非终态（`QUEUED / PARSING / MODERATION / EMBEDDING`）文档时，前端以 4 秒间隔静默轮询，页面切后台或卸载时立即清理定时器。 | FR-02, FR-04, FR-10 |
| BR-04 | **算力门禁与受控签名资产**：文档入库、切片微调重算向量与召回沙箱均受 985/995 算力门禁约束，接口返回算力不足/账户冻结错误时，前端不得吞错，必须展示原因与直达 `/settings/billing` 的恢复动作。所有切片内嵌图与文档原件必须通过受控签名接口（`/download-url`）按需获取临时 URL，严禁拼接持久化裸链。 | FR-02, FR-03, FR-05, FR-07 |
| BR-05 | **零命中转 Q&A 归因与可写库限定**：从「效果洞察」Top 10 零命中问题发起「转为标准 Q&A」时，请求体强制写入 `sourceChannel: 'zero_hit_convert'`，目标库下拉仅列出当前角色**可写**的活跃自有库（老板可选品牌通用与门店专属，店长仅可选本门店专属库；不可选已挂载平台库）。 | FR-08 |
| BR-06 | **管理端隐私红线与平台库隔离**：管理端 `admin.kb.read` 仅可读取平台官方库列表/内容、跨租户健康概览、脱敏文档元信息（标题、来源类型、状态、大小/页数、错误码与脱敏错误摘要）与 Re-index 任务；`admin.kb.manage` 才可执行平台库写操作、租户失败文档重试与 Re-index 触发。管理端前端与后端（含 CHG-02、CHG-03）**严禁提供或展示任何租户私域文档原文、切片正文、Q&A 内容或租户原件下载能力**。 | FR-09, FR-10, FR-11, CHG-02, CHG-03 |
| BR-07 | **Re-index 计费归属显式声明**：管理端发起平滑 Re-index 默认选中 `billingOwner = 'PLATFORM'`（平台模型升级免扣租户积分），切换为 `TENANT` 时须在界面给出醒目提示。 | FR-12 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **UI 工程红线（U1–U5）与零紫色**：`apps/web-merchant` 与 `apps/web-admin` 零紫色、零十六进制/任意值类、零直接视觉工具类（U4）、零原生 `<button>/<input>/<select>/<option>/<textarea>`；新增 `@lingshu/ui` 导出必须登记画廊 `registry.ts`（U5）。 | `pnpm check:constraints` 全绿；`pnpm typecheck` 与双端生产构建通过。 |
| NFR-02 | **表格与按钮交互规范**：宽表首列 `sticky: 'left'`、操作列 `sticky: 'right'`；行内操作禁用 `secondary`/`ghost` 块状按钮；每个页面/抽屉/弹窗有且仅有 1 个显式 `variant="primary"` 主操作；无裸 `JSON.stringify`。 | 静态检查 + 人工/浏览器走查。 |
| NFR-03 | **Web 可访问性逐行审计**：覆盖语义地标、键盘 Tab/Esc/方向键可达、焦点陷阱与回位、图标按钮 `aria-label`、异步状态 `aria-live="polite"`、输入法 `isComposing` 保护。 | 离线直读 `.agents/skills/web-design-guidelines/references/command.md` 逐行审计，P0/P1 缺陷清零。 |
| NFR-04 | **后端补齐接口真机验证**：CHG-02、CHG-03、CHG-04 新增/扩展后端路由与查询须补充真实 PG + Redis 集成测试，验证 `PLATFORM_SHARED` 越权拦截（访问租户私域库返回 404/403）、`platform_admin` 跨权限策略直传成功、切片批量附带 `assets`、标题 `keyword` 筛选、`+08:00` 有效期兼容及测试数据零残留。 | 传入本地真机 PG/Redis 连接串执行集成测试全部通过。 |

## 7. 范围与边界（Scope）

- **包含**：
  - 商家端 `/knowledge` 完整 4 Tab 工作台（FR-01 ~ FR-08）及路由占位文案清理（CHG-01）。
  - 管理端 `/kb` 2 Tab 运营台（FR-09 ~ FR-12）与侧栏导航注册。
  - 管理端平台官方库维护、文件直传策略扩展与 976 查询契约最小补齐（CHG-02、CHG-03、CHG-04）。
  - `@lingshu/shared` 补充知识库状态/作用域/来源类型中文映射 SSOT；若涉及 `@lingshu/ui` 新增/扩展组件，同步登记画廊 `/ui-preview`。
- **不包含**：
  - 音视频转写（`AUDIO_VIDEO`）与网页爬虫抓取（`WEB_URL`）入库（976 底座预留至二期）。
  - 对话流内 A2UI 卡片式直接入库与 HITL 审核回写（归属后续 Wave 3 数字员工对话流 Feature，976 已预留 `sourceChannel`）。
  - 管理端平台官方库的文档零停机版本覆盖与文档父切片抽屉微调（本期平台官方库文档通过删除后重传更新，标准 Q&A 支持列表查看与原位微调/启停）。
  - 传统多级无限嵌套文件夹树、文档协同在线编辑（Word/Markdown 编辑器）与租户自选底层向量模型。
- **依赖**：
  - 976 企业级知识库底座（`@lingshu/kb`、`apps/api/src/modules/kb/*`）已交付验收。
  - 993 通用对象存储直传服务（`FileService`、`FileUploader`）与 978/979 模型路由底座已就绪。

## 8. 研发资源（按需）

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 静态高保真原型 | [prototype/index.html](prototype/index.html) | 双端交互与全状态评审基线（UI-01、UI-02） | 已生成，待人工确认 |
| RES-02 | 权威设计真源 | [lingshu-design-v4.html](../../../docs/design/lingshu-design-v4.html) | 色阶、圆角、阴影与组件质感基准 | 已核验 |
| RES-03 | 后端共享契约 | [packages/shared/src/kb.ts](../../../packages/shared/src/kb.ts) | 请求/响应 Schema、常量与 DTO | 已核验 |
| RES-04 | 商家端后端路由 | [apps/api/src/modules/kb/merchant-kb.routes.ts](../../../apps/api/src/modules/kb/merchant-kb.routes.ts) | 23 个商家端 API 端点契约 | 已核验 |
| RES-05 | 管理端后端路由 | [apps/api/src/modules/kb/admin-kb.routes.ts](../../../apps/api/src/modules/kb/admin-kb.routes.ts) | 10 个既有端点 + CHG-02 补齐落位 | 已核验 |
| RES-06 | 可访问性审计清单 | [.agents/skills/web-design-guidelines/references/command.md](../../../.agents/skills/web-design-guidelines/references/command.md) | 编码自检与代码评审逐行审计依据（NFR-03） | 已核验 |

### 最终文案（按需）

| 文案 ID | 位置/触发状态 | 最终文字 | 变量与格式规则 |
|---|---|---|---|
| COPY-01 | 商家端侧栏 `/knowledge` 描述 | `维护品牌资料、门店知识、标准 Q&A 与平台行业库，为数字员工提供精准检索依据。` | 纯文本，无“违禁词”残余 |
| COPY-02 | 管理端侧栏 `/kb` 标题与描述 | 标题：`知识库`；描述：`维护平台官方行业知识库，观测跨租户解析状态与向量索引重建。` | 置于「AI 能力与运行」下 |
| COPY-03 | 商家端平台官方库只读提示 | `平台官方行业库为只读资产，可查阅资料并参与数字员工检索，如需调整可取消挂载或补充自有资料。` | 展示于已挂载平台库顶栏 |
| COPY-04 | 商家端文档零停机覆盖提示 | `新版本解析完成前，当前生效版本将继续为数字员工提供检索服务，不中断线上回答。` | 展示于覆盖版本抽屉顶部 |
| COPY-05 | 商家端文档合规拦截态 | `内容未通过安全审核，已阻止入库。请修改资料后重新上传，或删除此记录。` | `status = REJECTED_UNSAFE` |
| COPY-06 | 商家端算力不足降级提示 | `当前算力积分不足或账户已冻结，暂无法执行入库或召回测试。` + 按钮 `前往订阅与账本` | 命中算力门禁错误码时展示 |
| COPY-07 | 管理端跨租户运维隐私声明 | `隐私保护生效中：当前视图仅展示文档元信息（标题、类型、状态、大小）与错误摘要，无法查看任何租户的文档原文、切片正文、问答内容或下载原件。` | 常驻于管理端 Tab 2 顶部 |
| COPY-08 | 管理端 Re-index 计费提示 | `后台双版本重建并在完成后原子切换，期间检索零停机。选择「平台承担」时免扣租户算力积分。` | 展示于 Re-index 抽屉 |
| COPY-09 | 商家端店长查看品牌通用库只读提示 | `品牌通用知识库由企业老板统一维护，当前为只读视图。如需补充本店专属资料，请切换或新建门店专属知识库。` | 展示于店长选中 `TENANT_GLOBAL` 时的顶栏 |
| COPY-10 | 商家端重复文档冲突引导 | `知识库中已存在《{existingDocumentTitle}》（与本次上传内容相同），是否用本次文件零停机覆盖已有文档？` | 命中 `409 KB_DUPLICATE_DOCUMENT` 时原位弹出 |

### 业务枚举与预置数据（按需）

| 枚举/字段 | 值 | 显示名/含义 | 默认、排序、停用或空值规则 |
|---|---|---|---|
| `KbScope` | `TENANT_GLOBAL` / `STORE_SCOPED` / `PLATFORM_SHARED` | `品牌通用` / `门店专属` / `平台官方` | 商家新建默认 `TENANT_GLOBAL`；左栏按此顺序分组 |
| `KbStatus` | `ACTIVE` / `PUBLISHED` / `ARCHIVED` | `使用中`（平台库称 `草稿`）/ `已发布` / `已归档` | 商家端默认 `ACTIVE`；平台官方库仅 `PUBLISHED` 对商家目录可见 |
| `KbSourceType` | `FILE` / `IMAGE` / `PLAIN_TEXT` / `QA_SET` | `文件` / `图片` / `纯文本` / `标准 Q&A` | 图标与文字并存 |
| `KbDocumentStatus` | `QUEUED` / `PARSING` / `MODERATION` / `EMBEDDING` / `READY` / `REJECTED_UNSAFE` / `FAILED` | `排队中` / `解析中` / `安全审核中` / `向量化中` / `已就绪` / `审核未通过` / `处理失败` | 前 4 态触发 4 秒静默轮询；`READY` 绿色，`FAILED`/`REJECTED_UNSAFE` 红色，处理中品牌蓝 |
| `KbImageParseMode` | `STANDARD_VLM` / `HIGH_DENSITY_OCR` | `标准图文理解（推荐）` / `高密票据与合同 OCR` | 默认 `STANDARD_VLM` |
| `KbChunkType` | `TEXT` / `TABLE` / `IMAGE_DESC` / `QA` | `文本` / `表格` / `图注` / `问答` | 切片抽屉 `Tag` 展示 |
| `KbReindexStatus` | `QUEUED` / `RUNNING` / `COMPLETED` / `FAILED` | `排队中` / `重建中` / `已完成` / `失败` | 前 2 态触发静默轮询 |
| `KbReindexBillingOwner` | `PLATFORM` / `TENANT` | `平台承担（免扣租户积分）` / `租户承担` | 默认 `PLATFORM` |

## 9. 验收标准（Acceptance Criteria）

### AC-01：商家端 `/knowledge` 激活、权限控权与单/多店自适应

**关联**：FR-01, CHG-01, BR-01

- **Given**：系统存在单店租户 A 与多店租户 B，且账号分别具备 `tenant_owner`、`store_manager`、`store_operator` 角色。
- **When**：不同角色访问商家端侧边栏及 `/knowledge`。
- **Then**：老板与店长可见「知识库」入口并进入 4 Tab 工作台，页面与路由描述中无“违禁词”残余文案；执行专员不可见入口且直访被拦截。单店老板不展示冗余门店选择且默认创建 `TENANT_GLOBAL`；多店老板正常按「品牌通用 / 门店专属 / 已挂载平台库」分组；店长查看品牌通用库呈只读态（显示 COPY-09、隐藏写按钮），新建库固定归属本门店 `STORE_SCOPED`，不触发 403。
- **验证方式**：前端单测 + 浏览器双角色/单多店实测。

### AC-02：商家端多源入库与 4 秒静默轮询闭环

**关联**：FR-02, BR-03, BR-04

- **Given**：商家老板已选中自有知识库。
- **When**：分别提交 1 份 PDF/Markdown 文件、1 张独立图片（选择解析模式）与 1 段纯文本。
- **Then**：上传表单不常驻重复文件处理选项；文件与图片通过 `kb/document`、`kb/image` 直传 COS 并创建文档记录；支持按标题关键词与状态筛选；存在处理中文档时每 4 秒静默刷新列表（无整表 Loading 闪烁），全部变为 `已就绪` 或终态后自动停止轮询。仅当重复上传命中 `409 KB_DUPLICATE_DOCUMENT` 时原位提示已有文档标题并支持一键「零停机覆盖已有文档」（复用已上传文件免重传）或取消；算力不足或知识库配额超限时展示原位提示与直达 `/settings/billing` 按钮。
- **验证方式**：真机 API 联调 + 浏览器网络面板观察轮询启停。

### AC-03：文档零停机覆盖、失败重试、合规拦截与删除确认

**关联**：FR-03, BR-03

- **Given**：知识库内存在 `READY`、`FAILED` 与 `REJECTED_UNSAFE` 状态文档。
- **When**：对 `READY` 文档发起覆盖新版本、修改有效期、下载原件；对 `FAILED` 文档点击重试；对 `REJECTED_UNSAFE` 文档查看提示并删除。
- **Then**：覆盖抽屉展示零停机说明并提交 `override`；修改有效期无需重算向量即时生效；`FAILED` 行透出可读失败原因且重试后重置为 `排队中`；`REJECTED_UNSAFE` 展示安全拦截文案；删除经 `AlertDialog` 确认后移除。
- **验证方式**：真机联调 + 浏览器交互走查。

### AC-04：标准 Q&A 批量维护、切片浏览与原位微调

**关联**：FR-04, FR-05, BR-02

- **Given**：商家自有库存在已就绪文档与 Q&A，且已挂载 1 个平台官方库。
- **When**：在自有库批量录入 Q&A（含相似问与配图）、导出 CSV/JSON、打开文档切片抽屉原位编辑正文并切换启停开关；再切换到已挂载平台官方库查看切片。
- **Then**：自有库 Q&A 入库与导出正常，切片原位微调与启停即时保存；平台官方库严格只读，隐藏所有上传、编辑、启停与删除控件。
- **验证方式**：真机联调 + 浏览器交互走查。

### AC-05：平台官方行业库目录挂载与卸载

**关联**：FR-06, BR-02

- **Given**：管理端已发布至少 1 个 `PUBLISHED` 状态官方行业库。
- **When**：商家在「平台行业库」Tab 点击「一键挂载」，随后点击「取消挂载」。
- **Then**：老板挂载后左侧「已挂载平台库」分组立即出现该库并可参与召回测试，取消挂载经确认后移除；店长访问「平台行业库」Tab 仅见只读目录与状态，无挂载/卸载写按钮。
- **验证方式**：双端联动真机验证。

### AC-06：带图溯源召回测试沙箱

**关联**：FR-07, BR-04

- **Given**：知识库内包含带内嵌图或配图的已就绪文档/Q&A。
- **When**：在「召回测试」Tab 输入问题并调整 TopK/阈值/是否含平台库/重排开关后点击「开始测试」。
- **Then**：展示耗时（等宽 `ms`）、命中结果卡片（来源库/页码/章节路径、匹配度定性标签与人话命中依据胶囊）、通过 `/kb/assets/:assetId/download-url` 加载的内嵌图缩略图（点击可灯箱放大），以及默认折叠的「为什么找到这条？」（展开后展示触发命中的原文片段、自然语言归因及「微调该片段」「转为标准 Q&A」操作，不暴露向量/全文/RRF/重排等算法分值）。
- **验证方式**：真机检索联调 + 浏览器视觉检查。

### AC-07：效果洞察与高频零命中一键转标准 Q&A

**关联**：FR-08, BR-05

- **Given**：租户近 7 天存在检索日志及零命中问题。
- **When**：切换 7/30 天统计，点击 Top 10 零命中问题行的「转为标准 Q&A」，选择自有库并补充标准答提交。
- **Then**：4 项统计指标（含 P95 检索耗时）与双栏榜单准确渲染（等宽数字，所属库名正确映射）；零命中转 Q&A 弹窗仅列当前角色可写自有库，提交请求携带 `sourceChannel: 'zero_hit_convert'`，目标库新增对应 Q&A 且可在召回测试中验证命中。
- **验证方式**：真机联调 + 网络请求载荷核对。

### AC-08：管理端 `/kb` 平台官方行业库全生命周期维护（含后端补齐）

**关联**：FR-09, FR-10, CHG-02, CHG-03, BR-06

- **Given**：平台管理员登录管理端并具备 `admin.kb.read` 与 `admin.kb.manage` 权限。
- **When**：进入「AI 能力与运行 → 知识库」，创建官方行业库，直传 1 份文档/图片并提交 1 组 Q&A，查看库内文档与 Q&A 列表，将库状态切换为 `已发布`。
- **Then**：管理端文件直传（`/api/v1/admin/files/presign` + `/confirm`）与平台库列表/删除/重试端点正常工作；官方库发布后商家端「平台行业库」Tab 立即可见。
- **验证方式**：PG + Redis 真机集成测试 + 双端浏览器联调。

### AC-09：管理端跨租户脱敏运维监控、重试与隐私红线

**关联**：FR-11, CHG-02, BR-06, NFR-04

- **Given**：平台存在多租户文档，包含正常与 `FAILED` 状态。
- **When**：管理端进入「跨租户运维与重建」Tab，按租户名称或租户 ID / 状态筛选，对 `FAILED` 文档点击「重试」；并用测试脚本尝试通过管理端平台库接口传入租户私域 `kbId`。
- **Then**：页面仅显示脱敏统计、文档元信息与错误摘要，无任何租户原文、切片或原件下载入口；重试触发后状态回落 `排队中`；越权传入租户 `kbId` 访问管理端平台库端点被严格拒绝（404/403）。
- **验证方式**：PG + Redis 越权集成测试 + 浏览器检查。

### AC-10：管理端知识库级平滑 Re-index 与任务进度观测

**关联**：FR-12, BR-07

- **Given**：平台管理员在管理端选定平台库或租户文档关联的 `kbId`。
- **When**：打开 Re-index 抽屉，选择目标模型 Key、目标维度与计费归属（默认平台承担），点击触发并查看任务列表。
- **Then**：创建 `kb_reindex_jobs` 记录并显示在任务列表中，进行中任务自动静默轮询直至终态；界面清晰区分 `平台承担` 与 `租户承担`。
- **验证方式**：真机联调 + 浏览器走查。

### AC-11：UI 工程门禁（U1–U5）、零紫色与可访问性审计

**关联**：NFR-01, NFR-02, NFR-03

- **Given**：973 双端前端与共享组件代码实现完毕。
- **When**：执行全仓 `pnpm check:constraints`、`pnpm typecheck`、双端生产构建及 `web-design-guidelines` 离线逐行审计。
- **Then**：U1–U5 与 L3 门禁 0 报错，无紫色/硬编码色值/原生交互控件，宽表操作列固定且无灰白块状行内按钮，P0/P1 可访问性缺陷清零。
- **验证方式**：自动化脚本 + 离线审计报告。

## 待确认事项

无（Stage 0 全部 4 项核心决策已于 2026-12-08 对齐确认）。

## 变更记录（维护时）

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-08 | 初版创建，依据 BRIEF.md、976 后端真实契约核查及 Stage 0 需求讨论对齐决策 | 全文（FR-01~FR-12、CHG-01~CHG-03、AC-01~AC-11） |
| 2026-12-08 | 一轮代码对照审查修订：对齐 `store_manager` 权限模型（P0-1）、扩展 `FileScenePolicy` 权限策略（P0-2）、新增 CHG-04 与 `tenants/overview` 汇总补齐并修正 P95 耗时文案（P0-3）、明确平台库 Q&A 微调边界与 Re-index 模型下拉、补充 409/403 降级与同屏唯一主操作规范（P1-1~P2-1） | US-01/05, FR-01/02/05/06/08/10/11/12, CHG-02~04, UI-01/02, BR-01/02/05/06, NFR-04, §7, COPY-07/09/10, AC-01/02/05/07 |
