# 素材索引 — 972

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|


## 关键发现

- 【DSH 底层集成已拍板】精选 deepseek-harness 纯净 Headless Core + Seam 包（cordis、dsh-scope、dsh-session、dsh-session-persistence、dsh-session-projection、dsh-system-prompt、dsh-tools、dsh-agent、dsh-agent-loop、dsh-llm、dsh-tool-executor-native、dsh-guard、dsh-compaction、dsh-session-checkpoint-policy、dsh-token-meter 等），完全不引入本地 fs-local/shell/terminal/sandbox-local/llm-deepseek 包。
- 【多租户并发与隔离架构】通过 DSH dsh-scope（agentCtx）实现单进程内多租户会话隔离；apps/api（SSE 网关）与 apps/agent-worker（无状态 DSH 执行宿主）独立水平扩缩容，经内网 LB + Redis Stream 解耦；同 Session 采用 Redis 分布式写锁（Watchdog）保证单写者；租户级采用 Redis 并发信号量按套餐 cloudConcurrencyLimit 限流防吵闹邻居。
- 【计费与预算策略】每步 LLM 调用走 @lingshu/model-runtime（979）自身 Hold/Commit/Release 精确结算与容灾；Agent Run 层维护累计积分预算上限（maxRunCredits）与汇总归因。
- 【能力分层（Tool Plane vs Skill Plane）】对外统一为能力层，底层正交拆分：Tool Plane（ctx.tools）统一承载原生内部 Tool、外部 MCP 连接器（预留 McpToolProvider）与未来桌面 RPA Tool，统一经过 tools/pre-execute / post-execute 治理管线（RBAC、合规、HITL、超时、Spill 截断、审计）；Skill Plane（ctx.skills）由 W2-5b 承接三层作用域按需加载。
- 【上下文工程（Context Engineering）】实现 Cache-Friendly 5 层前缀装配（平台底线 → Preset/工具/Skill目录 → 租户/门店画像与记忆插槽 → Compaction 压缩历史 → 瞬时尾注）最大化 Prompt Cache 命中率；落地 Token 预算分配器与两级压缩（微观 Tool Result Spill + 宏观 Rolling Summary Compaction）。
- 【治理与观测（Harness Guard & Metrics）】落地步数上限、预算熔断、重复调用守卫（dsh-guard）、连续工具失败熔断、Spill 防撑爆与脱敏日志；agent_runs 完整沉淀 TurnEndReason、用户主动中止（区分首字前/输出中途/工具中 vs 意外断连）、TTFT、首步反馈延迟、工具成功率/耗时、Cache 命中率与无效消耗占比。
- 【Sandbox 边界】Phase 1~2 约 90% 云端动作为确定性托管工具，W2-5a 不启动重型 Sandbox 容器，但按 DSH Capability Seam 预留标准 SandboxExecutorPort（后续轻量 PTC 可接 isolated-vm/WASM，重型 Python 可接 gVisor/Firecracker）。
- 【W2-6 零返工扩展位】agent_sessions 提前落 parentSessionId/rootSessionId/rootTraceId/handoffId/leadId/spawnSource 字段；支持 DSH seed/inheritedEventCount 与 980 HandoffPacket 初始上下文注入；暴露无头唤醒端口 AgentSessionLauncherPort（支持事件/后台驱动无 SSE 运行）并预留 HandoffBusPort/SubagentPort 插件挂点。

## 开放问题

- 本地联调与 CI 引入 deepseek-harness Headless 包的具体制品策略（私有 npm 源 Verdaccio vs 本地打包 tgz 锁定），需在技术方案中明确落地命令与锁版本规范。
- Redis Stream 帧保留时长（TTL）、MAXLEN 上限及 Last-Event-ID 断线续流超时降级细节，在技术方案中敲定数值与边界。
