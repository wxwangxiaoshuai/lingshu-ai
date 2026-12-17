# 技术债防复发案例

按变更触发条件只读相关行的规则与案例。案例取自 2026-12-17 全仓深审第二版，编号对应报告，均为静态风险及回归目标，未认定线上事故或已修复。涉及多个条件时取并集。

|变更触发|规则|反例与回归|编号|
|---|---|---|---|
|队列、租约、并发副作用、跨进程重试|[06](../rules/06-distributed-consistency.md)|[分布式一致性](distributed-consistency.md)|D3, D11, D14, D17|
|批处理、定时任务、列表、统计、索引与缓存容量|[07](../rules/07-data-scale-performance.md)|[数据规模与性能](data-scale-performance.md)|D8, D9, D19, D20, D21, D26|
|登录退出、租户与门店切换、权限变动、长连接、授权|[08](../rules/08-context-lifecycle.md)|[上下文生命周期](context-lifecycle.md)|D6, D7, D15, D16, D23|
|审批、计费、外部调用、异步发布与补偿|[09](../rules/09-state-machine-recovery.md)|[状态机与异常恢复](state-machine-recovery.md)|D1, D10, D12, D18|
|测试设计、夹具、验证脚本、CI 与验收|[10](../rules/10-testing-reliability.md)|[测试可靠性](testing-reliability.md)|D4, D13, D25|
|跨端 DTO、领域决策、共享交互与数据访问边界|[11](../rules/11-contract-reuse.md)|[契约与业务能力复用](contract-reuse.md)|D2, D5, D22, D24, D27|

复查时按编号回到最新实现核对反例。确认重要缺陷后，把可复现条件加入对应测试或门禁，记录验证入口。仅有规则或示例不能作为修复证据。
