# 973: 企业级知识库双端前端工作台

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | apps/web-merchant,apps/web-admin,packages/ui,packages/shared |

## 一句话描述

承接 976 企业级知识库底座（@lingshu/kb）的双端前端闭环：激活商家端 /knowledge 知识库工作台（三层作用域、文档/图片/纯文本/Q&A 入库与覆盖、切片微调、平台行业库挂载、带图溯源召回沙箱与轻量效果洞察），并在管理端 AI 能力与运行下新增 /kb 运营台（平台官方行业库维护、跨租户脱敏运维监控/失败重试与平滑 Re-index）。

## 背景

Wave 2 底座 976（W2-4 @lingshu/kb）已完成后端双端隔离 API（商家端 23 端点 + 管理端 10 端点）与真库验收，前端工作台显式登记待补闭环。本次独立交付双端知识库前端，商家端激活 /knowledge 并清理路由占位中的违禁词残余文案，管理端新增 /kb 并严格守住跨租户仅看脱敏运维态、严禁接触租户原文的隐私边界。

## 关键决策

- **商家端 `/knowledge` 信息架构**：顶层 4 Tab（知识库 / 平台行业库 / 召回测试 / 效果洞察）+「知识库」内 Master-Detail 双栏（左栏分组选库、右栏文档/Q&A 列表，上传/覆盖/切片微调走 640px 宽抽屉）。
- **管理端 `/kb` 与 976 契约最小闭环补齐**：在严格守住跨租户隐私隔离前提下，本期同步补齐管理端平台官方行业库（限定 `PLATFORM_TENANT_ID`）文档/Q&A 列表、Q&A 微调、删除/重试与 `tenants/overview` 汇总统计（CHG-02），扩展 `FileScenePolicy` 多权限匹配并新增管理端文件直传薄路由（CHG-03），以及切片附带 `assets`、文档 `keyword` 筛选与东八区有效期偏移兼容（CHG-04）。
- **运营闭环与进度刷新**：效果洞察支持「高频零命中问题一键转标准 Q&A（`sourceChannel = zero_hit_convert`）」弹窗闭环；列表存在解析中文档时启用 4 秒静默轮询（无解析中文档自动停止）。
- **角色权限与单/多店自适应**：保持 `kb.manage` 路由控权（执行专员不展示入口）；严格对齐 976 后端权限——老板可管全部自有库与平台库挂载，店长仅可新建/维护本门店专属库，对品牌通用与平台库呈只读态；单店老板默认折叠「门店专属」概念，多店老板显式分组。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品规格 PRD](spec/PRD.md)（有效需求与验收唯一维护源，Profile: standard）
- [双端交互静态原型](spec/prototype/index.html)
- [技术方案](design/TECH_DESIGN.md)（Profile: standard）
- [技术方案 HTML 审阅版](design/TECH_DESIGN.html)
- [方案评审报告](review/design_review.md)
- [代码审查报告](review/code_review.md)（Round 2 复评通过）
