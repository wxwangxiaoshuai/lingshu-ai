# 素材索引 — 971

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|


## 关键发现

- 【定位与依赖】承接 W2-5a（agent-runtime-core-and-sse）已建成的 DSH 多租户宿主内核与流式网关，补齐分级 HITL 跨实例挂起恢复、数据驱动可配置员工/技能/偏好记忆以及全链路回放与治理观测闭环。
- 【HITL 跨实例挂起与行内改稿】弥补 DSH ctx.approval 仅支持同进程内存等待与二元裁决的缺口：tools/pre-execute 拦截 L2/L3 动作 → 落库 hitl_approvals → 吐出 A2UI 审批卡并优雅结束当前 Turn 释放 Worker 并发槽；原生支持 APPROVED / APPROVED_WITH_EDITS（带改稿载荷，自动计算 before/after diff 落库并注入恢复执行）/ REJECTED，由任意可用 agent-worker 实例幂等 resume 续跑；支持 LITE 按次 agent.temp_hire 确认流。
- 【Preset 100% 数据驱动（支持管理端自由新建员工）】去硬编码 Manifest 枷锁，以 agent_presets + agent_preset_versions DB 版本化表为唯一真源（首批 11 位官方员工幂等 Seed 入库），管理端可随时新建、编辑、灰度、回滚数字员工；遵循 DSH 代际保留（Generation），老会话锁定创建时的 presetVersion 不受模板升级影响。
- 【Skill Plane（指令/方法论层）】落库 agent_skills（平台官方 / 行业通用 / 租户私有三层作用域，显式 tenantId + FORCE RLS），实现 DSH ctx.skills 多租户 DB Provider，遵循渐进式披露（Prompt 仅注入目录摘要，模型按需通过 skill 工具加载全文）。
- 【L3 Memory（租户偏好与经营记忆）】明确边界不与 976 @lingshu/kb 重复：落地 MemoryProviderPort + tenant_agent_memories，沉淀品牌语调/禁区偏好、业务习惯、企业/门店轻量画像摘要与渐进授权信任计数（仅无修改连续过审累加 consecutiveApprovedCount）；所有记忆支持来源溯源、人工查看/编辑/禁用/删除与权重衰减，按 Token 预算注入 Context Builder（离线批量自动提炼留给 Wave 4 009）。
- 【观测、回放与应急治理】交付只读 SessionReplayQueryPort（读取 COS 归档 JSONL.zstd 时间轴事件流 + DSH Fork 沙箱复现接口）、4 维观测聚合查询 API（含用户主动中断时机、HITL 改稿率/幅度、无效消耗占比、工具成功率、Prompt Cache 命中率）、管理端紧急 Kill Switch（强停活跃 Run）及 Preset/Skill/Memory 双端/管理端配置 API。

## 开放问题

- HITL 行内改稿（APPROVED_WITH_EDITS）在审批恢复时的参数校验与二次合规复检边界，需在 W2-5b 技术方案中细化状态机与幂等键设计。
- 管理端新建员工与 982 商业化套餐 enabledAgents 配置联动的查询端口对接细节，需在 W2-5b 技术方案中明确只读 Port 边界。
