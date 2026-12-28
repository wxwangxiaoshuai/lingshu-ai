# 测试计划：素材库全量体验与视觉升级（911）

> 关联需求：[PRD.md](../spec/PRD.md)（AC-01 ~ AC-08） | 技术方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md)

## 1. 测试策略

1. **后端真机集成测试（PostgreSQL + Redis）**：验证 `GET /assets?analysis=...`、`POST /assets/batch/edit`（含合规拦截与锚点摘除）、`POST /assets/batch/restore`、`POST /assets/batch/purge`、`POST /assets/trash/empty`、幂等重放、乐观锁冲突、多租户与角色越权拦截，且 `afterAll` 零脏数据残留。
2. **UI 组件与前端页面单测（Vitest + Testing Library）**：覆盖首屏紧凑锚点条与本地记忆、Tab 切换自动清理筛选、缩略图锚点选图与脏状态保护、上传局部跳过与保持 AI 开关意向、详情 `← / →` 翻页与合规一键替换、混合勾选批量 AI 理解过滤、回收站批量清理与 5 秒静默轮询。
3. **门禁与离线审计**：`pnpm check:constraints`（U1–U5、T1–T2）+ `web-design-guidelines` 离线逐行审计 + 类型检查与构建。

## 2. 验收用例矩阵

| 用例 ID | 对应 AC | 场景与步骤 | 预期结果 | 执行层 |
| --- | --- | --- | --- | --- |
| TC-01 | AC-01 | 进入素材库观察锚点区，点「展开大图」并重挂载 | 默认单行紧凑条；展开后写入 `localStorage` 并在重挂载后保持展开 | 前端单测 |
| TC-02 | AC-02 | 选「待 AI 理解」胶囊 + 镜头角色，切至「回收站」 | 列表请求带 `analysis=STORED_ONLY&shotRole=...`；切回收站自动清除 `anchorSlot`/`analysis` | API 真机测试 + 前端单测 |
| TC-03 | AC-03 | 打开锚点管理弹窗，搜索并勾选缩略图，分别点取消/保存 | 候选列表带缩略图实时过滤，取消不提交，保存提交最新排序与主视觉 | 前端单测 |
| TC-04 | AC-04 | 拖入 2 合法 + 1 超限文件；开启 AI 理解后再追加 1 合法文件 | 合法文件入队且无误导绿勾，超限文件单独列明；追加后 AI 理解开关保持开启并刷新报价 | 前端单测 |
| TC-05 | AC-05 | 打开违规素材详情，按 `→` 翻页，切回后改镜头角色、加标签、点「一键采纳替换」并保存 | 连续翻页正常；未修改时保存禁用；一键替换更新字段并成功 `PATCH` 含 `shotRole` 与去重 `tags` | 前端单测 + API 真机测试 |
| TC-06 | AC-06 | 画廊含 `PROCESSING` 素材停留 5s；混合勾选 1 `READY` + 2 `STORED_ONLY` | 5s 静默刷新不丢勾选态；批量条保留「批量 AI 理解（2 项待处理）」且仅提交 2 项 | 前端单测 |
| TC-07 | AC-07 | 批量追加正常/敏感标签、改镜头角色/门店；回收站批量恢复/彻底清除/一键清空；`store_operator` 越权调用 | 敏感标签触发 `BLOCKED` 与锚点摘除；回收站批量清理释放文件并更新计数；越权返回 403 | API 真机 PG+Redis 集成测试 |
| TC-08 | AC-08 | 执行 `pnpm check:constraints` 与 `web-design-guidelines` 离线审计 | 门禁全绿，a11y P0/P1 清零 | 命令行 + 离线审计 |
