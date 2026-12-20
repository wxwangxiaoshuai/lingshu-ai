# 数据规模与性能（07）

触发范围为批处理、定时任务、列表、统计、索引与缓存容量。

- 明确数据集、终止条件和成功判据。全量职责必须证明最终遍历，使用稳定唯一排序与游标或可证明的状态推进，记录失败并允许重入。禁止每轮只读相同首批再过滤已处理记录。明确只展示最近 N 条时允许固定上限。
- 复用 shared 的 CursorResult / PagedResult 和 db 的租户查询工具。按需批量取键，禁止把第一页当完整目录。集合 I/O 先批量，确需逐项时说明上限、顺序及并发预算。按 02 检查逻辑外键索引与典型查询计划。
- 统计值必须对应定义的数据集。重建、替换、删除和重放都要处理净变化。派生缓存须限定容量、最长陈旧时间与失效策略，不得把本地缓存作为业务状态真源。
- 跨请求进程内缓存必须复用 `@lingshu/shared` 的 `CacheLifecyclePolicy` / `DEFAULT_CACHE_POLICIES` 与 `@lingshu/redis` 的 `createManagedVersionedCache` / `withRedisTimeout`，按敏感度分层声明：`BILLING` 与 `AUTH` 严禁进程内缓存及陈旧宽限（`maxEntries = 0` 且 `maxStaleMs = 0`）；`COMPLIANCE` 超出陈旧宽限期强制回源，无法确认合规时必须 fail-closed 抛 `COMPLIANCE_UNAVAILABLE` (503)；受静态门禁 `C3` 约束。

验证时选取[对应反例与断言](../engineering-cases/data-scale-performance.md)，记录实际结果或缺口。
