# Feature 913 代码评审与复核报告

> 评审对象：Feature 913（线索中心商家端体验与交互全面重构）全量代码变更
> 初审结论：修改后重新审查（1 P0 / 5 P1 / 5 P2）
> 复核结论：**通过（全部 P0-1、P1-1~P1-5、P2-1~P2-5 均已修复并完成全量构建、门禁、单测及本地真机 PG 16 + Redis 7 集成复验）**

## 评审发现与闭环台账

| 编号 | 级别 | 问题摘要 | 修复落位与复核依据 | 状态 |
|---|---|---|---|---|
| P0-1 | P0 | `LeadCenterPage.test.tsx` Mock 使用不存在的枚举值（`EXPLICIT` / `CREDIT_INSUFFICIENT`） | 修正为 `STRONG` / `INSUFFICIENT_CREDITS`，`web-merchant` `typecheck` 全绿 | 已关闭 |
| P1-1 | P1 | Excel 有表头缺列时回退固定下标串列，且硬截断前 10 列 | `lead-excel.domain.ts` 有表头未命中列置 `-1`，宽表读取上限放宽至 30 列，新增缺列与宽表反例单测（5/5 通过） | 已关闭 |
| P1-2 | P1 | 顶部指标卡 / 快捷视角与「更多筛选」存在互斥冲突导致查询返 0 | `useLeadCenterController.ts` 新增互斥切换方法（`selectKpi`/`selectQuickPreset`/`updateStatusFilter` 等）自动清理冲突项，并补前端回归测试 | 已关闭 |
| P1-3 | P1 | 详情非法成交额被静默丢弃；关窗未及时清空明文手机号 | `LeadDetailModal.tsx` 增加成交额前端正数校验与行内 `dealError` 提示；`!open` 时立即 `setRevealedPhone(null)` | 已关闭 |
| P1-4 | P1 | `updateAttributionRule` / `deleteAttributionRule` 缺少多店权限校验 | `lead-management.service.ts` 补齐非 `tenant_owner` 禁改/删全租户或他店规则守卫 | 已关闭 |
| P1-5 | P1 | `web-design-guidelines` 离线审计 3 处 P1 级 a11y 缺陷 | `LeadDetailFollowPanel.tsx` 补 `role="group"`/`aria-label`/`aria-pressed`；`LeadDetailTimeline.tsx` 补 `aria-expanded`；`packages/ui/src/data-table.tsx` 补 `tabIndex={0}`/`onKeyDown`/`focus-visible` 焦点环 | 已关闭 |
| P2-1~P2-5 | P2 | `lead-excel.domain.ts` 超 300 行、列表请求防竞态、未绑门店员工校验口径与测试补强 | `lead-excel.domain.ts` 瘦身至 288 行；`useLeadCenterController.ts` 增递增 `listReqSeqRef`；统一 `(!targetUser.storeId || ...)` 校验；补强前后端单测 | 已关闭 |
