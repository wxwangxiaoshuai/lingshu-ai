# 架构方案评审记录（Feature 912）

> 评审对象：[PRD.md](../spec/PRD.md) / [TECH_DESIGN.md](../design/TECH_DESIGN.md) | 评审者：独立架构评审 Agent | 结论：修复 2 P0 + 4 P1 + 2 P2 后通过

| 编号 | 级别 | 发现摘要 | 修复落位 | 状态 |
|---|---|---|---|---|
| P0-1 | P0 | `findActiveByTenant`/`lockActiveByTenant` 仅查 `ACTIVE`，重测失败写 `ERROR` 会导致连接在配置页消失并锁死恢复 | `wecomConnectionRepository` 新增 `findBoundByTenant`/`lockBoundByTenant`（`ACTIVE`\|`ERROR`）供管理面使用，Webhook/巡检保持 `ACTIVE` | 已关闭 |
| P0-2 | P0 | `packages/db` 无 `mediaAssetRepository` 与 `media_assets.deletedAt`，且 `WecomNurtureRoutesDeps` 未注入 COS 签名端口 | 在 `packages/db/src/repositories/assets/distribution.ts` 新增 `findAssetPreviewsByIds`，将 `app.ts` 既有 `signShortStorageUrl` 注入 `WecomNurtureRoutesDeps` | 已关闭 |
| P1-1 | P1 | `kfSecret` 空串覆写风险与 `resolveEffectiveCreds` 事务外 TOCTOU 窗口 | Zod 非空严格校验 + `kfSecret?.trim() \|\| prev?.kfSecret` + `saveConnection` 持锁事务内复核同 `corpId` | 已关闭 |
| P1-2 | P1 | 私域 A2UI `.strict()` Schema 位于 `wecom-nurture.ts` 等文件，且需同步更新后端卡片生产者 | 明确修改 `packages/shared/src/wecom-nurture.ts` 及 `apps/agent-worker` 卡片生产者填充 `assets`/`sampleQuote` | 已关闭 |
| P1-3 | P1 | 既有 4 个前端核心文件超 300 行红线 + `type="date"` 与 U4 约束风险 | 明确拆分 `ScrmGroupsTab`/`SingleChatCopilotView`/`GroupChatCopilotView`/`ScrmNurtureTab`，日期统一用 `<TextInput type="date" />` | 已关闭 |
| P1-4 | P1 | 单店折叠门店需覆盖成员管理全链路 | 统一 `isSingleStore = stores.length <= 1` 覆盖活码、客户群与 `ScrmMembersPanel` | 已关闭 |
| P2-1 | P2 | 未接入态 `GET /scrm/connection` 返回 `null`，弹窗需动态拼接回调 URL | `ScrmConnectModal` 第一步按表单实时 `corpId` 与当前站点 origin 拼接完整回调 URL | 已关闭 |
| P2-2 | P2 | `WecomFeedbackDigestCard` 多条全部处理完毕后收敛文案应保留统计信息 | 全处理收敛摘要展示「已反哺 X 项、已忽略 Y 项」 | 已关闭 |
