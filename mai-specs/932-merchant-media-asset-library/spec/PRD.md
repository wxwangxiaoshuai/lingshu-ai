# PRD：商家端 AI 创意素材库与多模态资产中枢（932）

> 状态：已按三方评审修订，待复审/进入技术设计 | 负责人：wangxing | Profile：standard | 风险分级：**L4**（详见第 6 节）
> 模板来源：`mai-specs/_templates/PRD.tmpl.md` | 有效需求来源：[原始需求与决策](../context/REQUIREMENTS.md)（已结合 2026-12-21 Stage 0 拍板与三方独立评审修订）

[返回需求简报](../BRIEF.md)

---

## 1. 背景与目标（Why）

- **背景/痛点**：
  - 934 无官网 GEO 三明治与 935 桌面端执行端已结项，下一阶段将进入追爆内容工厂与多平台矩阵发布。
  - 纯 AIGC 产出的图文/视频存在明显「塑料感」，在本地生活与中小商家获客场景下转化率偏低；商家在总管家对话流中使用 `open_media` 生成的满意成品缺乏沉淀通道，用完即弃；多平台矩阵发布缺乏素材使用频次与冷却追踪，极易撞车限流；广告法极限词与竞品水印在发布阶段才暴露，导致大量返工。
  - 传统企业网盘依赖多层文件夹树与人工录入，中小商家维护成本高，且 AI 数字员工无法按营销语义（主体、场景、镜头角色、合规态、历史转化效果）直接检索与调用。
- **目标**：
  - 建设面向追爆、GEO 与私域复用的商家端独立 AI 原生素材库（`/assets`）与总管家 `sys_assets` 能力包，形成 **「收（三源入库）→ 懂（多模态理解与前置合规）→ 用（锚点/语义检索与防撞车冷却）→ 证（944 线索 ROI 回流）」** 的自转闭环。
  - 落地四档套餐存储容量硬配额防穿仓（含降级只读保护）与 978 复合业务聚合算分（按真实多模态模型消耗多退少补）商业化体系，保障多租户/多门店强隔离与资金零资损。
- **成功指标**：
  - 商家上传素材开启 AI 自动理解后，单条素材人工补填字段数 ≤ 1（零文件夹强制分类）。
  - 追爆、GEO、总管家均通过标准跨域 Port 检索素材，合规标红素材被自动选中的概率为 0%。
  - 并发上传逼近套餐容量边界时，配额超发率为 0%；AI 理解失败净扣积分率为 0%，且零“先写缓存后释放 Hold”白嫖漏洞。

---

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 老板 / 店长 | 筹备品牌视觉与日常经营素材 | 作为老板/店长，我希望在独立「素材库」批量拖拽上传门店实拍图、产品视频与口播音频，并把核心视觉固定到 7 类「品牌视觉锚点」槽位（支持全品牌默认与门店覆写），以便 AI 写稿、GEO 配图和追爆内容始终保持真实品牌质感。 | FR-01, FR-02, FR-03 |
| US-02 | 老板 / 店长 / 运营专员 | 在总管家对话流生成或上传素材 | 作为商家，我希望在工作台随手甩图直接入库，并在 `open_media` 生成满意的图/视频/配音后一键沉淀到素材库，以便好成品不丢失、随时可复用。 | FR-04, FR-09 |
| US-03 | 老板 / 店长 | 上传素材后自动打标与排雷 | 作为商家，我希望上传时默认开启 AI 自动理解与前置合规体检，并按实际模型消耗透明扣分；若积分不足不阻断上传，先免费存原文件，充值后再一键补全理解。 | FR-05, FR-06 |
| US-04 | 运营专员 / 追爆与 GEO 数字员工 | 创作内容时找图/挑视频 | 作为运营或数字员工，我希望按自然语言意图、镜头角色（钩子/痛点/展示/背书/CTA）、画幅、合规灯与跨平台冷却状态快速筛选高转化素材，避免重复发布撞车限流或误用违规素材。 | FR-07, FR-10 |
| US-05 | 老板 / 店长 | 管理空间、归档保护与回收站 | 作为老板/店长，我希望随时看到当前套餐已用容量、剩余配额和回收站/归档保护占用，软删素材可恢复或立即彻底清理释放空间，且不会误删正在被 GEO/追爆引用的线上素材。 | FR-08, FR-11 |
| US-06 | 老板 / 店长（单店与多门店） | 门店协同与权限隔离 | 作为连锁品牌老板，我希望设置「全品牌通用」与「门店专属」素材，单店租户自动隐藏门店概念且店长可全权管理本店素材；多店下店长仅能管理本店素材与本店锚点覆写，运营专员可上传复用但不可删改他人或全品牌资产。 | FR-02, FR-12 |

---

## 3. 总体业务流程

### BF-01：三源入库、容量防穿仓与 978 聚合算分理解主流程

**参与者与起止**：商家（网页 `/assets` 或工作台）或系统（`open_media` / 追爆 / GEO）发起入库 → 租户状态与配额原子校验 → 完成文件落盘、基础元信息零成本提取及可选的异步 AI 多模态理解与合规体检 → 素材就绪可检索。

```mermaid
flowchart LR
    A[三源入库触发<br/>批量上传 / 对话甩图 / open_media沉淀 / 成片归档] --> A0[租户冻结态与权限校验<br/>FROZEN_READONLY 直接 403]
    A0 --> B[单文件规格与套餐硬配额原子预占<br/>1GB=1024^3 · 并发防穿仓]
    B -->|超限/降级超额| B1[阻断入库并提示原因<br/>引导清理回收站或升级套餐]
    B -->|通过| C[COS 直传/复用并 headObject 终验<br/>核验未过期且真实字节<=申报<br/>零成本提取画幅/分辨率/时长/首帧]
    C -->|时长超限或损坏| C1[拒绝落库并标记清理<br/>立即释放已占配额]
    C -->|通过| D{是否开启 AI 理解?}
    D -->|关闭| E1[素材就绪: 仅存储态 STORED_ONLY<br/>0 积分]
    D -->|开启| F[最前置只读余额预检<br/>与 Hold 共用保守上限估算]
    F -->|余额不足/非活跃| E2[不阻断上传: 降级 STORED_ONLY<br/>透出真实原因与恢复指引]
    F -->|通过| G[条件锁入队并建父级 Hold<br/>asset.understand · 支持 renewHold]
    G --> H[视觉/关键帧 + OCR/ASR + 向量化 + 980合规预检<br/>命中已有缓存子项记 0 分]
    H -->|全部必选步骤成功并保存恢复凭据| I[978 settleAggregatedCommit 聚合结算<br/>结算成功后再持久化解析缓存]
    H -->|任一必选步骤失败| J[releaseHold 零净扣 · 不写缓存<br/>标记 FAILED 支持重试]
    I -->|回执未知或写回中断| R[按原冻结单核账 · 禁止再次扣费]
    R -->|确认结算且结果恢复| K
    I -->|结算与写回成功| K[素材就绪 READY: 含语义标签/向量/合规灯]
```

**流程说明**：
- `FROZEN_READONLY` 全面阻断素材写操作；套餐降级存量超限时仅阻断净增存储的入库操作，不影响存量读写与清理（关联 FR-01、BR-01、BR-02）。
- `confirmUpload` 硬拦截过期 `PENDING`（`expiresAt <= NOW()`）及 `actualSizeBytes > declaredSizeBytes`；确认入库提取真实时长超限或损坏时立即回滚清理释放配额（关联 FR-01、BR-01）。
- AI 理解仅在 `settleAggregatedCommit` 结算成功后才写入 `storage_file_parse_caches` 免扣缓存，彻底杜绝“失败零净扣但缓存已落盘导致重试白嫖”漏洞（关联 FR-05、BR-02）。

### BF-02：素材消费、跨平台冷却防撞车与 944 线索 ROI 回流闭环

**参与者与起止**：追爆/GEO/总管家通过标准跨域 Port 检索并选用素材 → 登记活跃引用与平台使用冷却窗 → 944 线索归因幂等回流素材贡献 → 形成「收 → 懂 → 用 → 证」飞轮。

```mermaid
flowchart LR
    A[总管家 sys_assets / 追爆 / GEO<br/>按意图+画幅+门店+目标平台查询] --> B[标准检索 Port<br/>强制锁 tenantId+可见门店<br/>屏蔽 BLOCKED/UNCHECKED/归档/回收站]
    B --> C[语义向量 + 标签 + 账号冷却态排序<br/>同相关性优先推荐未撞车素材]
    C --> D[登记活跃引用 refDisplayName<br/>与平台账号使用冷却窗 7 天]
    D --> E[944 线索归因总线按事件幂等回流<br/>累加曝光/使用/线索贡献指标]
    E --> F[素材库展示效果数据与引用解除闭环]
```

---

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 商家在 `/assets` 拖拽或选择本地文件上传（支持批量，单批最多 20 个文件；**不依赖先选中锚点槽位**） | 图片（JPG/PNG/WebP/HEIC/HEIF）、短视频（MP4/MOV）、音频（MP3/WAV/M4A）、可选门店归属、可选绑定锚点槽位、是否开启 AI 理解开关 | ① 校验租户非 `FROZEN_READONLY` 及上传权限；② 校验格式、单文件大小/时长上限与当前套餐总容量硬上限（含待确认未过期 `PENDING` 预占，`1 GB = 1024^3` 字节，原子防并发穿仓）；③ 复用 `storage_files`（在 `FileScenePolicyRegistry` 注册 `bizDomain='assets'` 策略）执行 COS 直传；④ `confirmUpload` 硬拦截 `expiresAt <= NOW()` 及 `actualSizeBytes > declaredSizeBytes`（超报拒绝清理并释放预占，少报按实释放差额）；⑤ 零成本提取分辨率、画幅比、真实时长、视频首帧封面及 SHA-256 指纹（仅在当前角色可见范围内软提示重复，重复保留各自独立计配额）；若提取发现真实时长超套餐上限或文件损坏，拒绝落库、标记清理并立即释放配额 | 生成素材记录并展示在画廊；超限或损坏时清晰阻断并给出可操作恢复路径；孤儿未确认文件超时回收 | BR-01, BR-03, BR-06 |
| FR-02 | 商家上传或编辑素材门店归属 | 归属范围：`BRAND_SHARED`（全品牌通用）或指定 `storeId`（门店专属） | 单店租户界面自动折叠门店归属与筛选器，数据默认落入该租户默认门店（`STORE_ONLY` + 默认 `storeId`），确保单店店长具备完整管理权限不死锁；多店租户按完整 RBAC 矩阵校验（`tenant_owner` 可写全品牌及任意门店，`store_manager` 仅可写本店，`store_operator` 仅可上传归属本店且缺失 `ctx.storeId` 返回 403） | 单店零心智负担、多店严格跨店隔离 | BR-03 |
| FR-03 | 商家在 `/assets` 顶部「品牌视觉锚点」条、空槽弹窗、管理弹窗或素材详情中配置/调整锚点 | 锚点槽位（7 类固定槽位之一）、作用域（全品牌默认 / 指定门店覆写）、素材 ID、是否设为主视觉 | 支持**全品牌默认 + 门店级覆写**模型：`tenant_owner` 可配置全品牌默认及任意门店覆写，`store_manager` 仅可配置本店覆写槽位；绑定与改归属遵循 BR-08；每个（作用域 × 槽位）最多绑定 5 条非 `BLOCKED` 素材（其中 1 条主视觉；`UNCHECKED` 素材允许暂绑但显式标「未体检」）。素材合规态变 `BLOCKED` 或生命周期转 `TRASHED` / `ARCHIVED_REF` / `PURGED` 时**自动移出所有锚点**（原主视觉自动顺位下一条或置空）；移出锚点不删除原素材 | 锚点横条实时更新槽位覆盖度与主视觉；`getBrandAnchors` 读取侧门店优先、缺失回退全品牌并按 BR-08 过滤不可用素材 | FR-10, BR-03, BR-04 |
| FR-04 | 商家在工作台对话流上传媒体，或点击 `open_media` 生成卡底部「沉淀入素材库」 | 工作台文件 ID 或 `open_media` 产出物引用 ID、幂等键 | 校验租户非冻结、角色权限（`workspace.chat`，`store_operator` 强制归属 `ctx.storeId`）与套餐存储配额；复用原文件对象（记录跨业务域引用来源 `CHAT_UPLOAD` / `OPEN_MEDIA` 与谱系，避免重复上传流量；彻底清理素材时仅解绑释放素材库配额，待全系统引用归零再物理删除 COS 对象，绝不破坏工作台历史对话）；同一产出物重复点击幂等返回既有素材 ID；遇配额满时 `DIRECT_API` 原位报错并引导清理/升级，遇积分余额不足或订阅非活跃时正常沉淀为 `STORED_ONLY`（0 积分）并透出真实原因 | 对话流卡片原地收敛为「✓ 已沉淀至素材库 · 查看」(`INSPECT_NAV`)，零重复建档、零断链 | FR-01, FR-05, FR-09, BR-01 |
| FR-05 | 素材入库开启 AI 理解，或商家对 `STORED_ONLY` / `FAILED` 素材手动触发「AI 理解」（支持单条与批量） | 素材 ID 列表、租户上下文 | ① 校验租户状态：`FROZEN_READONLY` 返回 403，`SUBSCRIPTION_NOT_ACTIVE` / `CREDIT_ACCOUNT_FROZEN` 禁新建 Hold 并透出真实原因（不误报余额不足）；② **最前置只读余额预检**与父级 `Hold`（父计量键 `asset.understand`）共用同一套按媒体类型+时长/帧数的**保守上限估算口径**，余额不足或并发建 Hold 触发 402 时不阻断原文件保存、优雅降级为 `STORED_ONLY`；③ 原子条件更新 `understand_status IN ('STORED_ONLY', 'FAILED') -> 'QUEUED'` 防止并发双 Hold；批量（最多 20 个）经队列受控并发削峰防单租户活跃 Hold 超限（429 降级排队）；④ 单次理解 attempt 固定对应 1 个 `holdId`（BullMQ 重试复用原 `holdId`，长视频按 `30~600s` 步长 `renewHold`）；⑤ 执行内容：图片（视觉打标+OCR+向量化+980合规）、短视频（封面与关键帧抽取上限 12 帧+整段视觉理解+音轨 ASR[无音轨跳过不算失败]+向量化+980合规，不做镜头时间轴硬切片）、音频（ASR+语义标签+向量化+980合规）；⑥ **仅在全部必选步骤成功并保存恢复凭据并完成 978 `settleAggregatedCommit` 聚合结算（校验 `breakdown` 汇总 0 误差）后，才持久化写入 `storage_file_parse_caches` 免扣缓存**（扩展 `modality` 含 `video`，视觉与 ASR 独立 `bridgeStrategyVersion`）；按 BR-02 区分媒体必选步骤；仅确认未结算且必选步骤明确失败或执行超时后才整体判 `FAILED` 并 `releaseHold`（零净扣、不写缓存） | 素材置为 `READY` 并写入营销摘要、主体/场景/镜头角色标签、OCR/ASR 与 pgvector 向量；单素材仅产生 1 笔清晰聚合扣费流水（命中缓存子项记 0 分） | BR-02 |
| FR-06 | AI 理解流程完成文本/画面提取，或商家在详情弹窗点击「重新合规体检」/ 编辑标题描述标签保存 | 素材 OCR/ASR/标题/描述/标签文本与画面风险识别结果 | 调用 `980` 合规闸门执行广告法极限词、医疗/金融禁语与竞品平台水印预检，输出三级合规灯：`PASS`（合规通过）、`WARNING`（建议优化，附高亮与依据）、`BLOCKED`（违规拦截）。**「重新合规体检」与编辑元信息自动复检均为 0 积分**（仅基于已有文本复跑 980，不重跑多模态模型）。980 预检未完成前素材绝不置为 `READY`；一旦变为 `BLOCKED`，自动移出所有锚点槽位并锁死自动分发 | 素材卡片与详情展示合规灯及违规高亮；`BLOCKED` 素材零概率被追爆/GEO 自动选中 | FR-03, FR-08, BR-04 |
| FR-07 | 商家在 `/assets` 列表页执行检索、筛选、排序或批量操作 | 自然语言搜索词（pgvector 语义 + 关键词混合）、媒体类型、镜头角色、画幅、合规状态、来源、锚点槽位、门店（多店时）、生命周期视图（全部活跃 / 归档保护 / 回收站）、排序（最新 / 使用最多 / 线索贡献最高） | 服务端强制按 `tenantId` 与角色可见门店范围（非租户级角色锁定 `BRAND_SHARED ∪ ctx.storeId`）过滤；主行展示人类可读素材名称、缩略图、时长/画幅、合规灯与关键标签，绝不以裸内部 ID 替代业务名称；支持批量勾选执行「批量发起 AI 理解」或「批量移入回收站」（按权限裁剪） | 列表平滑刷新；空态给出说明与唯一主按钮「上传素材」 | UI-01, BR-03 |
| FR-08 | 商家在详情弹窗、归档保护视图或回收站执行编辑、软删、归档恢复或彻底清理 | 素材 ID、编辑字段（标题、自定义标签、归属门店、合集标签）或删除/恢复/彻底清理动作 | ① 编辑元信息即时保存并自动触发 0 积分 980 轻量文本复检；② `QUEUED` / `PROCESSING` 理解中素材禁止直接彻底清理（软删前须先取消或等待收尾，Worker 阶段检测已删早停释放 Hold）；③ 软删前校验是否存在活跃外部引用（GEO 名片页/进行中追爆任务）——有引用时弹窗列出引用对象**可读业务名称**，确认后转入 `ARCHIVED_REF`（归档保护，对新检索隐藏、线上不断链、仍计配额）；无引用时转入 `TRASHED`（回收站，保留 7 天，自动解绑锚点）；④ 归档保护视图支持查看引用状态、恢复为 `ACTIVE`，外部引用全部解除后允许移入回收站或彻底清理；⑤ 手动「立即彻底清理」或 7 天定时清扫转 `PURGED` 前**强制二次核查活跃引用**（仍有引用则自动转 `ARCHIVED_REF` 阻断物理删）；确认转 `PURGED` 后精确释放素材库配额（仅 `bizDomain='assets'` 独占文件且全系统引用归零时调用 `markFileDeleted` 触发物理删） | 配额精确同步，已发布引用零断链、零僵尸黑洞 | BR-01, BR-04, BR-05 |
| FR-09 | 商家在工作台对话流向总管家下达素材指令（找素材、查锚点缺口、沉淀对话附件/`open_media` 成品、触发 AI 理解） | 自然语言指令与会话上下文 | 注册总管家 `sys_assets` 系统能力包（鉴权基于 `workspace.chat`，非租户级角色强制锁 `BRAND_SHARED ∪ ctx.storeId` 防跨店穿透）；对话流内渲染符合五类动作契约的 `asset_picker_card`（`LOCAL_UI` 勾选 + `INSPECT_NAV` 居中预览/`/assets` 深链 + `AGENT_CONTINUE` 继续生成）与 `asset_understand_card`（`DIRECT_API` 重试理解 + `INSPECT_NAV` 查看）；锚点缺口提示通过 `INSPECT_NAV` 深链引导至 `/assets?view=anchors` | 总管家在对话流原位完成找图、盘点锚点缺口与一键沉淀，严禁越权与研发黑话 | UI-02, BR-03, BR-07 |
| FR-10 | 下游业务域（追爆、934 GEO、私域）或 944 线索总线调用素材库 | 标准跨域 Port 入参（必传 `tenantId`） | 提供 6 类标准跨域 Port（严禁跨域直查素材表）：① `searchAssetsForAgent`（默认排除 `BLOCKED`/`UNCHECKED`/`ARCHIVED_REF`/`TRASHED`/`PURGED`，传 `storeId` 时查 `BRAND_SHARED ∪ storeId`，同相关性优先排未冷却素材）；② `getBrandAnchors`（传 `storeId` 时门店覆写优先、缺失回退全品牌，先按 BR-08 校验归属及 AI 可用性再顺位与回退）；③ `recordAssetUsage`（按主键 `(tenantId, assetId, platform, accountId)` 登记发布使用与衍生谱系，默认同账号 7 天冷却降权）；④ `registerOrReleaseAssetReference`（登记/解除活跃业务引用，必传 `refType`、`refId`、`refDisplayName`、`active` 支撑 `AC-09`）；⑤ `ingestAssetAttributionMetrics`（按事件 `idempotencyKey` 幂等累加 944 曝光/线索贡献，多素材共创成片按关联全量归因或均分口径在载荷中显式声明）；⑥ `archiveWorkflowOutputAsset`（供追爆/GEO 将合格成片以 `WORKFLOW_OUTPUT` 来源归档入库，受同一套餐硬配额约束） | 完整覆盖「收 → 懂 → 用 → 证」跨域闭环 | BR-01, BR-04, BR-05 |
| FR-11 | 商家进入 `/assets` 顶部容量区或管理端查看租户存储配额 | 租户 ID | 读取租户当前套餐权益快照中的 `freeStorageGb`（支持 `ENTERPRISE` 单租户 `customEntitlementsOverride.freeStorageGb` 覆写），实时汇总 `ACTIVE + ARCHIVED_REF + TRASHED + 未过期 PENDING` 字节数，以 `1 GB = 1024^3` 展示等宽进度条（正常 / ≥85% 预警 / ≥100% 满载或降级超额警示红）；提供回收站清理与套餐升级恢复入口 | 容量透明可预期，套餐升级/降级/企业版定制实时联动 | BR-01 |
| FR-12 | 商家端侧栏导航、深链白名单与权限注册 | 当前登录用户角色与路由 | ① 侧栏「工作台」分组下新增独立一级菜单「素材库」（`/assets`，与「知识库」并列）；② `ALLOWED_MERCHANT_ROUTE_PREFIXES` 新增 `'/assets'`，`MERCHANT_DEEP_LINK_REGISTRY` 新增 `assets_library`、`assets_anchors`（`requiredPermissions: ['workspace.chat']`，`allowedQueryKeys: ['tab', 'view', 'assetId', 'anchorSlot']`）；③ 新增原子权限码 `asset.manage`（授予 `tenant_owner`、`store_manager`），`store_operator` 凭 `workspace.chat` / `content.generate` 查看、上传本店素材及调用 `sys_assets` / `assets.save_from_media`，无权删改他人素材、管全品牌锚点或清空回收站 | 权限边界前后端双重校验，越权返回标准 403 | BR-03, BR-07 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| CHG-01 | `open_media` 在工作台对话流生成图片/视频/音频卡片 | 既有 `open_media` 生成卡产出物 | 原行为：仅支持下载/预览 → 本次行为：在生成卡底部操作栏新增「沉淀入素材库」按钮（`DIRECT_API`: `assets.save_from_media`），点击后原地收敛为「✓ 已沉淀至素材库」并提供 `INSPECT_NAV` 跳转 | 对话生图/生视频成品一键入库闭环打通 | FR-04, FR-09 |
| CHG-02 | 租户套餐存储额度策略（`packages/billing/src/domain/plans.ts`） | 既有 `PLAN_CATALOG[*].freeStorageGb` | 原行为：注释标注“超额按 `storage.overage` 日扣而非硬拦截”但未接入素材库 → 本次行为：932 首期正式落地四档硬上限防穿仓拦截（`TRIAL` 2 GB / `LITE` 20 GB / `PRO` 100 GB / `ENTERPRISE` 500 GB，对齐代码真源并替代原草稿口语 `FLAGSHIP`，支持企业版定制覆写）与降级存量只读保护，`storage.overage` 保留后续扩展不在 932 扣费 | 四档套餐容量配额真实生效且防并发穿仓 | FR-01, FR-11, BR-01 |

---

## 5. UI 视觉与交互（按需）

> 本需求涉及 `apps/web-merchant` 与 `packages/ui`，已加载 `.agents/skills/lingshu-ui-ux/SKILL.md` 与 `references/a2ui-patterns.md`，严格对齐 `docs/design/lingshu-design-v4.html`（V4 灵动版 + 明亮科技蓝、零紫色、白色画布、全局禁用 `Drawer`、禁止只展示内部 ID、严禁向用户泄露研发编号与裸枚举、`@lingshu/ui` 统一复用）。

### UI-01：商家端独立素材库页面（`/assets`）

**设计依据与原型**：
- 高保真静态原型：[prototype/index.html](prototype/index.html)（含默认多店态、单店折叠态、批量上传与余额不足降级态、容量满载/降级超额态、详情可编辑与合规高亮 Modal、空槽补充/已配槽管理 Modal、归档引用保护确认弹窗、回收站单条操作态、运营专员真实权限裁剪态、工作台 A2UI 联动态、空态）
- 宿主设计规范：`docs/design/lingshu-design-v4.html`、`.agents/skills/lingshu-ui-ux/SKILL.md`、`mai-specs/_ui/PROTOTYPE_BASELINE.md`
- 未核验项：真实自托管字体在静态原型中回退为系统字体栈；真实视频流播放与 COS 上传进度在静态原型中以静态占位演示。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 顶部工具栏与容量胶囊 | 新增 | 左侧页标题「素材库」+ 视图切换（全部素材 / 归档保护 / 回收站）；右侧紧凑容量进度条（等宽数字 `.mono`，≥85% 暖橙、≥100% 警示红）+ 主操作按钮「上传素材」（`variant="primary"`，满载/降级超额时禁用或提示清理升级） | FR-01, FR-08, FR-11 |
| 品牌视觉锚点横条 | 新增 | 紧凑可折叠白底细边卡片条，横向展示 7 个固定槽位（品牌 Logo / 门店门头与环境 / 主推产品与服务 / 创始人 IP 形象 / 客户案例与效果对比 / 资质与口碑背书 / 品牌视觉参考）；多店时右上角支持切换「全品牌默认 / 本店覆写」。**交互区分空槽与已配置槽**：① **点击空槽（`+ 待补充`）**：直接弹出居中「补充锚点」Modal（已锁定该槽位），提供「上传新文件并设为主视觉」与「从已有合规素材中挑选」双入口；② **点击已配置槽位**：卡片进入选中高亮态并立即联动筛选下方画廊（再点取消），卡片悬停右上角及筛选条旁提供「管理」入口，点击打开居中「管理锚点槽位」Modal（切换主视觉 / 补充上限 5 条 / 移出不删原文件）。归属调整前提示将移除的绑定，未体检主视觉标明 AI 暂不使用及实际回退结果。运营专员隐藏「管理」且禁用空槽编辑 | FR-03, FR-12 |
| 语义搜索、筛选排序与批量条 | 新增 | 单行搜索框（自然语言搜意图）+ 下拉筛选（类型、镜头角色、画幅、合规状态、来源、门店[单店自动隐藏]）+ 排序（最新/使用最多/线索贡献最高）；勾选卡片后底部浮现紧凑批量操作条（批量发起 AI 理解 / 批量移入回收站，按角色权限裁剪） | FR-02, FR-07, FR-12 |
| 自适应视觉画廊 | 新增 | 白底细边卡片（`rounded-lg` + `1px outline`），展示缩略图、时长/画幅角标、合规灯胶囊、可读名称、最多 3 个语义标签、使用次数与线索贡献（`.mono`）；恢复中显示「正在恢复分析结果，请勿重复提交」且禁用重试；转写失败显示「转写失败，未扣积分」并允许有权用户重试。回收站视图卡片直接显示剩余自动清理天数（如「剩余 5 天」）与单条「恢复 / 彻底清理」按钮；归档保护视图显示引用对象可读名称与「恢复」入口 | FR-05, FR-06, FR-07, FR-08 |
| 批量上传居中弹窗（Modal） | 新增 | **严禁 Drawer**，随时可点主按钮触发、**不依赖先选槽位**。支持拖拽/点选最多 20 个文件、归属门店（多店时店长与运营锁定本店，缺门店上下文禁止提交并提示联系老板，切换身份清除旧选择）、可选「绑定品牌视觉锚点」（默认“暂不绑定”，运营专员隐藏）及默认勾选的「开启 AI 智能理解与合规体检」；预检余额不足或非活跃时顶部展示准确原因横幅并一键切为「仅存储原文件（0 积分）」 | FR-01, FR-03, FR-05 |
| 素材详情与合规审阅弹窗（Modal） | 新增 | **严禁 Drawer**。左预览（媒体预览 + 使用/线索/绑定锚点信息），右可编辑表单（可读标题输入框、自定义标签、门店归属）+ 合规高亮区（违规片段高亮与替换建议）+ AI 营销摘要 + OCR/ASR 折叠全文；底部提供「移入回收站」「重新合规体检（0 积分）」「保存修改」（运营专员对无权编辑素材呈只读态且不显示保存/删除按钮） | FR-03, FR-06, FR-08, FR-12 |
| 归档引用保护确认弹窗（Modal） | 新增 | 删除被活跃 GEO 名片页或追爆任务引用的素材时弹出，列出引用对象可读名称（非裸 ID），说明「转为归档保护后线上页面不受影响，仅在新任务检索中隐藏」，主按钮为「转为归档保护」 | FR-08 |

**状态与反馈**：
- **默认态 / 单店折叠态**：单店自动隐藏门店筛选、门店锚点切换与上传弹窗门店选择器。
- **空态**：居中引导说明 + 唯一主按钮「上传素材」。
- **余额不足 / 订阅非活跃 / 积分冻结态**：不阻断原文件上传，分别展示对应准确中文原因与恢复路径（去充值 / 去续费 / 联系客服），自动降级为 `STORED_ONLY`（0 积分）。
- **容量满载 / 降级存量超额态**：阻断净增上传并提示清理回收站或升级套餐；放行查看、AI 理解、编辑、归档恢复与清理。
- **运营专员权限态**：隐藏或禁用「删除」「清空回收站」「管理锚点」「空槽补充」「上传绑定锚点」「批量移入回收站」，保留查看、上传本店素材与工作台引用。

### UI-02：工作台对话流 A2UI 联动卡片

**设计依据与原型**：严格遵循 `a2ui-patterns.md §5` 五类动作契约与四层防漂移架构（`<LiquidSurfaceFrame>` + `<LiquidActionButton>`，单卡单态单操作栏，零抽屉，零研发术语/裸枚举）。

| 卡片 / 交互 | 所属 Track & 动作类 | 交互说明 | 关联需求 |
|---|---|---|---|
| `open_media` 成品沉淀按钮 | `lingshu.business` · `DIRECT_API` (`assets.save_from_media`) + `INSPECT_NAV` | 挂在既有 `open_media` 生成卡底部操作栏；点击后原地 Loading，成功后收敛为 `✓ 已沉淀至素材库` + `INSPECT_NAV`（「在素材库查看」）；配额满时原位提示并附「去清理」，余额不足时正常沉淀为仅存储态并提示可稍后补全理解 | FR-04, CHG-01 |
| `asset_picker_card`（素材精选卡） | `lingshu.business` · `LOCAL_UI` (`toggle`) + `INSPECT_NAV` (`media_preview` / `/assets`) + `AGENT_CONTINUE` | 总管家调用 `sys_assets` 检索后在对话流原生生长：最多展示 4 条合规通过素材；① 点击卡片主体触发 **`LOCAL_UI` (`op: 'toggle'`)** 切换勾选态；② 点击卡片右上角预览图标触发 **`INSPECT_NAV`** 打开居中 `Modal`（复用 `media_preview`）；③ 底部唯一操作栏左次 **`INSPECT_NAV`**（「打开素材库查看全部」），右主 **`AGENT_CONTINUE`**（「使用选中素材继续生成」，未勾选时禁用） | FR-09 |
| `asset_understand_card`（入库理解回执卡） | `lingshu.business` · `DIRECT_API` (`assets.trigger_understand`) + `INSPECT_NAV` | 对话流随手甩图入库后原位收敛回执：展示入库状态、合规灯与理解进度；余额不足降级或理解失败时提供 `DIRECT_API`「补全/重试 AI 理解」，成功态提供 `INSPECT_NAV`「在素材库查看」 | FR-04, FR-05, FR-09 |

---

## 6. 业务规则与约束（Rules）

### 6.1 业务规则（BR）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **四档套餐存储硬配额、字节核验与降级只读保护**：① 总容量沿用 `PLAN_CATALOG[*].freeStorageGb`（`TRIAL` 2 GB / `LITE` 20 GB / `PRO` 100 GB / `ENTERPRISE` 500 GB，企业版支持 `customEntitlementsOverride.freeStorageGb` 覆写），单位统一按 **`1 GB = 1,073,741,824` 字节（`1024^3`）** 换算。② 配额核算范围仅限 `assets` 域：`已用容量 = ACTIVE + ARCHIVED_REF + TRASHED + (status='PENDING' AND expires_at > NOW())`；仅 `PURGED` 释放配额。③ 预签名强约束 `Content-Length` 并原子校验防并发穿仓（`N-1 / N / N+1`）；`confirmUpload` 必须硬拦截 `expires_at <= NOW()`（409）；`headObject` 核验若 `actualSizeBytes > declaredSizeBytes` 直接拒绝确认、置待清理并释放预占，若 `actualSizeBytes <= declaredSizeBytes` 按真实字节计入并释放差额。④ 单文件规格上限：图片 ≤ 20 MB（JPG/PNG/WebP/HEIC/HEIF）；短视频 ≤ 200 MB 且 ≤ 5 分钟（`TRIAL` 收紧为 ≤ 100 MB 且 ≤ 3 分钟，MP4/MOV）；音频 ≤ 50 MB 且 ≤ 15 分钟（MP3/WAV/M4A）；确认入库提取真实时长超限或文件损坏时拒绝落库、标记清理并立即释放配额。⑤ **降级/下调存量超限保护**：当 `usedBytes > quotaBytes` 时，绝不自动删历史素材，放行读/检索/AI 理解/编辑/锚点/清理，仅硬拦截净增存储的入库操作。⑥ **跨来源文件防断链**：`CHAT_UPLOAD` / `OPEN_MEDIA` 复用文件彻底清理素材时仅解绑释放素材库配额，仅当全系统引用归零（或 `bizDomain='assets'` 独占文件）才调用 `markFileDeleted` 触发物理删。 | FR-01, FR-04, FR-08, FR-11, CHG-02 |
| BR-02 | **AI 自动理解 978 聚合算分、冻结态拦截与防白嫖缓存**：① 基础元信息提取（画幅/分辨率/时长/首帧/SHA-256）及 980 轻量文本复检均固定 0 积分。② 租户状态拦截：`FROZEN_READONLY` 全面阻断素材写操作（403）；`SUBSCRIPTION_NOT_ACTIVE` / `CREDIT_ACCOUNT_FROZEN` 禁新建 AI 理解 Hold 并透出真实原因（不误报余额不足）；已在途理解任务允许正常 `settleAggregatedCommit` 或 `releaseHold` 收尾。③ 在 `DEFAULT_PRICING_METERS` 新增父计量键 `asset.understand`（`mode: 'FLAT_UNIT'`，`freeOnFailure: true`）；最前置只读余额预检与 `estimateAndHold` 共用同一套按媒体类型+时长/帧数的**保守上限估算口径**，余额不足或并发触发 402 时优雅降级为 `STORED_ONLY` 不阻断原文件入库。④ 触发理解必须原子条件更新 `understand_status IN ('STORED_ONLY','FAILED') -> 'QUEUED'` 防并发双 Hold；单次 attempt 固定复用 1 个 `holdId`，长视频按 `30~600s` 步长 `renewHold`，超时/达最大重试按 BR-09 核账恢复；批量（≤20）经队列受控并发削峰防 429。⑤ 必选步骤（图片必做视觉与 OCR，视频必做关键帧与视觉，有音轨视频和纯音频必做 ASR，音频还须提取语义标签，全部类型必做向量化与 980 合规预检）任一失败即整体 `FAILED` + `releaseHold`（零净扣），仅确认无音轨的视频豁免 ASR，探测失败不得视为无音轨；**仅在 `settleAggregatedCommit` 结算成功（校验 `breakdown` 汇总 0 误差，实耗 0 走 `RELEASED_ZERO_USAGE`）后，才持久化写入 `storage_file_parse_caches` 免扣缓存**（扩展 `modality` 含 `video`，视觉与 ASR 独立 `bridgeStrategyVersion`）。 | FR-05, FR-06 |
| BR-03 | **多租户强隔离与单/多门店完整 RBAC 权限矩阵**：① 所有表强制 `tenant_id` + `FORCE ROW LEVEL SECURITY`，Repository 必传非可选 `tenantId: TenantId`；非 `isTenantWideRole` 角色的列表/详情/签名 URL/SHA-256 查重/`sys_assets` 检索全部强制锁定 `BRAND_SHARED ∪ ctx.storeId` 防跨店穿透（缺失 `ctx.storeId` 写操作一律 403）。② 单店租户默认落入默认门店（前端折叠门店器），消除店长死锁。③ 权限矩阵如下：<br>• `tenant_owner`：全品牌及全部门店完整读写删清、全品牌及任意门店锚点管理、回收站全量管理。<br>• `store_manager`（含 `asset.manage`）：`BRAND_SHARED` 只读与引用（不可删改）；本店 `STORE_ONLY` 完整读写删清、本店回收站清理、本店锚点覆写管理；他店 `STORE_ONLY` 不可见/不可操作。<br>• `store_operator`（无 `asset.manage`）：`BRAND_SHARED` 只读与引用；本店 `STORE_ONLY` 可查看、上传（含工作台沉淀强制归属 `ctx.storeId`）与引用，可编辑自己刚上传的元信息；严禁删除、访问/清空回收站、管理任何锚点或批量触发他人素材 AI 理解；他店 `STORE_ONLY` 不可见。 | FR-02, FR-03, FR-09, FR-12 |
| BR-04 | **前置合规门禁与变更自动联动**：① 合规态分 `UNCHECKED` / `PASS` / `WARNING` / `BLOCKED`；980 预检未完成前素材绝不置为 `READY`。② `searchAssetsForAgent` 默认仅返回 `PASS` / `WARNING` 且 `ACTIVE` 素材，严禁静默选中 `BLOCKED` 或 `UNCHECKED`。③ 素材合规态变为 `BLOCKED` 或生命周期变为 `TRASHED` / `ARCHIVED_REF` / `PURGED` 时，**自动移出所有锚点槽位**（原主视觉自动顺位或置空），`getBrandAnchors` 读取侧强制兜底过滤。④ 人工修改标题/描述/标签即时触发 0 积分 980 文本复检。 | FR-03, FR-06, FR-08, FR-10 |
| BR-05 | **跨域解耦、账号级冷却防撞车与引用保护闭环**：追爆、GEO、私域与总管家仅通过 FR-10 标准 Port 访问素材库。发布冷却主键为 `(tenantId, assetId, platform, accountId)`，同账号默认 7 天内降权（同相关性未冷却排在前面）。`ARCHIVED_REF` 保持线上引用不断链，外部引用全部解除后允许恢复或转入清理；手动与 7 天定时 `PURGED` 前必须二次核查活跃引用，仍有引用时自动转 `ARCHIVED_REF` 阻断物理删。 | FR-08, FR-10 |
| BR-06 | **工程与数据规范红线**：所有新增表严禁物理外键（`FOREIGN KEY` / `REFERENCES`），逻辑外键建索引；表与业务字段全中文 `COMMENT`；写操作/沉淀/理解/944 回流强制幂等键；前端严格复用 `@lingshu/ui`，零紫色、零裸原生控件、全局禁 `Drawer`、严禁展示裸内部 ID 或研发黑话。 | FR-01~FR-12 |
| BR-07 | **总管家能力包与 A2UI 契约扩展清单**：`SYSTEM_CAPABILITY_PACK_CODES` 新增 `sys_assets`；`ALLOWED_MERCHANT_ROUTE_PREFIXES` 新增 `'/assets'`；`MERCHANT_DEEP_LINK_REGISTRY` 新增 `assets_library` / `assets_anchors`（`requiredPermissions: ['workspace.chat']`，`allowedQueryKeys: ['tab','view','assetId','anchorSlot']`）；`A2UI_DIRECT_API_KEYS` 新增 `assets.save_from_media`、`assets.trigger_understand`；预览复用既有 `LIQUID_INSPECT_MODAL_KINDS` 的 `'media_preview'`。 | FR-09, FR-12 |
| BR-08 | **锚点权限与取材**：全品牌槽只绑定同租户共享素材，门店槽只绑定共享或本店素材。创建、换主视觉、改归属均复核，归属变更与解除所有不兼容绑定原子生效，失效相关缓存。管理视图可暂绑可见的活跃未体检素材，标「未体检 · AI 暂不使用」。所有 AI 入口含锚点与签名预览按当前授权及目标门店重验，非全租户角色锁定本店，全租户角色未指定目标门店仅取共享锚点。先过滤为可见且 ACTIVE、PASS/WARNING，再按本店主视觉、其余本店素材、全品牌默认顺序取用，同层按绑定顺序，无合格项返回缺口。文本复检不能将未完成媒体体检的素材放行，不能消除尚存的画面风险。 | FR-03, FR-06, FR-08, FR-10 |
| BR-09 | **结算与结果恢复**：结算前按租户、素材、attemptId、holdId 持久化输入版本、结果快照与费用明细，隔离存放，不供检索或免扣复用。业务状态与结算进度独立，写回前保持 PROCESSING，禁止新建尝试。Worker、重试和巡检按同一尝试互斥核账，旧尝试不得覆盖新结果。已 COMMITTED 或 RELEASED_ZERO_USAGE 仅幂等补写结果及缓存，不重调模型、不释放、不再扣款；写回前重验当前归属、生命周期与合规。结算回执未知时保留凭据，查原单，仍未知转 952 人工核对，禁止自动释放。确认未结算且成果完整则用原幂等键补结；仅明确执行失败或超时且确认未扣款、无在途结算时释放并置 FAILED。已扣款但成果不可恢复时转人工核对，按原单幂等全额退回，确认到账后才允许 FAILED 重试。 | FR-05, BR-02, NFR-02 |

### 6.2 风险分级与核心业务不变量矩阵（L4 治理）

> **定级依据（L4）**：涉及 978 聚合算分扣费、四档套餐存储硬配额并发防穿仓、多租户/多门店隔离与权限边界、异步多模态解析与合规状态机、新增独立一级页面与 A2UI 卡片；方案评审与代码评审须各派发 **3 位独立评审者** 并执行双 UI 门禁。

| 核心业务不变量 | 关联 AC | 必须覆盖的反例（Negative Case） |
|---|---|---|
| **INV-01 多租户与跨店绝对隔离** | AC-01, AC-12 | 租户 B 持租户 A 的 `assetId`/`fileId` 访问任意接口返回 404/403；M1 店长/运营传 `storeId=M2` 调列表/详情/签名 URL/SHA-256 查重/`sys_assets` 被强制锁定 M1+全品牌且零跨店泄露。 |
| **INV-02 存储硬配额防穿仓与零白嫖** | AC-02, AC-03 | N-1/N/N+1 并发预占最多 1 个成功；虚报 1 MB 实传 19 MB 或过期 `PENDING` 补确认被硬拦截；`ARCHIVED_REF` 计入配额不可白嫖；降级存量超限仅拦净增入库不删存量；短视频真实时长超限后置回滚释放配额。 |
| **INV-03 978 聚合算分账实 0 误差与防白嫖缓存** | AC-05, AC-06, AC-15 | 余额不足最前置降级 `STORED_ONLY` 不阻断上传；`FROZEN_READONLY` 全禁写；多模态部分步骤失败 `releaseHold` 零净扣且**不写入免扣缓存**；并发双触发理解仅建 1 个 `Hold`；命中缓存子项记 0 分。 |
| **INV-04 合规标红分发阻断与联动摘除** | AC-07, AC-08 | `BLOCKED` 与 `UNCHECKED` 不被 `searchAssetsForAgent` 自动选中；已绑主视觉锚点重检变 `BLOCKED` 自动摘除；改标题含极限词即时 980 复检拦截。 |
| **INV-05 角色权限零死锁、零越权** | AC-12 | 单店店长可正常管理本店素材不死锁；多店 `store_manager` 禁删 `BRAND_SHARED`/M2 素材但可覆写本店锚点；`store_operator` 禁删改他人素材/清回收站/管锚点，缺 `ctx.storeId` 写操作 403。 |
| **INV-06 引用保护、跨来源不断链与幂等防重** | AC-04, AC-09 | `open_media` 连点沉淀仅建 1 条记录；彻底清理沉淀素材不删工作台对话原图；删除被 GEO 引用素材转 `ARCHIVED_REF`，引用解除后可清理，`PURGED` 前二次核查活跃引用防破链。 |

### 6.3 非功能需求（NFR）

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **检索响应性能**：单租户 10,000 条素材规模下，列表结构化筛选 P95 ≤ 300ms，pgvector 混合语义检索 P95 ≤ 800ms。 | 索引覆盖 `tenant_id + status + store_id` 及向量索引，真机 PG 压测验证（AC-14）。 |
| NFR-02 | **异步可靠性与状态恢复**：BullMQ 理解任务按 `assetId + attemptId` 复用原 `holdId`，长视频 `30~600s` 心跳续约，超时/DLQ 由巡检按 BR-09 核账恢复，批量上传受控并发削峰防 429。 | 真机 PG + Redis 集成测试验证（AC-06）。 |
| NFR-03 | **UI 双门禁与可访问性**：通过 `pnpm check:constraints`（U1–U5、U7/U8、T1–T4 全绿）及 `web-design-guidelines` 离线逐行审计（P0/P1 清零）；窄窗无横向溢出、键盘可达、零研发术语。 | 静态门禁 + 离线审计报告（`file:line`）+ 浏览器核验（AC-13）。 |

---

## 7. 范围与边界（Scope）

- **包含**：商家端独立 `/assets`（FR-01~FR-03、FR-07~FR-08、FR-11~FR-12）；四源统一入库与防断链（FR-01、FR-04、FR-10、CHG-01）；7 类品牌视觉锚点（全品牌+门店覆写，FR-03）；978 聚合算分多模态整段理解与 980 前置合规体检（FR-05、FR-06）；四档存储硬配额防穿仓与降级只读保护（FR-01、FR-08、FR-11、CHG-02）；总管家 `sys_assets` 与工作台 A2UI 卡片（FR-09）；6 类标准跨域 Port（FR-10）。
- **不包含**：多轨道云端在线视频剪辑器；短视频按镜头/时间轴硬切片拆条；跨租户公开素材交易市场；替代 976 知识库承担品牌事实/SOP/文本 RAG；追爆内容工厂本身的选题与发布编排；超额存储按日扣积分（`storage.overage` 保留后续扩展）。
- **依赖**：`packages/db/src/schema/storage.ts`（需扩展 `storage_file_parse_caches.modality` 支持 `video`）、`packages/core-domains/src/file/`（注册 `assets/*` 策略）、`packages/billing`（`PLAN_CATALOG[*].freeStorageGb` 与 `asset.understand` Seed）、`packages/core-domains/src/catalog-pricing/metering.service.ts`（978 聚合结算）、`@lingshu/model-runtime`、`@lingshu/compliance`、`apps/job-worker`、`948/947/945`、`944`、`934`、`@lingshu/ui`。

---

## 8. 研发资源（按需）

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 静态高保真原型 | [prototype/index.html](prototype/index.html) | `/assets` 主页、7 锚点互动、弹窗、权限态与工作台 A2UI 联动（UI-01, UI-02） | 已按三方评审修订 |
| RES-02 | 设计规范真源 | `docs/design/lingshu-design-v4.html`、`.agents/skills/lingshu-ui-ux/SKILL.md` | 视觉色板、间距、组件原语与零紫色约束 | 已核验 |
| RES-03 | 套餐存储配额真源 | `packages/billing/src/domain/plans.ts` | 四档 `freeStorageGb`（2 / 20 / 100 / 500 GB） | 已核验 |
| RES-04 | 978 聚合算分服务 | `packages/core-domains/src/catalog-pricing/metering.service.ts` | `settleAggregatedCommit` 按实际消耗多退少补 | 已核验 |

### 最终文案（按需）

| 文案 ID | 位置/触发状态 | 最终文字 | 变量与格式规则 |
|---|---|---|---|
| COPY-01 | 侧栏导航 & 页标题 | 素材库 | 固定名称，与「知识库」并列 |
| COPY-02 | 容量进度摘要 | 已用 {usedGb} / {quotaGb} GB | 等宽数字，`1 GB = 1024^3`，保留 1 位小数 |
| COPY-03 | 上传弹窗 AI 理解开关 | 开启 AI 智能理解与合规体检（按实际模型消耗汇总扣分，失败不扣分） | 默认勾选，允许取消 |
| COPY-04 | 余额不足降级提示 | 当前积分余额不足，已切换为仅存储原文件（0 积分）；充值后可一键补全 AI 理解。 | 附「去充值」；订阅非活跃/积分冻结另行展示对应原因 |
| COPY-05 | 容量超限/降级超额提示 | 超出当前套餐 {quotaGb} GB 存储上限，现有素材可正常查看与使用；请清理回收站或升级套餐后再上传。 | 附双动作「前往回收站」「升级套餐」 |
| COPY-06 | 引用保护提示 | 该素材正被 {refSummary} 引用，转为归档保护后线上页面不受影响，仅在新任务检索中隐藏。 | `{refSummary}` 为可读业务名（非裸 ID） |
| COPY-07 | `open_media` 沉淀成功 | 已沉淀至素材库 | 原地收敛态，附「在素材库查看」 |
| COPY-08 | 画廊空态 | 暂无创意素材。上传门店实拍、产品视频或口播音频，AI 将自动打标并排雷，供追爆与 GEO 直接复用。 | 附唯一主按钮「上传素材」 |

### 业务枚举与预置数据（按需）

| 枚举/字段 | 值 | 显示名/含义 | 默认、排序、停用或空值规则 |
|---|---|---|---|
| `AssetMediaType` | `IMAGE` / `VIDEO` / `AUDIO` | 图片 / 短视频 / 音频 | 必填 |
| `AssetSource` | `WEB_UPLOAD` / `CHAT_UPLOAD` / `OPEN_MEDIA` / `WORKFLOW_OUTPUT` | 网页上传 / 对话入库 / AI 生成沉淀 / 业务成片归档 | 必填 |
| `AssetScope` | `BRAND_SHARED` / `STORE_ONLY` | 全品牌通用 / 门店专属 | 单店默认 `STORE_ONLY`（默认门店） |
| `BrandAnchorSlot` | `BRAND_LOGO` / `STORE_ENV` / `HERO_PRODUCT` / `FOUNDER_IP` / `CUSTOMER_CASE` / `CREDENTIAL_PROOF` / `VISUAL_STYLE_REF` | 品牌 Logo / 门店门头与环境 / 主推产品与服务 / 创始人 IP 形象 / 客户案例与效果对比 / 资质与口碑背书 / 品牌视觉参考 | 7 个固定槽位；支持全品牌默认 + 门店级覆写；每（作用域×槽位）最多 5 条含 1 条主视觉 |
| `AssetShotRole` | `HOOK` / `PAIN_POINT` / `DEMO` / `PROOF` / `CTA` / `GENERAL` | 钩子吸睛 / 痛点场景 / 产品展示 / 信任背书 / 行动号召 / 通用画面 | AI 理解自动推断，允许人工微调 |
| `AssetUnderstandStatus` | `STORED_ONLY` / `QUEUED` / `PROCESSING` / `READY` / `FAILED` | 仅存储 / 排队理解中 / AI 理解中 / 已就绪 / 理解失败 | 关闭开关/余额不足降级为 `STORED_ONLY` |
| `AssetComplianceStatus` | `UNCHECKED` / `PASS` / `WARNING` / `BLOCKED` | 未体检 / 合规通过 / 建议优化 / 违规拦截 | `BLOCKED`/`UNCHECKED` 不被自动分发选中 |
| `AssetStatus` | `ACTIVE` / `ARCHIVED_REF` / `TRASHED` / `PURGED` | 正常 / 归档保护（被引用） / 回收站 / 已彻底清理 | 仅 `PURGED` 释放配额；`TRASHED` 保留 7 天 |
| 新增权限码 | `asset.manage` | 素材库管理权限 | 授予 `tenant_owner`、`store_manager` |
| 新增父计量键 | `asset.understand` | 素材多模态理解与合规体检（聚合结算父键） | 注册至 `DEFAULT_PRICING_METERS`（`FLAT_UNIT`，`freeOnFailure: true`），预检与 Hold 共用保守上限口径 |

---

## 9. 验收标准（Acceptance Criteria）

### AC-01：多租户媒体隔离与防越权（INV-01）
**关联**：FR-01, FR-07, BR-03
- **Given**：租户 A 与租户 B 均存在已入库素材。
- **When**：租户 B 持租户 A 的 `assetId`/`fileId` 调用详情、编辑、删除、获取签名 URL 或通过 `sys_assets` 检索。
- **Then**：全部返回 404/403，零元数据与零签名 URL 泄露；查询经 `tenantId` 必填参数与 FORCE RLS 双重隔离。
- **验证方式**：真机 PG 集成测试 + `pnpm check:constraints`（T1–T4）。

### AC-02：四档套餐硬配额防穿仓、字节/过期核验与降级只读保护（INV-02）
**关联**：FR-01, FR-11, BR-01, CHG-02
- **Given**：租户按 `1 GB = 1024^3` 计算剩余空间 15 MB；另设一租户从 `PRO`（已用 60 GB）降级至 `LITE`（20 GB）。
- **When**：① 并发发起 2 个 10 MB 预签名；② 预签名报 1 MB 实传 19 MB；③ 对已过期 `PENDING` 调 `confirmUpload`；④ 降级超额租户执行查询/AI 理解/清理回收站与新增上传。
- **Then**：① 并发最多 1 个成功；② 实传超报拒绝确认并释放预占；③ 过期 `PENDING` 确认返回 409；④ 降级超额态放行读/理解/清理，仅拦截新增上传。
- **验证方式**：真机 PG + Redis 并发集成测试。

### AC-03：回收站、归档保护计额与彻底清理释放（INV-02）
**关联**：FR-08, FR-11, BR-01
- **Given**：租户有 50 MB 未引用素材与 30 MB 归档保护（`ARCHIVED_REF`）素材。
- **When**：将 50 MB 素材移入回收站、再执行「立即彻底清理」。
- **Then**：`ARCHIVED_REF` 与 `TRASHED` 均计入已用容量；彻底清理转为 `PURGED` 后已用容量精确减少 50 MB，且 30 MB 归档素材仍占配额。
- **验证方式**：真机 PG 集成测试。

### AC-04：三源入库、`open_media` 幂等沉淀与跨来源防断链（INV-06）
**关联**：FR-01, FR-04, FR-08, CHG-01
- **Given**：工作台对话附件与 `open_media` 成品连点两次「沉淀入素材库」，随后在素材库彻底清理该素材。
- **When**：核对入库幂等与原工作台对话图片可访问性。
- **Then**：连点仅产生 1 条素材记录并原地收敛；彻底清理释放素材库配额，但原工作台对话图片/视频不断链（未误删共享文件）；`open_media` 遇配额满原位报错、遇余额不足正常沉淀为 `STORED_ONLY`。
- **验证方式**：真机 PG + Redis 集成测试 + 前端测试。

### AC-05：最前置余额预检（统一保守口径）与余额不足降级（INV-03）
**关联**：FR-05, BR-02
- **Given**：租户积分余额不足以覆盖保守上限估算，上传时默认勾选 AI 理解。
- **When**：提交上传（含并发消耗导致 `estimateAndHold` 触发 402 的边界）。
- **Then**：不阻断原文件上传，优雅降级为 `STORED_ONLY`（0 积分）并提示去充值；充值后点击「补全 AI 理解」可正常启动。
- **验证方式**：真机 PG + Redis 集成测试。

### AC-06：978 聚合算分、部分失败禁写缓存、缓存复用与并发/超时恢复（INV-03）
**关联**：FR-05, BR-02, NFR-02
- **Given**：租户积分充足，对图片、短视频（含无音轨视频）、音频触发 AI 理解。
- **When**：① 正常完成；② 视觉成功但向量化/980 失败；③ 并发两次触发同一素材理解；④ 命中既有缓存子项重跑；⑤ 模拟 Worker 超时。
- **Then**：① `settleAggregatedCommit` 汇总 0 误差产 1 笔流水，结算成功后再写缓存；② 部分失败整体 `FAILED` + `releaseHold`（0 扣费）且**不写入免扣缓存**（重试不会白嫖）；无音轨跳过 ASR 不算失败；③ 并发触发仅建 1 个 `Hold`；④ 命中缓存子项记 0 分；⑤ 仅明确执行超时且确认未结算、无在途结算时释放并置 FAILED。
- **补充反例**：分别让有声视频、纯音频转写失败或超时，确认失败后零净扣、无缓存、不可供 AI 取用；无音轨视频正常完成。结算成功后、结果写回前杀进程，并发重投与巡检，断言沿用原单、模型不重跑、仅一笔扣款、结果恢复且缓存不重复；零用量分支无扣款。模拟回执丢失，核清前禁止重试、释放或再扣；损坏快照后重复补偿仅退款一次，到账前不可重试。
- **验证方式**：真机 PG + Redis 集成测试（核对 `credit_holds`、`credit_ledgers`、`storage_file_parse_caches`）。

### AC-07：980 合规门禁、标红自动摘除锚点与改标题复检（INV-04）
**关联**：FR-03, FR-06, FR-08, BR-04
- **Given**：某 `PASS` 素材已绑定为主视觉锚点；另有一 `STORED_ONLY`（`UNCHECKED`）素材。
- **When**：① 词库更新后 0 积分「重新合规体检」使锚点素材变为 `BLOCKED`；② 编辑另一合规素材标题写入极限词保存；③ 调用 `searchAssetsForAgent`。
- **Then**：① 变 `BLOCKED` 后自动移出锚点槽位，`getBrandAnchors` 不再返回；② 改标题保存即时触发 0 积分 980 复检拦截；③ `searchAssetsForAgent` 默认不包含 `BLOCKED` 与 `UNCHECKED` 素材。
- **补充反例**：未体检主视觉暂绑后仅编辑标题并免费复检，管理端仍提示未体检，检索、锚点与自动分发均不可取用；已有画面违规也不得因文本通过解除。
- **验证方式**：真机集成测试。

### AC-08：7 类品牌视觉锚点（全品牌 + 门店覆写）与互动
**关联**：FR-03, FR-10, UI-01
- **Given**：多店租户配置了全品牌「品牌 Logo」与静安店覆写「门店门头与环境」，「创始人 IP 形象」为空槽。
- **When**：调用 `getBrandAnchors(tenantId, storeId)` 与总管家查询锚点缺口。
- **Then**：静安店优先返回本店门头覆写、其他槽位自动回退全品牌默认；单（作用域×槽位）超 5 条拦截；总管家准确列出缺失槽位并通过 `INSPECT_NAV` 深链引导至 `/assets?view=anchors`。
- **补充反例**：本店主视觉未体检时依次验证同槽可用次选、全品牌回退和全空缺口，管理端仍保留暂绑。拒绝本店专属素材绑定全品牌或他店槽。
- **验证方式**：真机集成测试 + 前端测试。

### AC-09：外部引用保护（归档不破链）与解除引用退出闭环（INV-06）
**关联**：FR-08, FR-10, BR-05
- **Given**：某素材经 `registerOrReleaseAssetReference` 登记被 GEO 名片页《总店介绍》活跃引用。
- **When**：① 店长尝试删除该素材；② 模拟并发下对已进入 `TRASHED` 但刚新增引用的素材执行 `PURGED`；③ GEO 解除引用后在「归档保护」视图清理该素材。
- **Then**：① 弹窗展示可读名《总店介绍》，确认后转 `ARCHIVED_REF` 线上不断链；② `PURGED` 二次核查发现活跃引用自动转 `ARCHIVED_REF` 阻断物理删；③ 引用解除后可恢复或彻底清理释放配额。
- **验证方式**：真机集成测试。

### AC-10：跨域 Port 账号级冷却防撞车、944 幂等回流与 `WORKFLOW_OUTPUT` 归档
**关联**：FR-10, BR-05
- **Given**：素材 A 与素材 B 语义相关性相同，素材 A 刚经 `recordAssetUsage` 登记在抖音账号 #1 发布。
- **When**：同一抖音账号 7 天内再次检索；944 连续两次以同一 `idempotencyKey` 回流 3 条线索；追爆调用 `archiveWorkflowOutputAsset` 归档成片。
- **Then**：同相关性下未冷却素材 B 排在素材 A 之前；944 重复回流幂等仅计 3 条线索；成片受硬配额约束成功归档为 `WORKFLOW_OUTPUT`。
- **验证方式**：真机 PG 集成测试。

### AC-11：总管家 `sys_assets` 与 A2UI 五类动作契约
**关联**：FR-09, BR-07, UI-02
- **Given**：商家在工作台输入“找几张竖屏客户案例图做追爆”。
- **When**：总管家返回 `asset_picker_card`。
- **Then**：卡片符合白底细边、单操作栏、零抽屉、零研发术语；勾选走 `LOCAL_UI` (`toggle`)、预览走 `INSPECT_NAV` (`media_preview`)、跳素材库走 `INSPECT_NAV` (`/assets`)、继续生成走 `AGENT_CONTINUE`；静态门禁 U7/U8 全绿。
- **验证方式**：集成测试 + 前端测试 + `pnpm check:constraints`。

### AC-12：单/多门店角色权限与跨店读穿透拦截（INV-05）
**关联**：FR-02, FR-09, FR-12, BR-03
- **Given**：① 单店租户店长；② 多店租户（M1/M2）的 `store_manager`(M1) 与 `store_operator`(M1) 及缺失 `storeId` 的运营账号。
- **When**：单店店长删改本店素材；多店 M1 店长删改 M2/`BRAND_SHARED` 素材或传 `storeId=M2` 调列表/`sys_assets`/SHA-256 查重；`store_operator` 删素材/清回收站/管锚点或缺失 `storeId` 上传。
- **Then**：单店店长正常管理无死锁且前端折叠门店器；所有跨店读写与越权写均被服务端拦截（403 或强制锁定 `BRAND_SHARED ∪ M1`），前端对应按钮隐藏/禁用。
- **补充反例**：共享主视觉已被 M2 缓存，老板将其改为 M1 专属并并发尝试重新绑定全品牌。提交后不兼容绑定全部消失，M2 通过锚点、详情、签名申请和总管家均无法获取。运营打开上传仅显示本店且不可改，缺门店时添加文件仍不可提交，伪造请求返回 403，切换身份不得沿用原归属。
- **验证方式**：真机集成测试 + 前端测试。

### AC-13：双 UI 门禁、可读名称与静态约束检查
**关联**：UI-01, UI-02, NFR-03, BR-06
- **Given**：`/assets` 页面与新增 `@lingshu/ui` A2UI 卡片实现完成。
- **When**：运行 `pnpm check:constraints` 与 `web-design-guidelines` 离线逐行审计。
- **Then**：U1–U5、U7/U8、T1–T4 全绿；零紫色、零裸原生控件、全局零 Drawer、零研发术语/裸 ID；P0/P1 可访问性缺陷清零。
- **验证方式**：`pnpm check:constraints` + 离线审计报告。

### AC-14：列表混合检索、筛选排序、批量操作与万级检索性能
**关联**：FR-07, NFR-01
- **Given**：单租户灌入 10,000 条多模态素材测试集（含不同类型、画幅、镜头角色、来源、合规态与线索数）。
- **When**：执行多条件组合筛选、按「线索贡献最高」排序、pgvector 自然语言语义检索及批量勾选操作。
- **Then**：返回结果与排序准确无误；结构化筛选 P95 ≤ 300ms，混合语义检索 P95 ≤ 800ms。
- **验证方式**：真机 PG 基准测试 + 集成测试（执行后彻底清理测试数据）。

### AC-15：租户冻结/非活跃态拦截与短视频真实时长超限后置回滚
**关联**：FR-01, FR-05, BR-01, BR-02
- **Given**：分别构造 `FROZEN_READONLY`、`SUBSCRIPTION_NOT_ACTIVE`、`CREDIT_ACCOUNT_FROZEN` 租户；以及一条 80 MB 但真实时长 10 分钟的 MP4。
- **When**：冻结租户尝试上传/编辑/理解；非活跃/积分冻结租户上传并开启 AI 理解；正常租户上传 10 分钟 MP4。
- **Then**：`FROZEN_READONLY` 全写操作 403；非活跃/积分冻结允许纯存但不建 Hold 且透出准确中文原因（不误报余额不足）；10 分钟 MP4 确认入库提取元信息时被拦截，标记清理并立即释放已占配额。
- **验证方式**：真机 PG + Redis 集成测试。

---

## 待确认事项

本轮采用已扣款优先恢复、不可恢复时全额退回的处理口径。

---

## 变更记录（维护时）

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-21 | 初版 PRD 落盘，纳入 Stage 0 4 项拍板与 978 聚合算分基线核对（并将原草稿口语 `FLAGSHIP` 对齐代码真源 `ENTERPRISE`） | 全文 |
| 2026-12-21 | 细化「普通上传与锚点解耦」及「空槽双入口 Modal / 已配槽点击筛选+管理 Modal」交互规则，同步更新静态原型 | UI-01, RES-01 |
| 2026-12-21 | 依据 L4 三方只读独立评审意见，一次性修订全部 8 项 P0、6 项 P1、3 项 P2：补全单/多门店 RBAC 权限矩阵与锚点覆写模型、修正 `ARCHIVED_REF` 计额与退出闭环、补齐 `actualSizeBytes` 差额与过期 `PENDING` 拦截、补齐套餐降级只读保护、补齐 978 保守估算/冻结态/结算后写缓存防白嫖与 `storage_file_parse_caches` 扩展、补齐跨域 Port 与 `AC-14/AC-15`、清除原型研发黑话并实装运营专员权限态与 `asset_picker_card` 动作契约 | 全文, prototype/index.html |
| 2026-12-21 | 补齐结算恢复、转写失败、锚点作用域与合规过滤、运营上传限制，更新原型 | BR-02、08、09，AC-06～08、12 |
