# Feature 936（P08 缓存生命周期管理）· L4 独立方案评审记录

- **风险分级**：L4（涉及多租户合规降级边界、`BILLING` 计费目录缓存、核心模型路由配置缓存）
- **独立评审配置**：3 位只读 `architecture-review` 子 Agent 并行评审
  - 评审者 #1（`33405c1e-b819-4f11-80ef-9385660e35d2`）：业务契约与回归
  - 评审者 #2（`aa66031a-49bd-43c0-8a38-eab24b640ff3`）：隔离、并发与恢复
  - 评审者 #3（`21efd79b-b059-4215-b24e-8b9a363c30f5`）：架构复用、性能与门禁可信度

---

## 第一轮评审意见汇总与修订处置（v1 → v2）

| 来源 | 级别 | 问题摘要 | 处置状态（v2） |
|---|---|---|---|
| 评审者 #1 | **P0** | `engine.ts` `BUFFER_BEFORE_SEND` 模式下 `COMPLIANCE_UNAVAILABLE` 抛出跳过 `eventPayloadPatches`，导致未过合规原文残留 PG `agent_events` | **已闭环**：§4.2 纳入 `engine.ts` `catch` 分支同步清空内存并下发 `eventPayloadPatches` 补丁 |
| 评审者 #2 | **P0** | `readVersion()` 乱序返回导致旧版本反杀在途新版本并倒退覆写缓存 | **已闭环**：§3.2 新增 `compareVersion` 单调版本比较保护，拒绝旧版本标 `stale` 或回退 |
| 评审者 #2 | **P0** | `clear()`/`invalidate*()` 跨 `await readVersion()` TOCTOU 竞态；`bump*Version` 未先清本机且缺超时 | **已闭环**：§3.2 新增 `invalidationEpoch` 并在 `await` 后读本地；§4.1 改为先同步清本机再 `withRedisTimeout(incr)` |
| 评审者 #3 | **P0** | `C3` 粗粒度禁 `new Map` 会误报 `config-cache.ts` `loadFromDb()` 的 3 个局部构建 `Map`；仅检显式 `sensitivity` 会被 spread 覆写绕过 | **已闭环**：§5 精确限定 AST 作用域（顶层/工厂体/类属性）放行嵌套函数，且覆盖 `SpreadAssignment` 与全仓 `*cache*`/`*snapshot*` 生产文件 |
| 评审者 #1 | **P1** | `tool-plane.ts` 将 `COMPLIANCE_UNAVAILABLE` (503) 压平为 `TOOL_EXECUTION_FAILED` 且丢失 `retryable` | **已闭环**：§4.2 纳入 `executeTool`/`executeApprovedTool` 显式透传 |
| 评审者 #1/#2/#3 | **P1** | `bump*Version` 缺 `withRedisTimeout`、`readVersion` 超时包装归属、`capability-introspector` 缺 `logger`/`getStats`、`config-cache` 降级固定版本号、`degraded:refresh` 反杀健康单飞、`loadStartedAtMs` 时间基准、`withRedisTimeout` 防 `unhandledRejection`、先判 TTL 与 `readVersion === undefined` 分支、真机故障注入与平台 Key 还原清理 | **全部闭环**：已逐项补入 TECH_DESIGN v2 §2、§3、§4、§6 |
| 评审者 #1/#2/#3 | **P2** | 新增方法可选兼容、哨兵 `__default__`、`maxEntries=1` 淘汰边界、导出清单与规则同步 | **全部闭环**：已补入 TECH_DESIGN v2 |

---

## 第二轮复评结果（3/3 全部通过）

- **评审者 #1（业务契约与回归）**：**通过**（P0-1、P1-1~P1-4、P2-1/2 全部闭环；实施提醒：`engine.ts` 清空补丁 `commitMilestone` 需 `.catch` 记日志避免掩盖原 `COMPLIANCE_UNAVAILABLE`）
- **评审者 #2（隔离、并发与恢复）**：**通过**（P0-1、P0-2、P1-1~P1-3、P2-1/2 全部闭环；实施提醒：复合版本偏序不可比时返回正数安全回源；`invalidationEpoch` 二次仍变时走 `degraded:refresh`）
- **评审者 #3（架构复用、性能与门禁可信度）**：**通过**（P0、P1、P2 全部闭环；实施提醒：合规真机 PG+Redis 集成测试放 `apps/api/test/` 保持 `@lingshu/compliance` 零 DB 依赖）
