# 模型网关全链路产品体验与配置流重构 技术方案

> Feature：967 | 有效需求来源：[spec/PRD.md](../spec/PRD.md) | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@643debd` | 状态：待评审

[返回需求简报](../BRIEF.md) · [查看 PRD](../spec/PRD.md) · [静态高保真原型](../spec/prototype/index.html)

## 需求依据与验收

本方案严格承接 [PRD](../spec/PRD.md) 全部已确认范围（`FR-01` ~ `FR-08`、`BR-01` ~ `BR-07`、`NFR-01` ~ `NFR-04`），并直接对应验收标准 `AC-01` ~ `AC-10`：

- **核心闭环**：顶层信息架构重排 + 就绪度引导条（`AC-01`）、4 步渐进式「接入新渠道」向导与无落库草稿探活（`AC-02`、`AC-04`）、同厂商跨能力域加密密钥复用（`AC-03`）、模型资产表单字段分级与能力收敛（`AC-05`）、`/llm-gateway` 与 `/billing` 共享计价抽屉人话化与精确换算（`AC-06`）、路由策略可视化编排与「保存并试跑」（`AC-07`、`AC-08`）、全视图零裸 ID 与试跑命中链路摘要（`AC-09`）、工程与双 UI 门禁清零（`AC-10`）。
- **不做范围**：不修改 `@lingshu/model-runtime` 底层四层架构与执行引擎；不做 DB 破坏性改表与新迁移；不改动 `apps/web-merchant`；不接入 `realtime_voice` 运行时。

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **底层零侵入，轻量 BFF 闭环（BR-01）**：100% 复用 `@lingshu/model-runtime` 现有 `adminOps.probeProvider` / `discoverVendorModels`、`ModelCircuitBreaker`、`PricingService` 与现有数据库表结构，不新增表或迁移脚本。
2. **复用现有 `@lingshu/ui` 原语，严格满足 UI 红线（NFR-02/NFR-03）**：经核查，`@lingshu/ui` 已内置 `StepRail`（支持 `orientation="horizontal"`）、`Accordion`（支持 `meta` 徽标与完整 WAI-ARIA 键盘导航）、`Drawer size="lg"`（720px）、`SegmentedControl`、`RadioGroup`、`InlineCallout`、`Surface`、`StatusBadge`、`Tag`、`DataTable`、`ChartDonut`、`ChartDistributionBar`，**本次无需新增 `@lingshu/ui` 组件导出**，所有业务页面严禁出现原生 HTML 表单/按钮元素与颜色/圆角/字阶硬编码类（U1–U5 全绿）。
3. **批量聚合零 N+1，密钥零明文暴露（BR-02/BR-06/NFR-01）**：就绪度统计、大盘排行、调用明细与异步任务的可读名称全部在 `ModelGatewayService` 内按单次事务/批量 `inArray` 聚合，严禁循环查库；同厂商密钥复用仅在服务端内存中解密用于探活与重加密写入，响应与日志零明文。
4. **纯函数无损换算（BR-04）**：倍率 ↔ `markupBps`、折数 ↔ `planDiscountBps`、秒 ↔ `ms` 抽离为独立纯函数模块并配单测，确保历史非整百 `bps` 回显无损、不静默篡改。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph WebAdmin["apps/web-admin（管理端 Control Plane）"]
        Page["LlmGatewayPage<br/>Tab 重排 + ReadinessBar + 共享 ModelPlaygroundDrawer"]
        Wizard["ProviderSetupWizardDrawer (720px)<br/>4 步向导：连接探活 → 挂载模型 → 快捷配价 → 验证启用"]
        ModelForm["ModelAssetFormDrawer<br/>基础/高级字段分级 + 能力收敛"]
        Pricing["PricingMeterFormDrawer（双页共享）<br/>/llm-gateway 与 /billing 复用 + 倍率/折数人话化"]
        Routing["RoutingProfileFormDrawer (720px)<br/>能力大类置顶 + 可视化节点卡 + 保存并试跑"]
        Views["OverviewTab / RoutingProfilesTab / InvocationsTab / AsyncJobsTab<br/>全视图可读名称 + 试跑命中摘要条"]
    end

    subgraph Shared["packages/shared（SSOT）"]
        Manifest["model-runtime.ts<br/>ModelConfigFieldManifest.fieldGroup 分级标注"]
    end

    subgraph ApiBff["apps/api/src/modules/model-gateway（轻量 BFF）"]
        Routes["model-gateway.routes.ts<br/>+ GET /readiness<br/>+ POST /providers/probe-draft<br/>~ POST /providers (支持复凭与探活耗时记录)"]
        Service["model-gateway.service.ts<br/>getReadiness / probeProviderDraft / createProvider(reuse)<br/>批量可读名聚合(大盘/明细/异步任务)"]
    end

    subgraph DbAndRuntime["已有底座（零架构变更）"]
        DB["@lingshu/db<br/>+ tenantRepository.findNamesByIdsPlatform"]
        Runtime["@lingshu/model-runtime<br/>adminOps.probeProvider / circuitBreaker (原样复用)"]
        PricingSvc["@lingshu/core-domains/catalog-pricing<br/>PricingService (原样复用)"]
    end

    WebAdmin --> Shared
    WebAdmin --> Routes
    Routes --> Service
    Service --> DB
    Service --> Runtime
    Service --> PricingSvc
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| ---- | ---------- | ---------- | ------------------- | ---- |
| 1. 无落库草稿探活 + 创建记录探活耗时 | 新增 `POST /providers/probe-draft` 直接复用 `runtimeClient.adminOps.probeProvider` 内存对象，探活通过后前端再调 `POST /providers` 并携带 `verifiedProbeLatencyMs` 写入初始 `OK` 态；探活失败零落库脏数据。 | 备选：创建后立刻再探活一次（多一次上游网络往返且可能超时）。因该接口仅限 `admin.model_gateway.manage` 管理员使用，由向导携带刚测得的耗时写入初始状态性价比最高。 | 已确认（PRD BR-03） | [2.1.3 接口设计](#213-接口设计) |
| 2. 同厂商密钥复用安全边界 | 仅允许 `preset !== 'custom'` 且 `source.preset === target.preset` 且 `credentialMode` 相同的 ACTIVE 渠道复用；后端解密后仅在内存中用于探活或 `encryptApiKey` 重加密落库，不向前端透传明文。 | 备选：新增独立密钥托管表（过度设计，违背零改表红线）。当前渠道表已有加密密文与掩码，克隆重加密后两渠道解耦，后续单方轮换密钥互不影响。 | 已确认（PRD BR-02） | [2.3.1 后端 BFF](#231-后端轻量-bff-与批量聚合) |
| 3. 模型表单字段分级真源 | 在 `packages/shared/src/model-runtime.ts` 的 `ModelConfigFieldManifest` 新增可选 `fieldGroup?: 'basic' \| 'advanced'`（缺省 `'basic'`），避免前端硬编码字段名散落维护。 | 备选：在 `ModelAssetFormDrawer.tsx` 写死字段白名单（未来扩展新模型类型易遗漏）。放入 SSOT Manifest 仅增加 1 个可选属性，前后端零破坏。 | 已确认（PRD FR-04） | [2.4 代码设计](#24-供评审的代码设计for-review-check) |
| 4. 租户可读名称批量解析 | 在 `packages/db/src/repositories/tenant.repository.ts` 新增 1 个只读批量方法 `findNamesByIdsPlatform(tx: PlatformTx, ids)`，用单次 `inArray` 查询支撑调用明细与异步任务列表。 | 备选：循环调用 `findById`（触发 N+1，违背工程宪章第 11 条）或前端另查租户分页接口（无法按任意日志 `tenantId` 精确反查）。 | 已确认（PRD BR-06） | [2.1.1 数据结构设计](#211-数据结构设计) |
| 5. 试跑命中摘要的模型可读名来源 | `ModelPlaygroundDrawer` 接收 `modelsByKey` 映射（由 `LlmGatewayPage` 缓存或抽屉打开时按需拉取一次 `listModels`），结合 runtime 原有 `meta`（`modelKey`、`latencyMs`、`attempts`、`resolvedTier`、`tierDecisionSource`、`costCnyMicros`、`chargedPoints`）在前端零额外接口组装命中摘要条。 | 备选：修改 10 个 playground 后端接口与 `@lingshu/model-runtime` 返回结构（侵入面大且违背 BR-01）。前端用 `modelsByKey` 解析可读名与所属渠道零后端改造且支持策略故障切换命中任意备选模型。 | 已确认（PRD FR-07） | [2.3.5 试跑命中摘要](#235-观测全视图零裸-id-与试跑命中摘要) |
| 6. 套餐折数无损兼容历史 bps | 纯函数 `bpsToFoldText` 按 `bps / 1000` 去除尾随零（如 `8500 -> "8.5"`、`8750 -> "8.75"`、`8555 -> "8.555"`），编辑打开未修改该输入框时若用户未改动则保留原 `bps`，修改时按 `Math.round(val * 1000)` 校验 `0.1 ~ 10.0`（即 `100 ~ 10000 bps`）。 | 备选：强行截断 1 位小数（会静默篡改历史如 `8750 bps` 规则，违背 BR-04）。 | 已确认（PRD BR-04） | [2.4 代码设计](#24-供评审的代码设计for-review-check) |

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

本次**不新增数据库表、不修改任何列定义、不产生 DB 迁移脚本**，复用现有 5 张表（`model_providers`、`model_assets`、`model_routing_profiles`、`model_invocation_logs`、`model_async_jobs`）及 `tenants` 表。

仅在已有仓储与 SSOT 契约上做最小增量：

1. **`packages/db/src/repositories/tenant.repository.ts`**（新增平台级只读批量查询）：
   - `findNamesByIdsPlatform(tx: PlatformTx, ids: readonly TenantId[]): Promise<Map<string, string>>`：过滤空数组与 `PLATFORM_TENANT_ID`，单次 `SELECT id, name FROM tenants WHERE id IN (...)`（不加 `deletedAt` 过滤以便历史归档租户仍可展示原名称），返回 `Map<tenantId, name>`。
2. **`packages/shared/src/model-runtime.ts`**（扩展 `ModelConfigFieldManifest`）：
   - 新增可选字段 `readonly fieldGroup?: 'basic' | 'advanced'`（缺省视为 `'basic'`）。
   - 各模型类型分级归属（严格对照 FR-04）：
     - `llm`：基础 `contextWindowTokens`、`maxOutputTokens`（无高级字段）
     - `embedding`：基础 `defaultDimensions`、`maxInputTokens`；高级 `supportedDimensions`、`maxBatchSize`、`embeddingFamily`
     - `rerank`：基础 `maxDocumentsPerCall`
     - `ocr`：基础 `maxPagesPerCall`；高级 `supportedMimeTypes`
     - `moderation`：基础 `supportedModalities`
     - `image_gen`：基础 `supportedSizes`、`maxImagesPerCall`；高级 `supportedAspectRatios`、`maxReferenceImages`、`supportsEdit`、`qualityMultipliers`
     - `video_gen`：基础 `supportedResolutions`、`supportedDurations`；高级 `supportedAspectRatios`、`supportsFirstFrame`、`supportsLastFrame`、`supportsAudio`、`resolutionMultipliers`、`audioMultiplier`
     - `asr`：基础 `maxAsyncDurationSeconds`、`supportsDiarization`；高级 `supportedAudioFormats`、`maxFileSizeBytes`
     - `tts`：基础 `defaultVoiceId`、`supportedFormats`；高级 `charCountMode`、`maxInputChars`、`voiceCatalog`
     - `realtime_voice`：基础 `note`

#### 2.1.2 数据流设计

**1. 4 步「接入新渠道」向导主链路与失败恢复**

```mermaid
sequenceDiagram
    actor Admin as 网关管理员
    participant Wizard as ProviderSetupWizardDrawer
    participant API as ModelGatewayRoutes/Service
    participant Runtime as ModelRuntime.adminOps
    participant Billing as PricingService

    Admin->>Wizard: 步骤1: 选能力域 + 厂商预设 + 填密钥(或勾选复用)
    Wizard->>API: POST /providers/probe-draft (无落库)
    API->>Runtime: adminOps.probeProvider(inMemoryConfig)
    alt 探活失败
        Runtime-->>API: { ok: false, errorReason }
        API-->>Wizard: 200 { ok: false, errorReason }
        Wizard-->>Admin: 原位 InlineCallout 报错（零脏渠道）
    else 探活通过（或管理员点「跳过探活直接保存」）
        Wizard->>API: POST /providers (含 reuseCredentialFromProviderId / verifiedProbeLatencyMs)
        API-->>Wizard: 201 AdminModelProviderDto (自动推进步骤2)
        Wizard->>API: POST /providers/:id/discover-models (若支持发现)
        API-->>Wizard: DiscoveredModelItemDto[]
        Admin->>Wizard: 步骤2: 勾选模型(或手动填写) -> 导入
        Wizard->>API: POST /providers/:id/import-models (或 POST /models)
        API-->>Wizard: importedKeys / createdModel
        alt 具备 admin.pricing.manage 权限
            Admin->>Wizard: 步骤3: 填进价 + 倍率/点数 -> 保存并下一步
            Wizard->>Billing: POST /admin/pricing/meters (status: ACTIVE)
        else 无定价权限
            Wizard-->>Admin: 展示只读提示，直接进入步骤4
        end
        Admin->>Wizard: 步骤4: 点击「试跑验证」或「去绑定路由策略」
        Wizard-->>Admin: 打开 720px ModelPlaygroundDrawer / 切换路由策略 Tab
    end
```

- **中途关闭容错（BR-03）**：步骤 1 创建渠道成功后，向导内部立即触发 `onProviderCreated()` 刷新父级列表与就绪度；若管理员在步骤 2/3 中途关闭抽屉，已建渠道与已挂载模型不丢失，顶部 `GatewayReadinessBar` 立即感知并提示待配价/未绑定项。

#### 2.1.3 接口设计

所有新增/变更路由均挂载在 `apps/api/src/modules/model-gateway/model-gateway.routes.ts`（prefix: `/api/v1/admin`），复用既有 `readGuard`（`admin.model_gateway.read`）与 `manageGuard`（`admin.model_gateway.manage`）。

| 接口 | 方法与路径 | 权限 | 请求体 / 查询参数 | 响应结构与变更语义 |
| --- | --- | --- | --- | --- |
| 网关就绪度聚合（新增） | `GET /api/v1/admin/model-gateway/readiness` | `admin.model_gateway.read` | 无 | `{ totalPendingCount: number, unboundSystemProfilesCount: number, unboundSystemProfileKeys: string[], unpricedModelsCount: number, unhealthyProvidersCount: number, openCircuitProfilesCount: number, openCircuitProfileKeys: string[] }` |
| 渠道无落库草稿探活（新增） | `POST /api/v1/admin/model-gateway/providers/probe-draft` | `admin.model_gateway.manage` | `{ preset, protocol, baseUrl, apiKey?, reuseCredentialFromProviderId?, customHeaders?, defaultTimeoutMs? }` | `{ ok: boolean, latencyMs: number, errorReason?: string }`。错误：`400` 校验失败（无密钥且未复凭）、`404` 复凭来源不存在、`422` 来源渠道厂商或认证方式不匹配。 |
| 创建渠道（扩展） | `POST /api/v1/admin/model-gateway/providers` | `admin.model_gateway.manage` | 在原字段基础上：`apiKey` 改为可选，新增可选 `reuseCredentialFromProviderId?: ModelProviderId`、`verifiedProbeLatencyMs?: number`（0~120000 整数） | 兼容原请求体；若传 `reuseCredentialFromProviderId`，校验同 `preset`（非 `custom`）且同 `credentialMode` 后重加密写入；若传 `verifiedProbeLatencyMs`，持久化时同步写入 `lastProbeStatus='OK'`、`lastProbeAt=now`、`lastProbeLatencyMs`。 |
| 渠道列表（增强） | `GET /api/v1/admin/model-gateway/providers` | `admin.model_gateway.read` | 无 | `AdminModelProviderDto` 新增只读字段 `unpricedModelCount: number`（该渠道下未配生效价的 ACTIVE 模型数）。 |
| 运行大盘（增强） | `GET /api/v1/admin/model-gateway/overview/metrics` | `admin.model_gateway.read` | 同原查询参数 | `modelDistribution[]` 新增 `modelDisplayName: string`, `modelArchived: boolean`；`profileRanking[]` 新增 `profileDisplayName: string`, `profileArchived: boolean`。 |
| 调用明细列表与详情（增强） | `GET /api/v1/admin/model-gateway/invocations` & `/:id` | `admin.model_gateway.read` | 同原查询参数 | 每项新增 `modelDisplayName: string`, `modelArchived: boolean`, `profileDisplayName: string \| null`, `profileArchived: boolean`, `tenantName: string`（`PLATFORM_TENANT_ID` 固定 `'平台内部'`）。 |
| 异步任务列表与详情（增强） | `GET /api/v1/admin/model-gateway/async-jobs` & `/:jobId` | `admin.model_gateway.read` | 同原查询参数 | 每项新增 `modelDisplayName: string \| null`, `modelArchived: boolean`, `profileDisplayName: string \| null`, `profileArchived: boolean`, `tenantName: string`。 |

### 2.2 配置变更

无新增环境变量或配置文件变更；复用现有 `credentialSecret`、PG 连接池与 Redis 熔断器。

### 2.3 分模块详细设计

#### 2.3.1 后端轻量 BFF 与批量聚合

- **位置**：`apps/api/src/modules/model-gateway/model-gateway.routes.ts`、`model-gateway.service.ts`、`packages/db/src/repositories/tenant.repository.ts`。
- **关键逻辑**：
  1. **`resolveCredentialForDraftOrCreate`（内部纯业务辅助函数）**：统一处理 `probeProviderDraft` 与 `createProvider` 的凭证校验：
     - 若传入 `reuseCredentialFromProviderId`：查询来源渠道，校验存在且 `status === 'ACTIVE'`；校验 `source.preset !== 'custom' && source.preset === input.preset`；校验 `(MODEL_PROTOCOL_MANIFEST[source.protocol].credentialMode ?? 'api_key') === (MODEL_PROTOCOL_MANIFEST[input.protocol].credentialMode ?? 'api_key')`；不满足抛 `AppError.validation({ reuseCredentialFromProviderId: [...] })`；通过后解密得到 `plainApiKey` 仅在当前调用栈内存使用。
     - 否则：若 `!MODEL_PROTOCOL_MANIFEST[input.protocol].allowEmptyApiKey && (!input.apiKey || input.apiKey.length < 4)` 抛 `AppError.validation`；若 `protocol === 'moderation_aliyun'` 执行 `parseAcs3Credential(plainApiKey)`。
  2. **`getReadiness()`**：
     - 一次 `Promise.all` 并行获取 `[providers, assets, profiles, metersMap]`（前三者共用一次 `withPlatformAdminTransaction`）。
     - 仅对 `status === 'ACTIVE'` 的策略提取去重 `modelKey` 集合，通过 `Promise.all` 并行查询 `circuitBreaker.getState(k, cooldown)`（通常 ≤ 20 个 key，Redis 单轮流水线耗时 < 5ms）。
     - 统计 4 项待办计数并返回，整体 P95 < 50ms（远优于 NFR-01 ≤ 200ms 要求）。
  3. **批量可读名聚合（`enrichReadableNames`）**：
     - 封装统一内部辅助函数，供 `getOverviewMetrics`、`listInvocations`、`getInvocationDetail`、`listAsyncJobs`、`getAsyncJobDetail` 复用：按当前批次去重后的 `modelKeys`、`profileKeys`、`tenantIds` 并发做最多 3 次批量查表，严禁在循环内查询数据库；查不到的历史已删记录返回原 key 且置 `modelArchived: true` / `profileArchived: true`。
  4. **单文件行数控制（工程宪章第 10 条）**：`model-gateway.service.ts` 当前已 1095 行，本次新增的就绪度统计、草稿探活与批量可读名聚合逻辑拆出为同目录高内聚辅助模块 `apps/api/src/modules/model-gateway/model-gateway-bff.helpers.ts`（≤ 250 行），避免继续膨胀主 Service 文件。

#### 2.3.2 顶层信息架构与就绪度引导条（FR-01）

- **位置**：`apps/web-admin/src/pages/llm-gateway/LlmGatewayPage.tsx`、`GatewayReadinessBar.tsx`（新增）。
- **设计要点**：
  - `LlmGatewayPage` 一级 Tab 顺序重排为：`overview`（运行大盘）、`providers`（渠道与模型）、`profiles`（路由策略）、`invocations`（调用明细）、`async_jobs`（异步任务）。页头 `description` 更新为 `COPY-01`。
  - 页头与 `Tabs` 之间渲染 `<GatewayReadinessBar />`：
    - 接收 `readiness` 数据、`canManageGateway`、`canManagePricing` 及 4 个跳转回调。
    - 当 `totalPendingCount === 0` 或接口加载失败时自动隐藏，不阻塞主 Tab。
    - 仅渲染计数 `> 0` 的待办项，使用 `Surface` 浅底细描边条 + `Text mono` 计数 + `Button variant="text" size="sm"` 单动词跳转（只读权限用户仅展示计数摘要，隐藏写操作链接）。
  - 跳转联动：
    - 点「去配置（未绑内置策略）」→ 切至 `profiles` Tab，定位到第一个未绑内置策略并自动打开编辑抽屉（或筛选高亮）。
    - 点「去配价（待配价模型）」→ 切至 `providers` Tab 的「全部模型」子视图并自动激活「待配价」筛选。
    - 点「去排查（异常渠道）」→ 切至 `providers` Tab 的「渠道列表」子视图并高亮异常渠道。
    - 点「查看恢复（存在熔断）」→ 切至 `profiles` Tab 并筛选/高亮存在 `open` 熔断的策略卡片。
  - 在 `LlmGatewayPage` 维护 `refreshToken` 状态，各子 Tab 完成渠道/模型/配价/策略写操作后回调 `onGatewayMutated()` 触发就绪度条与共享 `modelsByKey` 静默刷新。

#### 2.3.3 4 步渐进式「接入新渠道」向导与模型表单分级（FR-02、FR-03、FR-04、FR-08）

- **新增文件**：
  - `apps/web-admin/src/pages/llm-gateway/ProviderSetupWizardDrawer.tsx`（向导主壳层，负责 4 步状态机与 `Drawer size="lg"` + `StepRail orientation="horizontal"`）
  - `apps/web-admin/src/pages/llm-gateway/wizard/WizardStepConnect.tsx`（步骤 1：能力域 + 厂商预设 + 复凭 + 高级连接 `Accordion`）
  - `apps/web-admin/src/pages/llm-gateway/wizard/WizardStepModels.tsx`（步骤 2：自动发现勾选 / 手动登记降级）
  - `apps/web-admin/src/pages/llm-gateway/wizard/WizardStepPricing.tsx`（步骤 3：批量人话化快捷配价 / 无权限降级）
  - `apps/web-admin/src/pages/llm-gateway/wizard/WizardStepVerify.tsx`（步骤 4：摘要清单 + 试跑验证 + 去绑定路由策略）
- **关键细节**：
  - **短编码自动防碰撞（BR-02）**：选中厂商预设时，前端纯函数 `deriveUniqueProviderCode(baseCode, serviceType, existingCodes)` 检查 `existingCodes`：若 `baseCode` 未占用直接返回；若已占用则按能力域后缀派生（如 `bailian` + `embedding` → `bailian_emb`），仍冲突则追加 `_2`、`_3`。若提交时服务端返回 `409` 冲突，自动展开「高级连接设置」`Accordion` 并聚焦短编码输入框。
  - **同厂商复凭筛选（FR-03）**：筛选条件为 `p.status === 'ACTIVE' && preset !== 'custom' && p.preset === preset && (MODEL_PROTOCOL_MANIFEST[p.protocol].credentialMode ?? 'api_key') === targetCredentialMode`。匹配列表非空时自动展示「复用同厂商已有渠道密钥」`Switch` 与来源下拉（展示 `${p.displayName} (${p.apiKeyMask})`）。
  - **步骤 2 发现与降级**：支持发现的协议进入步骤 2 自动触发 `discoverVendorModels(provider.id)`；若返回 `supported: false` 或网络异常，自动展示 `InlineCallout(tone="info")` 说明并渲染内联精简手动登记表单（复用 `ModelAssetFormDrawer` 的分级字段逻辑）。
  - **步骤 3 批量快捷配价**：逐条调用 `adminBillingApi.createMeter({ ..., status: 'ACTIVE' })`（单批上限 ≤ 50 条，采用有界串行并记录每条保存状态，失败条目保留原位报错可重试，已成功条目置为已生效不重复提交）。
  - **FR-04 `ModelAssetFormDrawer.tsx` 改造**：
    - 按 `field.fieldGroup === 'advanced'` 将 `MODEL_TYPE_MANIFEST[modelType].fields` 拆为默认可见核心字段与 `Accordion`「高级规格参数」（若编辑态有非默认值，`meta` 展示 `已自定义` `Tag`）。
    - 非 `llm` 且 `allowedCapabilities.length === 1` 时仅展示只读 `Tag`，不渲染复选框。
    - `llm` 能力分为两组：「常用能力」（`chat`、`reasoning`、`vision`、`tool_use`）与「进阶与兜底能力」（`structured`、`logprobs`、`ocr`、`moderation`），每项附一句话场景说明；新建输入 `providerModelId` 时匹配常见厂商模型前缀（如 `deepseek-reasoner`、`qwen-vl`、`glm-4v`、`kimi`）自动预勾推荐能力（仅在用户未手动改过能力勾选前生效）。
  - **FR-08 `ProviderDetailDrawer.tsx` & `ProvidersAndModelsTab.tsx` 轻量化**：
    - 新建渠道入口改由 `ProviderSetupWizardDrawer` 承接，`ProviderDetailDrawer` 专注已有渠道编辑与已挂载模型管理（展示可读名、类型、核心规格、配价状态与实时单价）。
    - `ProvidersAndModelsTab` 渠道卡片新增待配价模型数提示（来自 `provider.unpricedModelCount`），模型表格新增 `全部 / 待配价` `SegmentedControl` 快捷筛选，且关闭编辑/配价/试跑子抽屉时保持当前 Tab 筛选态。

#### 2.3.4 双页共享计价抽屉升级（FR-05）

- **位置**：
  - `apps/web-admin/src/components/pricing/pricing-units.ts`（新增纯函数换算模块 + 单元测试 `pricing-units.test.ts`）
  - `apps/web-admin/src/components/pricing/PricingMeterFormDrawer.tsx`（重构 UI 层次，Props 接口 100% 向后兼容 `/llm-gateway` 与 `/billing`）
- **关键改动**：
  1. **锁定模型顶部摘要卡**：`isLockedModel` 时，顶部渲染浅底 `Surface` 卡片展示 `displayName` + `Tag(typeLabel)` + 次行 `Text mono` `modelKey`，替代原两格禁用输入框（保留规则名称可微调或内嵌展示，`/billing` 自由新建模式保持原模型选择/手工输入逻辑）。
  2. **核心定价区**：
     - 计费模式单模式锁定时用只读 `Tag` 展示。
     - `COST_MARKUP` 策略：输入框改为 `对外加价倍率（倍）`（`inputMode="decimal"`），附 `1.5× / 2× / 2.5× / 3×` 快捷 `Button(variant="secondary", size="xs")`；下方实时显示 `按当前倍率测算，平台毛利率约 {margin}%`（`COPY-07`）。
     - 保留核心采购进价（元）与 `任务失败免扣能量点` `Switch`。
  3. **高级计价与毛利试算 `Accordion`**：
     - 默认折叠；当编辑规则包含任意非零缓存命中/写入进价、非默认红利归属或任意非空套餐折扣时，`Accordion` 标题右侧 `meta` 展示 `<Tag tone="wathet">已自定义</Tag>`。
     - 展开后包含：Prompt 缓存命中/写入进价、低谷/缓存红利归属、4 档套餐折数输入（`0.1 ~ 10.0` 折，留空为原价）、变更备注及 `AdminMarginSimulatorPanel`。

#### 2.3.5 路由策略可视化编排与试跑闭环（FR-06）

- **位置**：
  - `apps/web-admin/src/pages/llm-gateway/RoutingProfileFormDrawer.tsx`（重构，升级至 `Drawer size="lg"`）
  - `apps/web-admin/src/pages/llm-gateway/RoutingChainNodeCard.tsx`（新增，展示节点序号/角色、可读名、渠道、单价/待配价原位入口、熔断态、上移/下移/移除）
  - `apps/web-admin/src/pages/llm-gateway/RoutingProfilesTab.tsx`（卡片主备链可读名化 + 衔接「保存并试跑」+ 支持原位唤起配价抽屉）
- **关键改动**：
  1. **能力大类置顶单选防呆**：将原 16 项平铺复选框改为置顶的「主能力大类」单选（9 个业务大类，不含预留 `realtime_voice`），内置策略锁定只读 `Tag`；仅选「对话与多模态」时展示可选附加要求（`vision`、`reasoning`、`tool_use`、`structured`、`logprobs`）与 `routingMode`（「固定主备」/「2 档智能分级」）；非对话大类自动锁定 `routingMode = 'fixed'`。
  2. **切换大类兼容检查（BR-07）**：切换主能力大类时，若当前链已有不兼容模型，弹出明确 `InlineCallout` 提示并一键清空不兼容项（同时保留保存前强校验拦截）。
  3. **可视化模型链与原位配价**：每个节点卡通过 `modelsByKey` 渲染可读名、所属渠道、单价摘要（或橙色 `待配价` `Tag` + `去配价` 按钮，点击直接打开 `PricingMeterFormDrawer` 且保存后刷新 `models`）以及 `circuitStates[modelKey]` 熔断状态。
  4. **秒级超时与高级治理折叠**：表单状态改为 `attemptTimeoutSec`（默认 `45`，范围 `3~120`）与 `totalTimeoutSec`（默认 `90`，范围 `5~3600`），提交时 `Math.round(sec * 1000)` 转为毫秒；连同默认最大输出、资源隔离通道、4 档并发、向量维度/跨族保护、成品安全复检、跨渠道音色回退全部收纳至 `Accordion`「超时、并发与安全治理（已启用推荐默认值）」。
  5. **「保存并试跑」**：`RoutingProfileFormDrawerProps` 新增可选回调 `onSavedAndTest?: (profile: AdminRoutingProfileDto) => void`，底部按钮为 `取消` + `保存策略` + `保存并试跑`（`variant="primary"`）。

#### 2.3.6 观测全视图零裸 ID 与试跑命中摘要（FR-07）

- **位置**：`OverviewTab.tsx`、`RoutingProfilesTab.tsx`、`InvocationsTab.tsx`、`AsyncJobsTab.tsx`、`ModelPlaygroundDrawer.tsx`、`PlaygroundExecutionSummaryBar.tsx`（新增）。
- **设计要点**：
  - `OverviewTab.tsx`：`ChartDonut` 与 `ChartDistributionBar` 标签直接读取后端返回的 `modelDisplayName` / `profileDisplayName`（归档项后缀 `（已归档）`），不再截断 `modelKey` 充当名称。
  - `InvocationsTab.tsx` & `AsyncJobsTab.tsx`：策略、模型、租户三列主行展示可读名称（`profileDisplayName ?? '指定模型'`、`modelDisplayName`、`tenantName`），次行使用 `<Text size="caption" tone="muted" mono>` 展示 `profileKey` / `modelKey` / `tenantId`。
  - `ModelPlaygroundDrawer.tsx` & `PlaygroundExecutionSummaryBar.tsx`：
    - 统一提取 `PlaygroundExecutionSummary` 结构：`{ modelKey, modelDisplayName, providerName, routeTag, fallbackReason?, latencyMs, costCnyMicros, chargedPoints? }`。
    - `routeTag` 推导规则：若 `attempts.length > 1` 显示「已切换至备选」；否则若 `tierDecisionSource === 'tier_escalation'` 显示「已自动升档至旗舰」；否则若 `resolvedTier === 'fast'` 显示「极速档命中」；若 `resolvedTier === 'pro'` 显示「旗舰档命中」；否则若为 `profile` 模式显示「主模型直达」；直连模式显示「指定模型直连」。
    - 流式对话从 SSE 尾帧（`type === 'done'` 或 `finish` 的 `meta`）捕获命中信息；同步多模态（JEV / Embedding / Rerank / OCR / Moderation / ASR / TTS）直接从响应 `meta` + `billingSummary` 渲染；异步生图/视频在运行态展示当前调度模型，轮询到终态后展示完整汇总条。

### 2.4 供评审的代码设计（for review check）

> 以下片段均为**设计示意代码**（尚未写入生产源码，验证状态：待评审与实现后单测/真机集成测试验证），用于明确核心类型契约、无损换算规则、复凭安全边界与就绪度聚合逻辑。

#### 2.4.1 纯函数单位换算与无损回显（拟新增 `apps/web-admin/src/components/pricing/pricing-units.ts`）

```ts
/**
 * 计价单位人话化换算纯函数（BR-04）
 * - 加价倍率 m (1.00 ~ 50.00) <-> markupBps (10000 ~ 500000)
 * - 套餐折数 d (0.1 ~ 10.0, 支持最多 2 位小数，留空为原价) <-> planDiscountBps (100 ~ 10000)
 * - 超时秒数 s <-> ms
 */

export function markupBpsToMultiplierText(bps: number): string {
  // 25000 -> "2.5", 17500 -> "1.75", 10000 -> "1"
  return Number((bps / 10_000).toFixed(4)).toString();
}

export function parseMultiplierToMarkupBps(raw: string): { ok: true; bps: number } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: '请输入对外加价倍率（如 2.5）' };
  const val = Number(trimmed);
  if (!Number.isFinite(val) || val < 1 || val > 50) {
    return { ok: false, error: '加价倍率须在 1.00 ~ 50.00 倍之间' };
  }
  return { ok: true, bps: Math.round(val * 10_000) };
}

export function computeGrossMarginPercent(multiplierRaw: string): string | null {
  const val = Number(multiplierRaw.trim());
  if (!Number.isFinite(val) || val < 1) return null;
  return (((val - 1) / val) * 100).toFixed(1);
}

export function discountBpsToFoldText(bps: number | undefined): string {
  if (!bps || bps >= 10_000) return '';
  // 8500 -> "8.5", 8750 -> "8.75", 8555 -> "8.555"（无损还原历史任意 bps）
  return Number((bps / 1_000).toFixed(3)).toString();
}

export function parseFoldToDiscountBps(
  raw: string,
  originalBps?: number,
): { ok: true; bps: number | undefined } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, bps: undefined };
  // 关键不变量（BR-04）：若用户未修改回显文本，直接沿用原 bps 防止静默舍入
  if (originalBps !== undefined && trimmed === discountBpsToFoldText(originalBps)) {
    return { ok: true, bps: originalBps };
  }
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) {
    return { ok: false, error: '套餐折数最多支持 2 位小数（如 8.5 或 8.75 折）' };
  }
  const val = Number(trimmed);
  if (!Number.isFinite(val) || val < 0.1 || val > 10) {
    return { ok: false, error: '套餐折数须在 0.1 ~ 10.0 折之间' };
  }
  const bps = Math.round(val * 1_000);
  return { ok: true, bps: bps >= 10_000 ? undefined : bps };
}

export function msToSecondsText(ms: number): string {
  return String(Math.max(1, Math.round(ms / 1_000)));
}

export function parseSecondsToMs(raw: string, minSec: number, maxSec: number, label: string): number {
  const sec = Number(raw.trim());
  if (!Number.isFinite(sec) || !Number.isInteger(sec) || sec < minSec || sec > maxSec) {
    throw new Error(`${label}须为 ${minSec} ~ ${maxSec} 秒之间的整数`);
  }
  return sec * 1_000;
}
```

> **审查关注点**：`parseFoldToDiscountBps` 在用户未改动回显文本时原样保留 `originalBps`，确保历史规则（如万分比个位非零）不会被静默修改；输入 `10` 或 `10.0` 折等价于原价（返回 `undefined` 不写入冗余折扣键）。

#### 2.4.2 后端凭证解析、草稿探活与就绪度聚合（拟新增 `apps/api/src/modules/model-gateway/model-gateway-bff.helpers.ts`）

```ts
/** 凭证来源统一解析（草稿探活与创建渠道共用，严禁泄露明文密钥） */
export async function resolveProviderCredential(
  deps: Pick<ModelGatewayServiceDeps, 'db' | 'credentialSecret'>,
  input: {
    readonly preset: ModelProviderPreset;
    readonly protocol: ModelWireProtocol;
    readonly apiKey?: string;
    readonly reuseCredentialFromProviderId?: ModelProviderId;
  },
): Promise<{
  readonly plainApiKey: string;
  readonly reusedFromId: ModelProviderId | null;
}> {
  const targetSpec = MODEL_PROTOCOL_MANIFEST[input.protocol];
  const targetCredMode = targetSpec.credentialMode ?? 'api_key';

  if (input.reuseCredentialFromProviderId) {
    if (input.preset === 'custom') {
      throw AppError.validation({
        reuseCredentialFromProviderId: ['自定义接入渠道不支持复用已有厂商密钥，请直接填写访问凭证'],
      });
    }
    const source = await withPlatformAdminTransaction(deps.db, (tx) =>
      modelProviderRepository.findByIdPlatform(tx, input.reuseCredentialFromProviderId!),
    );
    if (!source || source.status !== 'ACTIVE') {
      throw AppError.notFound('所选复用密钥的来源渠道不存在或已停用');
    }
    const sourceCredMode = MODEL_PROTOCOL_MANIFEST[source.protocol].credentialMode ?? 'api_key';
    if (source.preset !== input.preset || sourceCredMode !== targetCredMode) {
      throw AppError.validation({
        reuseCredentialFromProviderId: ['仅允许在相同厂商且认证方式一致的渠道间复用密钥'],
      });
    }
    const plainApiKey = decryptApiKey(source.encryptedApiKey, deps.credentialSecret);
    if (input.protocol === 'moderation_aliyun') parseAcs3Credential(plainApiKey);
    return { plainApiKey, reusedFromId: source.id as ModelProviderId };
  }

  const plainApiKey = (input.apiKey ?? '').trim();
  if (!targetSpec.allowEmptyApiKey && plainApiKey.length < 4) {
    throw AppError.validation({ apiKey: ['API Key 不能为空且不少于 4 位'] });
  }
  if (input.protocol === 'moderation_aliyun') parseAcs3Credential(plainApiKey);
  return { plainApiKey, reusedFromId: null };
}

/** 网关就绪度批量聚合（单事务 + 并行熔断读取，严禁 N+1） */
export async function computeGatewayReadiness(
  deps: Pick<ModelGatewayServiceDeps, 'db' | 'circuitBreaker'>,
  metersMap: ReadonlyMap<string, PricingMeterEntity>,
) {
  const [providers, assets, profiles] = await withPlatformAdminTransaction(deps.db, (tx) =>
    Promise.all([
      modelProviderRepository.listPlatform(tx),
      modelAssetRepository.listPlatform(tx),
      modelRoutingProfileRepository.listPlatform(tx),
    ]),
  );

  const unboundSystemProfileKeys = profiles
    .filter(
      (p) =>
        p.profileType === 'system' &&
        p.status === 'ACTIVE' &&
        p.fixedChainJson.length === 0 &&
        p.fastChainJson.length === 0 &&
        p.proChainJson.length === 0,
    )
    .map((p) => p.profileKey);

  const unpricedModelsCount = assets.filter((a) => {
    if (a.status !== 'ACTIVE' || a.modelType === 'realtime_voice') return false;
    const meter = metersMap.get(a.modelKey);
    return !meter || meter.status !== 'ACTIVE';
  }).length;

  const unhealthyProvidersCount = providers.filter(
    (p) => p.status === 'ACTIVE' && (p.lastProbeStatus === 'FAILED' || p.lastProbeStatus === null),
  ).length;

  // 收集活跃策略涉及的全部 modelKey，单轮并行探测 Redis 熔断态
  const activeProfiles = profiles.filter((p) => p.status === 'ACTIVE');
  const cooldownByKey = new Map<string, number>();
  for (const p of activeProfiles) {
    for (const k of [...p.fixedChainJson, ...p.fastChainJson, ...p.proChainJson]) {
      cooldownByKey.set(k, Math.min(cooldownByKey.get(k) ?? p.circuitCooldownSeconds, p.circuitCooldownSeconds));
    }
  }
  const openKeySet = new Set<string>();
  await Promise.all(
    [...cooldownByKey.entries()].map(async ([k, cooldown]) => {
      const snap = await deps.circuitBreaker.getState(k, cooldown);
      if (snap.state === 'open') openKeySet.add(k);
    }),
  );

  const openCircuitProfileKeys = activeProfiles
    .filter((p) =>
      [...p.fixedChainJson, ...p.fastChainJson, ...p.proChainJson].some((k) => openKeySet.has(k)),
    )
    .map((p) => p.profileKey);

  const totalPendingCount =
    unboundSystemProfileKeys.length +
    unpricedModelsCount +
    unhealthyProvidersCount +
    openCircuitProfileKeys.length;

  return {
    totalPendingCount,
    unboundSystemProfilesCount: unboundSystemProfileKeys.length,
    unboundSystemProfileKeys,
    unpricedModelsCount,
    unhealthyProvidersCount,
    openCircuitProfilesCount: openCircuitProfileKeys.length,
    openCircuitProfileKeys,
  };
}
```

> **审查关注点**：
> 1. `resolveProviderCredential` 中 `plainApiKey` 仅存在于函数局部变量中，绝不写入 `auditRepository.append` 的 `afterSnapshot` 或日志；
> 2. `computeGatewayReadiness` 排除 `realtime_voice` 预留资产，避免无法运行的预留位导致就绪度条永远无法归零。

#### 2.4.3 短编码自动防碰撞（拟放入 `apps/web-admin/src/pages/llm-gateway/wizard/provider-code-helper.ts`）

```ts
const SERVICE_TYPE_SHORT_SUFFIX: Record<ModelType, string> = {
  llm: 'llm',
  embedding: 'emb',
  rerank: 'rerank',
  ocr: 'ocr',
  moderation: 'mod',
  image_gen: 'img',
  video_gen: 'vid',
  asr: 'asr',
  tts: 'tts',
  realtime_voice: 'rtv',
};

export function deriveUniqueProviderCode(
  baseCode: string,
  serviceType: ModelType,
  existingCodes: ReadonlySet<string>,
): string {
  const clean = baseCode.trim().toLowerCase();
  if (!clean) return '';
  if (!existingCodes.has(clean)) return clean;

  const suffix = SERVICE_TYPE_SHORT_SUFFIX[serviceType];
  const withType = clean.endsWith(`_${suffix}`) ? clean : `${clean}_${suffix}`;
  if (!existingCodes.has(withType)) return withType;

  for (let i = 2; i <= 99; i += 1) {
    const candidate = `${withType}_${i}`;
    if (!existingCodes.has(candidate)) return candidate;
  }
  return `${withType}_${Date.now().toString(36).slice(-4)}`;
}
```

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| -------------- | ---- | -------- | -------- |
| 同厂商密钥复用越权或跨认证模式误用（如拿 `api_key` 渠道去复凭 `aliyun_ak_sk` 渠道） | 探活/创建报错或凭据格式错乱 | 后端 `resolveProviderCredential` 强制校验 `preset !== 'custom'` + `source.preset === target.preset` + `credentialMode` 一致 + `moderation_aliyun` 走 `parseAcs3Credential`；前端同步按相同规则过滤下拉选项。 | 真机集成测试覆盖同厂商成功复凭、跨厂商拒绝、跨 `credentialMode` 拒绝、响应体/审计日志无明文密钥。 |
| 共享 `PricingMeterFormDrawer` 改造破坏 `/billing` 页面新建/编辑非模型计量规则 | `/billing` 无法新建或编辑计价规则，或历史 bps 被静默舍入 | 保持 `PricingMeterFormDrawerProps` 100% 向后兼容；非模型规则保留手工填写 `meterKey` 分支；`parseFoldToDiscountBps` 保留未改动的原始 `bps`。 | `pricing-units.test.ts` 单测 + `/llm-gateway` 与 `/billing` 双页真机联调验收。 |
| 接入向导步骤 3 批量创建计价规则时部分失败（如某条进价为空或网络抖动） | 管理员丢失其他已填价格或误以为全部生效 | 逐条提交并维护每行独立状态（`idle / saving / saved / error`）；已保存条目锁定为只读「已生效」，仅允许修改并重试失败条目；支持随时点「暂跳过，稍后配价」继续进入步骤 4。 | 前端组件交互走查 + API 异常场景测试。 |
| 就绪度接口或日志列表因数据增长出现慢查询 | `/llm-gateway` 首屏或翻页延迟超过 200ms | `getReadiness` 单事务并发 3 表（平台配置表体量均 < 200 行）+ 单轮并行 Redis 查询；日志/异步任务列表仅对当前分页 ≤ 100 条去重 ID 做 `inArray` 批量名称解析，绝无 N+1。 | 真机 PG + Redis 集成测试校验查询正确性与接口耗时。 |

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| ----------------- | -------------- | -------------------------- | ------------------------ |
| `POST /api/v1/admin/model-gateway/providers` | 完全向后兼容：原 `{ apiKey: "..." }` 请求继续有效，新增字段均为可选 | 无 breaking change | 建议 API 先于或同步 `web-admin` 发布 |
| `GET /overview/metrics`、`GET /invocations`、`GET /async-jobs`、`GET /providers` | 仅向响应 DTO 新增只读展示字段（`*DisplayName`、`tenantName`、`unpricedModelCount`），不删除或改名已有字段 | 无 breaking change | 无强顺序依赖（前端读取新字段时提供 fallback 到原 key） |
| `/billing` 页面复用 `PricingMeterFormDrawer` | Props 契约零破坏，内部换算输出仍为后端既有 `markupBps` / `planDiscountBps` 整数契约 | 无 breaking change | 同包 `apps/web-admin` 一次构建同步生效 |

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
| ---- | ------------- | -------------------------- | -------- | ---------------- |
| T1：SSOT 字段分级与租户批量名称查询 | `packages/shared`、`packages/db`（决策 3、4） | 修改 `packages/shared/src/model-runtime.ts`；修改 `packages/db/src/repositories/tenant.repository.ts` | 无 | `ModelConfigFieldManifest` 支持 `fieldGroup` 且全部 10 类模型已标注；`tenantRepository.findNamesByIdsPlatform` 仅接受 `PlatformTx` 并通过类型检查。 |
| T2：后端轻量 BFF（就绪度、草稿探活、复凭、可读名聚合）与真机集成测试 | `apps/api/src/modules/model-gateway`（决策 1、2、4） | 新增 `apps/api/src/modules/model-gateway/model-gateway-bff.helpers.ts`；修改 `model-gateway.routes.ts`、`model-gateway.service.ts`、`model-gateway.pg-redis.integration.test.ts` | T1 | `/readiness`、`/providers/probe-draft`、`createProvider` 复凭与大盘/明细/异步任务可读名聚合全部实现；传入真机 PG + Redis 连接串运行集成测试全绿且零残留（覆盖 `AC-01`、`AC-03`、`AC-09` 后端契约）。 |
| T3：前端 API 契约与纯函数换算单测 | `apps/web-admin`（决策 6） | 修改 `apps/web-admin/src/api/model-gateway-api.ts`；新增 `apps/web-admin/src/components/pricing/pricing-units.ts`、`pricing-units.test.ts`；新增 `apps/web-admin/src/pages/llm-gateway/wizard/provider-code-helper.ts`、`provider-code-helper.test.ts` | T2 | 新增 BFF DTO 与调用方法；倍率/折数/秒级无损换算与短编码防碰撞纯函数单测全绿（覆盖 `AC-06` 换算精度）。 |
| T4：双页共享计价抽屉升级（FR-05） | `apps/web-admin/src/components/pricing`（决策 6） | 修改 `apps/web-admin/src/components/pricing/PricingMeterFormDrawer.tsx` | T3 | 锁定模型顶部摘要卡、倍率快捷选钮+实时毛利率、高级计价与毛利试算 `Accordion`（含「已自定义」徽标）在 `/llm-gateway` 与 `/billing` 双页均正常工作（覆盖 `AC-06`）。 |
| T5：顶层 IA 重排、就绪度引导条与 4 步接入向导（FR-01~FR-04、FR-08） | `apps/web-admin/src/pages/llm-gateway`（决策 1、2、3） | 修改 `LlmGatewayPage.tsx`、`ProvidersAndModelsTab.tsx`、`ProviderDetailDrawer.tsx`、`ModelAssetFormDrawer.tsx`；新增 `GatewayReadinessBar.tsx`、`ProviderSetupWizardDrawer.tsx`、`wizard/WizardStepConnect.tsx`、`wizard/WizardStepModels.tsx`、`wizard/WizardStepPricing.tsx`、`wizard/WizardStepVerify.tsx` | T3、T4 | Tab 顺序与就绪度条联动正常；4 步向导无落库探活、同厂商复凭、发现/手动降级、快捷配价与分权降级、试跑验证闭环完整；模型表单字段分级与能力收敛生效（覆盖 `AC-01`、`AC-02`、`AC-03`、`AC-04`、`AC-05`）。 |
| T6：路由策略可视化编排与「保存并试跑」（FR-06） | `apps/web-admin/src/pages/llm-gateway`（决策 5） | 修改 `RoutingProfileFormDrawer.tsx`、`RoutingProfilesTab.tsx`；新增 `RoutingChainNodeCard.tsx` | T3、T4 | `Drawer size="lg"`、能力大类置顶单选防呆、可视化主备/双档节点卡（可读名/渠道/单价/待配价原位入口/熔断态）、秒级超时与高级治理 `Accordion`、「保存并试跑」直达 720px 试跑抽屉（覆盖 `AC-07`、`AC-08`）。 |
| T7：全视图零裸 ID 与试跑命中链路摘要（FR-07） | `apps/web-admin/src/pages/llm-gateway`（决策 5） | 修改 `OverviewTab.tsx`、`InvocationsTab.tsx`、`AsyncJobsTab.tsx`、`ModelPlaygroundDrawer.tsx`；新增 `PlaygroundExecutionSummaryBar.tsx` | T2、T3 | 大盘图表/排行、策略卡片、调用明细、异步任务全视图主行展示可读名称；试跑抽屉输出区顶部准确展示命中模型、路由来源、耗时与成本摘要（覆盖 `AC-08`、`AC-09`）。 |
| T8：工程门禁、双 UI 可访问性审计与端到端回归（NFR-02~04） | 全仓验证 | 无源码变更（仅修复审计发现项） | T1 ~ T7 | `pnpm check:constraints`（L3、U1–U5）0 报错；`typecheck` 与双端生产构建通过；按 `.agents/skills/web-design-guidelines/references/command.md` 完成全部新增/改动 UI 文件离线逐行审计（P0/P1 清零）；真机 PG + Redis 集成测试全绿且零脏数据（覆盖 `AC-10`）。 |
