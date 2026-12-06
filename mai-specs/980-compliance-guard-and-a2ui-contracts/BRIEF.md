# 980: 全域合规闸门、词库底座与双轨 A2UI/HITL 契约

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/compliance,packages/db,packages/shared,packages/redis,apps/api |

## 一句话描述

落地 packages/compliance 全域合规闸门引擎（多词库抗变体 DFA、结构化多字段检查、触达时段与 AI 标识校验及改写/语义复核 Port）、PG 词库表与 Redis 版本热刷新及双端隔离管理 API；在 packages/shared 定稿双轨 A2UI v0.9 协议（内置业务卡片 + LLM 自主生成声明式 Surface）、分级 HITL 与跨 Agent Handoff SSOT 契约，并同步更新多字段合规交互规范。

## 背景

Wave 2 自底向上底座第 2 层（W2-2）：在 W2-3（LLM Runtime）、W2-5（Agent Worker）与 Wave 3 AI 工作台开工前，先确立不可绕过的全域合规硬闸门、可运营的多层词库底座，以及覆盖确定性业务操作与 LLM 自主生成交互的双轨 A2UI/HITL/Handoff 跨端契约真源。

## 关键决策

- **红线防绕过、显式归属与证件闭环**：词库表显式以 `ownerScope`（`PLATFORM`/`TENANT`）区分归属，代码层强制 `tenantId` 硬编码过滤 + PG `FORCE RLS` 双保险；平台词条默认 `allowTenantWhitelist=false` 不可豁免，仅对 `true` 的行业词允许租户填写资质说明、复用 993 `storage_files`（`compliance_qualification` 场景）上传证件及设置 `expiresAt`（过期自动失效）；词条支持 `matchMode`（`CONTAINS`/`WORD_BOUNDARY`）与 `safePhrases` 防误杀。
- **权限、容量与审计复用**：新增 `admin.compliance.manage`（`platform_admin`）与 `compliance.manage`（`tenant_owner` + `store_manager`）；`/check`、`/rewrite`、`/rewrite-feedback` 面向 `workspace.chat` / `content.generate` 开放；管理端 JSON 导入单批 ≤ 1,000 条，单租户黑名单 ≤ 500、白名单 ≤ 200；全部审计直接复用现有 `audit_logs` 表，不另建审计模块。
- **触达时段与 AI 标识**：默认东八区 `08:30–20:00`，租户只严不宽且不得越过法定边界 `08:00–21:00`；外呼/公域发布缺 AI 标识 `BLOCK`、私域辅助 `WARN`，均返回标准声明文案。
- **分层改写与双层可进化静态库**：Tier 1 静态替换优先（租户已晋升进化词 > 平台默认建议词），未全覆盖或二次复检未过走 Tier 2 `ComplianceRewritePort`，强制二次 DFA 复检；词级准入过滤 + 租户/平台双层候选池 + 采纳率反馈 + 达阈值异步调 `RewriteCandidateScorerPort`（面向 System-One 轻量决策模型能力形态，支持 `Choice/Noul/Score` 校准概率原语，后续在 W2-3 `llm-runtime` 作为独立模型类型统一路由接入）。
- **A2UI v1.0 交错流式渲染与统一黑名单护栏**：清理旧占位 `a2ui.block` 升级 SSE `a2ui.surface`；固定 `catalogId`（`lingshu.basic` 与 `server_only` `lingshu.business`）+ 向下兼容 `catalogVersion`；沉淀 `A2UIMixedStreamParser` 支持自然语言与 `<a2ui>` JSONL 逐行交错流式生长；液态动作语义开放 + 统一高危写域黑名单强制升轨 + `A2UIUserAction` 防前端篡改。
- **生产级 Handoff 契约**：定义 4 类交接类型、8 态状态机（含 `PENDING_GATE` 对接 `checkAgentAccess` 临时雇佣/HITL）、防环护栏（`maxHops=5` / `visitedAgents` / `expiresAt` / `idempotencyKey`）、4 段式脱敏交接包与 `creditBudgetCap` 预算封顶。

## 上下文索引

- [产品规格 PRD（有效需求与 AC 维护源）](spec/PRD.md)
- [技术设计方案 TECH_DESIGN](design/TECH_DESIGN.md)（[代码设计附录](design/CODE_DESIGN.md) · [HTML 审阅版](design/TECH_DESIGN.html)）
- [素材索引](context/_INDEX.md)
