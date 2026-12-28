# 920: 工作台输入区直选企业素材库（932 素材库引用闭环）

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P2 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,apps/api,apps/agent-worker,packages/ui,apps/web-merchant |

## 一句话描述

在商家端 AI 总管家工作台输入区 `+` 菜单中新增「素材库」直选入口，打通 `sendMessage` 的 `selectedAssetIds` 契约与多租户/门店归属校验，让商家在提问时一步勾选 932 企业素材库中的已授权实拍图、海报或短视频并直接注入当轮上下文，省去本地重复上传与额外选图轮次。

## 背景

在 929 工作台体验升级评审中，确认将输入区 `+` 菜单先聚焦已有后端契约的 3 项（上传附件、技能、连接器），以保证 929 核心对话体验按期闭环；同时商家在做小红书种草、知乎图文、企微朋友圈与追爆创作时，高频需要引用 932 企业素材库中已有的实拍图与活动海报，因此将「工作台输入区直选企业素材库」单独登记为 920 后续迭代。

## 关键范围（待 PRD 细化）

- `packages/shared` 与 `apps/api`：`sendMessage` 新增 `selectedAssetIds`（受控上限与幂等持久化），后端校验租户/门店归属、素材合规状态（`BLOCKED` 拦截）与未删除态。
- `apps/agent-worker`：将勾选的素材元数据（标题、标签、类型、`assetId` 及必要的多模态视觉引用）注入当轮上下文，无缝衔接 `sys_assets`、`sys_wecom`、`sys_viral` 与 `sys_geo` 工具。
- `packages/ui` 与 `apps/web-merchant`：输入区 `+` 菜单新增「素材库」二级搜索/多选面板与草稿胶囊；处理与 `steer`（插入补充仅纯文本）冲突提示、已删除素材回放兜底及窄屏适配。

## 上下文索引

- 有效需求来源：[产品规格 PRD](spec/PRD.md)
- 静态高保真原型：[交互原型](spec/prototype/index.html)
- 技术方案：[TECH_DESIGN.md](design/TECH_DESIGN.md)（[图解审阅版 HTML](design/TECH_DESIGN.html)）
- 方案评审：[design_review.md](review/design_review.md)
- 代码评审与验收：[code_review.md](review/code_review.md)
- [素材索引](context/_INDEX.md)
- 关联来源：[929 工作台对话体验 PRD](../929-orchestrator-turn-experience/spec/PRD.md#workbench-polish)
