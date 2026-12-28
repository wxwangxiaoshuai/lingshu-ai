# 灵枢 AI 设计 Token（v4 · 零紫色）

设计值统一读取 [V4 样板](../../../../docs/design/lingshu-design-v4.html) 的视觉基础与同目录 `theme.css`、`system.css`、`kit.css`、`studio.css`。**明亮科技蓝 + 灵动版已正式定稿为全端唯一视觉真源**：强调色 `--signal`（`#0085FF`）用于图标、聚焦框与选中线，主按钮使用 `--brand`（`#0073EB`），蓝色文字与悬停主操作使用 `--action`（`#0065CE`），按下态 `--pressed`（`#0054AF`），选中浅底 `--selected`（`#E5F4FF`），青绿点缀 `--accent`（`#00D6B9`）；冷调蓝灰中性色为 `--ink`（`#172438`）、`--secondary`（`#475B74`）、`--muted`（`#5D6B7E`）、`--line`（`#E1E9F3`）、`--edge`（`#CBD8E9`）。生产值由 `packages/ui/src/tokens.css` 统一管理，禁止在业务页覆盖。

| 设计角色 | 样板变量 | 产品语义 |
| --- | --- | --- |
| 品牌主色、操作与悬停、按下、选中、点缀 | --brand、--action、--pressed、--selected、--accent | brand、brand-hover、brand-action、surface-selected、accent |
| 主文、次文、辅助 | --ink、--secondary、--muted | content、content-muted、content-subtle |
| 水平细线、控件边 | --line、--edge | hairline、control-outline |
| 成功、警告、失败 | --green、--amber、--red | success、warning、danger |

- HarmonyOS Sans SC。标题 20/600，列表主信息 14/600，正文 13/400，辅助 12，表头 12/500。数字等宽。常规图标 16px、描边 1.8px，导航图标 18px。
- 间距 4、8、12、16、20、24、32px。控件默认高 32px，圆角 6px。菜单 8px、成果 10px、画布与弹窗 16px。普通内容无阴影，画布轻投影，浮层按级加深。
- **AI 按钮统一纯明亮科技蓝（禁蓝青渐变）**：全站所有 AI 入口按钮与普通主按钮均使用纯品牌色 `--brand`（`#0073EB`），通过 `Sparkles` 等图标表达 AI 语义，严禁使用蓝青色渐变按钮。

## 禁用与门禁

- 零紫粉：禁止 `purple|pink|violet|indigo|rose|fuchsia-*` 调色板类（U3）。
- 色值、渐变、阴影字面量只允许出现在 `tokens.css`（U1）；任意值类 `rounded-[..]`、`text-[..]` 等禁止（U2）。
- `apps/*` 只写布局类，颜色 / 字阶 / 圆角 / 阴影经 `Text / Heading / Surface / Divider / Icon` 原语表达（U4）。
- `@lingshu/ui` 新增导出必须登记画廊 `registry.ts`（U5）。
