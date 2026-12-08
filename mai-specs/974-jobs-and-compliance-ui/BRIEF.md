# 974: 任务队列与全域合规双端前端工作台

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | apps/web-admin,apps/web-merchant,packages/ui,packages/shared |

## 一句话描述

承接 981 异步任务引擎与 980 全域合规闸门底座的双端前端闭环：激活管理端 /jobs 任务与队列运维台、/compliance 平台词库与进化审批台，以及商家端 /settings/compliance 合规词库、资质白名单、触达策略与检测改写试跑工作台。

## 背景

Wave 2 底座 981（W2-1 BullMQ 任务引擎，12 个管理端控制面 API）与 980（W2-2 全域合规闸门与词库底座，管理端 12 个 + 商家端 9 个 API）已完成真库后端验收但尚未接入前端。本次将其合并为独立前端闭环 Feature，打通管理端占位路由并校准权限码，同时在商家端设置域落地合规规则与原位试跑体验。

## 关键决策

- **管理端 `/jobs` 刷新策略**：默认手动刷新 + 提供 `10s / 30s` 自动轮询开关（默认关闭，切后台或打开抽屉/弹窗自动暂停）。
- **商家端试跑形态**：作为 `/settings/compliance` 的独立 Tab「检测与改写试跑」，采用全宽左右双栏高亮对比与逐条反馈。
- **平台词条批量导入**：支持 CSV 文件上传 + 多行文本粘贴双模式，导入前做前端校验与预览，提交后展示新增/更新/跳过汇总。
- **租户白名单资质预览**：支持管理端原位预览，后端增量补充 1 个按白名单 `entryId` 受控签发短时只读 URL 的端点（严禁跨租户任意 `fileId` 直读）。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD · 有效需求维护源）](spec/PRD.md)
- [双端静态高保真原型](spec/prototype/index.html)
- [技术方案](design/TECH_DESIGN.md)
- [代码设计附录](design/CODE_DESIGN.md)
- [技术方案审阅版 HTML](design/TECH_DESIGN.html)
