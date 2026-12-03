# 组件目录（component-catalog）

> 状态：**L1 已实现**（`@lingshu/ui`，画廊 `/ui-preview` 展示状态矩阵）；**L2 / L3 仅登记**接口草案与视觉规格，不在 986 实现（FR-11）。新增导出必须先登记画廊 `apps/web-admin/src/gallery/registry.ts`（门禁 U5）。

## L1：基础组件（已实现）

| 类别 | 组件 |
|---|---|
| 语义原语 | `Text`、`Heading`、`Surface`、`Divider`、`Icon`、`linkClassName`、`subNavItemClassName` |
| 操作 | `Button`、`ButtonGroup`、`Tabs`（`UnderlineTabs`）、`SegmentedControl`、`DropdownMenu` |
| 表单 | `FormField`、`TextInput`、`PhoneInput`、`PasswordInput`、`SmsCodeInput`、`SelectInput`、`Combobox`、`Textarea`、`Checkbox`、`RadioGroup`、`Switch` |
| 展示 | `Card`、`StatCard`、`MetricCapsule`、`Tag`、`StatusBadge`、`Avatar`、`AppIcon`、`Progress`、`Skeleton`、`Breadcrumb` |
| 数据 | `DataTable`、`LightTable`、`Pagination`、`StepRail`、`A2UISurface` |
| 浮层与反馈 | `Modal`、`Drawer`、`AlertDialog`、`CommandPalette`、`Tooltip`、`Popover`、`toast` / `AppToaster`、`Notification`、`TopBanner`、`InlineCallout`、`DismissibleNoticeBar` |
| 状态页 | `PageSkeleton`、`EmptyState`、`ComingSoonState`、`ErrorPage`、`AppErrorBoundary` |
| 壳层与认证 | `AppShell`、`Topbar`、`PageContainer`、`AuthLayout`、`AuthHero`、`BrandMark`、`BrandLogo`、`AboutDialog` |

## L2：登记（交付 Feature：991 / 992 / 987）

| 组件 | 接口草案 | 视觉规格 | 交付 |
|---|---|---|---|
| 图表套件 `Chart*` | `data` / `series` / `xKey`，色板顺序取 `dataviz-1..6` | 见 [data-viz.md](data-viz.md)；`lg` 圆角容器 + `outline` 描边，轴线 `hairline` | 991 |
| `Upload` | `accept` / `maxSize` / `onUpload(file)` → 进度；拖拽与点击双入口 | 虚线 `control-outline` 区，进度用 `Progress`，失败用 `InlineCallout` | 992 |
| 日期选择 `DatePicker` / `DateRange` | `value` / `onChange`，`Intl.DateTimeFormat` 输出 | 控件外壳同 `TextInput`，面板 `shadow-overlay` | 992 |
| `Timeline` | `items: { time, title, detail?, status }[]` | 竖向轨，状态点沿用 `StepRail` 四态 | 987 |
| 代码块 `CodeBlock` | `code` / `language` / 复制按钮 | 等宽字体，`surface-subtle` 底，`md` 圆角 | 987 |
| `Accordion` | `items` / `type: single\|multiple` | 水平 `hairline` 分隔，展开动效 ≤ 300ms | 992 |
| `ScrollArea` | 包裹滚动容器，细滚动条 | 滚动条使用 `outline`，悬停加深 | 991 |

## L3：登记（交付 Feature：007）

| 组件 | 接口草案 | 视觉规格 |
|---|---|---|
| A2UI 套件（对话流原生卡片） | 由 `@lingshu/shared` 的 A2UI 契约驱动：`kind` 判别联合 + `state` 三态 + 确认动作 `actionId` | 无外框平铺在居中阅读流；块用 `outline` 描边 + `lg` 圆角；原位生长与收敛，见 [a2ui-patterns.md](a2ui-patterns.md) |
