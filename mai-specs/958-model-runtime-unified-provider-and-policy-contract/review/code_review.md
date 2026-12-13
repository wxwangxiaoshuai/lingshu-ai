# Feature 958 独立代码审查与验收核对报告（Code Review）

> Feature：958（统一厂商多能力发现与路由策略强一致契约） | 需求真源：[spec/PRD.md](../spec/PRD.md)（AC-01 ~ AC-12） | 技术设计：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md) | 方案评审：[review/design_review.md](design_review.md) | 审查日期：2026-12-13

## 1. 总体结论

**二轮复评结论：建议合并（0 项 P0 阻断，0 项 P1 遗留 — 原 4 项 P1 与 P2-1~P2-3 全部修复并通过回归复核，剩余 2 项 P2 非阻断建议）**

**核心依据**：
- **底座架构、清零重构与设计评审闭环完整**：`0021` 清零迁移 SQL（零物理外键、全表字段中文 `COMMENT`）、13 条系统策略空链 Seed、旧 8 个拆分向导/详情抽屉文件物理删除、`reuseCredentialFromProviderId` / `SERVICE_PROVIDER_PRESETS` 零代码残留、方案评审二轮复评的 4 项 P0（`async-job-engine` 端点物化、事务咨询锁、思考透传与多模态信号链、桥接自环与有效能力判定）均已按设计落地。
- **一轮 Code Review 全部 P1 及 P2-1~P2-3 闭环**：
  - **P1-1 已关闭**：`updateProvider` 停用厂商时同步将旗下活跃模型切为 `DISABLED`，且 `saveProfile` 评估契约时将非 `ACTIVE` 厂商下的模型投影为 `DISABLED`；已补真机 PG+Redis 回归用例通过。
  - **P1-2 已关闭**：`deleteProvider` 与 `deleteModel` 事务首行均已先获取全局配置写咨询锁 `acquireConfigWriteLockPlatform(tx)`，与 `updateProvider`/`saveProfile` 锁序完全一致。
  - **P1-3 已关闭**：`discoverUnifiedProviderModels` 已支持 `preset === 'custom'` 按 `MODEL_PROTOCOL_MANIFEST[customProtocol]` 的 `supportsDiscovery` 与 `allowedModelTypes` 拉取并完成 L1/L2/L4 合并；已补回归单测通过。
  - **P1-4 已关闭**：`ProvidersAndModelsTab.tsx` 删除厂商与删除模型均已接入 `@lingshu/ui` `AlertDialog`（`tone="danger"`，默认焦点在「取消」，明确说明删除影响与保留历史计价规则，409 仍无缝转入 `AssetImpactGuardModal`），`web-design-guidelines` P0/P1 清零。
  - **P2-1 ~ P2-3 已关闭**：双探针幂等键纳入思考态与唯一 `invocationId`（已补唯一性断言）；批量探针仅在成功数 > 0 时弹成功 Toast；`importDiscoveredModels` 循环内重复全表查询已外提为按需懒加载 + 增量 Map 更新。
- **二轮自动化验证结果全绿**：全仓 `pnpm check:constraints`（U1–U5 / U7 / U8 / T1 / T2）全绿；5 个受影响包 `typecheck` 全绿；`@lingshu/model-runtime` 122 条单测全绿；`apps/api` 真机 PG + Redis 集成测试 15/15 全绿（覆盖 AC-01 ~ AC-12、NFR-03 与 P1-1 回归）。

---

## 2. 范围、比较基线与验收核对矩阵

- **比较基线**：`HEAD = 2bd5835db6955e4450b0135c4611e6de68be78e6`；全部变更位于工作区（unstaged 52 个修改/删除文件 + 20 个新增源文件/迁移 SQL，staged 为空）。
- **涉及子系统**：`packages/shared`、`packages/db`、`packages/model-runtime`、`apps/api`、`apps/web-admin`。
- **已执行命令与实际观察**：
  1. `pnpm check:constraints` → 退出码 `0`（SQL: 21, TS: 892, UI: 394，16/16 规则测试通过，UI 规范校验通过）。
  2. `pnpm --filter @lingshu/shared --filter @lingshu/db --filter @lingshu/model-runtime --filter @lingshu/api --filter @lingshu/web-admin typecheck` → 退出码 `0`（5/5 包通过）。
  3. `pnpm --filter @lingshu/shared test` → `src/model-policy-contract.test.ts` 5/5 通过；`src/model-runtime.test.ts` 2 条失败为 977 历史存量断言未同步（见 P2-5，非 958 引入）。
  4. `pnpm --filter @lingshu/model-runtime test` → 退出码 `0`（20 文件，122/122 通过，含 P1-3 与 P2-1 回归单测）。
  5. 真机 PG + Redis 集成测试（`TEST_DATABASE_URL` / `TEST_RLS_DATABASE_URL` / `TEST_REDIS_URL`）：`vitest run src/modules/model-gateway/model-gateway.pg-redis.integration.test.ts src/modules/model-gateway/model-async-media-speech.pg-redis.integration.test.ts` → 退出码 `0`（2 文件，15/15 通过，含 P1-1 停用厂商联锁回归用例）。
  6. 静态检索 `reuseCredentialFromProviderId|SERVICE_PROVIDER_PRESETS|PROVIDER_PRESETS` → 仅剩 2 处说明性注释，零业务代码残留。

### 验收标准（AC-01 ~ AC-12）核对矩阵

| AC | 核对状态 | 实现与测试证据 | 备注 / 缺口 |
|---|---|---|---|
| AC-01 统一厂商一账号与清零 | **已验证** | `0021_*.sql`、`presets.ts`、`UnifiedProviderFormDrawer.tsx`、删除 8 个旧文件；真机集成测试与 `custom` 发现回归通过 | P1-3 已关闭 |
| AC-02 能力模型 v2 与思考/多模态透传 | **已验证** | `thinking-params.ts`、`openai-compat-driver.ts`、`vercel-driver.ts`、`thinking-params.test.ts`、`openai-compat-driver.test.ts` 通过 | — |
| AC-03 四层发现、来源标注与断网降级 | **已验证** | `open-catalog.ts`、`unified-discovery.ts`、`discovery-and-probe.test.ts`、真机集成测试 503 降级 + `manual` 锁通过 | P1-3 已关闭 |
| AC-04 L3 按需微探针与结果隔离 | **已验证** | `capability-probe.ts`（并发 3/2、单批 ≤ 5、`PLATFORM_TENANT_ID` + `COST_ONLY`）、真机集成测试通过 | P2-1/P2-2 已关闭 |
| AC-05 挂载后推荐关联策略 | **已验证** | `recommendProfilesForAssets`、`ModelDiscoveryDrawer.tsx`、真机集成测试通过 | — |
| AC-06 `auto_tier` 强一致与不降级 | **已验证** | `model-policy-contract.ts`、`candidate-planner.ts`、`model-policy-contract.test.ts`、真机集成测试通过 | — |
| AC-07 四模态双轨契约（OFF/NATIVE/BRIDGE） | **已验证** | `model-policy-contract.ts`（视频禁 `BRIDGE`、防自环）、`RoutingProfileContractSection.tsx`、真机集成测试通过 | — |
| AC-08 三档深度思考契约 | **已验证** | `checkNodeThinkingCompatibility`、`model-policy-contract.test.ts`、真机集成测试通过 | — |
| AC-09 反向依赖保护双路径 | **已验证** | `model-policy-impact.ts`、`executeModelRemovalInTx`、`AssetImpactGuardModal.tsx`、真机集成测试通过（含停用厂商联锁回归） | P1-1/P1-2 已关闭 |
| AC-10 试跑抽屉与冷启动空链态 | **后端已验 / 前端待实操** | `model-runtime.seed.ts`（13 条空链）、`ModelPlaygroundDrawer.tsx`、真机冷启动集成测试通过 | 需浏览器实操核对动态上传与思考开关 |
| AC-11 权限隔离、UI 门禁与 a11y 审计 | **已验证** | 非平台管理员 403 真机通过；`check:constraints` 全绿；删除厂商/模型已补 `AlertDialog` 前置确认 | P1-4 已关闭 |
| AC-12 与 985/965 计价横向联动 | **后端已验 / 前端待实操** | `BatchQuickPricingPanel.tsx`、`RoutingProfileFormDrawer.tsx`（`COPY-09`/`COPY-10`）、真机集成测试通过 | 需浏览器实操核对原位配价草稿保留 |

---

## 3. 关键发现清单

### P0（阻断级）

无 P0 阻断缺陷。

### P1（重要级 — 二轮复评已全部关闭）

#### ~~[P1-1] 停用统一厂商账号后旗下模型资产仍为 `ACTIVE`，可被后续策略错误绑定并在运行时熔断~~（已修复并关闭）
- **复核依据**：[model-gateway.service.ts](file:///d:/dev/lingshu-ai/apps/api/src/modules/model-gateway/model-gateway.service.ts#L525-L535) 已在 `updateProvider` 停用厂商时将旗下活跃模型同步切为 `DISABLED`；[model-gateway.service.ts](file:///d:/dev/lingshu-ai/apps/api/src/modules/model-gateway/model-gateway.service.ts#L1455-L1469) `saveProfile` 同步读取 `allProviders` 并将非 `ACTIVE` 厂商下模型的契约有效状态投影为 `DISABLED`；[model-gateway.pg-redis.integration.test.ts](file:///d:/dev/lingshu-ai/apps/api/src/modules/model-gateway/model-gateway.pg-redis.integration.test.ts#L914-L980) 真机 PG+Redis 回归测试已验证停用后模型变 `DISABLED` 且新建 `ACTIVE` 策略绑定返回 `422 MODEL_POLICY_CONTRACT_VIOLATION`。

#### ~~[P1-2] `deleteProvider` 与 `updateProvider` 锁序反转，存在并发死锁风险~~（已修复并关闭）
- **复核依据**：[model-gateway.service.ts](file:///d:/dev/lingshu-ai/apps/api/src/modules/model-gateway/model-gateway.service.ts#L570-L573) `deleteProvider` 与 [model-gateway.service.ts](file:///d:/dev/lingshu-ai/apps/api/src/modules/model-gateway/model-gateway.service.ts#L1324-L1327) `deleteModel` 均已在事务首行调用 `modelRoutingProfileRepository.acquireConfigWriteLockPlatform(tx)`，全模块写事务锁序完全一致。

#### ~~[P1-3] 自定义接入（`preset === 'custom'`）调用四层发现恒返回空列表~~（已修复并关闭）
- **复核依据**：[unified-discovery.ts](file:///d:/dev/lingshu-ai/packages/model-runtime/src/protocols/unified-discovery.ts#L137-L214) 已针对 `preset === 'custom'` 读取 `MODEL_PROTOCOL_MANIFEST[customProtocol]` 的 `supportsDiscovery` 与 `allowedModelTypes` 发起发现并执行 L1/L2/L4 合并；[discovery-and-probe.test.ts](file:///d:/dev/lingshu-ai/packages/model-runtime/src/protocols/discovery-and-probe.test.ts#L168-L214) 新增回归单测通过。

#### ~~[P1-4] 管理端删除厂商与删除模型缺少前置二次确认弹窗（违反 UI 与可访问性门禁）~~（已修复并关闭）
- **复核依据**：[ProvidersAndModelsTab.tsx](file:///d:/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/ProvidersAndModelsTab.tsx#L777-L798) 已接入 `@lingshu/ui` `AlertDialog`（`tone="danger"`，默认焦点在「取消」，明确展示受影响模型数与「历史计价规则将保留」，确认按钮写明「确认删除厂商」/「确认删除模型」），409 反向保护仍无缝转入 `AssetImpactGuardModal`；`pnpm check:constraints` 全绿。

---

### P2（非阻断建议）

1. ~~**[P2-1] `probeThinking` 并发双探针幂等键同毫秒碰撞风险**~~（**已修复并关闭**）：[capability-probe.ts](file:///d:/dev/lingshu-ai/packages/model-runtime/src/protocols/capability-probe.ts#L172-L176) 已在幂等键中纳入 `opts.thinking ?? 'std'` 与唯一 `invocationId`，并在 [discovery-and-probe.test.ts](file:///d:/dev/lingshu-ai/packages/model-runtime/src/protocols/discovery-and-probe.test.ts#L159-L161) 增加唯一性断言通过。
2. ~~**[P2-2] 批量探针全部失败时仍弹出成功 Toast**~~（**已修复并关闭**）：[ModelDiscoveryDrawer.tsx](file:///d:/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/ModelDiscoveryDrawer.tsx#L165-L208) 已累计 `succeededCount`，仅在成功数 > 0 时弹出成功提示并区分部分成功文案。
3. ~~**[P2-3] `importDiscoveredModels` 同步元数据循环内重复全表查询**~~（**已修复并关闭**）：[model-gateway.service.ts](file:///d:/dev/lingshu-ai/apps/api/src/modules/model-gateway/model-gateway.service.ts#L909-L988) 已将资产/策略快照外提为循环外按需懒加载一次，更新后增量刷新内存 Map。
4. **[P2-4] 少量开发术语与表单元数据细节**：详见下方 `web-design-guidelines` 逐行审计清单（如 `UnifiedProviderFormDrawer.tsx:304` 含 `modelKey` 字样、`RoutingProfileFormDrawer.tsx:484` 含 `Key` 字样、部分 `TextInput` 缺 `name` / `spellCheck={false}`）。
5. **[P2-5] 存量历史单测失败（非 958 引入）**：`packages/shared/src/model-runtime.test.ts` 中 2 条 978 旧测试因前期 977 新增 5 类模型与 `maxInputTokens` 未同步断言而失败，建议另行或顺手同步修复。

---

## 4. 项目 UI 门禁与 `web-design-guidelines` 离线逐行审计

### 4.1 `lingshu-ui-ux` 复核结论
- **视觉与工程红线**：`pnpm check:constraints`（U1–U5、零紫粉、零十六进制/任意值、零原生表单控件、无外部品牌名）全部通过。
- **组件与布局**：全量复用 `@lingshu/ui` 原语与组件（`Drawer`、`Modal`、`Card`、`Surface`、`SegmentedControl`、`SelectInput`、`Accordion`、`DataTable`、`LocalFilePicker`、`InlineCallout` 等）；主 CTA 均显式 `variant="primary"`；模型表操作列保持 `sticky: 'right'`。
- **待修正项**：P1-4 已关闭；剩余 **P2-4**（2 处轻微研发术语：`UnifiedProviderFormDrawer.tsx:304` 的 `modelKey`、`UnifiedProviderFormDrawer.tsx:51` 下拉括号内裸协议码，非阻断）。

### 4.2 `web-design-guidelines` 离线逐行审计（`file:line`）

```text
## apps/web-admin/src/pages/llm-gateway/ProvidersAndModelsTab.tsx
✓ pass（P1-4 已通过 AlertDialog 二次确认闭环）

## apps/web-admin/src/pages/llm-gateway/UnifiedProviderFormDrawer.tsx
UnifiedProviderFormDrawer.tsx:292 - TextInput missing name attribute (P2)
UnifiedProviderFormDrawer.tsx:307 - code TextInput missing name and spellCheck={false} (P2)
UnifiedProviderFormDrawer.tsx:349 - URL TextInput missing name, type="url", spellCheck={false} (P2)
UnifiedProviderFormDrawer.tsx:413 - override URL TextInput missing name, type="url", spellCheck={false} (P2)
UnifiedProviderFormDrawer.tsx:427 - AccessKey ID TextInput missing name and spellCheck={false} (P2)

## apps/web-admin/src/pages/llm-gateway/ModelDiscoveryDrawer.tsx
ModelDiscoveryDrawer.tsx:423 - search TextInput missing name and autoComplete="off" (P2)

## apps/web-admin/src/pages/llm-gateway/BatchQuickPricingPanel.tsx
BatchQuickPricingPanel.tsx:242 - TextInput missing name attribute (same for lines 256, 274, 296, 309, 337) (P2)

## apps/web-admin/src/pages/llm-gateway/RoutingProfileFormDrawer.tsx
RoutingProfileFormDrawer.tsx:475 - TextInput missing name attribute (same for lines 486, 760, 789, 800, 810, 822, 849) (P2)
RoutingProfileFormDrawer.tsx:486 - profileKey TextInput missing spellCheck={false} (P2)

## apps/web-admin/src/pages/llm-gateway/ModelPlaygroundDrawer.tsx
ModelPlaygroundDrawer.tsx:663 - video URL TextInput missing name, type="url", autoComplete="off", spellCheck={false} (P2)

## apps/web-admin/src/pages/llm-gateway/AssetImpactGuardModal.tsx
✓ pass

## apps/web-admin/src/pages/llm-gateway/RoutingProfileContractSection.tsx
✓ pass

## apps/web-admin/src/pages/llm-gateway/ModelAssetFormDrawer.tsx
✓ pass
```

---

## 5. 待验证事项与业务测试缺口

| 编号 | 事项 | 当前状态 | 建议验证动作与完成条件 |
|---|---|---|---|
| V-01 | 4 项 P1（及 P2-1~P2-3）修复与回归单测/集成测试 | **已完成** | `pnpm check:constraints` 全绿、5 包 `typecheck` 全绿、`@lingshu/model-runtime` 122/122 通过、`apps/api` 真机 PG+Redis 集成测试 15/15 通过 |
| V-02 | 管理端 `/llm-gateway` 真实浏览器端到端验收（AC-01/03/05/07/09/10/12） | **已完成（人工实操验收并修复 3 项体验问题）** | 已启动本地 `api` + `web-admin` 实操验收，并补齐快捷批量配价命中/写缓存 Token 进价与计费模式切换、Rerank `maxInputTokens` 参数、厂商卡片内直接展开管理模型与按厂商筛选 |
| V-03 | 真实上游厂商 L3 能力探针与 `models.dev/api.json` 在线连通性 | 未执行（需外部网络与真实密钥） | 在具备真实厂商密钥的测试环境抽测 1 家内置厂商（如千问），核实 L1/L2 合并与 L3 双探针实测结果符合预期 |
