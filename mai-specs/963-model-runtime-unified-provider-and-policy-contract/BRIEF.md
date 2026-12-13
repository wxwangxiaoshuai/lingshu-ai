# 963: 统一厂商多能力发现与路由策略强一致契约

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | 汪小帅 |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/db,packages/model-runtime,apps/api,apps/web-admin |

## 一句话描述

重构模型渠道为一厂商多能力统一配置，升级能力模型v2（多模态输入与三态思考控制）、四层保鲜自动发现与一键真实能力探针，并建立路由策略强一致性契约（含auto_tier分档强一致、原生/桥接双轨模态契约与管理端防呆配置体验）。

## 背景

当前model-runtime存在同厂商需重复建多渠道、/models发现丢弃元数据且静态规则易过时、策略链无能力强一致校验及驱动层未透传思考开关与音视频报文等问题，亟需在底座与管理端一次打牢能力契约真源。

## 关键决策

- **全库清零重构无历史兼容**：963 不保留旧单能力拆分渠道字段、旧跨渠道密钥复用参数（`reuseCredentialFromProviderId`）及旧拆分向导代码，彻底清理技术债，全库清零重建并升级默认 Seed。
- **L3 真实能力微探针仅人工按需触发**：拉取 `/models` 列表绝不自动发起探针；仅在运营手动点击单条或批量探针时执行，`PLATFORM_TENANT_ID` + `COST_ONLY` 记平台成本审计，不扣商家积分。
- **资产变更反向保护双路径**：编辑能力或停用模型若破坏任意启用策略契约、导致策略链变空，或停用被 `BRIDGE` 绑定的辅助策略，一律严格拦截并列出受影响策略直达链接；若停用的模型仅为备选节点且移出后各链仍完整，允许显式勾选「同时从受影响策略移出并停用」原子执行并记双侧审计。
- **策略级三档深度思考契约**：`off`（关闭，仅允许 `none/toggleable`）、`user_controlled`（用户可控，需全链 `toggleable` 或 `auto_tier` 下 `fast` 承担关闭态、`pro` 承担开启态）、`always_on`（强制开启，需 `always_on/toggleable`）。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD，唯一需求与 AC 维护源）](spec/PRD.md)
- [管理端高保真交互原型](spec/prototype/index.html)
- [技术设计方案（TECH_DESIGN）](design/TECH_DESIGN.md)
- [供评审代码设计附录（CODE_DESIGN）](design/CODE_DESIGN.md)
- [技术方案图解审阅版 HTML](design/TECH_DESIGN.html)
