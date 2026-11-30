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
| [product-architecture-blueprint.md](docs/product-architecture-blueprint.md) | 完整产品功能蓝图、管理端与商家端全量能力矩阵、DSH 底座映射、开源选型与分期路线图 |
| [saas-architecture-diagram.html](docs/saas-architecture-diagram.html) | 生产级交互式系统架构图（支持分期视图切换、5 条核心生产链路追踪与节点技术详情查看） |
| [subscription-billing-design.md](docs/subscription-billing-design.md) | 生产级订阅与计费引擎详细设计（四档套餐、Add-on 同日对齐、状态机、并发防穿仓双账本与 DSH 集成） |
| [phase1-engineering-architecture.md](docs/phase1-engineering-architecture.md) | Phase 1 独立 Monorepo 工程架构（目录规划、独立 `agent-worker` DSH 宿主模式、部署拓扑、核心表规划与开发里程碑） |
| [brand-and-ui.html](docs/brand-and-ui.html) | 飞书极简零紫色品牌规范、色板 Token 与双端高保真交互效果图 |

---

## 仓库规划（Monorepo）

本仓库将采用 **全栈 TypeScript Monorepo（Node 24 ESM + pnpm + Turborepo）** 建设：

```text
lingshu-ai/
├── assets/                 # 品牌视觉资产（Logo / App Icon）
├── docs/                   # 产品语料、架构设计、订阅规范与高保真交互原型
├── apps/                   # (Phase 1 建设中) api / agent-worker / job-worker / web-merchant / web-admin / desktop-agent
└── packages/               # (Phase 1 建设中) shared / db / billing / compliance / dsh-plugins / ui
```
