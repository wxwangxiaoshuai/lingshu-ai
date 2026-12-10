# 969: 能力层底座：连接器范式、MCP/HTTP-to-MCP 桥接、OAuth 2.1 挂起授权与 Skill-Tool 动态联动

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/capability-hub, packages/agent-runtime, packages/shared, packages/db, apps/api, apps/agent-worker |

## 一句话描述

新建独立横向能力中台 @lingshu/capability-hub（与 model-runtime/kb 平级），基于连接器范式统一纳管原生工具、标准 MCP、HTTP-to-MCP 桥接与 Skill 2.0 工具动态联动，实现多租户四级认证（含 MCP OAuth 2.1 个人态临时授权与 Step-Up）并复用 971 Checkpoint 挂起恢复打通对话流原位授权续跑闭环。

## 背景

972 与 971 已沉淀纯多租户 Agent Runtime 内核、ToolPlane 7 步治理管线、三层文本 Skill 与 HITL 挂起恢复引擎，但工具仍为硬编码静态数组，Skill 尚未与工具/连接器联动，且缺少外部 MCP 接入、面向中小商家的 HTTP-to-MCP 零代码桥接以及个人态 OAuth 2.1 动态授权闭环。需沉淀独立能力层承上启下，赋能 11 位数字员工与后续业务域。

## 关键决策

- **MVP 方向**：本期仅内部向 `@lingshu/agent-runtime` 直出 `ToolSpec`，不对外暴露反向标准 MCP Server HTTP 端点（保留契约）；OAuth 2.1 聚焦 `Pre-registered + RFC 9728/8414 + DCR`，`CIMD` 留二期。
- **三层连接器归属与套餐策略**：支持 `PLATFORM`（平台官方）、`TENANT`（租户共享）、`USER`（个人私有，仅本人可见可用）三层归属；自定义连接器不按套餐限制，全档位均可创建（仅设防刷技术软上限）。
- **官方工具 985 计费**：仅平台官方连接器工具允许绑定 985 `meterKey`（按次预冻结、成功实扣、失败全额解冻退还）；自定义连接器与租户自持凭证工具 0 工具费。
- **四阶段工具治理与读/写推断**：采用「MCP `ToolAnnotations`/HTTP Method → 语义关键词 → 保守兜底 L2」三层自动推断，配合对话流 L2 确认卡一键“以后自动执行”覆写，不强迫用户逐个手动标注。
- **零 Skill 开箱即用**：自定义连接器无需编写 Skill，经轻量「连接器能力目录」+ 内置 `connector_load` 元工具按需展开；平台官方与进阶场景通过 Skill 2.0（`requiredConnectors`/`requiredTools`）动态联动。

## 上下文索引

- [产品规格 PRD](spec/PRD.md)（有效需求与 AC 维护源）
- [技术方案 TECH_DESIGN](design/TECH_DESIGN.md)（含 [代码设计附录](design/CODE_DESIGN.md) 与 [HTML 审阅版](design/TECH_DESIGN.html)）
- [素材索引](context/_INDEX.md)
