# 989: 代码目录规范治理与 Radix+shadcn UI 组件体系升级

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | simple |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | apps/api,packages/ui,apps/web-admin,apps/web-merchant,.agents |

## 一句话描述

清理 apps/api 散落 infra 与测试文件、隔离 in-memory-db 出生产目录；按 Radix UI + shadcn/ui 范式全面升级 @lingshu/ui 并清零双端原生 HTML 交互控件；将目录归属与禁止业务层使用原生 UI 组件写入 AI Coding 规范与自动化静态门禁。

## 背景

代码规范检查发现两大问题：1) apps/api/src/infra/ 与 apps/api/src/ 根目录存在无归属目录的散落文件（含 in-memory-db.ts 及按编号命名的 feature-996.test.ts）；2) web-admin 与 web-merchant 存在 22 处原生 <button>、1 处原生 <textarea> 及底层为原生 <select> 的 SelectInput，未完全基于 Radix UI + shadcn 封装为 @lingshu/ui 公用组件。

## 关键决策

- **A1（API 目录与内存假库隔离）**：`infra/sms/` 与 `infra/session/` 按能力建子目录；`in-memory-db.ts` 及 8 个 `*.in-memory.store.ts` 迁出 `apps/api/src/` 隔离到 `apps/api/test/fixtures/`，生产 `buildApp` 彻底零内存假库并在缺真实中间件时 Fail-Fast；`src/` 根目录 5 个测试文件按语义归位（消除 `feature-996.test.ts` 编号命名）。
- **A2（Radix UI + shadcn 全量升级、双端清零与去外部品牌化）**：`packages/ui` 引入 `cn`/`cva` 与 Radix `Slot`/`Select`/`DropdownMenu`/`Tabs`，全量替换 `web-admin` 与 `web-merchant` 全部原生 `<button>/<textarea>/<select>/<option>`；全仓将 `FeishuButton`/`LarkCard` 重命名为中立组件 `Button`/`Card` 并清零源码外部品牌注释，全部固化至 AI Coding 规范与 L3 自动化门禁（`scripts/check-constraints.mjs`）。
- **A3（流程档位）**：`simple`（Feature → TECH_DESIGN → 架构评审 → 实施 → 代码评审 → P1/P2 修复 → 全仓验收）。

## 交付与验收摘要

- 有效设计：[TECH_DESIGN.md](design/TECH_DESIGN.md)
- 全仓验证：`node scripts/check-constraints.mjs`（0 违规）、`pnpm typecheck`（13/13）、`pnpm build`（8/8）、`pnpm test`（13/13）全部通过。

## 上下文索引

- [素材索引](context/_INDEX.md)
