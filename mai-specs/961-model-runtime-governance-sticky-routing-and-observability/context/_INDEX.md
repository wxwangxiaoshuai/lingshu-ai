# 素材索引 — 961

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|


## 关键发现

- 承接前序模型底座与全模态联动，聚焦 Runtime 高阶治理、成本护航与精细化观测闭环。
- Session Sticky Routing（会话粘滞路由）：在 ModelTarget 扩展可选 affinityKey（如 sessionId），同一会话在主候选健康且未触发升档时粘滞同一模型通道，最大化多轮 Agent 的 Prompt Cache 命中率并降低 TTFT 与输入成本。
- 精细观测大盘升级（充分复用现有 model_invocation_logs 的 ttft_ms / input_cached_tokens / cache_write_tokens / reasoning_tokens / fallback_trace_json / json_repair_level）：按模型与策略聚合 TTFT（P50/P95）、TPOT（tokens/s）、Prompt Cache 命中率与成本节省估算、auto_tier 升档占比与容灾切备占比、JSON 修复率等软故障指标。
- 上游模型漂移巡检告警：渠道定期/手动刷新 /models 时比对本地已挂载资产，发现上游已下线或能力漂移模型时，穿透标黄所有关联路由策略并汇总到管理端就绪度/告警栏。
- 轻量灰度分流（Canary）：支持在路由策略中配置小比例流量灰度新模型，并在观测大盘对比主链与灰度模型的延迟、报错率、缓存命中率与单位成本。

## 开放问题

- 依赖前序两个 Feature（统一厂商多能力发现与策略强一致契约、全模态能力自省与工作台联动）完成后推进。
- Canary 灰度分流是否需要支持按指定测试租户白名单灰度（配合百分比分流），需在 PRD/设计阶段确认。
- 上游漂移巡检的守护任务频次与管理端告警收敛交互（避免打扰运营）需在设计阶段明确。
