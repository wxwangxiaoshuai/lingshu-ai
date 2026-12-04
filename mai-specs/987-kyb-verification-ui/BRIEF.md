# 987: 企业实名认证（KYB）与通用文件直传双端前端工作台

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | apps/web-merchant,apps/web-admin,packages/ui |

## 一句话描述

承接 993（企业实名认证与通用 COS 直传底座）的商家端与平台管理端前端闭环：沉淀可复用的通用对象存储直传上传组件（Presign→PUT→Confirm 与短时效私有预览）；商家端企业实名状态与套餐前置温和引导、营业执照直传、法人扫码人脸核身轮询与四要素自动核验、人工复审提交与撤回重提、绑定手机短信二次确认自助解除；管理端跨租户认证检索、1:N 核验流水与证照原件安全预览、人工复审审批与合规撤销工作台。

## 背景

993 企业实名认证（KYB）与通用 COS 直传底座作为纯后端模块已完成交付，未包含前端上传组件、商家端实名认证流程与管理端合规复审工作台。为承接 /api/v1/merchant/files/*、/api/v1/merchant/kyb/* 与 /api/v1/admin/kyb/* 双端能力，补齐商业化与合规门禁最后一环（遵循 lingshu-ui-ux 规范与 @lingshu/ui 组件体系），特单独建项以便后续按序推进。

## 关键决策

- 2026-12-04 Stage 0 对齐：商家端采用「`/settings/kyb` 页面 + 门禁抽屉共用同一 `KybWizard`」，后续 A2UI 通过 `openKybPrompt()` 直接唤起；管理端做完整工作台；上传组件含单/多文件与图片/PDF 预览；一并清理 `KybGateModal` 的 9.9 元/返积分旧文案。
- 2026-12-04 走查打磨与终审定稿：商家端升级宽屏双栏与「认证信息 / 认证流水」双 Tab、状态总览触发进入横向 3 步表单、营业执照原件直显预览与店长温和协作引导；管理端升级独立详情页 `/kyb/:kybId`、列表右侧操作列、双 Tab 单据聚合全生命周期流水与原位 Modal 单据详情；修复 Mock 直传 1 MiB 限制与本地原图预览下载。

## 产物

- PRD（需求与 AC 唯一维护源）：[spec/PRD.md](spec/PRD.md)，状态草稿待评审
- 技术方案：[design/TECH_DESIGN.md](design/TECH_DESIGN.md)，状态草案待评审；审阅版 [design/TECH_DESIGN.html](design/TECH_DESIGN.html)
- 静态原型：[spec/prototype/index.html](spec/prototype/index.html)
- 项目原型基线（首次沉淀）：[../_ui/PROTOTYPE_BASELINE.md](../_ui/PROTOTYPE_BASELINE.md)

## 上下文索引

- [素材索引](context/_INDEX.md)
