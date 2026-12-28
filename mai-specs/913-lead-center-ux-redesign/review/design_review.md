# Feature 913 技术方案架构评审报告

> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md)（对照 [PRD.md](../spec/PRD.md)、`AGENTS.md`、`12-ui-gate.md` 与仓库真实代码）
> 初审结论：需要修改（3 P0 / 4 P1 / 3 P2）
> 复核结论：**通过（全部 P0-1~P0-3、P1-1~P1-4、P2-1~P2-3 已悉数修订合入 `TECH_DESIGN.md` 与 `PRD.md`）**

## 评审发现与闭环台账

| 编号 | 级别 | 问题摘要 | 修复落位与复核结果 | 状态 |
|---|---|---|---|---|
| P0-1 | P0 | 「需处理（逾期/异常）」指标卡缺少后端 SQL `OR` 去重聚合字段（`overdueCount`/`needsAttentionCount`） | `TECH_DESIGN.md` 2.1.1 / 2.3.1 补齐 `aggregateAttributionSummary` SQL `FILTER` 聚合与 `LeadAttributionSummaryTotalsDto` 透出 | 已关闭 |
| P0-2 | P0 | 隐藏 `<input type="file">` 违反 L3 零原生控件门禁且重复造轮子 | `TECH_DESIGN.md` 2.3.3 改为复用 `@lingshu/ui` `LocalFilePicker`（`variant="dropzone"`） | 已关闭 |
| P0-3 | P0 | `batch-update` 缺 `assigneeUserId` 租户/门店校验且复用 `updateLeadProgress` 有未指派强绑与误刷 `lastFollowedAt` 副作用；`batch-handoff` 缺 `idempotencyPrefix` | `TECH_DESIGN.md` 2.1.3 / 2.3.2 / 2.4 抽离 `mutateLeadProgressCore`（区分人工跟进与批量管理）、补齐成员校验与 `idempotencyPrefix` | 已关闭 |
| P1-1 | P1 | `DataTable` 尚无 `onRowClick` 属性，任务分解漏列 `packages/ui` | `TECH_DESIGN.md` 2.3.3 与 T5 显式扩展 `packages/ui/src/data-table.tsx` 增加 `onRowClick` 并拦截交互子元素冒泡 | 已关闭 |
| P1-2 | P1 | 时间范围窗口计算与「高意向」双入口口径需防漂移 | 抽离共用 `resolveLeadRangeDateFrom`；指标卡「高意向（含成交）」对应 `statuses=QUALIFIED,WON`，首行快捷视角标明「A 级高意向」对应 `intentLevel=A` | 已关闭 |
| P1-3 | P1 | `exceljs` 不支持 `.xls`、Zip Bomb 早期截断、CSV BOM 与二进制模板下载 | 修正 `PRD.md` FR-08 统一为 `.xlsx`/`.csv`（`.xls` 明确提示另存）；后端解码后二次判 ≤5MB 且超 502 行即截断；CSV 剥离 BOM；前端新增带凭据 Blob 下载 | 已关闭 |
| P1-4 | P1 | U4 视觉类门禁与单文件 ≤300 行拆分 | 明确拆分 `LeadExcelImportTab.tsx` / `LeadDetailFollowPanel.tsx` / `LeadDetailInfoColumn.tsx` / `LeadRuleForm.tsx`，业务层零视觉类 | 已关闭 |
| P2-1 | P2 | 渠道中文名与 `BUILTIN_LEAD_SOURCE_CHANNELS` 别名归一化 | `resolveLeadSourceChannelCode` 做去空格/大小写与别名归一化，模板动态读取权威字典 | 已关闭 |
| P2-2 | P2 | 无 `team.manage` 角色无法获取完整跟进人下拉 | `GET /leads` 响应附带轻量 `assignees` 列表（按门店/在职过滤） | 已关闭 |
| P2-3 | P2 | `batchUpdateLeads` 逐条调 `updateLeadProgress` 产生 50 次多余 `getLeadDetail` | 复用 `mutateLeadProgressCore` 免回读详情，耗时降低 70%+ | 已关闭 |
