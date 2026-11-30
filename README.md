# 灵枢 AI · LingShu AI

> **连接全域流量，驱动数字员工自主经营**

![灵枢 AI Logo](assets/lingshu-logo.jpg)

**灵枢 AI（LingShu AI）** 是基于 [`deepseek-harness`](https://github.com/wxwangxiaoshuai/deepseek-harness) 打造的面向中国中小企业 **AI-Native 获客与经营闭环 SaaS 平台**。

通过「**云端共享多租户 Agent 大脑 + 轻量桌面执行端（可选硬件盒子）**」混合架构，以统一的 **AI 经营总管家** 驱动角色化数字员工团队（获客运营官、GEO 专员、私域销售、AI 外呼专员、AI 数字人直播场控、AI 法务），帮助中小企业低门槛完成**全域获客 → 内容生产 → 实时触达 → 私域转化 → 数据飞轮自进化**。

---

## 核心产品与架构特性

- **AI-Native 交互范式**：飞书极简零紫色视觉体系（`#3370FF` 飞书蓝 + `#00C4CC` 轻盈青 + `#F5F6F7` 飞书灰），以「AI 经营总管家 + A2UI 动态交互卡片 + 分级 HITL 渐进授权」替代传统 32 菜单老式信息化后台。
- **多 Agent 协同与无缝交接**：基于 DSH `subagent` / `team` 与业务事件总线，实现获客 Agent → 私域 Agent 的标准化《线索交接单》跨 Agent 无缝接棒与全链路回放。
- **中国市场强适配与合规前置**：无官网中小企业 GEO 三明治信源打法、桌面端指纹浏览器 + 视觉 RPA 多平台矩阵发布、开源语音栈 + B24 专线合规 AI 外呼、开源数字人实时弹幕直播、全域广告法/平台违禁词前置闸门。
- **商业化多租户与双账本体系**：两级直营租户（平台 → 商家 → 多门店/子账号）、9.9 元企业实名认证立返 50 元算力积分、分层订阅 + 同日对齐 Add-on + 算力积分/独立通讯余额双账本（Redis Lua 并发预冻结防穿仓）。
- **数据飞轮与 Skill 沉淀**：基于 `SessionEvent`（PostgreSQL + 腾讯云 COS 归档）持续沉淀商家偏好记忆与可热加载的私有/行业 Skill。

---

## 产品语料与设计文档索引（`docs/`）

| 文档 | 内容说明 |
|---|---|
| [system-technical-architecture.md](docs/system-technical-architecture.md) | **总技术架构权威基准**（多进程模块化单体、9 大 DDD 域、8 大基础协议 `ApiResult`/双分页、5 层统一异常处理） |
| [system-technical-architecture.html](docs/system-technical-architecture.html) | **生产级交互式总技术架构图**（飞书极简零紫色，4 大专业视图切换 + 点击节点查看详情抽屉） |
| [product-architecture-blueprint.md](docs/product-architecture-blueprint.md) | 完整产品功能蓝图、管理端与商家端全量能力矩阵、DSH 底座映射、开源选型与分期路线图 |
| [saas-architecture-diagram.html](docs/saas-architecture-diagram.html) | 生产级交互式系统架构图（支持分期视图切换、5 条核心生产链路追踪与节点技术详情查看） |
| [subscription-billing-design.md](docs/subscription-billing-design.md) | 生产级订阅与计费引擎详细设计（四档套餐、Add-on 同日对齐、状态机、并发防穿仓双账本与 DSH 集成） |
| [phase1-engineering-architecture.md](docs/phase1-engineering-architecture.md) | Phase 1 独立 Monorepo 工程架构（目录规划、独立 `agent-worker` DSH 宿主模式、部署拓扑、核心表规划与开发里程碑） |
| [phase1-sdd-roadmap.md](docs/phase1-sdd-roadmap.md) | **Phase 1 SDD 执行计划（适配 `my-ai-infra`）**：12 个可独立验收的 Feature（含统一前端 Design Token 工程化底座） |
| [brand-and-ui.html](docs/brand-and-ui.html) | 飞书极简零紫色品牌规范、色板 Token 与双端高保真交互效果图 |

---

## AI Coding 与 SDD 工程约束体系

本项目全程基于 **AI Coding + SDD（规格驱动开发）** 交付，开发脚手架采用 [`shanggqm/my-ai-infra`](https://github.com/shanggqm/my-ai-infra)。为兼顾**执行准确度**与 **Token 节约**，项目约束按 4 层渐进式披露组织：

| 层级 | 路径 | 说明 |
|---|---|---|
| **L0 常驻宪章** | [AGENTS.md](AGENTS.md) | 精简全局铁律、Monorepo 索引与按需查阅路由表（严格控制体积） |
| **L1 按域规则** | `.agents/rules/` | 按任务域拆分的 5 份微规则：架构与无状态（`01-architecture`）、逻辑外键与 RLS（`02-database-rls`）、结构化日志与脱敏（`03-logging-observability`）、中文注释与代码风格（`04-code-style-comments`）、多租户与双账本安全（`05-saas-security-billing`） |
| **L2 阶段 Skill** | `.agents/skills/` | 沉淀灵枢专属视觉交互规范 [`lingshu-ui-ux`](.agents/skills/lingshu-ui-ux/SKILL.md)（飞书极简零紫色 + A2UI/HITL），并集成 Vercel 官方 [`web-design-guidelines`](.agents/skills/web-design-guidelines/SKILL.md)，仅在 PRD 原型与前端阶段按需加载 |
| **L3 自动化门禁** | CI / Lint / Hooks（M1 落地） | TS Strict、ESLint、DDL 禁物理外键/强制表注释静态检查及 `my-format` Hook，零 Token 消耗强制兜底 |

> **后端架构范式**：**战略 DDD（按业务域垂直切分）+ 战术轻量六边形（模块化单体 + `domain/` 纯函数 + `ports/adapters` 抽象隔离 + 显式工厂注入）**。

---

## 仓库规划（Monorepo）

本仓库将采用 **全栈 TypeScript Monorepo（Node 24 ESM + pnpm + Turborepo）** 建设：

```text
lingshu-ai/
├── AGENTS.md               # AI Coding 全局常驻工程宪章（L0）
├── .agents/
│   ├── rules/              # 按技术域拆分的微规则（L1）
│   └── skills/             # 按阶段触发的专业 Skill（lingshu-ui-ux / web-design-guidelines）
├── assets/                 # 品牌视觉资产（Logo / App Icon）
├── docs/                   # 产品语料、架构设计、订阅规范与高保真交互原型
├── apps/                   # (Phase 1 建设中) api / agent-worker / job-worker / web-merchant / web-admin / desktop-agent
└── packages/               # (Phase 1 建设中) shared / db / billing / compliance / dsh-plugins / ui
```
