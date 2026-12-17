# 947: AI 总管家全域系统写操作包与租户经营画像记忆

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 2026-12-17 |
| 涉及子系统 | packages/shared, packages/db, packages/core-domains, packages/agent-runtime, packages/ui, apps/api, apps/agent-worker, apps/web-merchant, apps/web-admin |

## 一句话描述

【AI总管家 Phase 2 · 承接 948】基于 SystemCapabilityPack 底座批量装入商家端剩余核心系统写操作能力包（门店与团队、数字员工/技能/连接器配置、合规黑白名单与触达时段），并升级双层记忆（租户经营画像 + 个人偏好）透传全部子 Agent。

## 背景

承接 948 沉淀的插件化系统能力底座，本需求补齐商家端高频业务配置域的对话式操作闭环，同时解决多轮对话与多员工协同中反复交代门店行业、产品、客单价与品牌调性的问题，让总管家及所有专家员工共享租户经营画像。

## 关键决策

- **双层记忆结构与作用域**：升级为「6 维结构化经营画像（品牌通用 `TENANT` + 多店覆写 `STORE`）」+「团队规范/禁忌（`TENANT`/`STORE`）」+「个人工作偏好（新增 `USER` 作用域，仅对本人会话及委派子 Agent 生效）」。
- **对话写入分层确认**：租户/门店经营画像变动走 L2 原位确认卡（支持勾选与行内微调）；个人偏好走 L1 静默写入 + 轻量「已记住 · 一键撤销」提示条。
- **`sys_store_team` 边界**：纳入直接创建成员（L2，系统生成初始密码并短信下发）与重置成员密码（L3，强制下线并短信发新密码），全程零明文密码；冻结门店、停用成员、变更成员角色走 L3 强审批；物理删除门店引导去 `/settings/stores`。
- **`sys_compliance` 边界**：覆盖企业黑名单（含批量增词）、东八区触达时段、即时合规检测，以及对话附带资质图片时提交企业白名单（无附件引导上传或跳转 `/settings/compliance`）。
- **`sys_agent_ops` 边界**：覆盖数字员工知识库绑定、租户私有技能管理（删除 L3 前置引用检查）、官方 OAuth 连接器对话流原位授权；API Key 与自定义连接器编排严禁对话收集密钥，引导去 `/settings/connectors`。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD）](spec/PRD.md)（有效需求与 AC 唯一维护源）
- [高保真交互原型](spec/prototype/index.html)
- [技术方案（TECH_DESIGN）](design/TECH_DESIGN.md)（[HTML 审阅版](design/TECH_DESIGN.html) · [代码设计附录](design/CODE_DESIGN.md)）
- [方案评审报告](review/design_review.md) · [代码评审报告](review/code_review.md)（Round 2 复评通过）
