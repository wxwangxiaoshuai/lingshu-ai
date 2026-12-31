# Feature 898 架构方案评审记录（Design Review）

- **评审结论**：首轮 `REQUEST_CHANGES`（2 P0 / 3 P1 / 3 P2）→ 已全部闭环修订至 [TECH_DESIGN.md](../design/TECH_DESIGN.md)，进入 `dev` 实施阶段。

| 编号 | 级别 | 问题摘要 | 闭环修订 |
|---|---|---|---|
| DR-01 | P0 | `releaseConfirmedFailure` 实际签名为 4 位置参数 `(ctx, holdId, actionId, reason)`，且应复用 `classified.dispatchCategory` | 已修正 2.2.2 与 2.3 片段 2 签名，统一复用 `classified.dispatchCategory === 'UPSTREAM_REJECTED'` 并校准 HTTP 404 |
| DR-02 | P0 | `PlatformConnectorInvokerDeps` 缺 `pricingService`、`SettleCommitInput` 无 `costOverrideMicros`、`PlatformConnectorInvokeInput` 需同步 `legal/ports.ts` | 已在 2.1.2 与 2.2.1 补充 `pricingService` 依赖与 `planCode` 透传，移除不存在的 `costOverrideMicros` 假设 |
| DR-03 | P1 | 官方 OAuth 连接器 AAD 误用调用方 `ctx.tenantId` 将致商家解密 500；`keyRing` 封装在 `CredentialVaultService` 内 | 已修正 AAD 强制绑定 `connector.tenantId` + `connector.id`，并在 `CredentialVaultService` 暴露 `encryptInlineSecret`/`decryptInlineSecret` |
| DR-04 | P1 | `active_list` 需双 Key 版本号 Lua；`PricingService` 缺 `listActiveMeters()`；需核实 `loadAllModelMetersMap` 全态语义 | 已在 2.1.2 与 2.2.4 明确 `RedisKeys` 版本键、双 Key Lua、新增 `listActiveMeters()` 及 `loadAllModelMetersMap` 核实边界 |
| DR-05 | P1 | `engine-prepare.ts` 预载挂载时机矛盾且应写入 `dynamicTailHints`（Layer 5）保护 `stablePrefixHash`；`SkillCatalogPort` 路径纠偏 | 已统一在 `assembleFiveLayerMessages` 前直接从 `SYSTEM_PACK_PRUNED_VIEW_STATE_KEY` 挂载并写入 `dynamicTailHints`，修正路径为 `ports/extension-ports.ts` |
| DR-06 | P2 | `NODE_ENV === undefined` 本地脚本兼容、存量 Hold 缺失 `planCode` 回落、拆分文件 ≤300 行 | 已全部补入 2.2.1 与 2.2.4 |
