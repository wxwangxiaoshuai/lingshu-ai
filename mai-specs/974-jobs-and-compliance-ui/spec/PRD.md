# PRD：任务队列与全域合规双端前端工作台

> 状态：草稿（待评审） | 负责人：wangxing | Profile：standard | 模板：`mai-specs/_templates/PRD.tmpl.md` | 有效需求来源：[BRIEF.md](../BRIEF.md) + Stage 0 需求对齐确认

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：
  - 平台异步任务引擎底座（981，12 个管理端控制面 API）与全域合规闸门底座（980，管理端 12 个 + 商家端 9 个 API）均已通过真库集成验收，但双端仍停留在占位入口或无入口状态：
    1. 平台运维无法在管理端直观观测异步队列积压、暂停/恢复异常队列、手动触发 12 项东八区周期守护任务，也无法批量重放或清理死信队列（DLQ）；
    2. 平台风控运营无法可视化维护基础广告法/行业/渠道三层词库、批量导入违禁词、巡检并撤回过期或违规的租户资质白名单，也无法审批跨租户涌现的可进化改写候选词；
    3. 商家老板与店长无法在设置中自助维护企业黑名单、上传持证白名单资质证明、配置合规触达时段，也缺少一个即时验证文案合规性并一键改写试跑的经营工具。
- **目标**：
  1. 激活管理端 `/jobs`（「任务与队列」）运维台，校准 RBAC 权限至 `admin.jobs.read` / `admin.jobs.manage`，打通队列健康观测、任务排障、周期守护任务按需触发与 DLQ 批量安全重放闭环；
  2. 激活管理端 `/compliance`（「合规与风控」）治理台，校准 RBAC 权限至 `admin.compliance.manage`，打通平台三层词库维护（含 CSV/文本双模式批量导入）、租户资质白名单巡检与原位凭证预览撤回、可进化改写候选审批闭环；
  3. 落地商家端 `/settings/compliance`（「合规与词库」）工作台，补齐 `settings` 一级导航 `compliance.manage` 权限，提供企业黑/白名单管理（复用通用文件直传资质凭证）、触达时段配置与 AI 标识法定规范说明，以及全宽双栏「检测与改写试跑」闭环。
- **成功指标**：
  - 管理端 `/jobs` 与 `/compliance` 100% 接通后端 24 个既有控制面端点 + 1 个受控白名单凭证只读预览端点，零占位页、零裸枚举、零裸 `JSON.stringify`；
  - 商家端 `/settings/compliance` 100% 接通 9 个商家端合规端点与通用文件直传能力，文案检测→高亮定位→一键改写→逐条反馈闭环在 3 步内完成；
  - 全量通过 `pnpm check:constraints`（L3 + U1–U5）与 `web-design-guidelines` 离线逐行审计（P0/P1 清零）。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 平台运维管理员（`platform_admin`） | 日常巡检或突发队列积压/告警时 | 作为平台运维，我希望查看各异步队列的等待/执行/失败/死信计数、按需开启 10s/30s 自动轮询，并在异常时暂停或恢复队列，以便快速止血并恢复系统吞吐。 | FR-01, FR-02 |
| US-02 | 平台运维管理员 | 排查失败任务或验证数据修复效果时 | 作为平台运维，我希望按状态检索队列任务、在抽屉中查看结构化入参/错误堆栈与重试失败任务，并能按需手动触发任意周期守护任务，以便快速排障与补跑。 | FR-03, FR-04 |
| US-03 | 平台运维管理员 | 死信队列（DLQ）出现堆积时 | 作为平台运维，我希望按来源队列筛选死信记录，勾选后单条或批量重放（单次最多 50 条）并查看逐条成败明细，或确认清理无效死信，以便安全恢复业务任务。 | FR-05 |
| US-04 | 平台风控运营（`platform_admin`） | 广告法更新、大促新规或行业违禁词扩充时 | 作为平台风控运营，我希望按基础/行业/渠道三层维护平台词库与词条，并通过 CSV 上传或文本粘贴批量导入（最多 1000 条）且在导入前预览校验错误，以便高效更新全域合规基线。 | FR-06, FR-07 |
| US-05 | 平台风控运营 | 抽检租户持证白名单或接到合规举报时 | 作为平台风控运营，我希望按租户或「仅看已过期」筛选租户白名单，点击原位预览商家上传的资质证明文件，并在核实违规或过期后填因撤回，以便防止白名单被滥用。 | FR-08 |
| US-06 | 平台风控运营 | 审核系统沉淀的高采纳率改写建议时 | 作为平台风控运营，我希望在列表直接查看「原敏感词 → 候选替换词」、采纳率、Wilson 置信分与覆盖租户数，一键采纳晋升至平台静态库或驳回，以便持续提升零成本静态改写命中率。 | FR-09 |
| US-07 | 商家老板 / 店长（`tenant_owner` / `store_manager`） | 入驻初始化或日常品牌/资质更新时 | 作为商家管理者，我希望维护企业自定义黑名单与持证白名单（上传资质证明图片/PDF 并设置有效期），并配置不越过法定红线的触达时段，以便让数字员工既符合品牌规范又安全合规。 | FR-10, FR-11, FR-12 |
| US-08 | 商家老板 / 店长 | 发布营销文案前或调整词库后验证效果时 | 作为商家管理者，我希望在独立「检测与改写试跑」页签输入文案、选择投放渠道与场景，直观看到拦截/预警高亮及法规依据，一键改写并对每条替换给出采纳或手动修改反馈，以便即测即用并反哺企业专属改写库。 | FR-13 |

## 3. 总体业务流程

### BF-01：管理端异步任务排障与 DLQ 安全重放流程

**参与者与起止**：平台运维管理员从管理端侧栏「AI 能力与运行 → 任务与队列（`/jobs`）」进入，完成队列监控、失败任务排查或死信重放后结束。

```mermaid
flowchart LR
    A[进入 /jobs 运维台] --> B[查看队列健康卡片与计数]
    B --> C{发现异常?}
    C -->|队列积压/下游故障| D[暂停目标队列]
    C -->|任务失败| E[切至失败列表查看 640px 结构化详情]
    E --> F[执行单条重试]
    C -->|死信堆积| G[切至死信队列 Tab 筛选来源队列]
    G --> H[勾选 1..50 条提交批量重放]
    H --> I[弹窗内展示逐条成败明细]
    C -->|需立即补跑守护任务| J[切至定时守护任务 Tab]
    J --> K[填写可选参数手动触发]
    D --> L[故障恢复后恢复队列]
```

**流程说明**：页面默认手动刷新，右上角提供 `关闭 / 10s / 30s` 自动轮询开关（默认关闭；页面切后台或任意抽屉/弹窗打开时自动暂停轮询，关闭后恢复，避免打断阅读或表单输入）。具备 `admin.jobs.read` 可浏览全量数据，具备 `admin.jobs.manage` 方可执行暂停/恢复、触发、重试、重放与删除（FR-01 ~ FR-05，BR-01 ~ BR-04）。

### BF-02：管理端平台合规词库维护与进化候选审批流程

**参与者与起止**：平台风控运营从管理端侧栏「运营与风控 → 合规与风控（`/compliance`）」进入，维护词库、巡检白名单或审批进化候选词后，后端自动刷新 Redis 版本号使全平台热生效。

```mermaid
flowchart LR
    A[进入 /compliance 合规台] --> B{选择治理域}
    B -->|平台词库| C[左侧选词库 / 新建词库]
    C --> D[右侧维护词条或打开双模式批量导入]
    D --> E[前端校验预览 -> 提交 -> 展示新增/更新/跳过汇总]
    B -->|租户白名单| F[按租户/仅看已过期筛选]
    F --> G[点击原位预览资质文件]
    G --> H{是否违规或过期?}
    H -->|是| I[填写撤回原因 -> 确认撤回并热刷新]
    B -->|进化审批| J[查看敏感词与候选替换词及采纳指标]
    J --> K{裁决}
    K -->|采纳晋升| L[写入平台静态改写库并热刷新]
    K -->|驳回| M[标记已驳回并记录理由]
```

**流程说明**：平台词库采用 Master-Detail 双栏布局减少页面跳转；批量导入在前端先完成格式解析与 1000 条上限/字段校验并预览错误行，通过后调用 `batch-import`；租户白名单资质预览通过管理端受控只读接口按白名单记录签发短时只读 URL（FR-06 ~ FR-09，BR-05 ~ BR-08）。

### BF-03：商家端合规词库配置与双栏检测改写试跑流程

**参与者与起止**：商家老板或店长从侧栏底部「设置 → 合规与词库（`/settings/compliance`）」进入，完成词库/策略配置后，切至「检测与改写试跑」验证并反馈。

```mermaid
flowchart LR
    A[进入 /settings/compliance] --> B[配置企业黑名单 / 持证白名单]
    B --> C[白名单直传资质凭证并填有效期]
    A --> D[配置东八区触达时段 08:00-21:00 内]
    A --> E[切至「检测与改写试跑」Tab]
    E --> F[输入文案并选投放渠道/场景/触达时间]
    F --> G[点击开始检测 -> 右栏高亮命中词与法规依据]
    G --> H{存在违规或预警?}
    H -->|是| I[选择自动改写或全文润色 -> 一键改写]
    I --> J[展示改写结果与逐条替换明细]
    J --> K[点击采纳 / 不合适 / 手动修改 -> 反馈至企业进化库]
    H -->|否| L[显示检测通过与一键复制文案]
```

**流程说明**：所有词库与触达策略变更均为租户级全门店共享且热生效；AI 标识分级规范以只读卡片展示法定要求（不可关闭）；检测与改写试跑支持纯文本及标题/正文/标签多字段模式，改写反馈实时沉淀至商家私有候选池（FR-10 ~ FR-13，BR-09 ~ BR-12）。

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 具备 `admin.jobs.read` 权限的管理端用户访问 `/jobs` | 无（可选点击「刷新」或切换轮询周期 `关闭 / 10s / 30s`） | 调用 `GET /api/v1/admin/jobs/queues` 展示所有注册业务队列的健康卡片：队列中文名与说明、运行/已暂停状态徽标、Waiting/Active/Delayed/Completed/Failed/DLQ 六项等宽数字计数、在线 Worker 数（`null` 时展示「—（托管模式不可见）」）；提供全局刷新按钮与自动轮询选择器（默认关闭，切后台或打开抽屉/弹窗自动暂停）。 | 队列概览卡片准确渲染；点击某队列卡片的「查看任务」或切换队列筛选器联动下方任务列表。 | US-01, BR-01 |
| FR-02 | 具备 `admin.jobs.manage` 权限的用户点击队列卡片的「暂停队列」或「恢复队列」 | 目标队列名 `queueName` | 暂停前弹出 `AlertDialog` 说明影响（暂停期间该队列新任务将排队等待，不中止执行中任务）；确认后调用 `POST /api/v1/admin/jobs/queues/:queueName/pause` 或 `/resume`；无 `admin.jobs.manage` 权限时隐藏或禁用写操作按钮。 | 队列状态徽标切换为「已暂停」/「运行中」，Toast 提示操作成功并刷新队列概览。 | US-01, BR-01 |
| FR-03 | 用户在「队列与任务」Tab 查看任务列表或点击行内「详情」/「重试」 | 队列选择（`system_maintenance` / `async_workload`）、状态筛选（`failed` 默认 / `waiting` / `active` / `delayed` / `completed`）、分页（默认 10 条/页，支持 10/20/50） | 调用 `GET /api/v1/admin/jobs/queues/:queueName/jobs` 渲染宽表（首列任务 ID 固定左、操作列固定右）；点击「详情」滑出 640px 抽屉调用 `GET .../jobs/:jobId`，结构化展示信封元信息（TraceId 可复制、租户 ID、触发来源、幂等键、入队/开始/结束时间、重试进度）、失败原因与折叠堆栈/原始信封 `Accordion`（严禁裸铺 `JSON.stringify`）；仅 `failed` 状态且具 `admin.jobs.manage` 权限时展示「重试」，确认后调用 `POST .../retry`。 | 列表按筛选条件刷新；详情抽屉清晰可读；重试成功后 Toast 提示并刷新列表与队列计数。 | US-02, BR-02 |
| FR-04 | 用户切至 `/jobs` 的「定时守护任务」Tab，或点击某项守护任务的「手动触发」 | 触发参数（可选 `batchSize` 1–500、可选 `tenantId`） | 调用 `GET /api/v1/admin/jobs/schedulers` 动态渲染后端注册的全部周期守护任务（当前 12 项），展示任务中文名、Cron 表达式与中文频次说明、东八区时区、下次运行时间、已执行次数；具 `admin.jobs.manage` 权限时点击「手动触发」弹出 `Modal`（`size="md"`）允许填可选参数并确认，调用 `POST /api/v1/admin/jobs/schedulers/:jobName/trigger`。 | 触发成功后提示返回的新 `jobId` 与 `traceId`，并提供一键跳转至「队列与任务」查看的快捷动作。 | US-02, BR-03 |
| FR-05 | 用户切至 `/jobs` 的「死信队列」Tab，执行筛选、查看详情、单条/批量重放或删除 | 来源队列分段切换（默认 `system_maintenance` / `async_workload`，单队列视图防跨队列误选）、勾选 1..50 条死信 ID | 调用 `GET /api/v1/admin/jobs/dlq?sourceQueue=...` 渲染死信列表（原队列、原任务名、错误码、失败原因摘要、是否可重试标记、尝试次数、失败时间、固定右侧操作列）；支持点击查看 640px 结构化死信详情抽屉；单条重放调用 `POST /api/v1/admin/jobs/dlq/:dlqQueueName/:jobId/replay`；勾选 ≥1 条同队列死信（上限 50 条）点击「批量重放」弹出确认弹窗，提交后调用 `POST .../replay-batch` 并在弹窗内原位切换为逐条成功/失败结果明细表；点击「删除」经 `AlertDialog` 不可逆二次确认后调用 `DELETE .../dlq/:dlqQueueName/:jobId`。 | 重放/删除后自动清空已处理勾选项并刷新死信列表与顶部队列计数；部分失败项在弹窗结果表中清晰列出原因。 | US-03, BR-04 |
| FR-06 | 具备 `admin.compliance.manage` 权限的用户访问 `/compliance` 的「平台词库与词条」Tab | 词库筛选（层级、启停状态）、新建/编辑词库表单、词条筛选（关键词、风险级别、启停状态）与新建/编辑/删除词条表单 | 采用 Master-Detail 双栏布局：左侧调用 `GET /api/v1/admin/compliance/dictionaries` 展示三层词库列表（支持新建词库 `POST /dictionaries` 与编辑/启停 `PATCH /dictionaries/:dictId`）；右侧调用 `GET /dictionaries/:dictId/entries` 展示选中词库的词条宽表（敏感词、匹配模式、安全短语数、级别、允许租户白名单、分类、法规依据、建议替换词、启停状态、固定右侧操作列）；支持在 520px 抽屉内新建（`POST .../entries`）或编辑（`PATCH /entries/:entryId`）词条（含多标签输入 `safePhrases` 最多 50 项），删除前经 `AlertDialog` 确认调用 `DELETE /entries/:entryId`。 | 词库与词条增删改实时生效（后端热刷新），列表局部刷新并给出明确 Toast 反馈。 | US-04, BR-05 |
| FR-07 | 用户在 `/compliance` 选中某个平台词库后点击「批量导入词条」 | 方式一：上传 `.csv` 文件（提供标准 CSV 模板下载）；方式二：多行文本快捷粘贴（支持每行一词或 `词条,级别,匹配模式,分类,建议替换词,法规依据` 格式）；单次上限 1000 条 | 弹出 `Modal`（`size="lg"`）提供「CSV 文件上传 / 多行文本粘贴」分段切换；前端实时解析并校验必填项、字符长度、枚举值与 1000 条上限，展示「待导入预览表」及错误行定位（存在格式错误时阻断提交或支持一键剔除错误行）；点击「确认导入」调用 `POST /api/v1/admin/compliance/dictionaries/:dictId/entries/batch-import`。 | 导入完成后在弹窗内展示「新增 X 条 / 更新 Y 条 / 跳过 Z 条」结果汇总，关闭后自动刷新当前词库词条列表。 | US-04, BR-06 |
| FR-08 | 用户切至 `/compliance` 的「租户白名单巡检」Tab，执行筛选、凭证预览或撤回 | 筛选条件（租户 ID 精确查询、仅看已过期开关）；撤回原因（2–300 字） | 调用 `GET /api/v1/admin/compliance/tenant-whitelists` 渲染租户持证白名单列表（租户 ID、白名单词、资质说明、资质凭证预览入口、有效期与三态状态徽标：`已停用/已撤回`、`已过期`、`生效中`、固定右侧操作列）；当记录存在 `qualificationFileId` 时，点击「查看凭证」调用管理端受控只读接口获取短时预签名 URL，在 `Modal`（`size="lg"`）中原位预览图片或 PDF（支持新窗口打开/下载）；仅 `isActive=true` 行展示「撤回」按钮（已停用/已撤回行不展示），点击弹出 `Modal` 强制填写撤回原因并确认，调用 `POST /api/v1/admin/compliance/tenant-whitelists/:entryId/revoke`。 | 撤回后该记录 `isActive` 置为 `false`（状态切为「已停用/已撤回」并隐藏撤回按钮）且热刷新租户合规缓存；预览 URL 失效时支持点击「重新加载」刷新签名。 | US-05, BR-07 |
| FR-09 | 用户切至 `/compliance` 的「改写进化审批」Tab，审核平台级候选替换词 | 状态筛选（默认 `CANDIDATE` 待审批 / `ACTIVE` 已晋升 / `REJECTED` 已驳回 / `ARCHIVED` 已归档）；审批理由（可选，最多 300 字） | 调用 `GET /api/v1/admin/compliance/evolution-candidates` 渲染候选列表，直接展示：原敏感词 → 候选替换词对比、来源标签（AI 进化 / 商家编辑 / 运营维护）、采纳率（`accepted / (accepted + rejected)` 等宽百分比及具体次数）、Wilson 置信分（万分比转百分比，如 `82.50%`）、覆盖租户数、系统决策说明、状态徽标与固定右侧操作列；对 `CANDIDATE` 状态行提供「采纳晋升」与「驳回」按钮，弹窗填写可选理由后调用 `POST .../evolution-candidates/:candidateId/decision`。 | 采纳晋升后候选词转为 `ACTIVE` 并热刷新平台静态改写库；驳回后转为 `REJECTED`；列表中同步更新状态与决策理由。 | US-06, BR-08 |
| FR-10 | 具备 `compliance.manage` 权限的商家用户访问 `/settings/compliance` 的「企业词库」Tab | 词库类型切换（`企业黑名单` / `持证白名单`）、关键词/级别/启停筛选、新增/编辑/删除词条表单（白名单含必填资质说明、可选资质文件上传、有效期） | 调用 `GET /api/v1/merchant/compliance/entries` 分页展示当前词库类型词条，顶部展示该层**无筛选条件下的真实配额进度胶囊**（黑名单 `已用 / 500`、白名单 `已用 / 200`，增删后同步刷新，不随搜索筛选失真；达到上限时禁用新增并提示清理旧词条）；点击「新增词条」滑出 560px 抽屉：黑名单支持敏感词、匹配模式、安全短语（最多 20 项）、风险级别（拦截/预警）、建议替换词；白名单顶部展示 `InlineCallout` 说明「仅平台允许持证豁免的词条可申请加白」，`qualificationNote`（资质说明）为**前端必填项**，支持有效期 `DatePicker` 与复用 `@lingshu/ui` `FileUploader` 直传资质凭证（`bizDomain: 'compliance'`, `bizScene: 'qualification_doc'`，仅允许 JPG/PNG/PDF 且 ≤ 10MB，支持原位预览），后端返回 422 `COMPLIANCE_WHITELIST_NOT_ALLOWED` 时原位提示原因；**编辑态下「词条原文」字段只读禁用**（对齐 `UpdateTenantWordEntryRequestSchema`，换词需删除后新建）；支持行内启停切换（`PATCH`）、编辑与二次确认删除（`DELETE`）。 | 词条变更即时生效并同步真实配额计数；过期白名单在列表中标红提醒「已过期，需续期」。 | US-07, BR-09, BR-10 |
| FR-11 | 商家用户切至 `/settings/compliance` 的「触达与 AI 规范」Tab | 东八区触达开始时间与结束时间（按分钟/半小时或 `HH:mm` 选择，限制在 `08:00–21:00` 且开始早于结束） | 页面加载调用 `GET /api/v1/merchant/compliance/policy`，在上方卡片展示东八区触达时段配置器（可视化时间段范围条 + 开始/结束时间选择 + 法定红线 `08:00–21:00` 标注，前端实时校验越界与起止倒挂），点击「保存触达时段」调用 `PUT /api/v1/merchant/compliance/policy`；下方以只读说明卡片呈现平台统一的 **AI 标识分级规范**（外呼场景强制开场声明、公开发布强制附带 AI 辅助标识、私域辅助轻提示、内部草稿免标识），明确告知法定规则不可关闭。 | 保存成功后 Toast 提示并刷新策略状态；越界或倒挂时在字段下方展示明确修正指引并阻断提交。 | US-07, BR-11 |
| FR-12 | 商家端侧栏「设置」及设置子导航加载 | 当前登录用户角色权限 | 在 `apps/web-merchant/src/router/routes.tsx` 的 `settings` 一级路由 `requiredPermissions` 补入 `'compliance.manage'`；在 `MERCHANT_SETTINGS_ROUTES` 新增「合规与词库」（`/settings/compliance`，`permission: 'compliance.manage'`）；`SettingsLayout` 描述同步更新纳入「合规与词库」。 | 老板（`tenant_owner`）与店长（`store_manager`）在设置子导航可见「合规与词库」；一线专员（`store_operator`）不可见且直访返回 403。 | US-07, BR-09 |
| FR-13 | 商家用户切至 `/settings/compliance` 的「检测与改写试跑」Tab | 渠道选择（通用/小红书/抖音/微信朋友圈/企微私域/AI 外呼）、场景选择（可选：公开发布/外呼/私域辅助/内部草稿）、是否含 AI 标识开关、可选计划触达时间；输入模式（纯文本 / 标题+正文+标签多字段）与待检内容；改写模式（`自动改写（静态优先）` / `全文深度润色`） | 采用全宽左右双栏布局：左栏为待检内容与上下文参数输入区，主按钮「开始合规检测」调用 `POST /api/v1/merchant/compliance/check`；右栏展示综合判定徽标（通过 / 预警 / 拦截）、拦截与预警计数、触达时段与 AI 标识校验结果卡片，并在原文中按 `start/end` 区间精准高亮标注命中词（拦截红色底、预警橙色底），悬停或点击命中词展开分类、法规依据与建议替换词；存在命中时激活「一键改写」主按钮，调用 `POST /api/v1/merchant/compliance/rewrite` 后展示改写后全文（可一键复制）、改写方式标签（静态规则 / AI 兜底 / 混合）与「逐条替换明细」，每条替换支持点击「采纳」「不合适」或原位输入「自定义替换词」提交至 `POST /api/v1/merchant/compliance/rewrite-feedback`。 | 检测与改写结果即时呈现；提交反馈后该条标记「已反馈」并提示已同步至企业改写记忆，帮助后续零成本静态替换。 | US-08, BR-12 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| CHG-01 | 管理端用户访问 `/jobs` 或侧栏渲染「任务与队列」 | 当前管理员权限列表 | 原行为：`apps/web-admin/src/router/routes.tsx` 中 `/jobs` 绑定 `requiredPermissions: ['admin.overview.read']` 且 `implemented` 未启用（渲染 `ComingSoonState`） → 本次行为：校准为 `requiredPermissions: ['admin.jobs.read']`、`implemented: true`，接入 `AdminJobsPage`。 | 具备 `admin.jobs.read` 权限的管理员可正常进入完整运维台，无权限时路由守卫拦截返回 403。 | FR-01 ~ FR-05 |
| CHG-02 | 管理端用户访问 `/compliance` 或侧栏渲染「合规与风控」 | 当前管理员权限列表 | 原行为：`apps/web-admin/src/router/routes.tsx` 中 `/compliance` 绑定 `requiredPermissions: ['admin.audit.read']` 且 `implemented` 未启用（渲染 `ComingSoonState`） → 本次行为：校准为 `requiredPermissions: ['admin.compliance.manage']`、`implemented: true`，接入 `AdminCompliancePage`。 | 具备 `admin.compliance.manage` 权限的管理员可正常进入合规治理台，无权限时拦截返回 403。 | FR-06 ~ FR-09 |
| CHG-03 | 管理端查看租户资质白名单凭证 | `entryId`（白名单词条 ID） | 原行为：管理端合规 API 未提供白名单关联资质文件的预签名下载接口 → 本次行为：在 `apps/api/src/modules/compliance/admin-compliance.routes.ts` 增量新增受控只读接口 `GET /api/v1/admin/compliance/tenant-whitelists/:entryId/qualification-download-url`（需 `admin.compliance.manage` 权限），仅针对该白名单记录绑定的 `qualificationFileId` 签发短时只读 URL（不接受客户端任意 `fileId`）。 | 管理端可安全原位预览租户上传的资质证明图片/PDF，无跨租户任意文件越权风险。 | FR-08, BR-07 |

## 5. UI 视觉与交互

> **视觉与设计真源**：
> - 设计规范：[`.agents/skills/lingshu-ui-ux/SKILL.md`](../../../.agents/skills/lingshu-ui-ux/SKILL.md) 及 `tokens.md` / `components.md` / `component-catalog.md`
> - 权威设计稿真源：[`docs/design/lingshu-design-v4.html`](../../../docs/design/lingshu-design-v4.html)
> - 静态原型基线：[`mai-specs/_ui/PROTOTYPE_BASELINE.md`](../../_ui/PROTOTYPE_BASELINE.md)
> - 交互式静态高保真原型：[`prototype/index.html`](prototype/index.html)（含管理端 `/jobs`、管理端 `/compliance`、商家端 `/settings/compliance` 全场景与状态切换）

### UI-01：管理端 `/jobs` 任务与队列运维台

**设计依据与原型**：[`prototype/index.html`](prototype/index.html)（底部 `.proto-bar` 切至「管理端 · 任务与队列」），复用 `AdminAppShell` + `PageContainer` + `UnderlineTabs` + `StatCard` + `DataTable` + `Drawer(640px)` + `Modal` + `AlertDialog`。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 页头工具栏 | 新增 | 标题「任务与队列」，右侧放置自动轮询切换器（`SelectInput`：关闭 / 每 10 秒 / 每 30 秒，开启时带青绿实时呼吸点与暂停提示）+ 主操作/次操作「立即刷新」按钮（加载时图标旋转且宽度不抖动）。 | FR-01 |
| 顶部队列健康卡片区 | 新增 | 2 列等宽卡片（`system_maintenance`、`async_workload`），每张卡片顶部展示队列中文名、状态徽标（运行中/已暂停）与右侧「暂停队列 / 恢复队列」按钮（`danger-outline` / `primary`）；中部展示 6 项等宽数字指标胶囊（等待 / 执行中 / 延迟 / 已完成 / 失败 / 死信，失败与死信 >0 时语义高亮）；底部展示描述与在线 Worker 数。 | FR-01, FR-02 |
| 「队列与任务」Tab | 新增 | 筛选条（队列切换 `SegmentedControl` + 状态筛选 `SegmentedControl`：失败 / 等待 / 执行中 / 延迟 / 已完成）+ 宽表 `DataTable`（首列任务 ID `sticky: 'left'`，右侧操作列 `sticky: 'right'`，操作使用 `variant="text"`「详情」「重试」），分页默认 10 条/页。 | FR-03 |
| 任务详情抽屉（640px） | 新增 | 顶部状态徽标与任务名；结构化基础信息栅格（任务 ID、TraceId 带一键复制、归属租户、触发来源、幂等键、尝试次数、入队/开始/结束时间）；若失败则高亮 `InlineCallout` 展示失败原因与折叠堆栈 `Accordion`；底部折叠 `Accordion` 收纳原始信封与返回值（不默认裸铺 JSON）。 | FR-03 |
| 「定时守护任务」Tab | 新增 | 表格动态列出全部周期守护任务（任务名称与说明、Cron 表达式 + 中文周期、下次执行时间、累计次数、固定右侧操作列 `variant="text"`「手动触发」）；触发弹窗含可选 `batchSize` 与 `tenantId` 表单，主操作按钮 `variant="primary"`「立即触发」。 | FR-04 |
| 「死信队列」Tab | 新增 | 筛选条（来源队列 + 选中计数栏，勾选 ≥1 条时激活顶部 `variant="primary"`「批量重放（N）」按钮）；宽表支持多选（同队列校验，最多 50 条）与固定右侧操作列（`variant="text"`「详情」「重放」、`variant="danger-outline"`「删除」）；批量重放弹窗提交后原位展示逐条成败结果表。 | FR-05 |

**状态与反馈**：
- **加载态**：首屏用 `PageSkeleton`，局部刷新保留表格结构并显示轻量加载态。
- **空态**：无失败任务 / 无死信时展示正向 `EmptyState`（「当前队列运行平稳，暂无失败任务」/「死信队列为空，无需人工干预」）。
- **错误态**：接口失败用 `InlineCallout` 给出原因与「重新加载」恢复按钮。
- **权限态**：仅具备 `admin.jobs.read` 时隐藏/禁用暂停、恢复、触发、重试、重放与删除按钮。

### UI-02：管理端 `/compliance` 平台合规与风控台

**设计依据与原型**：[`prototype/index.html`](prototype/index.html)（底部 `.proto-bar` 切至「管理端 · 合规与风控」），复用 `PageContainer` + `UnderlineTabs` + `Surface` 双栏 + `DataTable` + `Drawer(520px)` + `Modal(lg)` + `AlertDialog`。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 「平台词库与词条」Tab（Master-Detail 双栏） | 新增 | 左侧 280px 词库导航栏（顶部层级筛选 + `variant="primary"`「新建词库」按钮，列表项展示词库名、词库编码 `code`、层级标签、行业/渠道标识与启停状态，支持编辑，不虚构未返回的词条总数）；右侧词条主工作区（工具栏含关键词搜索、级别筛选、启停筛选、`variant="secondary"`「批量导入」与 `variant="primary"`「新增词条」+ 宽表固定右侧操作列「编辑」「删除」）。 | FR-06 |
| 批量导入弹窗（`Modal size="lg"`） | 新增 | 顶部 `SegmentedControl` 切换「CSV 文件上传 / 多行文本粘贴」；提供「下载 CSV 模板」链接；实时解析后展示「有效 N 条 · 异常 M 条」汇总与可滚动预览表（异常行标红提示原因，支持「忽略异常行」或修正重传）；底部主按钮 `variant="primary"`「确认导入（N 条）」，完成后原地切换为新增/更新/跳过三格结果卡。 | FR-07 |
| 「租户白名单巡检」Tab | 新增 | 筛选条（租户 ID 搜索框 + 「仅看已过期」`Switch`）；宽表展示租户 ID、白名单词、资质说明、资质凭证（有文件时显示 `variant="text"`「查看凭证」，无文件显示「未上传」）、有效期、三态状态徽标（`生效中` / `已过期` / `已停用/已撤回`）与固定右侧操作列（仅 `isActive=true` 行显示 `variant="danger-outline"`「撤回」）；点击「查看凭证」打开 `Modal size="lg"` 原位渲染图片/PDF 预览。 | FR-08, CHG-03 |
| 「改写进化审批」Tab | 新增 | 状态筛选 `SegmentedControl`（待审批 / 已晋升 / 已驳回 / 已归档）；宽表直接呈现「原敏感词 → 候选替换词」双色对照标签、来源标签、采纳率（等宽百分比 + `采纳/拒绝` 次数）、Wilson 置信分（百分比）、覆盖租户数、决策说明与固定右侧操作列（待审批行显示 `variant="primary" size="sm"`「采纳晋升」与 `variant="danger-outline"`「驳回」）。 | FR-09 |

**状态与反馈**：
- **高风险确认**：删除平台词条使用 `AlertDialog` 告知将立即触发全域词库热刷新；撤回租户白名单强制要求填写 2–300 字原因后方可提交。
- **空态**：词库无词条时给出「新增词条」或「批量导入」引导；待审批候选为空时提示「暂无待审批的改写进化候选」。

### UI-03：商家端 `/settings/compliance` 合规与词库工作台

**设计依据与原型**：[`prototype/index.html`](prototype/index.html)（底部 `.proto-bar` 切至「商家端 · 合规与词库」），挂入 `SettingsLayout` 二级子导航，复用 `UnderlineTabs` + `SegmentedControl` + `MetricCapsule` + `DataTable` + `Drawer(560px)` + `FileUploader` + `DatePicker` + `InlineCallout`。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 设置子导航入口 | 变更 | `SettingsLayout` 子导航新增「合规与词库」（排在「企业认证」之后或「桌面执行端」之前，统一按设置项顺序）。 | FR-12 |
| 「企业词库」Tab | 新增 | 顶部左侧 `SegmentedControl` 切换「企业黑名单 / 持证白名单」，右侧显示配额胶囊（`已用 X / 500` 或 `已用 X / 200`）与 `variant="primary"`「新增词条」按钮；宽表展示词条、匹配模式、级别（黑名单）或资质与有效期（白名单）、建议替换词、启停开关 `Switch` 与固定右侧操作列（`variant="text"`「编辑」、`variant="danger-outline"`「删除」）；新增/编辑在 560px 抽屉内完成，白名单内嵌 `FileUploader` 直传资质凭证并支持原图预览。 | FR-10 |
| 「触达与 AI 规范」Tab | 新增 | 分为两张简洁白底卡片：卡片 1「东八区触达时段策略」含开始/结束时间选择器、法定红线（`08:00–21:00`）直观范围条与 `variant="primary"`「保存触达时段」按钮；卡片 2「平台 AI 标识分级规范（只读）」以 4 行轻量说明列出外呼、公开发布、私域辅助、内部草稿四档法定标识要求，不提供关闭开关。 | FR-11 |
| 「检测与改写试跑」Tab（全宽左右双栏） | 新增 | **左栏（输入与场景配置）**：投放渠道 `SelectInput`、AI 标识场景 `SelectInput`、已含 AI 标识 `Switch`、可选计划触达时间、纯文本/多字段切换与 `Textarea` 输入框，底部主按钮 `variant="primary"`「开始合规检测」；**右栏（高亮诊断与改写反馈）**：顶部综合判定条（通过/预警/拦截 + 计数）+ 触达/AI 标识校验徽标；中部原文高亮预览区（拦截词红底、预警词橙底，点击词块高亮对应法规依据与建议替换词）；底部改写区提供模式切换（自动改写 / 全文深度润色）与 `variant="ai"`「一键合规改写」按钮，改写后展示新文案（带复制按钮）与逐条替换反馈条（「采纳」「不合适」「手动修改」）。 | FR-13 |

**状态与反馈**：
- **配额上限态**：黑名单满 500 条或白名单满 200 条时，「新增词条」按钮禁用并显示 `InlineCallout` 提示先清理不再使用的词条。
- **试跑空态与未检态**：右栏未运行检测前展示引导说明（「在左侧输入营销文案或选择投放渠道，点击「开始合规检测」即可实时排查违禁词并试跑改写」）。
- **过期白名单态**：超过 `expiresAt` 的白名单词条在列表展示红色「已过期」`StatusBadge`，提醒商家编辑更新资质与有效期。

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | 管理端 `/jobs` 严格按双级 RBAC 控制：路由访问与所有 GET 查询要求 `admin.jobs.read`；暂停/恢复队列、手动触发守护任务、重试失败任务、DLQ 单条/批量重放及删除均要求 `admin.jobs.manage`。自动轮询默认关闭，可选 10s / 30s，页面不可见（`document.hidden`）或任意抽屉/弹窗打开时自动暂停。 | FR-01, FR-02, CHG-01 |
| BR-02 | 任务与死信详情抽屉严禁向运维直接裸铺 `JSON.stringify`；基础信封字段必须中文化结构化展示，堆栈与原始载荷默认折叠收纳于底部 `Accordion`；仅 `failed` 状态任务显示「重试」操作。 | FR-03 |
| BR-03 | 定时守护任务列表必须完全由 `GET /api/v1/admin/jobs/schedulers` 动态驱动，不得在前端硬编码任务数量；手动触发 `batchSize` 校验范围为 `1..500`，`tenantId` 为可选租户 ID。 | FR-04 |
| BR-04 | DLQ 列表默认按单个来源队列分段切换（`system_maintenance` / `async_workload`），避免跨队列误选；切换来源队列或翻页时自动清空勾选；批量重放单次最多勾选 50 条，返回部分成功时必须在弹窗内逐条呈现成功的新 `replayedJobId` 与失败原因，不得静默忽略失败项。 | FR-05 |
| BR-05 | 管理端 `/compliance` 全部页面与接口严格要求 `admin.compliance.manage`；平台词库分三层（`PLATFORM_BASE` / `PLATFORM_INDUSTRY` / `PLATFORM_CHANNEL`），词库编码仅允许字母、数字、下划线、连字符和冒号（2–64 字符）；词条 `safePhrases` 上限 50 项。 | FR-06, CHG-02 |
| BR-06 | 平台词条批量导入单次上限为 1000 条（对齐 `COMPLIANCE_LIMITS.BATCH_IMPORT_MAX`），前端必须在提交前完成解析校验与预览；同一批次存在无效行时明确标出行号与错误原因，不允许静默丢弃。 | FR-07 |
| BR-07 | 管理端租户白名单资质预览接口仅允许签发目标 `entryId` 已绑定的 `qualificationFileId` 的短时只读 URL（`admin.compliance.manage`），严禁暴露任意 `fileId` 跨租户读取；撤回白名单必须填写 2–300 字原因并记录审计日志；撤回将 `isActive` 置为 `false`（记录保留在列表中），列表按三态展示：`!isActive` →「已停用/已撤回」（隐藏撤回按钮）、`isActive && expiresAt <= now` →「已过期」、其余 →「生效中」。 | FR-08, CHG-03 |
| BR-08 | 进化候选词审批遵循安全脱敏原则，仅展示词级替换（`normalizedWord` → `candidateReplacement`）及聚合统计（采纳率 = `acceptedCount / (acceptedCount + rejectedCount)`，分母为 0 显示 `—`；Wilson 置信分 `wilsonScoreBps / 100` 保留两位小数；覆盖租户数 `distinctTenantCount`），不展示也不请求任何聊天/文案原文样本。 | FR-09 |
| BR-09 | 商家端 `/settings/compliance` 路由与词库/策略管理要求 `compliance.manage`（老板 `tenant_owner`、店长 `store_manager` 具备，一线专员 `store_operator` 无权）；试跑检测/改写/反馈接口由后端额外校验 `workspace.chat` 或 `content.generate`。合规配置为租户级全门店共享，不随单/多门店切换而分裂。 | FR-10 ~ FR-13 |
| BR-10 | 商家端企业黑名单上限 500 条、持证白名单上限 200 条（对齐 `COMPLIANCE_LIMITS`），前端配额胶囊须维护无筛选条件下的各层真实总数（不受关键词/级别/启停筛选影响）；安全短语上限 20 项；添加持证白名单时 `qualificationNote`（资质说明）为必填项，且词条须在平台词库中存在并标记 `allowTenantWhitelist=true`（否则后端返回 422 `COMPLIANCE_WHITELIST_NOT_ALLOWED`）；编辑商家词条时 `word` 原文只读不可改；白名单资质文件直传固定走 `bizDomain: 'compliance'`、`bizScene: 'qualification_doc'`，仅允许 `image/jpeg`、`image/png`、`application/pdf` 且单文件 ≤ 10MB。 | FR-10 |
| BR-11 | 商家端东八区触达时段默认 `08:30–20:00`（510–1200 分钟），必须严格钳制在法定红线 `08:00–21:00`（480–1260 分钟）内且开始时间严格早于结束时间；AI 标识分级为平台只读法定规范，不向商家提供关闭或降级开关。 | FR-11 |
| BR-12 | 商家端试跑检测高亮严格依据后端返回的 `ComplianceHit.start` / `end` 字符区间渲染，不自行在前端二次正则匹配；商家提交「手动修改」反馈时，自定义的 `manualReplacement` 必填（1–64 字符）。 | FR-13 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **UI 视觉与组件工程门禁**：零紫粉系色值；`apps/*` 零色值/字阶/圆角/阴影类（U4）、零原生 `<button>` / `<input>` / `<select>` / `<option>` / `<textarea>`；新增 `@lingshu/ui` 导出须登记画廊（U5）；宽表操作列 `sticky: 'right'`；主操作显式 `variant="primary"`（AI 改写 `variant="ai"`）。 | 执行 `pnpm check:constraints` 全绿通过。 |
| NFR-02 | **Web 可访问性与键盘操作**：所有弹窗/抽屉/Tab/下拉菜单支持键盘导航与 `Esc` 关闭；图标按钮具备 `aria-label`；异步状态更新使用 `aria-live="polite"`；表单错误通过 `FormField` 关联 `aria-describedby`。 | 执行 `web-design-guidelines`（`.agents/skills/web-design-guidelines/references/command.md`）离线逐行审计，P0/P1 清零。 |
| NFR-03 | **文案去研发化与等宽数字**：界面禁止出现需求编号（974/980/981）、后端裸枚举（如 `PLATFORM_BASE`、`CANDIDATE`、`system_maintenance`）或研发占位词；所有计数、百分比、时间、Cron、ID 统一使用等宽数字（`Text mono`）。 | 代码审查 + 原型与页面逐屏核对。 |
| NFR-04 | **轮询防泄露与防闪烁**：管理端 `/jobs` 自动轮询组件卸载或切换页面时必须清理定时器；轮询请求静默刷新不闪烁整页骨架屏，且在 `document.hidden` 或抽屉/弹窗开启时暂停。 | 前端单测（fake timers）+ 浏览器走查验证。 |
| NFR-05 | **安全与隔离**：商家端所有合规请求自动携带租户态鉴权，前端不信任/不伪造行业越权；管理端白名单凭证预览仅按 `entryId` 受控签发短时只读 URL。 | API 集成测试（越权 403/404 校验）+ 前端路由守卫测试。 |

## 7. 范围与边界（Scope）

- **包含**：
  - 管理端 `/jobs` 完整运维工作台（FR-01 ~ FR-05，CHG-01）；
  - 管理端 `/compliance` 完整合规治理台（FR-06 ~ FR-09，CHG-02）；
  - 后端增量补齐 1 个管理端白名单凭证受控只读预览端点（CHG-03）；
  - 商家端 `/settings/compliance` 完整合规词库、触达策略与检测改写试跑工作台（FR-10 ~ FR-13）；
  - 必要的枚举中文映射表、双端 API 客户端封装与对应前端单测/真库联调验证。
- **不包含**：
  - 修改 981 任务引擎底层队列结构、新增物理队列或修改 BullMQ 重试策略；
  - 修改 980 合规 DFA/Tier2 改写引擎算法、新增合规数据库表或迁移；
  - 商家端对话流内的实时 A2UI 合规拦截卡片渲染（归属后续 AI 工作台对话流与内容增长 Feature）；
  - 平台全局监控指标大盘（归属 `/observability`）与审计日志独立查询页（归属 `/audit-logs`）。
- **依赖**：
  - 981 管理端 12 个 `/api/v1/admin/jobs/*` 接口（已就绪）；
  - 980 管理端 12 个 `/api/v1/admin/compliance/*` 与商家端 9 个 `/api/v1/merchant/compliance/*` 接口（已就绪）；
  - 993 通用对象存储直传（`compliance/qualification_doc` 场景已注册）与 `@lingshu/ui` 的 `FileUploader`（已就绪）；
  - 本地真机 PostgreSQL + Redis + `apps/job-worker`（联调验收时启动）。

## 8. 研发资源

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 静态高保真原型 | [`prototype/index.html`](prototype/index.html) | 双端 3 个主页面与核心抽屉/弹窗的静态交互原型（FR-01 ~ FR-13） | 已核验（复用 `_ui/base.css`） |
| RES-02 | 设计规范与真源 | [`docs/design/lingshu-design-v4.html`](../../../docs/design/lingshu-design-v4.html) | 零紫色视觉语言与组件样式真源（NFR-01） | 已核验 |
| RES-03 | 共享契约（任务） | [`packages/shared/src/jobs.ts`](../../../packages/shared/src/jobs.ts) | 队列名、守护任务元数据、DTO 与查询入参 Schema（FR-01 ~ FR-05） | 已核验 |
| RES-04 | 共享契约（合规） | [`packages/shared/src/compliance.ts`](../../../packages/shared/src/compliance.ts) | 合规枚举、容量/时段常量、请求/响应 Schema（FR-06 ~ FR-13） | 已核验 |
| RES-05 | 后端路由（任务） | [`apps/api/src/modules/job-control/admin-job.routes.ts`](../../../apps/api/src/modules/job-control/admin-job.routes.ts) | 12 个管理端任务与队列接口契约（FR-01 ~ FR-05） | 已核验 |
| RES-06 | 后端路由（合规） | [`apps/api/src/modules/compliance/admin-compliance.routes.ts`](../../../apps/api/src/modules/compliance/admin-compliance.routes.ts)、[`merchant-compliance.routes.ts`](../../../apps/api/src/modules/compliance/merchant-compliance.routes.ts) | 管理端 12 个 + 商家端 9 个合规接口契约（FR-06 ~ FR-13） | 已核验 |

### 最终文案

| 文案 ID | 位置/触发状态 | 最终文字 | 变量与格式规则 |
|---|---|---|---|
| COPY-01 | 管理端 `/jobs` 页头标题与副标题 | 标题：`任务与队列`；描述：`观测异步任务队列吞吐、手动触发周期守护任务及处理死信队列` | 固定 |
| COPY-02 | `/jobs` 暂停队列二次确认 | 标题：`确认暂停队列「{queueLabel}」？`；说明：`暂停后新入队任务将排队等待，不会中止正在执行的任务。`；确认键：`确认暂停` | `{queueLabel}` 为中文队列名 |
| COPY-03 | `/jobs` 死信删除二次确认 | 标题：`确认删除该条死信记录？`；说明：`删除后无法再重放此任务，请确认已完成排查或无需恢复。`；确认键：`确认删除` | 固定 |
| COPY-04 | `/jobs` 队列 Worker 数为 `null` | `托管模式不可见` | 替代裸 `null`，不显示 `0` |
| COPY-05 | 管理端 `/compliance` 页头标题与副标题 | 标题：`合规与风控`；描述：`维护平台三层违禁词库、巡检租户资质白名单与审批改写进化候选` | 固定 |
| COPY-06 | `/compliance` 撤回租户白名单弹窗 | 标题：`撤回租户资质白名单`；说明：`撤回后将立即失效并热刷新该租户合规规则，操作会记入审计日志。`；确认键：`确认撤回` | 原因必填 2–300 字 |
| COPY-07 | `/compliance` 进化候选采纳确认 | 标题：`确认采纳并晋升为平台静态替换词？`；说明：`「{word}」→「{replacement}」晋升后将立即生效，优先通过静态规则完成低成本替换。`；确认键：`采纳晋升` | `{word}`/`{replacement}` 词条文本 |
| COPY-08 | 商家端 `/settings/compliance` 导航与页签 | 子导航：`合规与词库`；Tab：`企业词库` / `触达与 AI 规范` / `检测与改写试跑` | 固定 |
| COPY-09 | 商家端触达时段越界错误 | `触达时段须在法定时间 08:00–21:00 内，且开始时间需早于结束时间` | 东八区 `HH:mm` |
| COPY-10 | 商家端词库容量上限提示 | `已达当前词库上限（{used}/{limit}），请删除或停用旧词条后再新增` | `{limit}` 黑名单 500 / 白名单 200 |
| COPY-11 | 商家端白名单抽屉顶部提示与不可豁免报错 | 顶部提示：`仅平台允许持证豁免的词条可申请加白，须填写资质说明并建议上传证明材料。`；422 报错：`该词条属平台不可豁免红线或暂不支持自助加白` | 固定 |

### 业务枚举与预置数据

| 枚举/字段 | 值 | 显示名/含义 | 默认、排序、停用或空值规则 |
|---|---|---|---|
| `JobQueueName` | `system_maintenance` / `async_workload` | `系统守护队列` / `异步重负载队列` | 默认选 `system_maintenance` |
| `JobQueryState` | `failed` / `waiting` / `active` / `delayed` / `completed` | `失败` / `等待中` / `执行中` / `延迟中` / `已完成` | 列表默认筛选 `failed` |
| `JobTriggerSource` | `schedule` / `manual` / `event` / `dlq_replay` | `定时调度` / `手动触发` / `业务事件` / `死信重放` | 空值显示 `—` |
| `PlatformComplianceDictLayer` | `PLATFORM_BASE` / `PLATFORM_INDUSTRY` / `PLATFORM_CHANNEL` | `基础广告法` / `行业词库` / `渠道词库` | 列表按此顺序分组/排序 |
| `TenantComplianceDictLayer` | `TENANT_BLACKLIST` / `TENANT_WHITELIST` | `企业黑名单` / `持证白名单` | 默认选 `TENANT_BLACKLIST` |
| `ComplianceMatchMode` | `CONTAINS` / `WORD_BOUNDARY` | `包含匹配` / `整词边界` | 默认 `CONTAINS` |
| `ComplianceSeverity` | `BLOCK` / `WARN` | `强制拦截` / `风险预警` | 默认 `BLOCK` |
| `ComplianceDecision` | `PASS` / `WARN` / `BLOCK` | `检测通过` / `存在预警` / `已拦截` | — |
| `ComplianceChannel` | `GENERAL` / `XIAOHONGSHU` / `DOUYIN` / `WECHAT_MOMENTS` / `WECHAT_PRIVATE` / `OUTBOUND_CALL` | `通用渠道` / `小红书` / `抖音` / `微信朋友圈` / `企微私域` / `AI 外呼` | 默认 `GENERAL` |
| `ComplianceAiScene` | `public_publish` / `outbound_call` / `private_assist` / `internal_draft` | `公开发布` / `AI 外呼` / `私域辅助` / `内部草稿` | 可选 |
| `RewriteCandidateStatus` | `CANDIDATE` / `ACTIVE` / `REJECTED` / `ARCHIVED` | `待审批` / `已晋升` / `已驳回` / `已归档` | 默认筛选 `CANDIDATE` |
| `RewriteCandidateSource` | `LLM_EVOLVED` / `ADMIN_CURATED` / `MERCHANT_EDITED` | `AI 进化` / `运营维护` / `商家编辑` | — |
| `ComplianceRewriteProvider` | `none` / `rule_static` / `llm` / `hybrid` | `无需改写` / `静态规则` / `AI 改写` / `混合改写` | — |

## 9. 验收标准（Acceptance Criteria）

### AC-01：管理端 `/jobs` 权限校准与队列观测/暂停恢复

**关联**：FR-01, FR-02, CHG-01, BR-01, NFR-04

- **Given**：管理员账号登录管理端，分别测试具备 `admin.jobs.read` + `admin.jobs.manage`、仅具备 `admin.jobs.read`、无 `admin.jobs.read` 三类权限态。
- **When**：访问 `/jobs`，观察队列卡片、切换自动轮询（10s/30s）、打开详情抽屉、执行队列暂停与恢复。
- **Then**：无 `admin.jobs.read` 跳转 403；仅 `admin.jobs.read` 可看数据但隐藏/禁用所有写按钮；完整权限下暂停前弹出 `AlertDialog`，确认后队列状态切为「已暂停」并可恢复；`workerCount === null` 时显示「托管模式不可见」；开启自动轮询后切后台或打开抽屉时暂停请求，关闭后恢复。
- **验证方式**：前端单测 + 真库联调浏览器走查。

### AC-02：管理端 `/jobs` 任务检索、结构化详情抽屉与失败重试

**关联**：FR-03, BR-02

- **Given**：队列中存在至少 1 条 `failed` 状态任务。
- **When**：在「队列与任务」Tab 切换队列与状态筛选、点击「详情」查看抽屉、点击「重试」。
- **Then**：宽表右侧操作列 `sticky: 'right'` 始终可见；640px 抽屉结构化展示 TraceId（可复制）、触发来源中文名、尝试次数与失败原因，堆栈与原始信封默认折叠在 `Accordion` 内无裸 JSON；重试后任务重新入队并刷新列表。
- **验证方式**：前端单测 + 真库联调浏览器走查。

### AC-03：管理端 `/jobs` 定时守护任务动态列表与手动触发

**关联**：FR-04, BR-03

- **Given**：`apps/job-worker` 已注册全部周期守护任务（当前 12 项）。
- **When**：切至「定时守护任务」Tab，点击任意任务的「手动触发」，输入有效 `batchSize` 提交，以及输入越界值（如 `0` 或 `501`）验证校验。
- **Then**：列表完整展示后端返回的全部守护任务；越界参数在表单层拦截提示；合法提交返回新 `jobId` 与 `traceId` 并支持跳转查看。
- **验证方式**：前端单测 + 真库联调验证。

### AC-04：管理端 `/jobs` 死信队列批量重放（含部分失败）与安全删除

**关联**：FR-05, BR-04

- **Given**：死信队列中存在多条死信记录（含正常可重放项与模拟失败项）。
- **When**：按来源队列筛选，勾选 ≤50 条执行批量重放，以及对单条死信执行删除。
- **Then**：勾选超过 50 条时阻断并提示上限；批量重放后弹窗原位展示逐条成功（新 `replayedJobId`）与失败（具体错误原因）明细表；删除前触发 `AlertDialog` 二次确认，确认后记录从死信列表移除。
- **验证方式**：前端单测 + 真库联调验证。

### AC-05：管理端 `/compliance` 权限校准与平台词库 Master-Detail CRUD

**关联**：FR-06, CHG-02, BR-05

- **Given**：管理员具备 `admin.compliance.manage` 权限访问 `/compliance`（无权限时返回 403）。
- **When**：在左侧新建平台词库、切换词库查看右侧词条、新增含 `safePhrases` 的词条、编辑与二次确认删除。
- **Then**：词库按基础/行业/渠道三层清晰展示，所有枚举均显示中文；词条增删改实时刷新列表且触发后端版本热刷新。
- **验证方式**：前端单测 + 真库联调验证。

### AC-06：管理端 `/compliance` 平台词条双模式批量导入与预览校验

**关联**：FR-07, BR-06

- **Given**：已选中任意平台词库并打开「批量导入词条」弹窗。
- **When**：分别通过上传 CSV 文件（含合法行与格式错误行）与多行文本粘贴提交导入，测试超过 1000 行的边界。
- **Then**：前端实时解析并标出错误行号与原因；超 1000 行阻断提交；合法导入后弹窗清晰展示「新增 / 更新 / 跳过」汇总并刷新词条表。
- **验证方式**：前端单测（CSV/文本解析器边界）+ 真库联调验证。

### AC-07：管理端 `/compliance` 租户白名单巡检、受控凭证预览与撤回

**关联**：FR-08, CHG-03, BR-07, NFR-05

- **Given**：存在商家上传了资质证明文件的白名单词条（含正常与已过期记录）。
- **When**：按租户 ID 或「仅看已过期」筛选；点击「查看凭证」预览图片/PDF；填写撤回原因并提交撤回；同时测试无权限账号请求凭证预览接口。
- **Then**：有权限管理端可原位预览资质文件；无权限或不存在的 `entryId` 返回 403/404；撤回原因不足 2 字阻断提交，合法撤回后该行状态切为「已停用/已撤回」且不再显示「撤回」按钮，同时写入审计日志；列表正确区分「生效中 / 已过期 / 已停用/已撤回」三态。
- **验证方式**：API 集成测试（CHG-03）+ 真库联调浏览器走查。

### AC-08：管理端 `/compliance` 改写进化候选审批

**关联**：FR-09, BR-08

- **Given**：存在 `CANDIDATE` 状态的平台级改写候选词。
- **When**：在「改写进化审批」Tab 查看列表，分别对候选词执行「采纳晋升」和「驳回」。
- **Then**：列表清晰展示原敏感词 → 候选替换词、采纳率（%）、Wilson 置信分（%）、覆盖租户数，零原文泄露；采纳晋升后状态转为「已晋升」并热刷新静态库，驳回后转为「已驳回」。
- **验证方式**：前端单测 + 真库联调验证。

### AC-09：商家端 `/settings/compliance` 权限入口与企业黑/白名单管理

**关联**：FR-10, FR-12, BR-09, BR-10

- **Given**：分别使用 `tenant_owner`、`store_manager`、`store_operator` 登录商家端。
- **When**：检查侧栏「设置」入口与 `/settings/compliance` 页面；新增黑名单词条与带必填资质说明、JPG/PNG/PDF 资质凭证及有效期的白名单词条；测试提交未填资质说明、提交平台不允许加白的红线词（如「根治」）、上传非法格式（如 WebP）、带关键词搜索时观察配额胶囊、编辑已有词条确认原文只读，以及测试达到容量上限态。
- **Then**：老板与店长可见并可管理「合规与词库」，一线专员不可见且直访 403；未填资质说明前端拦住，不可豁免词条清晰展示 422 原因，仅放行 JPG/PNG/PDF（≤ 10MB）并支持原位预览；关键词搜索不导致配额胶囊数值失真；编辑态词条原文只读禁用；满 500/200 上限时禁用新增并提示清理。
- **验证方式**：前端单测 + 真库联调验证。

### AC-10：商家端东八区触达时段校验与 AI 标识只读规范

**关联**：FR-11, BR-11

- **Given**：商家进入「触达与 AI 规范」Tab。
- **When**：尝试设置越界时段（如 `07:30–20:00` 或 `09:00–21:30`）、倒挂时段（`20:00–09:00`）与合法时段（`09:00–19:30`）并保存。
- **Then**：越界与倒挂在前端即时阻断并显示 `COPY-09`；合法时段保存成功且刷新页面后持久化回显；AI 标识四档分级规范以只读卡片清晰展示，无关闭开关。
- **验证方式**：前端单测 + 真库联调验证。

### AC-11：商家端全宽双栏「检测与改写试跑」及反馈反哺闭环

**关联**：FR-13, BR-12

- **Given**：商家切至「检测与改写试跑」Tab，租户黑名单或平台词库已存在测试敏感词。
- **When**：输入包含敏感词的文案、选择投放渠道与触达时间，点击「开始合规检测」；随后点击「一键合规改写」；对改写明细分别点击「采纳」与「手动修改」。
- **Then**：右栏准确展示判定结果、触达/AI 标识校验与按 `start/end` 区间精准高亮的原文及法规依据；改写后展示新文案与可复制按钮；提交反馈后接口返回成功且该条状态更新为「已反馈」。
- **验证方式**：前端单测 + 真库联调浏览器走查。

### AC-12：UI 规范门禁与可访问性逐行审计

**关联**：NFR-01, NFR-02, NFR-03

- **Given**：974 全部前端代码与新增共享组件完成。
- **When**：运行 `pnpm check:constraints`、`pnpm typecheck`、前端单测，并按 `.agents/skills/web-design-guidelines/references/command.md` 对所有新增/修改页面与组件执行离线逐行审计。
- **Then**：L3 与 U1–U5 门禁全绿；零紫粉、零原生 HTML 表单/按钮控件、零裸枚举、零裸 `JSON.stringify`；`web-design-guidelines` 审计 P0/P1 缺陷清零。
- **验证方式**：自动化脚本 + 离线逐行审计报告。

## 待确认事项

无（Stage 0 的 4 项核心产品决策已全部确认并落入正文）。

## 变更记录

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-08 | 首版 PRD 编写完成，基于 BRIEF.md、981/980 代码基线与 Stage 0 4 项确认决策 | 全文（FR-01~FR-13, CHG-01~CHG-03, AC-01~AC-12） |
| 2026-12-08 | 对照真实后端代码完成首轮复查并同步修订 7 项契约细节（白名单必填资质说明与可豁免校验、JPG/PNG/PDF 10MB、白名单三态与撤回态按钮、真实配额口径、词库编码展示、编辑态词条只读、DLQ 单队列分段防误选） | FR-05/08/10, UI-02, BR-04/07/10, COPY-11, AC-07/09 |
