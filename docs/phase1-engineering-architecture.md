# 灵枢 AI（LingShu AI）Phase 1 工程架构设计方案

> 本文档定义「灵枢 AI」商业化独立 Monorepo（`lingshu-ai`）的工程结构、服务拓扑、自研 Agent Runtime 的装配方式、核心数据模型与 Phase 1 开发里程碑。

---

## 一、 核心工程决策（已拍板）

| 工程维度 | 决策方案 | 核心理由 |
|---|---|---|
| **仓库模式** | **独立私有 Monorepo（`lingshu-ai`）**，通过 pnpm Workspace 共享自研运行时 | 运行时、共享契约与宿主在同一仓库演进 |
| **全栈技术栈** | **100% TypeScript（Node 24 ESM + pnpm + Turborepo）**：Fastify/Hono + Drizzle ORM + PostgreSQL/pgvector + Redis/BullMQ + React 19/Vite + Electron | 前后端、桌面端与 Agent Runtime 复用共享领域类型、A2UI 协议和 Handoff 契约 |
| **Agent 执行进程** | **独立无状态 `apps/agent-worker` 装配 `@lingshu/agent-runtime`** | RunScope 隔离单轮上下文，Redis 协调跨实例状态，模型、合规和存储经端口调用，执行面与 `apps/api` 独立扩缩容 |
| **桌面执行端** | **独立轻量 Electron 客户端（`apps/desktop-agent`）** | 专注多账号指纹浏览器管理（Playwright/Patchright）与加密 WSS 指令执行；安装包轻（~100MB）、自动热更新快、不暴露开发者终端给普通商家 |
| **对象存储** | **腾讯云 COS**（归档 `SessionEvent`、AIGC 素材、合同与 180 天 WORM 合规录音） | 国内访问稳、CDN 配套完善、支持合规不可变保留策略 |


### 商家工作台与托盘助手

Phase 1 采用 **Web 工作台 + 托盘助手**。商家从 `web-merchant` 发起、审批和跟踪任务。`desktop-agent` 常驻托盘，负责设备连接、平台账号登录、本地执行和故障处理。需要安装、重连或扫码时，Web 在当前任务提供对应操作。恢复后，用户在原任务继续。

设备连接、账号登录和浏览器执行独立于托盘界面，通过受控的本地接口调用。任务、审批和执行结果以云端记录为准，设备连接与浏览器会话由桌面助手管理。

完整桌面工作台留待市场反馈后评估。若商家经常因扫码、续登或故障恢复在两端切换，可在 Electron 中复用 `web-merchant`，沿用现有云端任务流程和本地执行能力。

---

## 二、 独立 Monorepo 目录结构（`lingshu-ai/`）

```text
lingshu-ai/
├── pnpm-workspace.yaml
├── turbo.json
├── package.json
├── docker/                         # 生产 Dockerfile 与 docker-compose（PG/pgvector, Redis）
├── apps/
│   ├── api/                        # 云端控制面 + 商家 BFF + 支付与订单中心 + 订阅/KYB + WSS 桌面端信令网关 + SSE 流
│   ├── agent-worker/               # 自研 Agent Runtime 的无状态执行进程
│   ├── job-worker/                 # BullMQ 异步队列（超时订单关单 / GEO 探针 / 追爆生产 / Skill 提炼 / Hold 超时回收）
│   ├── web-merchant/               # 商家端（React 19 + Vite + Tailwind，零紫色极简 + A2UI 渲染引擎）
│   ├── web-admin/                  # 管理端 Control Plane（租户 KYB / 计价配置 / 毛利大盘 / Session 回放）
│   └── desktop-agent/              # 商家桌面执行端（Electron 托盘 + 指纹浏览器 + Playwright/Patchright）
└── packages/
    ├── shared/                     # Branded IDs、领域类型、A2UI JSON Schema、Handoff 协议、错误码
    ├── db/                         # Drizzle ORM Schema、PostgreSQL RLS 租户策略、pgvector 迁移脚本
    ├── billing/                    # 四档套餐、Add-on 同日对齐、Redis Lua 预冻结 Hold/Commit/Release 双账本
    ├── compliance/                 # 广告法/平台敏感词 DFA 引擎 + 语义复核 + AI 标识策略
    ├── agent-runtime/              # 自研多租户 Agent Runtime
    │   ├── src/core/                #   RunScope、Step Loop、上下文、ToolPlane、插件生命周期
    │   ├── src/coordination/        #   Redis 写锁、并发槽、队列、取消与流
    │   ├── src/adapters/            #   模型运行时、PG/COS 归档、配置与治理适配器
    │   └── src/ports/                #   Preset、Skill、HITL、无头唤醒和交接等扩展端口
    └── ui/                         # 零紫色极简共享组件库（#1a66ff / #00d6b9 / #f5f6f7）与 A2UI 卡片
```

---

## 三、 生产服务部署与通信拓扑

[打开 Phase 1 生产部署与通信拓扑图](architecture/phase1-production-topology.html)。图中标出客户端、云端服务、数据基础设施与模型网关，并按通信类型区分连线。

### 关键通信链路说明
1. **商家发指令 → 流式 A2UI 渲染**：`apps/api` 校验租户、会话权限与积分，取得 Redis 会话写锁和租户并发槽后派发 Run。Worker 经模型运行时推理，把文本和 A2UI 事件写入 Redis Stream。API 的共享 SSE Hub 负责回传与断线续流。
2. **多 Agent 线索交接（Handoff）**：获客 Agent 在 `agent-worker` 中调用 `emit_lead_handoff` → 写入 PG `leads` 与 `session_handoffs` → 通过 Redis 发布 `lead/captured` → 调度器自动在 `agent-worker` 中唤醒私域销售 Agent（注入《线索交接单》上下文）并把交接实时动态推给商家端。
3. **云端派发桌面端发布**：`agent-worker` 生成内容并过合规闸门 → 经 HITL 审批通过 → `apps/api` 通过加密 WSS 向商家在线的 `desktop-agent` 下发发布指令（含 COS 临时签名素材 URL、去重文案、目标账号槽位）→ 桌面端在本地指纹浏览器执行发布并回传结果与截图。

---

## 四、 Phase 1 核心数据库表规划（PostgreSQL + pgvector）

所有业务表均强制携带 `tenant_id` 并开启 PostgreSQL **RLS（Row-Level Security）**，从数据库底层杜绝跨租户串数。

| 领域 | 核心表 | 关键字段与职责 |
|---|---|---|
| **租户与认证（KYB）** | `tenants`, `stores`, `users`, `kyb_verifications`, `cos_files` | 两级租户、多门店、RBAC 角色；企业实名认证（阿里云四要素 + 腾讯慧眼 + 2 次自动核验与人工复审，通过 `OrderQueryPort` 校验已付费门槛，与订阅正交解耦）；通用 COS 租户隔离直传元数据 |
| **支付与订单中心** | `orders`, `payment_transactions`, `refund_orders` | **业务无关**的 1:N 商业化交易三表（全部 `BIGINT` 微元、`FORCE RLS`、无物理外键）：`orders` 存 `bizDomain`/`bizType`/`bizRefId`、价格三元组、`itemsSnapshot` 与正交双状态（`paymentStatus` × `fulfillmentStatus`）；`payment_transactions` 存多渠道支付尝试（≤32 位 `outTradeNo`、`DUPLICATE_PAID` 双付隔离）；`refund_orders` 存部分/全额及双付原路退款流水 |
| **订阅与双账本** | `subscriptions`, `subscription_credit_schedules`, `subscription_credit_carryovers`, `subscription_refund_records`, `catalog_skus`, `pricing_meters`, `credit_buckets`, `credit_ledger`, `telecom_ledger` | 四档套餐（`TRIAL / LITE / PRO / ENTERPRISE`，零月付 Add-on、降级无损、首月 ¥99 防套利、加油包 85 折、月赠 50% 单周期结转）；多 Bucket 积分池（体验赠分/月赠与结转/加油包/透支缓冲）；复式记账流水（含 `idempotency_key`、`cost_cny_micros`、`revenue_cny_micros`）；独立通讯余额物理隔离；通过 `OrderFulfillmentRegistry` 订阅订单中心履约 |
| **Agent 与观测回放** | `sessions`, `session_handoffs`, `hitl_approvals`, `desktop_nodes`, `social_accounts` | `sessions` 存元数据索引 + 腾讯云 COS 归档路径；`session_handoffs` 按 `lead_id` 关联跨 Agent 会话；`hitl_approvals` 记录 L1/L2 审批及老板改稿 diff |
| **业务与数据飞轮** | `brand_kb_chunks`, `geo_probes`, `content_jobs`, `leads`, `tenant_skills` | `brand_kb_chunks` 存 pgvector 向量切片；`geo_probes` 存各 AI 引擎探测排名；`leads` 存活码归因与生命周期；`tenant_skills` 存租户私有/官方热加载 Skill |

**企业认证按业务触发。** 注册、浏览、基础功能及草稿准备无需完成企业认证。直播在开通直播权限时检查，AI 外呼在申请线路时检查。已有线路但尚未完成所需认证时，在启用正式外呼任务前检查。各能力接入时以实际供应商要求确定首个需要企业资质的动作，并在服务端执行检查。

同一租户内同一企业主体复用认证结果。套餐权益、企业认证、合规与计费各自检查，展示认证提示不触发任务计量。KYB 与商业订阅（`INACTIVE -> TRIAL -> ACTIVE`）100% 正交解耦，未认证用户可正常购买体验包与正式套餐并使用基础功能。

---

## 五、自研 Agent Runtime 的依赖与联调

1. `apps/agent-worker` 通过 `workspace:*` 使用 `@lingshu/agent-runtime`。引擎、RunScope、Step Loop、Harness Guard 和 ToolPlane 位于 `packages/agent-runtime/src/core/`。
2. 应用入口显式装配存储、模型、工具、Preset、Skill、记忆和 HITL 适配器。运行时插件遵循 `AgentHarnessPlugin` 生命周期。模型调用与计量统一由 `@lingshu/model-runtime` 执行。
3. 本地和 CI 使用仓库锁文件以及标准 pnpm Workspace 流程。Session Format v4 是由灵枢编解码的归档协议，按 PG 指针从 COS 读取 JSONL.zstd。实现和验证见 [972 技术方案](../mai-specs/972-agent-runtime-core-and-sse/design/TECH_DESIGN.md) 与 [Agent Runtime 架构评审](architecture/agent-runtime.html)。

---

## 六、 Phase 1 分里程碑开发计划（建议 8~10 周）

| 里程碑 | 周期 | 交付目标（可演示、可验收） |
|---|---|---|
| **M1：工程底座与商业化闭环** | 第 1~3 周 | 初始化 `lingshu-ai` Monorepo、PG/Redis/COS 环境、两级租户 + 独立支付与订单中心（1:N 三表与多渠道/履约双注册表）+ 四档订阅与 Redis Lua 防穿仓双账本 + 独立企业 KYB（阿里云四要素 + 腾讯慧眼）与通用 COS 直传、管理端基础框架 |
| **M2：多租户 Agent Runtime 与画布式 AI 工作台** | 第 4~6 周 | 完成 `apps/agent-worker`（PG 索引与 COS Session Format v4 归档、模型运行时计量、ToolPlane 合规与 Handoff 扩展端口）、商家端飞书极简主工作台（总管家 + A2UI 卡片引擎 + 分级 HITL + 品牌知识库） |
| **M3：首个增长闭环（追爆 + 桌面发布 + GEO + 企微）** | 第 7~10 周 | 完成 `apps/desktop-agent`（Electron 托盘 + 指纹浏览器 RPA 多平台发布）、追爆内容工厂、无官网 GEO 三明治探针与托管名片页、企微基础私域承接 + 管理端 SessionEvent 回放器上线，启动首批种子商家内测 |
