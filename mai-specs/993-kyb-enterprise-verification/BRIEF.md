# 993: 企业实名认证（KYB）与通用 COS 直传底座

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | 汪小帅 |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/db,apps/api |

## 一句话描述

拆分自原规划 002，建立独立的企业实名认证业务域（tenants.kyb_status 并行状态、kyb_verifications 单租户唯一与全局已认证信用代码唯一、阿里云四要素 V2 与腾讯慧眼 mock/prod 双适配器、付费防刷门槛、2 次自动核验 + 人工复审审批、auth-guard requireKyb 改造）以及通用腾讯云 COS 租户隔离直传底座（Presign→Upload→Confirm + cos_files）。

## 背景

商业订阅与企业实名认证已明确正交解耦：KYB 不卡常规商业化与基础业务，仅在合规强门禁场景校验 tenants.kyb_status=APPROVED，并以 994 支付订单中心的付费记录作为防羊毛党门槛。将 KYB 与其首个依赖基础设施 COS 直传沉淀为独立 Feature，便于后续 005/007/008/010 复用。

## 关键决策

- **模块物理拆分与高内聚边界（2026-12-02）**：留在 993 内一并交付，但物理拆分为两个独立模块——彻底业务无关的**通用对象存储直传中心**（`infra/storage/` + `modules/file/` + `storage_files` 表 + `FileScenePolicyRegistry` + `FileQueryPort` + 孤儿清理任务）与**独立企业实名认证中心**（`infra/kyb/` 双 Port + `modules/kyb/` + `kyb_verifications` / `kyb_verification_attempts` 1:N 双表 + `KybQueryPort`），KYB 仅作为文件中心消费者按 `fileId` 引用。
- **套餐开通温和引导与零积分依赖复审（2026-12-02）**：经 `994` 的 `OrderQueryPort.hasPaidOrder(tenantId, { minPayableAmountMicros: 1 })` 校验任意实付 `> 0` 且 `PAID + SUCCEEDED` 的有效订单解锁 KYB（排除 0 元单与异常单）；未满足时状态接口前置返回 `eligibility.eligible = false` + `action: 'UPGRADE_PLAN'` + 温和业务文案（“开通体验套餐或任意正式版本后，即可开启企业实名认证……”），严禁暴露“未付费/花钱/防刷”等内部术语；2 次自动核验业务失败后免扣分直转人工复审（`MANUAL_REVIEW_PENDING`），零反向依赖 `995` 积分中心；上游 5xx/超时不扣减免费额度。
- **双端撤回/撤销与正交门禁（2026-12-02 / 2026-12-03 评审更新）**：支持商家主理人一键撤回审核中申请（`MANUAL_REVIEW_PENDING → WITHDRAWN`）及自助解除已通过认证（`APPROVED → REVOKED`，必填 `confirmImpact: true` + 主理人绑定手机短信验证码二次校验 `scene: 'kyb_revoke'`、30 天限 1 次、不重置 2 次免费核验额度，解除后释放信用代码占用并可重新发起认证）；同时保留管理端合规撤销能力；`auth-guard.ts` 的 `requireKyb` 彻底改为校验 `tenants.kyb_status === 'APPROVED'`。
- **PRD 深度评审拍板（2026-12-03）**：① 移除主表与 `tenants.kyb_status` 的 `VERIFYING` 瞬时态（靠租户分布式锁串行、单次短事务落终态，消除进程崩溃卡死）；② `faceSessionId` 持久化绑定租户与法人身份哈希并单次消费防重放，`503 PROVIDER_ERROR` 不阻塞幂等键重试；③ KYB 与文件直传写操作统一遵循 `isWriteAction: true` 拦截 `FROZEN_READONLY` 欠费只读态，状态接口前置返回续费引导。

## 上下文索引

- [产品需求规格（PRD，有效需求源）](spec/PRD.md)
- [技术方案（TECH_DESIGN，复评通过）](design/TECH_DESIGN.md)
- [供评审代码设计附录（CODE_DESIGN）](design/CODE_DESIGN.md)
- [技术方案图解审阅版（HTML）](design/TECH_DESIGN.html)
- [技术方案评审报告（design_review，复评通过）](review/design_review.md)
- [代码评审报告（code_review，复评通过）](review/code_review.md)
- [素材索引](context/_INDEX.md)
