# 986 设计评审清单签字

> 日期：2026-12-04 | 签字人：wangxing（负责人，本轮确认） | 对照：`.agents/skills/lingshu-ui-ux` 第 5 节红线与 `references/layout-shell.md` 自检清单 | 范围：登录页、商家端定稿（侧栏 + 现有工作台）、管理端概览、`packages/ui`

| 项 | 结论 | 依据 |
|---|---|---|
| 无紫粉；除 tokens.css 外无十六进制 / 任意值 | 通过 | `pnpm check:constraints` U1–U3 |
| apps 只写布局类，无原生表单控件 | 通过 | U4；业务源码检索无原生 button / input / select / textarea |
| 新导出已登记画廊并有状态与键盘测试 | 通过 | U5；`pnpm test`（ui 63、商家端 16、管理端 8） |
| 圆角、阴影、字阶与规范一致；动效尊重减少动态效果 | 通过 | tokens.css 与规范已对齐；`prefers-reduced-motion` 将动画时长置 0 |
| 标识符与文件名无外部品牌 | 通过 | `check-ui-spec`；`components-feishu.md` 已更名 |
| 可访问性审计无未关闭 P0 / P1 | 通过 | `review/web-design-audit.md`；图标轨相关项已随代码删除 |
| 1000 / 1280 / 1440 / 1920 无裁切 | 通过 | `review/screenshots/merchant-workbench-*.png`（2026-12-04 重拍）；1000 宽侧栏收进抽屉 |
| 登录页首屏不被字体挡住 | 通过 | 本地生产构建首次内容绘制 180ms（见截图说明） |
| 文案无研发黑话 | 通过 | 工作台卡片说明中的「HITL」已改为「分级人工确认」 |

**结论：通过。** 华为已确认 HarmonyOS Sans 网页子集可以按当前方式使用（2026-12-04）。
