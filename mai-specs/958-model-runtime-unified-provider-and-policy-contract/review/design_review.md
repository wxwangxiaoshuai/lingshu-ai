# 958 技术方案评审报告（Design Review）

> Feature：958（统一厂商多能力发现与路由策略强一致契约） | 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md) | 需求基线：[PRD.md](../spec/PRD.md)（2026-12-12 终稿） | 代码基线：`main@f8d3eee` | 评审日期：2026-12-12

## 1. 总体结论

**最新复评结论（2026-12-12 二轮复评）：通过（首轮 4 项 P0、5 项 P1 与 2 项 P2 已全部闭环，无新增阻断项，可进入编码实现）**

> 首轮评审结论（历史记录）：需要修改（4 项 P0 阻断，5 项 P1 重要，2 项 P2 建议）

### 二轮复评逐项复核记录

| 编号 | 级别 | 复核状态 | 核验依据 |
|---|---|---|---|
| P0-1 | P0 | **已解决** | `TECH_DESIGN.md` §1.2、§2.3.3、§5 T3 与 `CODE_DESIGN.md` §2（`resolveProviderForAsyncJob`）已完整覆盖 `async-job-engine.ts` 端点物化与回归单测。 |
| P0-2 | P0 | **已解决** | `TECH_DESIGN.md` §2.1.2、§2.1.3、§2.3.2、§2.3.4、§3 R3、§5 T5 与 `CODE_DESIGN.md` §4 已补齐 `@lingshu/db` 封装的事务级咨询锁 `pg_advisory_xact_lock(hashtext('lingshu:model_gateway_config'))` 及并发竞态负例测试。 |
| P0-3 | P0 | **已解决** | `TECH_DESIGN.md` §2.1.2、§2.3.3、§5 T3 与 `CODE_DESIGN.md` §3 已打通 `chat.ts` / `runtime-pipeline.ts` / `stream-pipeline.ts` 的 `enableThinking` 与 `hasOutputSchema` 透传、`extractInputSignals` 音视频/文件识别、`MergedParams.thinkingMode`、`serializeCompatContentPart` 及 `buildVercelThinkingProviderOptions`。 |
| P0-4 | P0 | **已解决** | `CODE_DESIGN.md` §1 `isBridgeTargetCompatible` 与 `TECH_DESIGN.md` §2.3.1 已改用 `resolveEffectiveRequiredCapabilities(target).baseRequired` 并禁止自环桥接（`target.profileKey === sourceProfileKey`）。 |
| P1-1 | P1 | **已解决** | 已由负责人确认并登记为 `TECH_DESIGN.md` §1.3 D6：`aliyun_bailian`（展示名「千问」）延续 0020 默认千问网关地址（`maas.qianwenaiapi.com`），后续按需另增阿里云百炼官方预设；`CODE_DESIGN.md` §2 已同步对齐。 |
| P1-2 | P1 | **已解决** | `TECH_DESIGN.md` §1.3 D4、§2.1.3、§3 R4 已将单次 HTTP 探针上限收紧至 5 个模型（前端自动分批）；`CODE_DESIGN.md` §3 已补齐 `evaluateThinkingToggleProbe` 双探针真值表。 |
| P1-3 | P1 | **已解决** | `TECH_DESIGN.md` §2.1.1、§2.1.3、§2.3.1 已补齐 `SYSTEM_ROUTING_PROFILE_KEYS.CHAT_DEFAULT`、明确 `model-runtime.seed.ts` 为 13 条系统策略唯一初始化源，并明确人工保存 `ACTIVE` 策略不传 `allowEmptySystemColdStart`。 |
| P1-4 | P1 | **已解决** | `TECH_DESIGN.md` §2.1.3、§2.3.4 已明确 `/playground/chat` 附件上限（图 ≤ 5MB、音/文 ≤ 10MB）、路由 `bodyLimit` 与视频走签名 URL / HTTPS URL 通道。 |
| P1-5 | P1 | **已解决** | 已核实 `ProviderDetailDrawer.tsx` 全仓无引用，`TECH_DESIGN.md` §1.3 D5、§2.3.5、§5 T6 已纳入清理清单（共 8 个旧文件）。 |
| P2-1 / P2-2 | P2 | **已解决** | `CODE_DESIGN.md` §2 已注明 `aliyun_ak_sk` 沿用 `ak:sk` 拼合加密与 `clearCredential: true` 清空语义；`TECH_DESIGN.md` §2.3.5 文件计数已修正为 8 个。 |

**总体评价与依据**：
- **架构方向合理、克制无过度设计**：
  1. D1（物理删除 `model_providers.protocol`/`base_url`、以 `capability_overrides_json` 承接内置厂商局部覆写）与 D5（彻底删除旧拆分向导、提纯 `BatchQuickPricingPanel` 复用）完全符合全库清零与零技术债原则；
  2. D2（策略强一致契约与反向保护纯函数下沉 `packages/shared`）消除了前后端校验漂移；
  3. D3（L2 开放字典采用 Redis 24h 懒缓存 + 5s 硬超时降级，不新增 BullMQ 定时任务与 PG 字典表）符合 MVP 思维；
  4. UI 方案拟复用的 `Accordion`、`AlertDialog`、`Combobox`、`SegmentedControl`、`LocalFilePicker`、`Drawer`、`DataTable` 等均已核实在 `packages/ui/src/` 中存在，符合 `lingshu-ui-ux` 视觉与控件门禁。
- **阻断原因**：核对现有真实代码库后，发现 **4 处直接导致编译/运行时故障或击穿核心验收标准（AC-02 / AC-06 / AC-07 / NFR-03）的断层与缺陷**，需在修订方案并补齐关键设计后复评通过，再进入编码实现。

---

## 2. 本次审查范围与核验基础

- **重点覆盖**：数据库清零重构与 Seed 契约、`packages/shared` 策略契约与反向保护纯函数、`packages/model-runtime` 端点物化与所有消费方（含异步作业引擎）、思考参数与多模态报文驱动透传、`apps/api` 并发事务与审计、`apps/web-admin` UI 门禁与组件复用。
- **已核验真实源码**：
  - `packages/shared/src/model-runtime.ts`
  - `packages/db/src/schema/model-runtime.ts`、`repositories/model-runtime.repository.ts`、`seeds/model-runtime.seed.ts`、`migrations/0014_*.sql`、`0015_*.sql`、`0020_*.sql`
  - `packages/model-runtime/src/infra/config-cache.ts`、`core/candidate-planner.ts`、`core/async-job-engine.ts`、`core/runtime-pipeline.ts`、`core/stream-pipeline.ts`、`capabilities/chat.ts`、`domain/param-merger.ts`、`protocols/presets.ts`、`protocols/openai-compat-driver.ts`、`protocols/vercel-driver.ts`、`protocols/discovery.ts`、`protocols/ocr-driver.ts`
  - `apps/api/src/modules/model-gateway/model-gateway.routes.ts`、`model-gateway.service.ts`
  - `packages/ui/src/`、`apps/web-admin/src/pages/llm-gateway/`
- **未核验项**：未执行外部 `models.dev/api.json` 实时网络探测；未运行本地 PG/Redis（设计阶段尚未落地源码）。

---

## 3. 关键发现清单

### P0（阻断级 — 必须修正后再进入实施）

#### [P0-1] 异步作业引擎 `async-job-engine.ts` 直读 `snapshot.providersById` 遗漏改造，将导致生图/视频/ASR/TTS 异步链路断裂
- **证据**：
  - `TECH_DESIGN.md` §1.2（L76）、§2.3.3（L246–L248）与 §5 T3（L338）仅将 `candidate-planner.ts` 纳入端点物化改造，假定其余驱动消费方均经由 `candidate-planner` 获取 `DecryptedProviderConfig`。
  - 真实代码 `packages/model-runtime/src/core/async-job-engine.ts` L573（`executePollOrDeferredWorkerTask`）与 L741（`executeSyncImageWithPlanAFailover`）在 Worker 轮询与延迟执行阶段**直接读取 `snapshot.providersById.get(job.providerId)`**，并将其作为 `DecryptedProviderConfig` 传给 `imageDriver` / `videoDriver` / `asrDriver` / `ttsDriver`。
- **触发条件与影响**：`config-cache.ts` 将 `snapshot.providersById` 升级为 `DecryptedProviderAccount` 后，`async-job-engine.ts` 会直接类型编译失败或无法解析对应能力域的 `protocol`/`baseUrl`/覆写密钥，导致全量范式 B 异步媒资与语音作业不可用。
- **可执行修正**：
  1. 将 `packages/model-runtime/src/core/async-job-engine.ts` 纳入 `TECH_DESIGN.md` §2.3.3 与 §5 T3 变更文件清单；
  2. 在 `executePollOrDeferredWorkerTask` 中取出 `account` 与 `asset` 后，调用 `resolveEffectiveProviderEndpoint(account, asset.modelType, job.protocol ?? asset.protocolOverride)` 物化出标准 `DecryptedProviderConfig`；`executeSyncImageWithPlanAFailover` 参数显式声明为 `DecryptedProviderConfig`。

#### [P0-2] 反向保护与策略保存事务缺乏并发锁机制，无法满足 NFR-03 防并发竞态要求
- **证据**：
  - `TECH_DESIGN.md` §2.1.2（L141）写明“开启单一 `PlatformTx` 并加锁读取”，§3 R3（L315）承诺防并发竞态违约。
  - 但 `CODE_DESIGN.md` §4（L836–L839）实际仅执行普通查询 `modelAssetRepository.listPlatform(tx)` + `modelRoutingProfileRepository.listPlatform(tx)`；核查 `packages/db/src/repositories/model-runtime.repository.ts` L87，`listPlatform` 无任何 `FOR UPDATE` 或咨询锁。
- **触发条件与影响**：PostgreSQL 默认 `READ COMMITTED` 隔离级别下，运营 A 修改模型删减 `vision` 与运营 B 同时保存要求 `vision` 的 `ACTIVE` 策略并发执行时，双方均看不到对方未提交的变更，双双校验通过并提交，导致库中出现违约 `ACTIVE` 策略，击穿 NFR-03。
- **可执行修正**：
  - 平台模型网关配置变更属极低频控制面写操作，推荐在 `withPlatformAdminTransaction` 内统一执行事务级咨询锁 `SELECT pg_advisory_xact_lock(hashtext('lingshu:model_gateway_config'))`（零死锁、事务结束自动释放），覆盖全部模型/厂商/策略写事务，并在 `CODE_DESIGN.md` §4 显式体现。

#### [P0-3] 思考透传与 `auto_tier` 强一致的运行时信号链存在断层，且驱动层设计缺口影响 AC-02 / AC-06
- **证据**：
  1. `TECH_DESIGN.md` §2.1.2（L169）要求 `auto_tier` 在请求隐含需要 `proRequiredCapabilities`（如 `outputSchema -> structured`、音频 -> `audio_in`、视频 -> `video_in`、文件 -> `file_in`）时强制路由 `pro` 链不降级；但核查 `packages/model-runtime/src/capabilities/chat.ts` L31–L47、`core/stream-pipeline.ts` L48–L63 与 `core/candidate-planner.ts` L37–L110，**`outputSchema` 存在性与 `enableThinking` 均未传入 `resolveCandidatePlan`**，且 `extractInputSignals` 目前仅识别 `image`，未识别 `audio` / `video` / `file`。
  2. `CODE_DESIGN.md` §3（L746–L776）定义了 `buildOpenAiCompatThinkingBodyFields({ preset, thinkingMode, effectiveThinking, reasoningEffort })`，但 `openai-compat-driver.ts`（L23–L31）与 `MergedParams`（`param-merger.ts` L10–L18）均未携带 `thinkingMode`；同时 `TECH_DESIGN.md` §2.3.3（L245）承诺的 `vercel-driver.ts`（`anthropic_messages` / `google_gemini` / `openai_responses`）思考透传与多模态内容块（`audio`/`video`/`file`）报文格式在 `CODE_DESIGN.md` 中完全缺失。
- **触发条件与影响**：实施时会导致 `outputSchema` 或多模态输入无法命中 `proRequiredCapabilities`（违反 AC-06），或驱动层拿不到 `thinkingMode` 导致思考开关透传失效（违反 AC-02）。
- **可执行修正**：
  1. 在 `TECH_DESIGN.md` §2.3.3 与 §5 T3 明确补充 `capabilities/chat.ts`、`core/runtime-pipeline.ts`、`core/stream-pipeline.ts` 变更：透传 `enableThinking` 与 `hasOutputSchema: Boolean(req.outputSchema)` 至 `resolveCandidatePlan`；扩展 `extractInputSignals` 识别 `audio` / `video` / `file` 内容块；
  2. `MergedParams` 补充 `thinkingMode: ThinkingMode` 与 `effectiveThinking: 'on' | 'off' | 'inherit'`；
  3. 在 `CODE_DESIGN.md` §3 补齐 `openai-compat-driver.ts` 的 `audio`（`input_audio`）/ `video`（`video_url`）/ `file` 报文结构与 `vercel-driver.ts`（AI SDK v4 `providerOptions`）的思考参数映射。

#### [P0-4] `isBridgeTargetCompatible` 对图片 `BRIDGE` 目标策略的能力判断过窄且未防自环
- **证据**：
  - `CODE_DESIGN.md` §1（L121–L134）：
    ```ts
    if (modality === 'image') {
      return target.requiredCapabilities.includes('ocr') || target.requiredCapabilities.includes('vision');
    }
    ```
- **触发条件与影响**：当运营将对话策略 A 的图片模态设为 `BRIDGE`，并选择另一条通过 `modalityPolicyJson.image.mode === 'NATIVE'` 声明视觉能力的 `llm` 策略 B（其 `requiredCapabilities` 仅含 `['chat']`）时，`target.requiredCapabilities.includes('vision')` 返回 `false`，合法策略被误拦截，违背 FR-07 / BR-08；同时未校验 `target.profileKey !== profile.profileKey`，允许策略自环桥接自己。
- **可执行修正**：
  - `isBridgeTargetCompatible` 改用 `resolveEffectiveRequiredCapabilities(target).baseRequired` 判定目标策略有效能力，并显式拒绝 `target.profileKey === profile.profileKey`。

---

### P1（重要级 — 需明确决策或补齐设计条件）

#### [P1-1] `aliyun_bailian` 默认端点与当前代码基线（`0020_qianwen_provider_preset.sql`）不一致
- **证据**：现有代码 `packages/model-runtime/src/protocols/presets.ts`（L38/L109/L138/L235/L273）将千问百炼默认地址设为 `https://maas.qianwenaiapi.com/...`（仅 `ocr_cloud_aliyun` L195 保持 `dashscope.aliyuncs.com/api/v1`）；而 `CODE_DESIGN.md` §2（L483–L539）统一写回了 `https://dashscope.aliyuncs.com/...`，未在决策表中说明是否刻意切换。
- **影响**：若当前团队环境依赖 `maas.qianwenaiapi.com`，实施后将静默回退 0020 的接入地址配置。
- **可执行修正**：由负责人确认千问默认端点采用 `dashscope.aliyuncs.com` 还是 `maas.qianwenaiapi.com`，并在 `TECH_DESIGN.md` §1.3 显式登记。

#### [P1-2] L3 批量微探针单次同步 HTTP 最坏耗时超 120s，且缺少 `thinking_toggle` 双探针判定真值表
- **证据**：
  - `TECH_DESIGN.md` §2.1.3（L187）与 §1.3 D4 允许单次 HTTP 请求探测最多 10 个模型 × 5 项能力（`thinking_toggle` 需 2 次请求 = 6 次/模型），批次并发 3、单模型内并发 2、单能力硬超时 12s/15s，最坏耗时约 `ceil(10/3) × (3 × 12s) ≈ 144s`，超出常规浏览器/反向代理 HTTP 超时阈值；
  - `CODE_DESIGN.md` §3（L780–L812）仅给出 `classifyProbeError`，缺失 `thinking_toggle` 双探针结果组合判定逻辑。
- **可执行修正**：
  1. 后端接口单批硬上限收紧至 **5 个模型**（前端多选 > 5 个时按 3~5 个分批请求，同时天然获得逐批进度刷新体验，无需引入 BullMQ）；
  2. 在 `CODE_DESIGN.md` §3 补充 `thinking_toggle` 双探针真值表（开启/关闭两次调用中任一次出现 `error` 均整体判 `error` 不覆写原 `thinkingMode`）。

#### [P1-3] 13 条系统内置策略 Seed 唯一源、常量缺失与“空链系统策略人工编辑”边界需明确
- **证据**：
  1. `packages/shared/src/model-runtime.ts` L1070–L1085 的 `SYSTEM_ROUTING_PROFILE_KEYS` 缺少 `CHAT_DEFAULT: 'chat.default'`；
  2. 现有另外 8 条系统策略原本在 `0014`/`0015` 迁移 SQL 中写入，`0021` `TRUNCATE` 后需确认 `seedModelRoutingProfiles()` 在迁移/启动脚本中的执行顺序；
  3. `CODE_DESIGN.md` L149 的 `allowEmptySystemColdStart` 未说明人工编辑空链系统策略（仅改超时、不绑模型、保持 `ACTIVE`）时的行为。
- **可执行修正**：
  - T1 补齐 `SYSTEM_ROUTING_PROFILE_KEYS.CHAT_DEFAULT = 'chat.default'`；
  - 明确 `allowEmptySystemColdStart: true` 仅用于冷启动 Seed 与反向保护跳过空链策略，管理端 `PUT /profiles/:profileKey` 保存为 `ACTIVE` 时一律不传该标记（必须绑满模型或先切为 `DISABLED` 草稿）。

#### [P1-4] 试跑接口 `POST /playground/chat` 大体积音视频/文档附件直传 JSON 存在内存与 `bodyLimit` 风险
- **证据**：`TECH_DESIGN.md` §2.1.3（L193）允许 `attachments` 传入 `dataUrlOrUrl`（含 `video` / `audio` / `file`），未限定载荷上限或上传通道。
- **影响**：运营在试跑抽屉上传几 MB～几十 MB 视频/音频若走 Base64 JSON，会直接触发 Fastify 默认 1MB `bodyLimit` 报错或导致 API 进程内存抖动。
- **可执行修正**：在 `TECH_DESIGN.md` §2.1.3 / §2.3.4 明确各模态大小上限（图片 ≤ 5MB、音频/文档 ≤ 10MB），视频试跑优先走既有文件上传接口转签名 URL（或 URL 直填），同步配置对应路由 `bodyLimit` 与 MIME 校验。

#### [P1-5] 现有文件 `ProviderDetailDrawer.tsx` 处置去向未明确
- **证据**：`apps/web-admin/src/pages/llm-gateway/` 目录下当前存在 `ProviderDetailDrawer.tsx`，但 `TECH_DESIGN.md` §2.3.5 与 §5 T6 未说明该文件是删除、保留只读还是由 `UnifiedProviderFormDrawer.tsx` 替代。
- **可执行修正**：在 T6 明确 `ProviderDetailDrawer.tsx` 的处置方式（建议核对引用后按统一厂商架构重构或合并删除，避免遗留旧 `protocol`/`baseUrl` 类型报错）。

---

### P2（建议级）

1. **[P2-1] 明确 `capability_overrides_json` 中 `aliyun_ak_sk` 加密格式与清空语义**：在 `CODE_DESIGN.md` §2 注明阿里云内容安全沿用现有 `parseAcs3Credential` 的 `ak:sk` 拼合后经 AES-256-GCM 存入 `encryptedApiKey`，以及 `PATCH /providers/:id` 中清空某域覆写凭证的显式标记 `clearCredential: true`。
2. **[P2-2] 修正文档小笔误**：`TECH_DESIGN.md` §2.3.5（L267）标题写“删除旧拆分向导脏文件（6 个文件）”，实际清单为 7 个文件（`ProviderSetupWizardDrawer.tsx` + `wizard/` 下 6 个文件），顺手对齐即可。

---

## 4. 减法推演与保留确认

| 设计项 | 裁决 | 依据 |
|---|---|---|
| D1 物理删除 `model_providers.protocol/base_url` | **保留** | 全库清零前提下彻底杜绝脏字段与下游误读。 |
| D2 策略契约纯函数下沉 `packages/shared` | **保留** | 前后端实时防呆与后端强校验同源，且直接服务 956 自省，无额外基础设施成本。 |
| D3 L2 开放字典走 Redis 24h 懒缓存（不建定时队列/PG 表） | **保留** | 已是最简无状态方案，满足 NFR-01 断网降级要求。 |
| D4 L3 微探针同步分批（不走 BullMQ） | **保留（收紧单批上限至 5）** | 相比异步队列大幅降低复杂度，前端分批调用即可避免超时并实时回显进度。 |
| D5 删除旧拆分向导并提纯 `BatchQuickPricingPanel` | **保留** | 兼顾零历史债（CHG-01）与 985/965 配价闭环（FR-11）。 |

---

## 5. 待负责人拍板事项

1. ~~**千问百炼默认 `baseUrl` 口径（P1-1）**~~：**已拍板（2026-12-12）** — `UNIFIED_VENDOR_CATALOG.aliyun_bailian` 延续 `0020` 决议采用千问网关（`https://maas.qianwenaiapi.com/...`，`ocr` 保留 `dashscope.aliyuncs.com/api/v1`，`moderation` 保留 `green-cip.cn-shanghai.aliyuncs.com`），后续再按需独立新增阿里云百炼官方厂商预设。

---

## 6. 测试缺口与验证提示

- 现有 `TECH_DESIGN.md` §5 任务验收已覆盖大部分 AC，但补齐上述 P0 后建议同步在 T3/T5 补充 3 类高风险回归用例：
  1. **异步作业引擎物化回归（对应 P0-1）**：统一厂商账号下 `image_gen` / `asr` / `tts` 异步作业经 `async-job-engine` 轮询/执行能正确解析能力域端点与凭证；
  2. **并发竞态负例（对应 P0-2 / NFR-03）**：并发执行“模型能力删减”与“保存 `ACTIVE` 策略”，断言不会同时成功留下违约策略；
  3. **多模态 + `outputSchema` 路由与思考透传单测（对应 P0-3 / AC-02 / AC-06）**：验证 `audio`/`video`/`file` 输入与 `outputSchema` 触发 `proRequiredCapabilities` 不降级，以及 `openai_chat` + `vercel-driver` 各协议思考参数精确透传。
- 当前 Feature 尚无独立业务测试计划（`test/TEST_PLAN.md`），建议在技术方案修订复评通过后按需编排 `my-create-test-plan` 补齐端到端与 UI 验收用例。
