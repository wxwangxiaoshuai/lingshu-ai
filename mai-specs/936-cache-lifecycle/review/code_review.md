# Feature 936（P08 缓存生命周期管理）· L4 独立代码评审记录

- **风险分级**：L4（涉及多租户合规降级边界、`BILLING` 计费目录缓存、核心模型路由配置缓存）
- **独立评审配置**：3 位只读 `code-review` 子 Agent 并行评审
  - 评审者 #1（`2608b8da-39a1-4d42-b99d-2e2b02afb0fa`）：业务契约、合规 fail-closed 与向后兼容
  - 评审者 #2（`811e6d52-3cb4-461d-ab64-f2b87100db1e`）：隔离、并发控制、故障恢复与真机清理
  - 评审者 #3（`60a4bdfa-9972-44fc-8a10-b70cfabc2a24`）：架构复用、静态门禁 C3 与测试可信度

---

## 第一轮评审意见汇总与修复处置

| 来源 | 级别 | 问题摘要 | 处置状态 |
|---|---|---|---|
| 评审者 #1 | **通过** | 无 P0；附 P1 待核实项（`drainStepSnapshot()` 在 `BUFFER_BEFORE_SEND` 模式下返回 `stepPlainText`，多步工具轮次可能先写 COS checkpoint）与 2 项 P2（`C3` 简写属性、`eventPayloadPatches` 仅清空 `text`） | `C3` 简写属性已修复；COS checkpoint 原文隔离已核实记录为后续增强提醒（PG `agent_events` 已清空） |
| 评审者 #2 | **P1-1** | `opts.load` 同步抛错时 `record` 永久滞留 `inflight` | **已修复**：先 `inflight.set` 再 `Promise.resolve().then(() => opts.load(...))` 启动，并补单测 |
| 评审者 #2 | **P1-2** | 全局 `invalidationEpoch` 跨租户失效放大 | **已修复**：改为按键 `keyEpochs` + `readingKeys` + `globalClearEpoch`，`invalidateMatching(tenantA)` 不再影响 `tenantB`，并补单测 |
| 评审者 #2 | **P1-3** | Redis 版本 Key 丢失/归零导致 `compareVersion < 0` 锁死活跃租户旧快照 | **已说明**：明确 Redis 版本 Key 持久化/防逐出部署前提，并列为运维注意事项 |
| 评审者 #2 | **P1-4** | 真机集成测试 `afterAll` 清理未解耦、`restoreKey` 未区分 `pttlMs === 0 / -2` | **已修复**：PG / 租户 Redis / 平台 Key 各自独立 `try/catch`，`restoreKey` 对 `pttlMs === 0 / -2` 显式 `DEL` |
| 评审者 #3 | **P1-1** | `C3` 敏感度红线漏报变量别名、下标访问、`Object.assign`、`as const` 与简写属性 | **已修复**：抽离 `scripts/constraints/cache-rules.mjs` 全面覆盖上述 AST 形态并补精确子标识反例测试 |
| 评审者 #3 | **P1-2** | `C3` 无界 `Map` 检测漏报箭头函数/函数表达式工厂、`class constructor` 及 `make*`/`build*` | **已修复**：已全部纳入 `isPersistentMapScope` 并补反例测试 |
| 评审者 #3 | **P2** | 补强 `AUTH`、`patchesRecorded.length === 2`、`redis.incr` 失败等单测断言，拆分 `C3` 独立模块 | **已修复** |

---

## 第二轮复评结果（3/3 全部通过）

- **评审者 #1（业务契约与回归）**：**通过**（首轮无 P0 阻断；`BUFFER_BEFORE_SEND` 模式下 `drainStepSnapshot()` 返还草稿文本导致多步工具轮次 COS checkpoint 潜在残留已记录为后续增强提醒）
- **评审者 #2（隔离、并发与恢复）**：**通过**（P1-1 `inflight` 同步抛错防护、P1-2 按键 `keyEpochs`/`readingKeys` 隔离、P1-4 真机 `afterAll` 独立清理与 `pttlMs` 边界全部闭环；`keyEpochs` 裁剪顺手补齐 `!readingKeys.has(k)`）
- **评审者 #3（架构门禁与测试可信度）**：**通过**（P1-1/P1-2 `C3` 独立模块 `scripts/constraints/cache-rules.mjs` 与全部绕过变体拦截、P2 精确子标识与单测断言全部闭环）
