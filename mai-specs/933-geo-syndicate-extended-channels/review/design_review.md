# 933 技术方案设计评审报告（L4）

> Feature：`933-geo-syndicate-extended-channels` | 评审阶段：`design-review` | 风险分级：**L4** | 代码基线：`main@a4d8541` | 有效需求真源：[PRD.md](../spec/PRD.md)（2026-12-21 评审锁死版）
> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md) | 评审日期：2026-12-21

---

## 1. 总体结论与评审依据

- **当前结论（R3 复评闭环）**：**通过（可进入实施与专项业务测试规划；0 未闭环 P0 / 0 未闭环 P1）**
- **首轮结论（历史保留）**：首轮评审（R1）因 7 项 P0 阻断判定「需要修改」；R2 修订后经 3 位独立 L4 架构评审者复评，首轮 7 项 P0 与 P1-1~P1-7 主体全部闭环，同时在新增能力上检出 2 项源码级新 P0（`model-runtime` `ModelTargetSchema`/`SubCallBillingContext` 契约错配、审核中二次回查回调断链）与 6 项 P1 细节；**上述全部新发现已在 R3 定稿版同步落盘闭环**（见文末 [§5 二轮 L4 独立复评与 R3 闭环核验记录](#5-二轮-l4-独立复评与-r3-闭环核验记录)）。
- **第三方依赖审批状态**：用户已明确**确认同意引入 `@resvg/resvg-js`**，并配套随仓引入官方未裁剪 `HarmonyOS_Sans_SC_{Regular,Bold}.ttf` 离线字体（P0-1 已闭环）。
- **待决项拍板结论（2026-12-21 已确认）**：
  1. `PRO`/`ENTERPRISE` 多词批量矩阵与竞品一键跟写：**本期一并扩展**（`keywordIds[]` 最多 5 词且总变体 ≤ 20 + `competitorCitationContext`）；
  2. 小红书/抖音审核中「桌面端二次回查」：**本期一并新增**（`xiaohongshu.backfill_url`、`douyin.backfill_url` 驱动 + 15min/2h/6h 阶梯回查闭环）；
  3. 「企业设置」行业区宿主页与权限：**新增独立 `/settings/company` 路由，且 `PATCH /api/v1/merchant/tenant/profile` 仅限 `tenant_owner` 修改并即时失效 SSR 缓存**。

### L4 独立评审调度与核验记录

| 角色 | 专属评审职责 | 执行状态 | 核验说明 |
|---|---|---|---|
| **评审者 1**（`architecture-review` · `259bf833`） | 业务契约、两级行业 SSOT 与迁移兼容性、合规反导流规则、UI/UX 与 A2UI 五类动作门禁 | 已完成 | 独立对照 PRD、`packages/shared`、`packages/compliance`、`packages/ui` 与 `apps/web-merchant` 源码输出 4 P0 / 4 P1 / 2 P2 |
| **评审者 2**（`architecture-review` · `5cb00281`） | 多租户隔离、鉴权安全、并发幂等、状态机与异步故障恢复 | 已完成 | 独立对照 `06/08/09` 规则、`packages/core-domains/src/geo`、`apps/api/src/modules/desktop`、`apps/desktop-agent` 与 `apps/job-worker` 源码输出 4 P0 / 3 P1 / 1 P2 |
| **评审者 3**（`architecture-review` · `ae8ae75c`） | 架构复用、资金/积分计量安全、`@resvg/resvg-js` 渲染可行性、数据规模与测试可信度 | 已完成 | 独立对照 `05/07/10` 规则、`docs/design/fonts/`、`packages/model-runtime`、`packages/billing` 与 `packages/core-domains/src/file` 源码输出 5 P0 / 5 P1 / 1 P2 |
| **主审复核** | 交叉复核真实源码（`docs/design/fonts/`、`public-desktop.routes.ts`、`file.service.ts`、`file-scene-policy.registry.ts`、`geo-syndicate.service.ts`、`drivers/types.ts`、`model-runtime/src/types.ts`）与去重裁决 | 已完成 | 三位评审者在核心 P0 上高度交叉印证，无实质分歧；已合并去重为以下 7 项 P0、7 项 P1、2 项 P2 |

---

## 2. 关键发现（按优先级排序）

### 2.1 P0 阻断项（必须修改方案并复评通过后方可实施）

#### [P0-1] `@resvg/resvg-js` 离线字体格式/族名双重不兼容且硬截断溢出，运行期渲染必然空白或乱码
- **证据**：
  - 方案：`TECH_DESIGN.md` D2（L84）、§2.2（L255）、§2.3.3（L291）；`CODE_DESIGN.md` §3.2（L457-487）
  - 源码：`docs/design/fonts/` 目录实查仅含 6 个 GB2312 分片 `.woff2`（`HarmonyOSSansSC-{Regular,Medium,Bold}.{l1,l2}.woff2`），**无任何 `.ttf`/`.otf` 文件**；`scripts/fonts/subset-harmonyos-sans.sh`（L5, L46-54）亦注明原字体为 `HarmonyOS_Sans_SC_${W}.ttf` 且许可要求不得修改字体。
- **触发条件与反例**：
  1. `@resvg/resvg-js`（底层 Rust `fontdb`）**仅支持 `.ttf`/`.otf`/`.ttc`，不支持 `.woff2`**；
  2. `CODE_DESIGN.md:483` 配置 `loadSystemFonts: false` + `defaultFontFamily: 'PingFang SC'`，既与 `HarmonyOS Sans SC` 族名不匹配，Linux 容器也无 `PingFang SC`，中文将 100% 渲染为空白/豆腐块；
  3. 相对路径 `docs/design/fonts/` 在 `apps/api` 或 `apps/job-worker` 作为 CWD 启动时会解析失败；
  4. `CODE_DESIGN.md:466` 使用 `b.slice(0, 26)`（30px 字号 × 26 字 = 780px > 724px 框宽）且无折行，必然向右冲出卡片边框并静默截断事实（违背 `TECH_DESIGN.md:291` 自动折行承诺）。
- **影响**：干货信息卡渲染链路完全不可用，违反 `NFR-01` 与 `AC-03`。
- **可执行修正**：
  1. 补充引入未裁剪官方 `HarmonyOS_Sans_SC_Regular.ttf` 与 `HarmonyOS_Sans_SC_Bold.ttf`（放在明确可被打包解析的资产目录，通过 `import.meta.url` 或 `GEO_INFOCARD_FONT_DIR` 绝对路径加载）；
  2. `Resvg` 配置改为 `defaultFontFamily: 'HarmonyOS Sans SC'`，SVG `<text>` 显式声明 `font-family="HarmonyOS Sans SC"`；
  3. 在纯函数 `domain/` 中实现中英文宽度的多行折行（`<tspan>`）与字号自适应，并将 `@resvg/resvg-js` + 文件读取下沉至独立 Infra Adapter（`GeoInfoCardRendererPort`），不放入纯函数 `domain/`。

---

#### [P0-2] 小红书/抖音反导流引擎存在致命绕过、高亮索引断裂，且工作台 `compliance_rewrite` 复检失灵
- **证据**：
  - 方案：`TECH_DESIGN.md` §2.3.4（L295-305）；`CODE_DESIGN.md` §2.3（L284-323）、§3.1（L388-406）、§3.3（L506）
  - 源码：`packages/compliance/src/domain/normalizer.ts`（L38-58，`normalizeWithIndexMap`）；`packages/ui/src/ai/compliance-highlighted-text.tsx`（L23-32）；`apps/web-merchant/src/pages/workbench/useWorkbenchController.ts`（L983-1010）；`packages/core-domains/src/geo/services/geo-syndicate.service.ts`（L88-91）
- **触发条件与反例**：
  1. **正则致命漏杀**：`WECHAT_DIVERSION_RE` 无法拦截最常见的 `"微信号：abc12345"`、`"加我微：abc12345"`、`"微*信 abc12345"`、`"v信：abc12345"`；`CN_MOBILE_RE` 无法拦截 `"138-1234-5678"` / `"138 1234 5678"`，且完全缺失 `TECH_DESIGN.md:302` 承诺的座机/400 电话正则；`URL_RE` 漏掉 `bit.ly` / `b23.tv` / `.top` / `.me` / `.cc` 等短链后缀；
  2. **高亮偏移断裂**：`normalizeForScan` 删除零宽字符后未建立原文偏移映射，`AntiDiversionHit` 缺少 `start`/`end`/`wordId`/`legalBasis`，导致 `ComplianceHighlightedText` 无法精准标红（全篇报 `[0, len]` 会把整篇文章标红）；
  3. **工作台二次复检失灵**：`useWorkbenchController.ts` L989/996 的 `compliance.rewrite` 与 `compliance.check` 硬编码 `{ channel: 'GENERAL', text }` 且未传 `industry`，`ComplianceGuardService` 也未内聚反导流规则，商家在单卡修改后即便仍含 `p.lingshu.ai` 也会误判绿标 `PASS`；
  4. **旧路径与执行顺序缺口**：934 `generateDraft` 与 `GeoContent.tsx` 仍对所有渠道拼接 `softAttributionCode`；`batchGenerateVariants` 先渲染上传信息卡至 COS 再做合规检查（违规图卡已残留 COS）；`batchDispatch` 二次强检漏检 `summary` 与 `infoCardSlides`。
- **影响**：违反 L4 不变量 `INV-02`（`BR-02`、`AC-03`），直接导致商家小红书/抖音账号限流封号风险。
- **可执行修正**：
  1. 复用/扩展 `packages/compliance/src/domain/normalizer.ts` 的 `normalizeWithIndexMap`（保留原文 `start`/`end` 精确映射），叠加紧凑去分隔符扫描拦截 `138-1234-5678` 与 `微*信`，补全 `"微信号/加我微/v信"`、座机/400 及常见短链域，并输出完整 `ComplianceHit`；
  2. 将 `checkAntiDiversionFields` 内聚至 `ComplianceGuardService.checkFields` / `rewriteFields`（当 `channel ∈ {'XIAOHONGSHU', 'DOUYIN'}` 时强制执行），并升级 `ComplianceRewriteCard` 与 `useWorkbenchController.ts` 透传 `channel` 与 `industry`；
  3. 同步改造 934 `generateDraft` / `GeoContent.tsx` 隔离 `softAttributionCode`；`batchGenerateVariants` 先过合规再渲染上传 COS；`batchDispatch` 二次强检补齐 `summary` 与 `infoCardSlides`。

---

#### [P0-3] 资金/积分计量、`@lingshu/model-runtime` API 与 `TRIAL`/多门店权限防线多处失守
- **证据**：
  - 方案：`TECH_DESIGN.md` §2.3.2（L280-285）；`CODE_DESIGN.md` §3.1（L354-427）、§3.3（L495-533）
  - 源码：`packages/model-runtime/src/types.ts`（L105-109, L887-890）；`packages/model-runtime/src/capabilities/chat.ts`（L18-23, L102-119）；`packages/model-runtime/src/core/runtime-pipeline.ts`（L436-458）；`packages/core-domains/src/geo/services/geo-syndicate.service.ts`（L107-127, L157-160）；`packages/core-domains/src/geo/adapters.ts`（L162-163, L260-267）；`packages/shared/src/errors.ts`（L465-502）
- **触发条件与反例**：
  1. **不存在的 API**：`@lingshu/model-runtime` 无 `chat.invokeStructured`，真实调用为 `modelRuntime.chat.invoke(ctx, { target, idempotencyKey, messages, outputSchema })`，且未明确指定所用 `ModelTarget` / `profileKey`；
  2. **并发 3 路紧余额穿透与账户状态漏检**：`batchGenerateVariants` 仅按固定 `channels.length × 10` 预检 `signedNetAvailablePoints`（未检账户冻结/退款暂停/订阅只读状态），进入 3 路并发后单路真实 Hold（按 `maxOutputTokens` 倍率 + 可能的 L3 JSON 修复二次调用）超过 10 点时，前 2 路扣分入库、第 3 路 402 失败，违背最前置预检原则；
  3. **`TRIAL` 无限白嫖改写与绕过自动发布**：`batchGenerateVariants` 仅拦 `channels.length > 1` 且跳过 `creditPrecheck`，**完全漏掉了 `trialDraftUsed >= entitlements.trialDraftLimit` 校验与递增**（单渠道可无限免费刷写与生图），且未明确 `TRIAL` 试写调用真实模型时的计费豁免边界；`batchDispatch` **未校验 `allowAutoPublish`**，`TRIAL` 可直接派发自动发布；
  4. **伪造 `tenant_owner` 破坏多门店隔离 + 403 误跳 `/forbidden`**：`geo/adapters.ts:260` 将 `role` 写死为 `'tenant_owner'` 绕过多门店校验，且 `batchGenerateVariants` / `batchDispatch` 未校验 `keywordId`/`contentId`/`targetSlotId` 的门店归属；`GEO_PLAN_UPGRADE_REQUIRED` 未注册至 `errors.ts` 与 `PORTAL_FORBIDDEN_KEEP_CODES`，前端会直接把用户踢去 `/forbidden`。
- **影响**：编译失败，违反 L4 不变量 `INV-01`（`BR-01`、`AC-02`）与多门店权限隔离（`BR-06`）。
- **可执行修正**：
  1. 改写适配器对接 `modelRuntime.chat.invoke(..., { outputSchema })` 并明确 `ModelTarget`；预检按模型费率与 `maxOutputTokens` 估算整批 Hold 上限并校验账户/订阅可用状态；
  2. `batchGenerateVariants` 复用 `lockOrCreateTenantState` 严格校验与占位 `trialDraftUsed`（全失败回滚），明确 `TRIAL` 免费试写的模型计费边界；`batchDispatch` 最前置补齐 `allowAutoPublish` 拦截；
  3. `adapters.ts` 透传真实 `role`/`storeId` 禁止提权，补齐门店归属校验；在 `errors.ts` 与 `PORTAL_FORBIDDEN_KEEP_CODES` 登记 `GEO_PLAN_UPGRADE_REQUIRED`。

---

#### [P0-4] `FileScenePolicyRegistry` 缺 `geo` 场景，设备端下载端点与 935 `DesktopActionDriver` 契约全线错配
- **证据**：
  - 方案：`TECH_DESIGN.md` §2.1.3（L235-248）、§2.3.5（L312-320）；`CODE_DESIGN.md` §4.1（L545-562）、§4.2（L572-617）
  - 源码：`packages/core-domains/src/file/file.service.ts`（L184-188, L553-577）；`packages/core-domains/src/file/file-scene-policy.registry.ts`（L50-58）；`packages/core-domains/src/file/file-query.port.ts`；`apps/api/src/modules/desktop/public-desktop.routes.ts`（L28, L61-169）；`apps/api/src/modules/desktop/desktop.service.ts`（L289-314）；`apps/desktop-agent/src/drivers/types.ts`（L25-61）
- **触发条件与反例**：
  1. **必报 `FILE_SCENE_NOT_REGISTERED`**：`api` 与 `job-worker` 均未注册 `geo/infocards`（`SERVER_ONLY`）与商家配图上传场景（`CLIENT_PRESIGN`），信息卡落盘 100% 失败；
  2. **设备端下载 100% 403/500 + 混淆代理人越权**：
     - 全篇 API 路径前缀 `/api/merchant/v1/*`、`/api/admin/v1/*`、`/api/public/desktop/v1/*` 与真实网关 **`/api/v1/merchant/*`**、**`/api/v1/admin/*`**、**`/api/v1/public/desktop/*`** 颠倒；
     - 桌面端拿到的 `executionId` 是 `ledgerEntryId`（`aldg_*`），调 `findExecutionById`（查 `dexec_*`）必返 `null` 报 403；且严格判断 `exec.status === 'RUNNING'` 与 `DISPATCHING` 竞态 403；
     - `fileService.getDownloadUrl(ctx, fileId, ttlSeconds)` 第三参数为 `number`（非 `{ expiresInSeconds: 120 }`）且需完整 `TenantContext.role`；此外 `batchGenerateVariants` / `PATCH` 未校验 `mediaFileIds` 的 `bizDomain/bizScene` 与 `CONFIRMED` 状态，若低权限运营传入同租户 `kyb/business_license` 的 `fileId`，设备端可能越权拉取营业执照；
  3. **驱动接口与槽位白名单不兼容**：真实 `DesktopActionDriver` 要求 `scope: 'BROWSER_SLOT'`（无 `platform`）、2 参数 `execute(ctx, args)`（通过 `ctx.page` 操作）、2 参数 `ctx.requestHumanTakeover(reason, hint)`、返回 `{ summary, data, evidenceFileIds }`，与 `CODE_DESIGN.md` §4.2 全部不符；`public-desktop.routes.ts:28` 槽位平台枚举硬编码缺少 `baijiahao`/`toutiao`/`sohu`。
- **影响**：信息卡落盘、配图下载、4 渠道驱动编译与槽位绑定均阻断，且存在同租户跨场景文件越权风险。
- **可执行修正**：
  1. 在 `api` 与 `job-worker` 注册 `geo/infocards`（`SERVER_ONLY`）与 `geo/syndicate_media`（`CLIENT_PRESIGN`），入库前校验 `mediaFileIds` 归属本租户、`CONFIRMED` 且属白名单场景；
  2. 统一修正全篇路由前缀为 `/api/v1/...`；设备端下载复用 `deps.desktopService.assertExecutionOwnedByDevice(device, executionId)`（兼容 `aldg_*`/`dexec_*` 并放行 `DISPATCHING`/`RUNNING`/`NEED_HUMAN`），校验场景白名单后改调 `fileQueryPort.getSignedReadUrl(device.tenantId, fileId, 120)`；
  3. 按 `apps/desktop-agent/src/drivers/types.ts` 重写 §4.2 驱动骨架，`public-desktop.routes.ts:28` 改用统一 `DESKTOP_PLATFORMS`。

---

#### [P0-5] 并发幂等与异步故障恢复存在四处断层（无重放、部分失败中断、离线队列未接通、桌面端无本地去重）
- **证据**：
  - 方案：`TECH_DESIGN.md` §2.1.2（L218, L226-228）、§2.3.6（L325-328）；`CODE_DESIGN.md` §3.1（L350-427）、§3.3（L496-533）、§4.2（L572-617）
  - 源码：`packages/core-domains/src/geo/services/geo-syndicate.service.ts`（L289）；`packages/core-domains/src/geo/adapters.ts`（L234-257）；`packages/agent-runtime/src/adapters/redis-desktop-hands.gateway.ts`（L164, L195-224）；`apps/desktop-agent/src/main/slot-manager.ts`（L263-396）
- **触发条件与反例**：
  1. **`batchGenerateVariants` 缺前置幂等重放**：超时重试或单渠道失败重试时，未先按 `${idempotencyKey}:${channel}` 查已有草稿，会重复调模型扣费、重复写 COS，落库撞唯一索引 23505 反而被归入 `failedChannels[]` 且生成新 `batchGroupId`；
  2. **`batchDispatch` 循环 `throw` 阻断同批其他渠道 & `SCHEDULED` 非原子双写**：循环中第 2 渠道违规/槽忙直接抛错中止第 3/4 渠道（违背 `FR-08`）；先提交 PG `SCHEDULED` 再事务外入队 Redis，Redis 瞬断导致记录永久卡死在 `SCHEDULED` 且无扫表补偿；
  3. **935 `allowOfflineQueue` 离线待领通道未实现 + `NEED_HUMAN` 终态丢弃**：`geo/adapters.ts:234-257` 与 `redis-desktop-hands.gateway.ts:195-198` 遇设备离线直接抛 503，并未接通 `desktopRepository.enqueueOfflineExecution`（`QUEUED_OFFLINE`）；934 `onSyndicateExecutionSettled`（L289）仅认 `publishStatus === 'DISPATCHING'`，经 `NEED_HUMAN` 恢复后完成的任务会被静默丢弃；
  4. **桌面端无 `idempotencyKey` 本地去重**：核查 935 `slot-manager.ts`、`wss-client.ts` 与现有驱动均无 `idempotencyKey` 去重表，断线重连或 ack 超时重发会重复发帖（违反 `INV-04`）。
- **影响**：重复扣费、重复发帖、离线队列与风控恢复不可用、错峰记录孤儿卡死。
- **可执行修正**：
  1. `batchGenerateVariants` 最前置按 `idempotencyKey` 前缀查库并校验参数指纹（同键异参 409），仅对未落库渠道补跑并复用原 `batchGroupId`；
  2. `batchDispatch` 循环内按单渠道隔离异常；错峰记录 `schedule_nonce`，消费端先原子 CAS `SCHEDULED → DISPATCHING`，并补充过期 `SCHEDULED` 扫表补偿任务；
  3. 明确 `GeoDesktopDispatchPort` 离线入队契约对接 `enqueueOfflineExecution`；`onSyndicateExecutionSettled` 放行 `['DISPATCHING', 'NEED_HUMAN']` 并对齐真实错误码（`DESKTOP_HUMAN_TAKEOVER_TIMEOUT`）；
  4. 在 `apps/desktop-agent/src/main/slot-manager.ts` 集中实现 `idempotencyKey` 去重表（内存执行中 Set + `userDataDir` 持久化近期键）。

---

#### [P0-6] `extractCanonicalContentKey` 导致百家号/公众号全域碰撞，且探针命中与 30 天补标存在重复计数与能力缺失
- **证据**：
  - 方案：`TECH_DESIGN.md` §2.3.7（L332-341）；`CODE_DESIGN.md` §2.2（L234-273）；`PRD.md` `FR-10`（L102）、`AC-06`（L306-308）
  - 源码：`apps/desktop-agent/src/drivers/baijiahao-article.driver.ts`（L52）、`wechat-mp-article.driver.ts`（L57）；`packages/core-domains/src/geo/services/geo-syndicate.service.ts`（L262-275）
- **触发条件与反例**：
  1. **百家号/公众号全域键碰撞**：`CODE_DESIGN.md:243,272` 剥离全部 query 参数，真实链接 `baijiahao.baidu.com/s?id=<id>` 与 `mp.weixin.qq.com/s?__biz=...&mid=...&idx=1` 全部退化为 `url:baijiahao.baidu.com/s` 和 `url:mp.weixin.qq.com/s`，命中任意一篇竞品文章就会把本租户所有百家号/公众号稿件全部误标「已被 AI 引用」；
  2. **头条移动端短链漏匹配**：`m.toutiao.com/is/<id>` 未被正则 `/\/(?:article\/|i)(\d{10,24})/` 匹配；
  3. **重复累加 `ai_cited_count`**：单次探针返回同文双链接、重复调用 `submitBacklink` 触发 30 天补标、或队列重试结算均会导致 `ai_cited_count` 重复叠加；
  4. **`FR-10` 两项能力缺失**：PRD 要求的「小红书/抖音审核中桌面端二次回查」与「仅命中品牌名片页 URL 归入名片页引用统计」在技术方案中完全未设计。
- **影响**：AI 引用率与渠道看板出现严重假阳性，违反 `AC-06`。
- **可执行修正**：
  1. 补全 `baijiahao:<id>`、`wxmp:<__biz>:<mid>:<idx>` / `wxmp:s:<slug>`、`m.toutiao.com/is/<id>` 提取规则；
  2. 探针结算在 `markProbeResultTerminal` 同一 CAS 事务内对去重后的 `canonicalKey` 集合执行，或改为基于本租户 `SUCCEEDED` 探针结果做幂等重算赋值（替代盲目 `+=`），并在 `submitBacklink` 校验域名归属目标 `channel`；
  3. 补齐 `FR-10` 名片页引用统计设计，并与产品负责人确认「桌面端二次回查」本期方案或范围取舍。

---

#### [P0-7] A2UI `geo_multi_syndicate` 五类动作契约与 `HITL_DECISION` 事务链存在结构性断链
- **证据**：
  - 方案：`PRD.md` UI-02（L133-140）；`TECH_DESIGN.md` §2.1.2（L203-205）、§2.3.8（L350-353）；`CODE_DESIGN.md` §1.2（L148-151）
  - 源码：`packages/shared/src/a2ui-actions.ts`（L27-45, L130-139）；`packages/shared/src/a2ui-catalog.ts`（L438-446, L716）；`apps/agent-worker/src/system-packs/geo-approvals.ts`（L9-57）；`apps/web-merchant/src/pages/workbench/useWorkbenchController.ts`（L960-976）
- **触发条件与反例**：
  1. **`HITL_DECISION` 无 `approvalId` 支撑**：`batch-generate` 仅写 `geo_syndicate_contents` 而不创建 `hitl_approvals`，且未在 `geo-approvals.ts` 登记 `L2_INLINE_CONFIRM` Tool 与 `HitlCustomCardBuilder`，工作台点击「确认派发」调 `/approvals/:id/decide` 必报 404；
  2. **「错峰排队」走 `DIRECT_API` 导致审批单悬空**：`geo.schedule_delayed_dispatch` 若走 `DIRECT_API`，审批单仍停在 `PENDING`，刷新会话后按钮复活（违反 `a2ui-patterns.md` §5.1）；
  3. **Schema 缺失**：`CODE_DESIGN.md:151` 仅一行注释，缺少 `GeoMultiSyndicateCardPropsSchema` 定义；且 `DesktopExecutionCardPropsSchema.actionCode`（`a2ui-catalog.ts:438-446`）漏掉 4 个新动作码，卡片校验必失败；
  4. **Modal 精修与卡片状态同步缺失**：`geo_variant_editor` Modal 保存后未说明如何原地更新对话流卡片标题/缩略图/合规状态。
- **影响**：工作台主闭环不可用，违反门禁 U7/U8 与 `AC-07`。
- **可执行修正**：
  1. 在 `geo-approvals.ts` 注册 `geo_batch_syndicate_dispatch`（`L2_INLINE_CONFIRM`）与 `HitlCustomCardBuilder`，「确认派发」「全部存草稿」「错峰排队」统一收敛为 `HITL_DECISION`（通过 `editedArgs` 传递选中渠道、模式与可选 `scheduleAt`），移除 `geo.schedule_delayed_dispatch` 的 `DIRECT_API` 键；
  2. 在 `CODE_DESIGN.md` 补全 `GeoMultiSyndicateCardPropsSchema`，并在 `a2ui-catalog.ts` 补齐 4 个新 `actionCode`；明确 `geo.save_variant_edit` / `geo.regenerate_infocards` 完成后经 `cardState` patch / `refreshSessionDetail` 同步卡片态。

---

### 2.2 P1 重要项（须明确修正要求或接受条件）

| 编号 | 问题摘要 | 证据与反例 | 最小可执行修正 |
|---|---|---|---|
| **P1-1** | **两级行业迁移映射前后矛盾、图谱合并冲突、`@type` 未打通 SSR 且缺企业设置宿主页** | `TECH_DESIGN.md:106` 将 `pet_service`/`fitness` 映为 `NULL`，`CODE_DESIGN.md:73-74` 映为 `mom_baby_pet`/`sports_fitness`；`0052` 直接 `UPDATE` 合并 `legal`+`finance` 会触发唯一索引 23505；`renderPublicAnchorHtml` 与 `GeoAnchor.tsx` 仍死绑 3 项 `GEO_TEMPLATE_CODES`；注册链路缺 `subIndustry` 且 `web-merchant` 无「企业设置」宿主路由 | 统一映射口径（采 `CODE_DESIGN`）；`0052` 用临时表 `GROUP BY` 聚合重建图谱并清洗 `draft_snapshot_json._route.industryCode`；打通 `Playbook -> SSR @type`；补齐注册链路 `subIndustry` 并明确企业设置宿主路由 |
| **P1-2** | **数据规模与索引缺口 + 图谱重建 OOM + `PlatformTx`/`TenantTx` 冲突** | `geo_probe_results` 缺 `(tenant_id, created_at) WHERE status='SUCCEEDED'` 及跨租户 `status='SUCCEEDED'` 索引；`sourceGraphRebuild` 将 90 天全量样本 `push` 进内存数组再双写大类+细分，存在 OOM 风险；`listSourceAuthorityGraphPlatform` 缺省未过滤 `sub_industry_code = ''` 会致得分翻倍；商家侧在 `TenantTx` 内调 `PlatformTx` 仓储会类型冲突 | 补齐两类 `SUCCEEDED` 索引；`sourceGraphRebuild` 改为游标页流式增量归并 Map 并过滤 `tenants.deletedAt IS NULL`；查询强制显式传 `subIndustryCode`（大类传 `''`）并提供 `AnyDbTx` 只读脱敏查询 |
| **P1-3** | **日频软护栏时间口径错位与 `store_operator` 权限语义冲突** | 索引建在 `created_at`（昨日草稿今日发会漏计，今日排明日 `SCHEDULED` 会误计入今日）；`store_operator` 无 `content.publish` 与 `desktop.operate`，直接复用 `merchant-geo.routes.ts:203` 守卫会拦截其 `AUTO_DRAFT`；`PATCH /tenant/profile` 允许 `store_manager` 改全租户行业且未失效 SSR Redis 缓存 | 改为「今日 `DISPATCHING`/`PUBLISHED`（按 `dispatched_at`/`updated_at`）」+「目标日 `SCHEDULED`（按 `scheduled_at`）」并调整索引；明确 `store_operator` `AUTO_DRAFT` 权限与 `PATCH /tenant/profile` 仅限 `tenant_owner`（或多店边界）并失效 SSR 缓存 |
| **P1-4** | **桌面端临时目录 `finally` 清理不彻底** | `CODE_DESIGN.md:614` 仅删除 `downloadedPaths` 已入组文件，下载半截失败或目录本身会残留 `os.tmpdir()/lingshu-exec-{id}` | 将 `execTempDir` 的创建与 `fs.rm(execTempDir, { recursive: true, force: true })` 下沉到 `slot-manager.ts` `acceptDispatch` 顶层 `finally` |
| **P1-5** | **`PLATFORM_ABSORBED` 计量机制与存量合规 Port 调用方未对齐** | `metering.service.ts:106-111` 禁止对 `PLATFORM_ABSORBED` 调 `estimateAndHold`（会抛 400），935 动作实际靠不配 `meterKey` 跳过扣费；`geo-anchor.service.ts:119` 与 `geo-async.handlers.ts:175` 仍按旧签名调 `complianceCheck.checkFields` | 方案澄清桌面发布动作靠无 `meterKey` 实现 0 积分；`GeoComplianceCheckPort.checkFields` 新参数设为兼容可选或同步列出全部存量调用方改造 |
| **P1-6** | **`BR-01` 高阶套餐能力与 `FR-11` 无口令渠道线索归因口径缺失** | `PRD BR-01` 承诺 `PRO`/`ENTERPRISE` 多词批量矩阵与竞品跟写，但 `batch-generate` 仅单 `keywordId`；`FR-11` 要求 7 渠道含 944 线索数，未说明禁口令的小红书/抖音如何归因 | 与产品确认多词批量/竞品跟写是补齐接口还是延后；明确 `channel-metrics` 944 线索关联口径（`sourceObjectId` + 平台自然流口径，无数据不编造） |
| **P1-7** | **UI 交付清单缺 `PLATFORM_LABELS` 与 `DataTable sticky: 'right'`，测试可信度缺关键真机断言** | `desktop-overview.ts` 缺 `baijiahao`/`toutiao`/`sohu` 中文名；`GeoContent.tsx` 需按 `UI-03` 升级为 `DataTable`（操作列 `sticky: 'right'`）；`GEO_REWRITE_MOCK` 不能替代真实 `model-runtime` 并发 Hold 测试，且缺无系统字体环境下 PNG 非空像素断言 | T8 补齐 `PLATFORM_LABELS` 与 `DataTable` 改造；T9 测试补齐离线字体像素非空断言、真实 `model-runtime` 紧余额 402、错峰取消重排及补标幂等重放测试 |

---

### 2.3 P2 建议项（随修订顺手对齐）

1. **[P2-1] 文档符号与真实仓库路径对齐**：`packages/shared/src/desktop.ts` 目前不存在（应注明「新增并在 `index.ts` 导出」）；`repositories/geo.repo.ts` 真实路径为 `packages/db/src/repositories/geo.repository.ts`；`CODE_DESIGN.md` 中的 `PERMISSION_DENIED` 应改为 `AppError.forbidden(...)`（`AUTH_FORBIDDEN`）；`GEO_INDUSTRY_LABELS` 实际引用分布在 4 个文件（含 `AdminGeoGovernancePage.tsx`）；统一说明 19 个细分赛道中 7 个精调、12 个走大类兜底；移除 `TECH_DESIGN.md:318` 未定义状态 `PUBLISH_REVIEWING`。
2. **[P2-2] `0052` 迁移中取消错峰状态机统一**：`TECH_DESIGN.md:224` 写取消切 `CANCELLED`，`L244` 写回退 `PENDING_APPROVAL`，建议统一为回退 `PENDING_APPROVAL`（以便商家重新调整时间派发）。

---

## 3. 范围裁剪与待决事项（交负责人确认）

以下 3 项涉及 PRD 范围或产品交互边界，需在修订技术方案前明确拍板：

1. **`PRO`/`ENTERPRISE` 多词批量矩阵与竞品一键跟写（`PRD BR-01`）**：本期是在 `batch-generate` 扩展 `keywordIds[]` + `competitorCitationContext` 一并设计，还是先锁定单意图词多渠道闭环、将多词矩阵与竞品跟写明确延后？
2. **`FR-10` 小红书/抖音审核中「桌面端二次回查」**：本期是否新增专门的桌面端作品列表回查驱动，还是先保留「人工补填回链 + 30 天历史探针自动补标」闭环？
3. **`UI-01`「企业设置」行业区宿主路由**：现有 `apps/web-merchant/src/router/routes.tsx` 无独立企业设置页，建议确认挂载位置（新增 `/settings/company` 或合并入现有设置页顶部档案区）以及多门店下 `store_manager` 是否有权修改租户级行业（建议仅限 `tenant_owner`）。

---

## 4. 必须补齐 vs 可延后清单

- **本次修订必须补齐（进入复评前置）**：全部 7 项 P0（`P0-1` ~ `P0-7`）与 `P1-1` ~ `P1-5`、`P1-7`。
- **需确认后决定补齐或延后**：`P1-6`（多词批量矩阵/竞品跟写）与 `FR-10` 桌面端二次回查。
- **保持现状（已确认不做/已通过）**：引入 `@resvg/resvg-js` 依赖（已获用户确认）；不做管理端行业模板可视化后台；不做独立商家视觉素材库；不做短视频发布。
- **测试计划缺口回传**：本 Feature 为 L4 高风险且涉及 4 条高危异步/资金/隔离链路，建议在技术方案修订复评通过后调用 `my-create-test-plan` 补齐专项业务测试计划（重点覆盖离线字体非空像素断言、真实 `model-runtime` 紧余额并发 402、反导流混淆与二次复检、设备端越权 403、错峰取消重排及探针等价回链去重补标）。

---

## 5. 二轮 L4 独立复评与 R3 闭环核验记录（2026-12-21）

### 5.1 二轮 L4 独立评审者调度记录

| 角色 | 复评维度 | R2 原始结论 | 检出新发现与 R3 闭环状态 |
|---|---|---|---|
| **复评者 1**（`architecture-review` · `206fa82a`） | P0-2、P0-7、P1-1、P1-7、P2-1/P2-2 | **有条件通过**（0 P0 / 2 P1 / 2 P2） | `N-P1-1`（`ComplianceHit` 完整字段与 `cword_` 前缀）、`N-P1-2`（`compliance_rewrite` `.strict()` 透传与 `scanSingleField` 复检/前端非盲标 `PASS`）、`N-P2-1`/`N-P2-2` 均已在 R3 落盘闭环 |
| **复评者 2**（`architecture-review` · `bf76a45d`） | P0-4、P0-5、P1-3、P1-4 与新增二次回查链路 | **需要修改**（1 新 P0 / 3 新 P1 / 1 P2） | `P0-NEW-1`（`GeoDesktopSettledEnqueuePayload` 透传 `actionCode`/`contentId`/`backfillAttempt`/`errorCode`，`geo-async.handlers` 独立路由 `onBackfillUrlSettled` 推进 15min→2h→6h 与前置短路）、`P1-1`（`assertExecutionOwnedByDevice` 返 `argsJson` 与注入 `fileQueryPort`）、`P1-2`（`slot-manager` 保持同步 `acceptDispatch` + 内存预载去重表 + `runPromise` `finally` 清零）、`P1-3`（回查登录过期正常静默返回、禁用离线队列、`enqueueOfflineExecution` 写 `ledgerEntryId`）与 `P2-1`（排序指纹 + `batch_idempotency_key` 精确列）均已在 R3 落盘闭环 |
| **复评者 3**（`architecture-review` · `ae1ed0b7`） | P0-1、P0-3、P0-6、P1-2、P1-5、P1-6 | **需要修改**（1 新 P0 / 1 新 P1 / 2 P2） | `新 P0-A`（`target` 对齐 `ModelTargetSchema` `mode: 'profile'` + `SYSTEM_ROUTING_PROFILE_KEYS.CHAT_DEFAULT`；扩展 `SubCallBillingContext` 支持 `{ mode: 'PLATFORM_WAIVED', reason }` 并在 `runtime-pipeline.ts:412` 置 `isCandidateCostOnly = true` 纳入 T1）、`新 P1-A`（`GeoCreditPrecheckPort` 接收 `ctx` 改调 `getSpendableSummary(ctx)` 拦截冻结/暂停桶；`GeoDesktopDispatchPort` 接收 `ctx` 透传角色与受控后台上下文）、`新 P2-A`（`assertUrlMatchesSyndicateChannel` `try/catch` + `createSyndicateContent` 补传 `batchFingerprint`/`infoCardSlidesJson`）均已在 R3 落盘闭环 |

### 5.2 首轮 7 P0 + 7 P1 与二轮新发现总闭环矩阵

| 项 | 状态 | R3 最终核验位置 |
|---|---|---|
| 首轮 `P0-1` ~ `P0-7` | **全部闭环** | `TECH_DESIGN.md`（R3）§2.1~§2.3、`CODE_DESIGN.md`（R3）§1~§4 |
| 首轮 `P1-1` ~ `P1-7` & `P2-1` ~ `P2-2` | **全部闭环** | `TECH_DESIGN.md`（R3）§2.1~§2.3 & §5 任务分解、`CODE_DESIGN.md`（R3）§1~§4 |
| 二轮 `新 P0-A`（`model-runtime` 真实类型与 `PLATFORM_WAIVED`） | **已闭环** | `TECH_DESIGN.md` §2.3.2 & T1、`CODE_DESIGN.md` §3.1 |
| 二轮 `P0-NEW-1`（审核中二次回查独立回调与阶梯推进） | **已闭环** | `TECH_DESIGN.md` §2.3.5 / §2.3.7 & T6、`CODE_DESIGN.md` §4.3 |
| 二轮 6 项新 P1 + 5 项新 P2 | **全部闭环** | `TECH_DESIGN.md`（R3）§2.1.1 / §2.3.2 / §2.3.4 / §2.3.5 / §5、`CODE_DESIGN.md`（R3）§1~§4 |

### 5.3 最终放行结论

- **结论**：**通过（R3 定稿版）**。
- **实施前建议**：鉴于本 Feature 为 L4 高风险，建议在进入 `/my-implement-code` 前（或同步）调用 `/my-create-test-plan` 补齐 L4 专项业务测试计划，重点锁定离线 `.ttf` 非空像素断言、`PLATFORM_WAIVED` 与真实 `model-runtime` 紧余额并发 402、反导流混淆与工作台二次复检、设备跨场景下载 403、错峰取消重排、审核中二次回查阶梯推进与探针幂等重算用例。
