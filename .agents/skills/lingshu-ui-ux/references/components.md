# 基础组件与反馈规范（components · v4）

> 适用：`packages/ui` 组件沉淀，以及商家端 / 管理端所有弹窗、抽屉、表单、列表、提示与反馈。
> 技术底座：Tailwind + Radix UI 原语 + shadcn 范式（`cn` + `cva` + `@radix-ui/react-*`）+ `sonner`。**业务层严禁原生 `<button>` / `<input>` / `<select>` / `<option>` / `<textarea>`**，缺控件先沉淀到 `packages/ui` 并登记画廊。
> 完整目录与状态矩阵见 [component-catalog.md](component-catalog.md) 与管理端画廊 `/ui-preview`。

## 1. 容器选型（不打断心流）

> **全局防抽屉铁律**：全系统（商家端、管理端、桌面端）非必要不使用右侧抽屉（`Drawer`），优先使用行内展开或居中大弹窗（`Modal`）。若确有特殊场景必须使用抽屉，须先与用户讨论确认后再设计与实现。

| 优先级 | 容器 | 规格 | 适用 | 禁忌 |
|---|---|---|---|---|
| 2 | 行内展开 / 原位编辑 | 直接在卡片或列表行内展开 | 微调文案、改标签、快速开关 | 改一句话就弹 Modal |
| 1 | 居中弹窗 `Modal` | `size="md"`(520px) / `lg`(760px) / `xl`(1040px)，`rounded-xl`。短表单 `viewport="hug"` 贴内容；Tab、步骤或加载后整块替换主内容时用 `viewport="stable"` 锁外壳。一个弹窗只留一根纵向 thin 滚动条 | 绝大多数配置表单、单对象详情、高危确认、扫码支付、`lg`/`xl` 承载复杂多区块配置与对比矩阵 | 超过 5 个字段仍硬塞窄弹窗（应升级 `lg`/`xl` 并分区分栏）；切换页签时让外壳跟着变高 |
| 例外 | 右侧抽屉 `Drawer` | 宽 480–640px，`Esc` 可关 | **默认禁用**；仅当经用户明确讨论同意的特殊对照场景方可使用 | 未经用户确认擅自新建抽屉 |
| 确认 | `AlertDialog` | 标题 + 影响说明 + 动作明确的确认键 | 删除、扣费、对外发布、切主/回滚 | 用 `window.confirm` |

## 2. 按钮与表单

- 常规表单用 88px 右对齐左标签，间隔 12px，标签 13/500，字段间距 16px。长文本、认证、对话内与窄屏改顶部标签。首错聚焦，提示保留至修正。
- 页签和状态筛选统一下划线。状态用 6px 色点加文字。双行记录上下各 9px。复制、收藏和简单切换原位反馈 2.5 秒，同一操作仅反馈一次。
- 空态保留标题、筛选和表头，使用 40px 轻量线性图标、14px 标题与 13px 说明。小区域纯文字。失败原位恢复，重要错误不自动消失。

- `Button`：变体 `primary` / `secondary` / `text` / `danger-outline` / `danger` / `ai` / `link`（**默认变体为 `secondary`**）；尺寸 `sm 28` / `md 32` / `lg 40` / `icon`；按钮内图标统一 `14px` 细描边，加载态保持宽度不抖动。**轻盈质感、纯蓝 AI 按钮与通透禁用态铁律**：去除厚重内高光与脏阴影，**全站所有 AI 入口按钮（`variant="ai"` 与 `variant="primary"`）统一使用纯明亮科技蓝（`bg-brand`）并可搭配 `Sparkles` 图标，严禁使用蓝青色渐变按钮**；主操作与 AI 入口悬停轻盈提亮并配极轻底部负扩散微光；**所有禁用态保留各自低饱和通透色相**（主操作与 AI 入口统一雾蓝底、次操作纯透白细边、危险雾粉细边、文字柔和浅灰蓝），严禁把所有禁用按钮压成死灰块。每个操作区域最多一个主按钮。只读视图允许没有主按钮。有明确提交任务时显式使用 `variant="primary"` 主操作（商业支付/续费/升级 CTA 必用 `variant="primary" size="lg"`），严禁漏写 `variant` 导致主按钮退化为灰白次按钮；商业动作须贴近业务上下文（如订单改价置于支付流水区而非顶部订单号栏）。
- 表格行内操作规范（**全系统一铁律**）：所有列表/表格右侧操作列统一以管理端文字按钮样式为基准——常规查看/编辑/版本/恢复/启用/更多图标（`...`）一律使用 `variant="text"`（品牌蓝轻量文字按钮）；冻结/停用/归档/拒绝等负向或风险动作使用 `variant="danger-outline"`；仅极高优即时转化或审批动作（如「去支付」「通过」「待人工复核」）可使用 `variant="primary" size="sm"`；**严禁在表格行内使用 `variant="secondary"`（灰白描边块）或 `variant="ghost"`，杜绝灰扑扑的方框堆砌**。
- `SegmentedControl`：采用冷灰浅凹槽（`bg-surface-subtle` + `hairline` 细边）+ 选中项纯白轻浮滑块（`bg-surface` + `text-brand` + 极轻投影），轻盈清晰，禁止厚重框线或灰底黑字沉闷态。
- 表单：`FormField` 统一承载标签 / 说明 / 错误并向控件注入 `id` 与 `aria-*`；控件有 `TextInput` / `PhoneInput` / `PasswordInput` / `SmsCodeInput` / `SelectInput` / `Combobox` / `Textarea` / `Checkbox` / `RadioGroup` / `Switch` / `SegmentedControl`。
- **单层聚焦环铁律（全站表单通用）**：所有输入类外壳（`input` / `select` / `textarea` / 搜索容器）聚焦时一律 `outline: none`，**严禁出现「原生边框 + 间隙 + 外层 outline」两层外圈**；统一将自身单层边框高亮为品牌蓝并叠 `3px` 无断层柔和微光；错误态单层危险色边框 + 柔红微光 + 字段下方修正文案；禁用态不可交互且文字用 `content-disabled`。
- 手机号 / 验证码 / 账号字段设置 `autoComplete`、`inputMode`，关闭拼写检查；验证码倒计时用等宽数字。
- 即时生效的设置用 `Switch`；需要提交的选择用 `Checkbox` / `RadioGroup`；2–4 个互斥视图用 `SegmentedControl`。

## 3. 四级反馈体系（严禁混用）

| 层级 | 组件 | 位置与时长 | 适用 |
|---|---|---|---|
| L1 轻反馈 | `toast`（`AppToaster`） | 顶部居中，约 2.5s，同屏 ≤ 3 | 保存或新建成功、指令已发送 |
| L2 异步通知 | `Notification` | 右上，约 6s（悬停暂停），带 1 个直达动作 | 任务完成、捕获高意向线索、新增待确认 |
| L3 系统告警 | `TopBanner`（壳层 `topBanner` 槽） | 画布顶缘，不自动消失 | 租户冻结、桌面端离线、算力透支 |
| L4 局部提示 | `InlineCallout` | 贴近触发源 | 表单接口错误、违禁词改写、局部说明 |

样式：白底 + 1px 细描边 + `shadow-overlay` + 左侧语义图标；`AppToaster` 不开启彩色底；业务代码不直接调用 `sonner`、`alert`、`confirm`。

## 4. 数据与状态

- `DataTable`：排序、数字右对齐等宽；必须覆盖加载 / 空 / 错误（可重试）/ 正常四态；> 50 行考虑分页（`Pagination`）。**宽表操作列永久可见铁律**：列数较多存在横向滚动时，首列主标识须设 `sticky: 'left'`，右侧「操作」列必须设 `sticky: 'right'` 永久固定可见，中间业务列自由横向滚动。**对象标识可读性铁律**：涉及租户、知识库、门店、用户、订单等实体列时，严禁只展示内部 ID（如 `ten_xxx`、`kb_xxx`），必须主行展示人类可读名称、次行用等宽小字展示 ID（支持复制/悬停查看完整值），筛选框应同时支持按名称与 ID 检索。
- 运营审计与版本历史视图：面向运营/业务人员展示版本快照或配置变更时，必须呈现**结构化中文业务摘要 + 相邻版本字段级 Diff 对比**；**严禁直接裸铺 `JSON.stringify` 代码块**，原始技术快照仅允许折叠收纳于底部 `Accordion` 供研发排障。
- `LightTable` 与 `DataTable` 遵循 [V4 表格样板](../../../../docs/design/lingshu-design-v4.html#table)。固定表头与普通表头同色，操作列分别使用 `stickyActions` 和 `sticky: 'right'`。
- `LightTable`：无竖向边框、仅水平轻线、白色表头配 12px 次级列名、悬停使用 workspace 淡冷底；行高 ≥ 48px。**单元格颜色已由容器统一，业务不再写 `text-*` / `bg-*`**。
- `StepRail`：`pending` / `current` / `complete` / `blocked` 四态；完成勾使用 `step-check` 动效。
- `PageSkeleton` / `EmptyState` / `ComingSoonState` / `ErrorPage`：给出明确下一步；占位 =「数据接入中」。
- `Tag` / `StatusBadge`：七色相 + 灰，文字用加深 `-fg`；状态不能只靠颜色，必须有文字。
- 文本与表面：业务层用 `Text` / `Heading` / `Surface` / `Divider` / `Icon` / `linkClassName` / `subNavItemClassName` 表达视觉，不手写颜色类。

## 5. 键盘与可访问性

- 所有浮层基于 Radix：焦点陷阱、`Esc` 关闭、焦点回位；`Tabs` / `SegmentedControl` 支持方向键；`CommandPalette` 支持 `Ctrl/⌘ + K`。
- 图标按钮必须有 `aria-label`；装饰图标 `aria-hidden`；异步更新用 `role=status` / `aria-live=polite`。
- 输入法组字期间（`isComposing`）Enter 不触发提交（对话输入框）。
