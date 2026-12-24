# 素材索引 — 929

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|
| [原始需求与决策](./REQUIREMENTS.md) | Markdown | 建包清单 | 讨论依据与验收基线 | 2026-12-23 | — |
| [真实环境走查](./WALKTHROUGH.md) | Markdown | 本地隔离实测 | 版本、15 项发现、实测边界 | 2026-12-23 | — |

## 初次代码走查（后续实测见上表）

- 运行计划卡构造函数与共享校验器，plan-board-tools.ts:99 生成 srf_，ids.ts:164 要求 sfc_。创建和更新均失败，仅替换前缀后同一输入通过。
- workbench-sse-reducer.ts:176–220 实测同轮 WAITING → QUEUED 仍显示 WAITING，RUNNING 后更新，COMPLETED 清空。useWorkbenchController.ts:977 忽略审批返回的轮次状态。持续停滞原因仍待实测。
- WorkbenchMessageFeed.tsx:105–134,224 每消息独立头像，历史步骤固定完成，展开无法收回。builtin-tools.ts:148–184 返回命中和出处，步骤未展示。
- useWorkbenchController.ts:143,782 普通发送清空偏好，重新挂载丢弃草稿。WorkbenchComposer.tsx:167,663 排队按钮点击切为纠偏，暂停时也可切入，服务端允许暂停态追加纠偏，需说明恢复后生效。
- 工作台 5 文件 38 测试通过，未覆盖真实审批续跑。

## 讨论入口

三项体验决策已确认，详见[需求与建议验收条件](./REQUIREMENTS.md)。正式验收以 [PRD](../spec/PRD.md) 为准。F01–F05 与审核分流为第一批。走查证据只适用于报告标注的环境和版本。技术方案草案见 [TECH_DESIGN.md](../design/TECH_DESIGN.md)。
