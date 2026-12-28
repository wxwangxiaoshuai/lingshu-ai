# 线索中心体验与交互全面重构 测试计划（Feature 913）

> 有效需求来源：[PRD](../spec/PRD.md)（AC-01~AC-08） | 技术方案：[TECH_DESIGN](../design/TECH_DESIGN.md) | 架构评审：[design_review](../review/design_review.md)

## 1. 验收测试矩阵

| 用例 ID | 关联 AC | 层级 | 场景与输入 | 预期结果与断言 |
|---|---|---|---|---|
| TC-01 | AC-01, BR-01 | 后端真机 PG 集成 | 构造 3 条线索（近 7 天逾期、近 7 天降级且逾期、30 天外成交） | `GET /leads/summary?range=7d` 返回 `totalCount=2`、`overdueCount=2`、`needsAttentionCount=2`（去重不双算）；`GET /leads?range=7d&needsAttentionOnly=true` 返回 2 条，与指标卡完全一致 |
| TC-02 | AC-02, AC-03 | 前端组件测试 | 切换 5 项快捷视角（全部/待跟进/已逾期/A 级高意向/我的线索）、搜索防抖、展开更多筛选 | 仅首次加载展示骨架屏；后续筛选/搜索不闪白且不重复请求 `/leads/summary`；点击整行打开详情弹窗，点击 Checkbox 与操作按钮不误触行点击 |
| TC-03 | AC-04, BR-03 | 前端组件 + 后端真机 PG | 打开详情 `xl` 双栏弹窗：查看明文手机号后一键复制、AI 破冰直接可见一键复制、右栏修改意向 A 级 + 指派跟进人 + 点「明天 10:00」保存 | 未修改时保存禁用；修改未保存点关闭弹 `AlertDialog` 拦截；保存后后端正确更新 `intentLevel`、`assigneeUserId`、`nextFollowUpAt` |
| TC-04 | AC-05, BR-02, BR-05 | 后端真机 PG+Redis 集成 | 批量更新 2 条本租户线索 + 1 条他租户/不存在 ID；批量指派非法 `assigneeUserId`；批量仅改状态验证未指派线索不被强绑；同 `idempotencyPrefix` 重放 `batch-handoff` | 越权/不存在 ID 记入 `failedItems` 不影响合法项；非法跟进人返回 400；批量仅改状态不覆盖 `assigneeUserId` 且不误刷 `lastFollowedAt`；重放幂等不重复创建交接 |
| TC-05 | AC-06, BR-04, NFR-02 | 后端单测 + 真机 PG 集成 | 下载 `.xlsx` 模板；解析含中文渠道名、有效行、缺联系方式错误行、公式单元格的 `.xlsx` 与带 BOM `.csv`；反例：`.xls`、>5MB、>500 行、损坏二进制 | 模板可被 `exceljs` 正常解析；中文渠道名正确映射；错误行标错且确认导入仅写有效行且 `autoHandoff=false`；全部反例返回 400 可读中文提示 |
| TC-06 | AC-07, AC-08 | 前端组件测试 | 渠道复盘切换 `groupBy`（渠道/意图/来源内容/门店）并点击流失原因下钻；归因规则原位编辑保存；只读角色（无 `lead.follow`/`lead.handoff`）访问页面 | 复盘切换重拉对应维度，点击流失原因关闭弹窗并筛出 `LOST`；规则编辑调用 `PATCH`；只读角色隐藏全部写按钮与右栏保存 |
| TC-07 | NFR-03, NFR-04 | 静态门禁 + 离线审计 | 运行 `pnpm check:constraints`、受影响包 `typecheck`/`build`、`web-design-guidelines` 离线逐行审计 | 门禁全绿（含 U1~U8、T1~T2），P0/P1 a11y 缺陷清零，零数据库 DDL 变更，本地真机 PG/Redis 测试数据零残留 |
