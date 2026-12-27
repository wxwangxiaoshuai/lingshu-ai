# 业务测试计划：916 管理端 Agent 观测与回放全面重构

[返回需求简报](../BRIEF.md)

## 范围与依据

依据 [PRD](../spec/PRD.md)（AC-01 ~ AC-05）与 [技术方案](../design/TECH_DESIGN.md)，覆盖后端查询与投影补强（`toolCallId`、`toolName`、`hasActiveRun`、`hasError`）、前端三 Tab 重构（运行大盘可视化与双榜下钻、会话列表与对话流还原排障台、按租户名称搜索熔断）、权限隔离与本地测试脏数据清理。

## 已有测试覆盖

| 需求 / 业务行为 | 已有测试或入口 | 覆盖范围及结果依据 | 仍需补验的部分 |
|---|---|---|---|
| 管理端 Agent 观测前端基础渲染 | `apps/web-admin/src/pages/agent-observability/admin-agent-observability.test.tsx` | 仅覆盖旧版 2 Tab 基础渲染 | 需升级覆盖 3 Tab、顶部熔断条、趋势图、双榜下钻、URL 持久化、对话流还原与步骤联动、Combobox 租户熔断及只读权限 |
| 管理端 Agent 运维与观测后端集成 | `apps/api/src/modules/agent/` 相关集成测试 | 已有基础查询与回放测试 | 需新增真机 PG+Redis 集成测试验证 `toolName` + `hasError`（含 `NEEDS_RECONCILE` / 兜底成功徽章一致）、`hasActiveRun` 及 `toolCallId` 透出 |

## 待验业务用例

### TC-01：三 Tab 导航与顶部常驻熔断警示条
- 关联需求：AC-01（FR-01, FR-08）
- 操作步骤：打开 `/agent-observability`，存在生效熔断时依次切换「运行大盘」「会话回放与排障」「熔断与管控」，点击警示条「前往管控」按钮；并验证旧链接 `?tab=monitoring` / `?tab=replay` 兼容。
- 预期结果：URL `tab` 参数同步；任意 Tab 顶部展示生效熔断警示条；旧链接正常落位。
- 验证方式：前端组件测试（Vitest）。

### TC-02：运行大盘可视化与员工/工具双榜下钻
- 关联需求：AC-02（FR-02, FR-03, FR-09）
- 操作步骤：在「运行大盘」切换 24h/7d/30d 与 4 组趋势图指标；检查异常员工榜与异常工具榜排版；分别点击员工榜和工具榜的「异常会话」。
- 预期结果：护航条与趋势图正确呈现；主副行纵向分行无粘连无截断；工具榜下钻携带 `toolName` + 异常筛选并命中含 `FAILED`/`NEEDS_RECONCILE` 的会话，列表徽章显示异常而非「正常」。
- 验证方式：后端真机 PG+Redis 集成测试 + 前端组件测试。

### TC-03：会话列表筛选、URL 直达与默认对话流还原
- 关联需求：AC-03（FR-04, FR-05, FR-06, FR-07）
- 操作步骤：在会话列表使用「运行中」「含异常」「工具胶囊」筛选并点击「查看回放」；校验 URL 写入 `sessionId` & `tenantId`；在默认「对话流还原」点击工具调用胶囊联动右侧步骤体检；切换「执行时间线」查看耗时条与 Handoff；在「沙箱复现」验证 `dryRunIntercepts` 与 `evidenceDiffs` 展示。
- 预期结果：直接携带 `sessionId` & `tenantId` 渲染可独立加载详情；对话流清晰还原用户/AI/工具/审批/报错；点击同 Turn 重复工具按 `toolCallId` 精确选中对应步骤；审批人显示中文角色无裸 ID。
- 验证方式：前端组件测试 + 纯函数单测。

### TC-04：按租户名称搜索熔断与只读权限隔离
- 关联需求：AC-04（FR-08, BR-01, BR-03）
- 操作步骤：管理权限管理员在「熔断与管控」切换为「按企业租户熔断」，在 `Combobox` 输入租户名搜索并选择，填原因与 TTL 确认开启后解除；再以无 `admin.agent.manage` 权限的只读管理员访问同页。
- 预期结果：全程无需手输裸 ID，选定租户后二次搜索不丢回显；只读管理员无法看到/触发任何写操作。
- 验证方式：前端组件测试。

### TC-05：本地脏数据清理与工程/UI 门禁
- 关联需求：AC-05（FR-10, BR-04, NFR-01）
- 操作步骤：清理本地 PG 中 `test_closure_*` 残留记录；运行 `pnpm check:constraints`、受影响包 `tsc --noEmit`、前后端单测与真机 PG+Redis 集成测试，并执行 `web-design-guidelines` 离线逐行审计。
- 预期结果：本地库 `test_closure_*` 清零且无误伤；静态门禁、编译、测试全绿，真机测试零残留；a11y 审计 P0/P1 清零。
- 验证方式：命令行输出与代码评审记录。
