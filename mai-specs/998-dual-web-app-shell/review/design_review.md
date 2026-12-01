# 技术方案评审报告：管理端与商家端页面框架

> Feature：998 | 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md)、[TECH_DESIGN.html](../design/TECH_DESIGN.html) | 有效需求来源：[PRD.md](../spec/PRD.md) | 代码基线：`main@3087cae` | 最近复评日期：2026-12-01（第 3 轮）

[返回需求简报](../BRIEF.md)

## 1. 总体结论（第 3 轮复评）

- **评审结论**：**通过（Pass）**
- **复核依据**：
  - 累计 6 项发现（1 项 P0、3 项 P1、2 项 P2）**全部已落实并完成交叉复核**，无未决阻断项或新增风险。
  - `TECH_DESIGN.md`、`CODE_DESIGN.md` 与 `TECH_DESIGN.html` 三份产物保持严格一致，可直接进入编码实现。

---

## 2. 历史发现闭环复核记录

| 编号 | 级别 | 问题摘要 | 复核状态 | 复核依据 |
|---|---|---|---|---|
| **P0-01** | P0 | 前端从 `@lingshu/shared` 主入口 runtime 导入权限函数会拉入 `node:crypto`（`ids.ts`）与 `pino`（`logger.ts`）导致 Vite 打包失败 | **已解决（第 3 轮）** | `TECH_DESIGN.md`（D8、§2.1.3、T1）、`CODE_DESIGN.md`（§2.1/§2.2/§2.3/§3.1）与 `TECH_DESIGN.html` 均已补齐 `packages/shared/package.json` 的 `"./permissions"` 子路径导出；复查确认 `CODE_DESIGN.md` 所有 runtime 权限导入均已改为 `@lingshu/shared/permissions`，仅保留 `import type` 指向 `@lingshu/shared`。 |
| **P1-01** | P1 | 管理端删除 `src/lib/api-client.ts` 后本地联调 `/api/v1/admin/*` 缺认证头报 401 | **已解决（第 2 轮）** | `TECH_DESIGN.md`（D6、§2.2、T4）与 `CODE_DESIGN.md §4.2` 已明确在 `apps/web-admin/vite.config.ts` dev proxy 注入可开关的开发态头（`VITE_DISABLE_DEV_ADMIN_HEADERS=true` 可关，997 后移除），且 `tn_platform` / `usr_admin_dev` 已核实符合 `ids.ts` 校验规则。 |
| **P1-02** | P1 | 全仓缺 `jsdom` / `@testing-library/react`，前端自动测试不可直接运行 | **已解决（第 2 轮）** | `TECH_DESIGN.md`（D7、§2.2、T2~T4）已补齐测试依赖、三包 `vitest.config.ts`（`environment: 'jsdom'`）及移除 `--passWithNoTests`。 |
| **P1-03** | P1 | `FR-05` 套餐权益守卫与 `AppErrorBoundary` 缺失代码与任务落位 | **已解决（第 2 轮）** | 已补齐 `packages/ui/src/error-boundary.tsx` 与 `MerchantRouteGuard` 的 `entitlementKey` 升级引导分支，三份产物一致。 |
| **P2-01** | P2 | 404「上一步」判断站内历史栈防跳出站外 | **已解决（第 2 轮）** | `CODE_DESIGN.md §3.3` 已采用 React Router v7 的 `location.key !== 'default'` 判定。 |
| **P2-02** | P2 | `⌘K` 快捷键防冲突与 500/429/network 次按钮默认提示收口 | **已解决（第 2 轮）** | `TECH_DESIGN.md §2.3.1` 与 `CODE_DESIGN.md §1.2` 已补齐冲突跳过逻辑与内置默认 Toast 回调。 |

---

## 3. 业务测试缺口（非阻断，按需安排）

- `mai-specs/998-dual-web-app-shell/` 尚无独立业务测试计划文档；建议在编码实现并行或提测前，由编排者按需调用 `my-create-test-plan` 补齐多角色权限裁剪、6 类 `ErrorPage`、三档视口响应式抽屉与管理端 M1 回归的业务验收用例清单。
