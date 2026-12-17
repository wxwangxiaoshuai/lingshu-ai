# 灵枢 SDD 治理入口

本项目启用[风险分级与独立评审](../skills/my-create-feature/references/risk-review.md)。原有 Stage 0、授权边界、SDD 阶段、UI 设计稿及双 UI 门禁均保留。仅审计时查复发案例，不发起交付流程。

- 先按宪章路由 01–05，再从[案例索引](../engineering-cases/index.md)选命中的 06–11 和案例，不通读全部。对核心 AC 记录不变量、反例、责任模块、验证及剩余缺口，复用现有产物。
- 主编排者按风险契约派发只读独立评审，方案优先使用 architecture-review，代码优先使用 code-review，分配不同职责。L1 自检，L2/L3/L4 分别需 1/2/3 位。不能派发时保留缺口，未获独立意见不得宣称通过。仅修复重要缺陷时也须给出防复发测试。
- 执行 `pnpm check:constraints`。合并前可设置 `GOVERNANCE_BASE_SHA` 为目标分支共同基点。T3/T4 检查直接事务断言及仓储可选参数，S1/S2 检查整库清理及命名替身，Q2 检查延迟键递归拼接。历史签名按文件、作用域、操作限额，清除后收紧，禁止给新增违规涨预算。P1/P2、B1/B2、R1、C1/C2、Q1 是启发式提示，评审逐条核对，注明防护或补验。无提示不能替代语义检查。真实中间件与清理要求按宪章执行。
- UI 涉及 PRD、设计或评审时按宪章读 lingshu-ui-ux 和 V4 设计稿。实现与代码评审同时执行 web-design-guidelines 离线 command.md 审计并给出 file:line。风险级别不减免。

## 仅维护 SDD 资产时读取

分发源为 [wxwangxiaoshuai/my-ai-infra 的 codex/sdd-governance 分支](https://github.com/wxwangxiaoshuai/my-ai-infra/tree/6a7039c1d1759da0b1207893357beafa6536994c)，当前基线 6a7039c，已含上游 d05f718 和 OpenSpec 260c195。先备份本地资产与旧版分发基线，在分叉合并 shanggqm/main 并验证 OpenSpec、风险契约、安装包。可隔离安装 npm 最新稳定版作对照，勿用上游发行包覆盖分叉。以已验证分叉的 bin/my-ai-infra.mjs 为下列 mai 入口。

依次执行 `mai plan --project . --conflict merge`、`mai sync --project . --conflict merge --yes`。对照旧版、本地和新候选做三方核对，保留五份项目 UI 段落与项目模板。禁止 replace。执行 `mai doctor --project .` 和项目门禁，核查分发正文、链接和本地差异，doctor 健康不等同语义合并。
