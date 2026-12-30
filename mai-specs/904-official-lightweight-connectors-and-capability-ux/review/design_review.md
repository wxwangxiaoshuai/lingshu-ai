# Feature 904 技术方案评审报告

> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md)（[HTML 审阅版](../design/TECH_DESIGN.html)） · [CODE_DESIGN.md](../design/CODE_DESIGN.md)  
> 需求依据：[PRD.md](../spec/PRD.md)（2026-12-30 评审修订版） · [BRIEF.md](../BRIEF.md)  
> 代码基线：`main @ 547ec237` | 复评日期：2026-12-30（第二轮复评） | 评审原则：MVP 最小复杂度 + 真实代码与硬约束核验

---

## 1. 总体结论与依据

**评审结论：通过（Approved — 首轮 1 项 P0、6 项 P1 与 3 项 P2 均已闭环落地至主方案、代码附录与 HTML 审阅版，D-02/D-03 已由负责人确认定案，无剩余阻断项，可进入实施阶段）**

### 复评总体评价

1. **隔离与安全红线彻底闭环**：
   - `runtime-bridge.service.ts` `loadEnabledConnectors` 明确补充 `visibility: 'MARKETPLACE'`，彻底堵住 `weather_intel`（及 `pkulaw_mcp`/`qcc_mcp`）等 `SYSTEM_INTERNAL` 底座向商家运行期泄漏的 P0 漏口；
   - `resolveConnectorTools` / `resolveToolsForSkill` / `resolveSingleTool` 与 `connector.service.ts`（`sandboxExecute` / `updateConnector` / `setInstallation`）形成完整的运行期与管理面 L3 降级 + 三态绑定闭环；
   - `toConnectorDto` 全量脱敏 `endpointConfig` URL 字段与 `toolsSnapshot[].httpSpec.urlTemplate`，覆盖列表与详情两条路径。
2. **依赖边界与事务补偿对齐真实代码**：
   - `weather-intel.service.ts` 复用 `packages/core-domains/src/legal/ports.ts` 的 `PlatformConnectorInvokerPort` 窄端口，无包级循环依赖；
   - `instantiateTemplate` 前置校验 `bindAgentCode`（对齐真实仓储 `withPlatformAdminTransaction` + `agentPresetRepository.findByCodePlatform`），写凭证失败通过 `capabilityConnectorRepository.softDelete` 补偿软删，保证零孤儿实例残留；
   - `executeHttpBridgeTool`、`runtime-bridge.service.ts` 与 `sandboxExecute` 签名透传、`authConfig.signingMeta` 持久化位置及无密钥群机器人 `signingStrategy: 'NONE'` 编译分支已完整交代。
3. **MVP 减法到位且决策全量收敛**：
   - 采纳 P2-1 减法，一期收敛为高德天气单供应商实现，移除了半成品 `qweather` 切换承诺；
   - 负责人已拍板 D-02（多维表格采用 `MCP_STREAMABLE_HTTP`）与 D-03（`HttpSigningStrategy` 受控签名策略），无未决技术阻塞。

---

## 2. 复评发现与历史问题核验闭环

### 当前未决问题

无 P0 / P1 / P2 新增阻断或遗留缺口。

### 首轮发现复核清单（全部已解决）

| 编号 | 原级别 | 模块 / 章节 | 复核状态 | 复核依据（方案 / 代码附录 / 真实代码核对） |
|---|---|---|---|---|
| **P0-1** | **P0** | `packages/capability-hub` 运行期 `SYSTEM_INTERNAL` 隔离 | **已解决** | [TECH_DESIGN §2.1.2 / §2.3.3 / §3 R-04 / §5 T3](../design/TECH_DESIGN.md) 与 [CODE_DESIGN §4.1](../design/CODE_DESIGN.md) 已明确在 `loadEnabledConnectors` 调用 `listByTenant` 时补充 `visibility: 'MARKETPLACE'`，并在 T3 真机集成测试中显式断言 `ACTIVE` 态 `weather_intel` 不出现在 `buildCatalogSummary` / `resolveConnectorTools`。 |
| **P1-1** | **P1** | `packages/core-domains` 包级单向依赖 | **已解决** | [TECH_DESIGN §2.3.4](../design/TECH_DESIGN.md) 与 [CODE_DESIGN §5.1](../design/CODE_DESIGN.md) 已改为引用 `../legal/ports.js` 中结构等价的 `PlatformConnectorInvokerPort`（已核对 [packages/core-domains/src/legal/ports.ts:35-37](../../../packages/core-domains/src/legal/ports.ts#L35-L37)），由 `apps/*` 装配层注入具体实现。 |
| **P1-2** | **P1** | `HTTP_BRIDGE` 签名透传、`signingMeta` 与无密钥群机器人 | **已解决** | [TECH_DESIGN §2.3.1 / §2.3.2](../design/TECH_DESIGN.md) 与 [CODE_DESIGN §2.3](../design/CODE_DESIGN.md) 已明确：① `signingMeta` 落位 `connectors.authConfig.signingMeta`；② `executeHttpBridgeTool` 增量接收 `signingSecret`/`signingMeta` 并接入 `applyHttpSigning`，`runtime-bridge.service.ts` 与 `sandboxExecute` 同步透传；③ 无密钥群机器人编译为 `signingStrategy: 'NONE'`、`authScope/authType: 'NONE'`。 |
| **P1-3** | **P1** | 运行期 `resolveConnectorTools` / `resolveSingleTool` 闭环 | **已解决** | [TECH_DESIGN §2.3.3](../design/TECH_DESIGN.md) 与 [CODE_DESIGN §4.1](../design/CODE_DESIGN.md) 已展开 `resolveConnectorTools` 复用 `filterScopedConnectors`（将未装备或 L3 降级连接器归入 `blockedByPolicyConnectors`）与 `resolveSingleTool` 校验 `isRowBlockedByTemplatePlan`。 |
| **P1-4** | **P1** | 运营视角 Webhook URL 全量脱敏 | **已解决** | [TECH_DESIGN §2.1.3 / §3 R-03](../design/TECH_DESIGN.md) 与 [CODE_DESIGN §4.2](../design/CODE_DESIGN.md) 已在 `toConnectorDto` 增加 `redactTenantUrls` 选项，同时脱敏 `endpointConfig` URL 字段与 `toolsSnapshot[].httpSpec.urlTemplate`，并覆盖 `listVisibleConnectors` 与 `getConnectorDetail`。 |
| **P1-5** | **P1** | `instantiateTemplate` 前置校验与失败补偿 | **已解决** | [TECH_DESIGN §2.1.2 / §2.3.1](../design/TECH_DESIGN.md) 与 [CODE_DESIGN §3.2](../design/CODE_DESIGN.md) 已补充写库前经 `withPlatformAdminTransaction` + `agentPresetRepository.findByCodePlatform`（已核对真实签名 [agent-preset.repo.ts:135](../../../packages/db/src/repositories/agent-preset.repo.ts#L135)）校验 `bindAgentCode`，并在写凭证失败的 `catch` 中调用 `capabilityConnectorRepository.softDelete`（已核对 [capability-connector.repo.ts:254](../../../packages/db/src/repositories/capability-connector.repo.ts#L254)）补偿软删。 |
| **P1-6** | **P1** | L3 套餐降级后沙箱/编辑/启用拦截 | **已解决** | [TECH_DESIGN §2.3.1 / §5 T3](../design/TECH_DESIGN.md) 与 [CODE_DESIGN §4.2](../design/CODE_DESIGN.md) 已补充共用校验 `assertTemplatePlanAllowedForMutation`，接入 `sandboxExecute`、`updateConnector`（配置修改/重新启用）与 `setInstallation(enabled: true)`，同时放行只读查看、停用与删除。 |
| **P2-1** | **P2** | `weather_intel` 高德单供应商减法 | **已解决** | 已按负责人确认采纳减法：[TECH_DESIGN §1.3 / §2.2 / §2.3.4](../design/TECH_DESIGN.md)、[CODE_DESIGN §5.1](../design/CODE_DESIGN.md) 与 [TECH_DESIGN.html](../design/TECH_DESIGN.html) 均收敛为一期高德天气单供应商实现，和风天气仅记录为后续演进触发条件。 |
| **P2-2** | **P2** | Seed 扩展、文件名统一与 `equippedAgentCount` 语义 | **已解决** | [TECH_DESIGN §2.1.3 / §2.3.3 / §2.3.4](../design/TECH_DESIGN.md) 已明确扩展 `DEFAULT_SYSTEM_INTERNAL_CONNECTORS` 可配 `transportType`/`authConfig`、统一文件名为 `packages/shared/src/native-ability-catalog.ts`、明确 `equippedAgentCount` 仅针对 `TENANT` 实例计算（`USER` 实例恒为 `0`）。 |
| **P2-3** | **P2** | UI 双层 Modal 叠开焦点闭环 | **已解决** | [TECH_DESIGN §2.3.5 / §5 T5](../design/TECH_DESIGN.md) 已显式要求在 `connector-templates.test.tsx` 中验证双层 Modal 叠开时 `Esc` 仅关闭顶层弹窗且焦点回归触发按钮。 |

---

## 3. 关键决策定案状态

| 事项 | 定案结论 | 依据与生效范围 |
|---|---|---|
| **D-02：在线多维表格协议** | **已确认定案**：飞书多维表格与钉钉 AI 表格统一采用 `MCP_STREAMABLE_HTTP`（弹窗 `helperText` 提供清晰的 MCP 地址获取指引）。 | 负责人已确认；复用 `discoverMcpTools()` 做只读探测与自动治理分级，零开放平台换票复杂度。 |
| **D-03：`HTTP_BRIDGE` 受控签名策略** | **已确认定案**：封闭 3 枚举 `HttpSigningStrategy` + `node:crypto` 纯函数 + `authConfig.apiKeyIn='signing'` + `authConfig.signingMeta`。 | 算法已核验且负责人已确认；零新 npm 依赖、零外部脚本风险。 |

---

## 4. 范围取舍确认（保留 / 删减）

- **已落实的减法**：零新建表（代码级只读模板目录）、仅 2 列增量迁移、零管理端模板 CRUD、`weather_intel` 一期高德单供应商实现、复用 `sys_overview` 挂载 `sys_weather_forecast`、全站零抽屉居中 Modal、零新增第三方 npm 依赖。
- **保持现状（MVP 合理）**：所有核心安全边界（多租户四重隔离、`SYSTEM_INTERNAL` 隔离、SSRF 守卫、AES-256-GCM 凭证托管、运营 URL 脱敏、L3 降级全链路保护）均已内建且无过度设计。

---

## 5. 业务测试计划缺口回传

`mai-specs/904-official-lightweight-connectors-and-capability-ux/` 当前尚无 `test/TEST_PLAN.md`。方案复评已通过，建议按需在实施前或提测前安排 `my-create-test-plan` 补齐业务验收测试用例，重点覆盖：
1. 同模板双实例独立启停/删除、群机器人 HTTP 200 业务错码校验、无密钥群机器人正常执行、L3 写入 dry-run 与 SSRF 拦截（`AC-01`）；
2. `PRO → LITE` 套餐降级后存量 L3 实例只读保护（含沙箱试跑、编辑/重新启用与运行期 `connector_load` / `resolveSingleTool` 全路径拦截）（`AC-02`、`BR-02`）；
3. 三态绑定（`null` / `[]` / 非空列表）+ `USER` 私有 + 929 单轮覆写组合，以及 `store_operator` 列表/详情 URL 脱敏与只读越权拦截（`AC-05`、`NFR-01`）；
4. 天气三级城市解析、90 分钟缓存、3 秒超时静默降级，以及 `ACTIVE` 态 `weather_intel` 绝不泄漏至商家运行期 `connector_load`（`AC-03`、`BR-06`）；
5. 双层 Modal 叠开（员工档案 → 模板配置）键盘 `Esc`/焦点回退与 `web-design-guidelines` 离线逐行审计（`AC-06`）。
