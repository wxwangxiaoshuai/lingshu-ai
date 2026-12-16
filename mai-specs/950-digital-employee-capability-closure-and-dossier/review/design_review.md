# 技术方案评审报告：950 数字员工四元能力闭环与职业档案升级

> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) · [CODE_DESIGN.md](../design/CODE_DESIGN.md)  
> 需求依据：[PRD.md](../spec/PRD.md)（`FR-01`~`FR-18`、`BR-01`~`BR-10`、`AC-01`~`AC-08`）  
> 评审附加原则（用户明确指定）：**零兼容逻辑、零历史双写/回退/过渡层、直接删除旧项（含旧列/旧枚举/旧逻辑，存量数据可直接清理或重置）、不留任何技术债**  
> 首评日期：2026-12-16（结论：需要修改） | 复评日期：2026-12-16 | 代码基线：`main @ 83052a1`

---

## 1. 总体结论（复评更新）

**结论：通过（F-01 ~ F-07 全部关闭，零 P0/P1 阻断项，零兼容残留）**

**核心依据**：
1. **零兼容与零技术债核验通过（F-01 关闭）**：全文核查修订后的 `TECH_DESIGN.md` 与 `CODE_DESIGN.md`，旧列 `allow_external_connectors`、`LEGACY_AGENT_CATEGORY_MAP`、`normalizeAgentRoleCategory`、`KbFormModal` 自由文本兼容分支、`changeNote` 脆弱探测及旧字段回退逻辑已全部清除；Migration `0036` 一次性清洗存量数据并直接 `DROP COLUMN`，T8 以 `git grep allowExternalConnectors` 为 0 命中兜底。
2. **3 项 P0 运行时修复与真实代码完全对齐（F-02、F-03、F-05 关闭）**：
   - `skill_load` 与 `kb_search` 已改为基于 `pluginCtx.availableTools.some(...)` 检测后覆写 `pluginCtx.runToolSession`（已核实 `packages/agent-runtime/src/core/tool-plane.ts:196-197` 优先查找 `dynamicTools?.get(toolName) ?? toolMap.get(toolName)`），且 `kbScope.mode === 'NONE'` 时直接从 `availableTools` 移除 `kb_search`；
   - `engine.ts:158`、`turn-poller.ts:400`、`pg-delegation-handoff.adapter.ts` 的 `connectorPolicy` 切换、`narrowedAllowedTools` / `collab.allowedTools` / `intersectTools` 删除与 `executionOptions` 透传已完整落盘；
   - `kb-search.service.ts` 在 `SCOPED` 模式下改为 SQL 仅按 `kbIds` 拉取已挂载平台库、内存按 `bizScopes OR recommendedPlatformKbIds` 取并集，消除 SQL `AND` 漏检风险。
3. **批量原子清理与文件清单齐备（F-04、F-06、F-07 关闭）**：防脏剔除全面改为单条原子 SQL 更新 JSONB 数组（满足 `AGENTS.md` 硬约束 #11），管理端 7 个关联文件与商家端 `SkillsLibraryTab.tsx` / `CustomConnectorWizardModal.tsx` 均已补齐更正。
4. **仅余 1 条 P2 实施备忘（`F-08`，不阻断通过）**：T3 实施时同步清理 `db-preset-resolver.ts`、`extension-ports.ts` 中的 `allowExternalConnectors` 及 `delegation-handoff.port.ts` 中的 `intersectTools` 定义与关联测试夹具（已有 T8 `pnpm typecheck` 与 `git grep` 门禁强兜底）。

---

## 2. 历史评审发现复核清单（F-01 ~ F-07）

| 编号 | 级别 | 主题 | 状态 | 复核依据（修订后方案与代码交叉验证） |
|---|---|---|---|---|
| **F-01** | **P0** | 保留多处历史兼容/双写/回退逻辑，违背零兼容零技术债原则 | **已关闭** | - `TECH_DESIGN.md` `D-02`（L90）、`§2.1.1`（L134, L139–143）、`§4`（L318–326）：Migration `0036` 先回填后直接 `DROP COLUMN IF EXISTS allow_external_connectors`，一次性 SQL 清洗旧 `agent_presets.category`、`connectors.category` 与非 6+1 `biz_scope`。<br>- `CODE_DESIGN.md` `§1`（L149–151）：已删除 `LEGACY_AGENT_CATEGORY_MAP` 与 `normalizeAgentRoleCategory`。<br>- `TECH_DESIGN.md` `§2.3.5`（L283）与 `§2.3.2`（L242）：已删除 `KbFormModal` 自由文本兼容分支及 Seed `changeNote` 字符串探测。<br>- 全文关键词核查零兼容/双写/回退残留；T8（L341）强制验收 `git grep allowExternalConnectors` 为 0 命中。 |
| **F-02** | **P0** | `skill_load` 与 `kb_search` 的 run 作用域重绑定判断条件存在必然失效 Bug | **已关闭** | - `TECH_DESIGN.md` `D-03`（L91）、`§2.3.3`（L254, L259）与 `CODE_DESIGN.md` `§3.2`（L450–456）、`§3.3`（L548–559）：改为检测 `pluginCtx.availableTools.some((t) => t.name === 'skill_load' / 'kb_search')` 后向 `pluginCtx.runToolSession` 覆写包装实例；`kbScope.mode === 'NONE'` 时直接从 `pluginCtx.availableTools` 过滤移除 `kb_search` 并清理 `runToolSession`；显式补齐 `kbSearchPort` 与 `tenantAgentBindingPort` 传递。<br>- 代码实证：`packages/agent-runtime/src/core/tool-plane.ts:196-197` 确认 `resolveSpec` 优先返回 `dynamicTools?.get(toolName) ?? toolMap.get(toolName)`，覆写必然生效。 |
| **F-03** | **P0** | 委派链路与 `connectorPolicy` 漏改 `engine.ts` 与 `turn-poller.ts` | **已关闭** | - `TECH_DESIGN.md` `§2.3.3`（L247, L257–258）、`T3`（L336）与 `CODE_DESIGN.md` `§3.3`（L468–486, L504–518）：`engine.ts:158` 切换为 `preset.connectorPolicy.mode !== 'NONE'`；彻底删除 `narrowedAllowedTools`、`intersectTools`、`turn-poller.ts:400` 透传与 `engine.ts:203-205, 216` / `types.ts` 的 `collab.allowedTools` 剪枝；`executionOptions` 显式写入 `selectedSkillCodes` 与 `selectedConnectorIds`；`engine.ts`、`types.ts`、`turn-poller.ts` 已补入 `T3`。 |
| **F-04** | **P1** | 删除 `allowExternalConnectors` 后，管理端与 API 辅助文件在 T4/T7 清单中有遗漏 | **已关闭** | - 原点名的 7 个文件（`admin-agent-test.service.ts`、`agent-preset-helpers.ts`、`AdminAgentDetailPage.tsx`、`useDraftAutoSave.ts`、`AgentVersionCompareTab.tsx`、`PublishAndCanaryModals.tsx`、`AgentTestRunTab.tsx`）已全部补入 `TECH_DESIGN.md` `§2.3.5`（L288）及 `T4`/`T7`（L337, L340），版本对比、发布 diff、自动保存与试跑快照统一切换为 `connectorPolicy` 与 `kbPolicy` 中文摘要。 |
| **F-05** | **P1** | `kb-search.service.ts` 在 `SCOPED` 模式下存在 `bizScopes` 与 `kbIds` 误取交集风险 | **已关闭** | - `TECH_DESIGN.md` `§2.3.3`（L260）与 `CODE_DESIGN.md` `§3.3`（L563–595）：租户自有库增加 `skipOwnForScopedPlatformOnly` 判断；已挂载平台库在 SQL 层仅按 `kbIds: targetMountedIds` 查出，再在内存以 `bizScopes.includes(kb.bizScope) \|\| recommendedPlatformKbIds.includes(kb.id)` 取并集，彻底消除 SQL `AND` 交集漏检。 |
| **F-06** | **P1** | 防脏原子清理在仓储中循环逐行 `UPDATE`，存在并发丢更新风险且不满足批量 I/O 约束 | **已关闭** | - `TECH_DESIGN.md` `§2.3.2`（L236–238）与 `CODE_DESIGN.md` `§2`（L190–196, L239–291, L297）：所有租户级与平台级防脏剔除方法统一改为单条原子 SQL（基于 `jsonb_array_elements_text` 过滤目标元素），1 次 DB 往返完成批量清理并消除读-改-写并发竞态。 |
| **F-07** | **P1** | T6 文件名与代码库实际文件名不一致 | **已关闭** | - `TECH_DESIGN.md` `§2.3.5`（L282, L284）与 `T6`（L339）已更正为 `SkillsLibraryTab.tsx` 与 `CustomConnectorWizardModal.tsx`。 |

---

## 3. 复评新增备忘（非阻断）

| 编号 | 级别 | 主题 | 证据（代码位置） | 影响与实施建议 |
|---|---|---|---|---|
| **F-08** | **P2** | T3 变更文件列表可补充 3 个直接关联的 runtime 端口/适配器文件 | `git grep` 实证：<br>- `packages/agent-runtime/src/adapters/db-preset-resolver.ts:90`（`allowExternalConnectors`）<br>- `packages/agent-runtime/src/ports/extension-ports.ts:119`（`allowExternalConnectors`）<br>- `packages/agent-runtime/src/ports/delegation-handoff.port.ts:162`（`export function intersectTools`）<br>- 若干单测/集成测试夹具（如 `harness-closure.test.ts`、`multi-agent-l5.test.ts`、`agent-preset.repo.integration.test.ts` 等） | 不影响设计正确性，且 `T8` 已有全仓 `pnpm typecheck` 与 `git grep allowExternalConnectors` 为 0 命中的强门禁自动捕获；实施 T3 时一并清理即可，无需二次改文档。 |

---

## 4. 项目 UI 门禁核查（`lingshu-ui-ux`）

已对照 `.agents/skills/lingshu-ui-ux/SKILL.md` 与 `packages/ui/src/dialog.tsx` 核查：
- **容器与固定视口**：`Modal` 已原生支持 `size="lg" viewport="stable" scroll="pane"`（`packages/ui/src/dialog.tsx:35,53-65,180-189`），全程零 `Drawer`，符合规范。
- **零紫色与业务层布局边界（U1–U4）**：明确走 `tokens.css` 语义原语、零硬编码 Hex、零原生表单控件、零线上调试按钮、零裸内部 ID；实施时确保 `AgentDossierModal` 内全部视觉样式封装在 `packages/ui` 内，`apps/web-merchant` 仅做布局与数据编排。
- **画廊登记与离线审计（U5 + `web-design-guidelines`）**：T5 已要求登记 `apps/web-admin/src/gallery/registry.ts`（附状态矩阵与键盘测试），T8 已要求执行 `web-design-guidelines` 离线逐行审计。

---

## 5. 业务测试缺口回传

- 方案已规划真机 PG + Redis 集成测试覆盖 `AC-03`~`AC-08`，但本 Feature 跨 8 个子系统且包含多角色权限（老板/店长/专员）、套餐三态、单多店边界、行业隔离与并发置顶上限（2 席）等高风险组合。建议进入实施前或实施并行阶段，由编排者评估安排 `my-create-test-plan` 补齐端到端业务验收矩阵（重点覆盖多店店长跨门店越权负例与并发置顶竞态）。
