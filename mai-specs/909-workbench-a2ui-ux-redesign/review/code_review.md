# 代码与双 UI 评审记录：Feature 909

> Feature：909（经营总管家工作台与全量 48 场景 A2UI 体验与视觉全面重构） | 评审日期：2026-12-28 | 结论：**通过（0 P0 / 0 P1）**

## 1. 核对结果汇总

| 检查维度 | 结果 | 证据 |
|---|---|---|
| 需求契约与 48 场景覆盖 | 通过 | 覆盖 4 大议题、全量 48 个 A2UI 业务场景与 `lingshu.basic` 16 原语 |
| `@lingshu/shared` + `@lingshu/ui` 构建与 `typecheck` | 通过 | `tsc -p tsconfig.json` 0 错误 |
| `@lingshu/web-merchant` `typecheck` | 通过 | `tsc -p tsconfig.json --noEmit` 0 错误 |
| `@lingshu/ui` 全量单测 | 通过 | 54/54 测试文件 · 267/267 用例通过 |
| `apps/web-merchant` 工作台单测 | 通过 | 10/10 测试文件 · 72/72 用例通过 |
| `pnpm check:constraints`（含 U1–U8 与 UI 规范） | 通过 | L3 门禁 + 30/30 规则测试 + UI 规范全绿 |
| `web-design-guidelines` 离线逐行审计 | 通过 | 0 P0 / 0 P1；已补齐 `workbench-prefill-glow` 的 `prefers-reduced-motion: no-preference` 保护 |

## 2. 人工实机验收建议

- 浏览器打开 `/workbench` 走查新客空态 3 步起步条、4 目标标签切换与回填蓝光反馈；
- 分别抽检 `public_content_intel_card` 空态/有结果态、`asset_picker_card` 点图勾选、`geo_multi_syndicate` Checkbox 与行内切换、`comment_lead_radar` `···` 更多菜单、`map_lead_radar` 首家展开与气泡净人话、`wecom_group_code_confirm` 活码弹窗与 `viral_draft_card` 分镜弹窗。
