# 畅营家 · cyjhub.com

> **连接全域流量，驱动数字员工自主经营**

![灵枢 AI Logo](assets/lingshu-logo.jpg)

**畅营家（`cyjhub.com`）** 是面向中国中小企业的 **AI-Native 获客与经营闭环 SaaS 平台**（底层工程代号沿用 `lingshu` / `@lingshu/*`）。云端 Agent 由自研的 [`@lingshu/agent-runtime`](packages/agent-runtime) 执行，独立部署于 `apps/agent-worker`。

通过「**云端共享多租户 Agent 大脑 + 轻量桌面执行端（可选硬件盒子）**」混合架构，以统一的 **AI 经营总管家** 驱动角色化数字员工团队（获客运营官、GEO 专员、私域销售、AI 外呼专员、AI 数字人直播场控、AI 法务），帮助中小企业低门槛完成**全域获客 → 内容生产 → 实时触达 → 私域转化 → 数据飞轮自进化**。

---

## 核心产品与架构特性

- **AI-Native 交互范式**：零紫色极简视觉体系（`#1a66ff` 品牌蓝 + `#00d6b9` 青绿点缀 + `#f5f6f7` 底板灰），以「AI 经营总管家 + A2UI 动态交互卡片 + 分级 HITL 渐进授权」替代传统 32 菜单老式信息化后台。
- **多 Agent 协同与交接**：自研 Runtime 提供无头唤醒、会话谱系与扩展端口。基于《线索交接单》的跨 Agent 事件调度归 W2-6。详见 [Agent Runtime 架构评审](docs/architecture/agent-runtime.html)。
- **中国市场强适配与合规前置**：无官网中小企业 GEO 三明治信源打法、桌面端指纹浏览器 + 视觉 RPA 多平台矩阵发布、开源语音栈 + B24 专线合规 AI 外呼、开源数字人实时弹幕直播、全域广告法/平台违禁词前置闸门。
- **商业化多租户与双账本体系**：两级直营租户（平台 → 商家 → 多门店/子账号）、9.9 元企业实名认证立返 50 元算力积分、分层订阅 + 同日对齐 Add-on + 算力积分/独立通讯余额双账本（Redis Lua 并发预冻结防穿仓）。
- **数据飞轮与 Skill 沉淀**：基于 `SessionEvent`（PostgreSQL + 腾讯云 COS 归档）持续沉淀商家偏好记忆与可热加载的私有/行业 Skill。

---

## 项目文档

从 [文档索引](docs/README.md) 查阅产品蓝图、技术架构、Phase 1 规划和界面设计。

---

## AI Coding 与 SDD 工程约束体系

本项目全程基于 **AI Coding + SDD（规格驱动开发）** 交付，开发脚手架采用 [`shanggqm/my-ai-infra`](https://github.com/shanggqm/my-ai-infra)。为兼顾**执行准确度**与 **Token 节约**，项目约束按 4 层渐进式披露组织：

### 装配 mai 项目能力

新克隆或新工作树中，先在仓库根目录执行以下命令。项目跟踪 `.my-ai-infra.json`，mai 生成的 Skill 和宿主入口由 Git 忽略。

```bash
mai sync --project "$PWD" --conflict merge --yes
mai doctor --project "$PWD"
```

用 `mai catalog` 查看当前安装版本的全部 Skill。项目配置已选择 16 个内置 Skill，覆盖 Codex 和 Cursor。四个工作流 `my-auto-feature`、`my-auto-design`、`my-simple-feature`、`my-init-repo-memory` 需显式调用，例如在 Codex 使用 `$my-auto-design`。格式化 Hook 由 mai 在检测到项目的格式化配置和运行入口后装配。

| 层级 | 路径 | 说明 |
|---|---|---|
| **L0 常驻宪章** | [AGENTS.md](AGENTS.md) | 精简全局铁律、Monorepo 索引与按需查阅路由表（严格控制体积） |
| **L1 按域规则** | `.agents/rules/` | 按任务域拆分的 5 份微规则：架构与无状态（`01-architecture`）、逻辑外键与 RLS（`02-database-rls`）、结构化日志与脱敏（`03-logging-observability`）、中文注释与代码风格（`04-code-style-comments`）、多租户与双账本安全（`05-saas-security-billing`） |
| **L2 阶段 Skill** | `.agents/skills/` | 沉淀灵枢专属视觉交互规范 [`lingshu-ui-ux`](.agents/skills/lingshu-ui-ux/SKILL.md)（v4 三层 Token + 画布式工作台 + A2UI/HITL），并集成 Vercel 官方 [`web-design-guidelines`](.agents/skills/web-design-guidelines/SKILL.md)，仅在 PRD 原型与前端阶段按需加载 |
| **L3 自动化门禁** | CI / Lint / Hooks（M1 落地） | TS Strict、ESLint、DDL 禁物理外键与强制表注释静态检查 |

> **后端架构范式**：**战略 DDD（按业务域垂直切分）+ 战术轻量六边形（模块化单体 + `domain/` 纯函数 + `ports/adapters` 抽象隔离 + 显式工厂注入）**。

---

## 前端 UI 实现约定

前端采用 shadcn/ui 源码组件模式和 Tailwind CSS v4 工具类。通用组件源码维护在 `packages/ui`，业务页面通过 `@lingshu/ui` 复用。颜色、字号、间距和焦点样式使用 `@lingshu/ui/tokens.css` 提供的语义 Token。引入 shadcn/ui 组件时沿用项目主题，并按项目规则确认其新增的 npm 依赖。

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
└── packages/               # (Phase 1 建设中) shared / db / billing / compliance / agent-runtime / ui
```
