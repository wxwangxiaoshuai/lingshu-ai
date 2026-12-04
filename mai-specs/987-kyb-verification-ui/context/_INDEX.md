# 素材索引 — 987

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|
| ../../993-kyb-enterprise-verification/spec/PRD.md | 上游 PRD | 993 | 双端接口、状态机、错误码与 COPY-01~06 | 2026-12-04 | — |

## 关键发现

- 商家端 `/settings/kyb`、管理端 `/kyb` 路由占位已存在，无真实页面。
- `apps/web-merchant/src/components/KybGateModal.tsx` 仍含 9.9 元/返 50 积分旧文案，与 993 冲突，已纳入 CHG-01。
- `packages/ui` 无上传组件；二维码经 `CashierQrStage` 展示，生成方式沿用收银台。

## 开放问题

无。2026-12-04 评审已关闭：列表用单据字段与分页 total；门禁的能力名与原任务由触发方传入。
