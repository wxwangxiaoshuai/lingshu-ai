# 灵枢 AI（LingShu AI）Phase 1 SDD 任务拆解与执行计划（适配 `my-ai-infra`）

> 本计划将 Phase 1 拆解为 **12 个高内聚、可独立验收的产品规划项（`001` ~ `012`）**，供后续通过 [`shanggqm/my-ai-infra`](https://github.com/shanggqm/my-ai-infra)（`mai`）按序推进。
> **已完成的 M0/M1 基础底座**：Monorepo 脚手架、L3 约束门禁、`packages/shared` SSOT、`packages/db` Schema/RLS SQL、`packages/billing` 纯函数与 Lua 防穿仓、`apps/api` Fastify 骨架、`packages/ui` 与 `apps/web-admin` 雏形（见 commit `ca28446`）。

---

## 一、 如何使用本计划配合 `my-ai-infra` 执行

1. **逐个 Feature 推进**：按依赖顺序，每次只聚焦 1 个 Feature。Wave 1 顺序为 `003 → 001 → 002`；
2. **规格包发号**：本表编号用于排序和追溯。开始 SDD 前按 slug 查找规格包。缺少时，先用 `my-create-feature` 调用 my-ai-infra 初始化脚本，后续阶段使用脚本返回的路径。详见 [Feature 发号与工作流入口](../../mai-specs/README.md#feature-发号与工作流入口)。
3. **启动指令参考**：
   - 涉及交互/产品规则较复杂的 Feature → 使用 `my-auto-feature`（走完整 需求 → PRD → 技术方案 → 评审 → 编码 → 评审 → 验收）；
   - 需求与协议已完全明确的纯工程 Feature → 使用 `my-auto-design`（直接从技术方案开始）；
4. **每个 Feature 交付前强制验收 4 条底线**：
   - `pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints` 全绿；
   - 涉及前端/UI 的 Feature 必须触发 `lingshu-ui-ux` + `web-design-guidelines`，未定义场景先讨论并沉淀回 Skill。

---

## 二、 Phase 1 全量 Feature 拆解总览（4 个波次 · 12 个 Feature）

### Wave 1：真库商业化闭环 + 前端统一 Design Token 底座（先立规矩再铺页面）

| 产品规划项与 Slug | 推荐 `mai` 工作流 | 依赖 | 核心交付范围与生产级验收标准（DoD） |
|---|---|---|---|
| **`001-auth-session-tenant-rls`**<br/>真库鉴权、多门店与 RLS 实测 | `my-auto-design`（standard） | `003` | 1. 接入 Docker PG16 + Redis 7，跑通 `pnpm db:migrate`；<br/>2. 实现手机号/密码登录、HttpOnly Cookie + Redis Session（支持强踢下线）、`X-Store-Id` 门店切换；<br/>3. 补齐 `tenants`/`stores`/`users` Drizzle Repository，并编写**跨租户 RLS 隔离真库集成测试**（验证租户 A 绝无法读到租户 B 数据）。<br/>4. 管理端、商家端基于 003 接入各自的登录和会话流程。商家注册规则另行讨论。 |
| **`002-kyb-billing-pg-persistence`**<br/>KYB 生产接入、双账本落库与 COS 直传 | `my-auto-feature`（standard） | `001` | 1. 将 `apps/api` 中内存版 KYB/租户/计价全面切换为 Drizzle PG + Redis Lua 真实现；<br/>2. 封装阿里云四要素 V2、腾讯慧眼、微信支付回调（带 `Idempotency-Key` 幂等）、腾讯云 COS `Presign → Direct Upload → Confirm` 四大 Port/Adapter（支持 `mock`/`prod` 环境变量切换）；<br/>3. 跑通「9.9 元支付 → KYB 通过 → 自动发放 5000 临期体验积分 → 审计日志落库」端到端闭环。 |
| **`003-ui-design-tokens-system`**<br/>**前端统一 Design Token 工程化与企业级组件库（核心地基）**<br/>[规格 Feature 999](../../mai-specs/999-ui-design-tokens-system/BRIEF.md) | `my-auto-feature`（standard） | M1 底座 | **企业级前端统一规范基建（三端 `web-merchant` / `web-admin` / `desktop-agent` 唯一视觉源）**：<br/>1. 在 `packages/ui/src/tokens.css` 中通过 **CSS Variables + Tailwind v4 `@theme`** 统一定义全部语义 Token（品牌色/表面色/文字层级/边框/语义状态色/4px 间距网格/5 档字阶/3 档控件高度/圆角/轻阴影/动效时长/A11y `focus-visible` 焦点环），共用 `@import "@lingshu/ui/tokens.css"` 导入契约。Feature 999 验收管理端实际接入与独立消费预览；商家端、桌面端分别由规划项 001、010 验收各自的真实构建和运行时；<br/>2. **严禁业务页面硬编码 Hex 色值**，全部改用语义 Token（如 `bg-surface-subtle`、`text-brand`、`border-hairline`）；同步升级 `scripts/check-constraints.mjs` 增加硬编码 Hex 静态拦截；<br/>3. 基于 Radix UI 原语 + `sonner` 在 `packages/ui` 沉淀企业级核心组件：`Drawer`、`Modal`、`FormField`、`LightTable`、4 级通知体系（`Toast`/`Notification`/`TopBanner`/`InlineCallout`）、ChatGPT 原生流 `A2UISurface` 与 `StepRail`；<br/>4. 将 `apps/web-admin` 全面重构迁移至统一语义 Token 与共享组件。 |

---

### Wave 2：DSH 多租户运行时、合规闸门与跨 Agent 交接（M2 后端核心）

| 产品规划项与 Slug | 推荐 `mai` 工作流 | 依赖 | 核心交付范围与生产级验收标准（DoD） |
|---|---|---|---|
| **`004-compliance-guard-engine`**<br/>全域合规闸门与一键改写 | `my-auto-design`（standard） | `001` | 1. 新建 `packages/compliance`：广告法极限词/平台违禁词高性能 DFA 检测引擎 + 语义复核 Port；<br/>2. 输出精确违禁词高亮区间（`start/end/word/reason`）+ AI 合规改写接口；<br/>3. 实现合规时段（8:30–20:00）与 AI 标识强制校验，100% 单元测试覆盖。 |
| **`005-agent-worker-dsh-host`**<br/>DSH Cordis 宿主与流式续传 | `my-auto-design`（standard） | `002`, `004` | 1. 新建 `apps/agent-worker` 与 `packages/dsh-plugins`（`tenant-context`、`metering-guard`、`compliance-guard`、`session-pg-cos`、`lingshu-presets`）；<br/>2. 实现 `apps/api` SSE 网关 ↔ 内网 HTTP ↔ `agent-worker` ↔ Redis Stream 完整链路，支持 `Last-Event-ID` 断线跨实例续流与 `event: error` 流内异常处理；<br/>3. 补齐 `sessions` / `hitl_approvals` 数据库迁移（无物理外键、带中文注释与 RLS）。 |
| **`006-handoff-bus-and-brand-kb`**<br/>跨 Agent 线索交接与品牌知识库 | `my-auto-design`（standard） | `005` | 1. 实现 `packages/dsh-plugins/handoff-bus`：`emit_lead_handoff` 落库 `leads`/`session_handoffs` → 发布 Redis `lead/captured` → 自动唤醒私域销售 Agent；<br/>2. 实现 `brand_kb_chunks`（pgvector）多租户文档切片、向量化入库与 Top-K 召回接口。 |

---

### Wave 3：商家端 AI-Native 工作台与管理端观测回放（M2 前端核心）

| 产品规划项与 Slug | 推荐 `mai` 工作流 | 依赖 | 核心交付范围与生产级验收标准（DoD） |
|---|---|---|---|
| **`007-web-merchant-workspace`**<br/>商家端工作台与 ChatGPT 流式 A2UI | `my-auto-feature`（standard） | `003`, `005`, `006` | 1. 新建 `apps/web-merchant`（100% 消费 `003` 统一 Token 与 `packages/ui` 组件）；<br/>2. 实现飞书 3 栏极简骨架（60px 图标轨 + 248px 任务列 + 760px 居中流）、Fetch SSE 4 生命周期态渲染、ChatGPT 式无外框对话流 + 原生 A2UI 块 + 竖向步骤轨；<br/>3. 实现 L2 HITL 行内改稿（写回偏好记忆）、违禁词高亮一键合规改写、9.9 元 KYB 单列步骤流、算力/通讯物理分区双账本页与品牌知识库抽屉。 |
| **`008-admin-session-replay-and-kyb-ops`**<br/>管理端 KYB 审核与 Session 回放器 | `my-auto-feature`（standard） | `003`, `005`, `006` | 1. 完善 `apps/web-admin`：KYB 人工兜底审核抽屉、租户启停与人工调账（强制写 `audit_logs`）；<br/>2. 上线跨 Agent `SessionEvent` 时间轴回放器（从腾讯云 COS 读取归档 JSONL.zstd，按 `lead_id` 串联上下游会话并支持一键 Fork 沙箱复现）。 |

---

### Wave 4：异步批处理、桌面执行端与首个增长闭环（M3 交付与内测）

| 产品规划项与 Slug | 推荐 `mai` 工作流 | 依赖 | 核心交付范围与生产级验收标准（DoD） |
|---|---|---|---|
| **`009-job-worker-and-hold-reconciler`**<br/>BullMQ 批处理与超时 Hold 回收 | `my-auto-design`（standard） | `002`, `005` | 1. 新建 `apps/job-worker`（BullMQ 独立进程池 + 优雅停机 + DLQ）；<br/>2. 实现 15 分钟超时僵尸 Hold 自动对账/释放、每日 AI 经营简报定时生成、`Session → Skill` 候选提炼任务。 |
| **`010-desktop-agent-wss-rpa`**<br/>WSS 信令网关与 Electron 桌面执行端 | `my-auto-feature`（standard） | `003`, `005` | 1. 在 `apps/api` 补齐加密 WSS 网关（设备签名凭证握手、30s 心跳、Redis `deviceId → apiInstanceId` 跨实例 Pub/Sub 路由）；<br/>2. 新建 `apps/desktop-agent`（400×580 飞书极简托盘窗，消费 `003` 统一 Token），集成独立指纹浏览器账号槽位与小红书/抖音拟人去重发布 + 截图直传 COS。 |
| **`011-growth-viral-and-geo-sandwich`**<br/>追爆内容工厂与无官网 GEO 三明治 | `my-auto-feature`（standard） | `007`, `009`, `010` | 1. 追爆热点拆解 + 多平台差异化文案/素材生成 + 经 HITL 审批后派发桌面端发布；<br/>2. 无官网 GEO 探针（豆包/DeepSeek/元宝/Kimi）定时探测排名 + 平台免费托管 Schema.org/JSON-LD 结构化品牌名片页。 |
| **`012-wecom-scrm-and-beta-hardening`**<br/>企微私域承接与内测稳定性加固 | `my-auto-feature`（standard） | `006`, `007`, `011` | 1. 企微官方合规集成（活码归因 + 接收 `lead/captured` 自动带上下文发券跟进 + `-50` 点私域应急透支验证）；<br/>2. 商家端飞书文档式 AI 经营简报上线；<br/>3. 完成多租户越权渗透测试、并发压测防穿仓验证与首批种子商家内测发版。 |

---

## 三、 为什么把 `003-ui-design-tokens-system` 放在 Wave 1？

1. **杜绝“先写页面再返工统一风格”**：在 `web-merchant`（`007`）、`web-admin` 深化（`008`）和 `desktop-agent`（`010`）全面铺开前，先将所有视觉 Token 收敛为 `packages/ui/src/tokens.css` 单一事实来源；
2. **AI Coding 零漂移**：配合 L3 门禁禁止业务代码散写硬编码 Hex（如 `bg-[#3370FF]` 全部升级为语义类 `bg-brand`），后续无论开多少个 `mai` 会话，三端视觉一致性天然达到企业级水准。
