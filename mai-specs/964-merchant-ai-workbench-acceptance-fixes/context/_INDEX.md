# 素材索引 — 964

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|
| [document-original.md](./document-original.md) | md | 飞书《灵枢验收问题》文档原文提取（revision 324） | 验收问题完整清单，含已完成与待处理项，本次仅取「商家端 AI 总管家」区块 | 2026-12-11 | — |
| [issues-summary.md](./issues-summary.md) | md | 由 document-original.md 整理 | 9 项问题分组整理（对话流/会话列表/刷新恢复/模型计价）与涉及模块初判 | 2026-12-11 | document-original.md |
| [01-chat-bubble.png](./01-chat-bubble.png) | png | 验收文档截图 | 对话流现状：AI 头像、深度思考块（11215 字）、复制内容与本轮消耗样式 | 2026-12-11 | — |
| [02-session-list-actions.png](./02-session-list-actions.png) | png | 验收文档截图（含红字批注） | 会话列表操作按钮与原生滚动条红字批注：需要 thin 或场景隐藏 | 2026-12-11 | — |
| [03-refresh-session-no-response.png](./03-refresh-session-no-response.png) | png | 验收文档截图 | 刷新后 URL 含 sessionId 但会话列表未选中对应会话 | 2026-12-11 | — |
| [04-model-pricing-fields.png](./04-model-pricing-fields.png) | png | 验收文档截图 | 模型计价配置现状：仅有未缓存输入/输出成本与加价倍率，缺缓存与峰谷字段 | 2026-12-11 | — |
| [05-consumption-reference.png](./05-consumption-reference.png) | png | 验收文档截图 | 本轮消耗参考样式：已消耗 ◇ 24.19（轻量等宽数字） | 2026-12-11 | — |

## 关键发现

- 范围已与用户确认：仅修复「商家端 AI 总管家」9 项；知识库交互完整重构单独立项，不在本次
- 会话列表截图含红字批注：系统中不能出现原生滚动条，需要 thin 样式或特定场景隐藏
- 第 6 项「本轮消耗」参考样式为截图 05 的「已消耗 ◇ 24.19」轻量等宽数字样式
- 模型计价缺字段（D1）位于管理端 /llm-gateway 计价配置，随同一验收批次修复

## 开放问题

- A2 聊天结束后 agent 终止延迟的根因（SSE 结束帧时序 vs 会话状态轮询）待设计阶段定位
- D1 计价缺字段需先核对 pricing_meter_versions 与计价引擎已支持的缓存/峰谷维度，避免前端造字段后端不支持
