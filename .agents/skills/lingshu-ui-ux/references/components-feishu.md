# 基础组件与 4 级通知反馈规范（components-feishu v3.0）

> 适用场景：`packages/ui` 组件沉淀，以及商家端/管理端所有弹窗、抽屉、表单、列表、提示与反馈交互。
> 技术底座：基于 **Tailwind CSS + Radix UI 原语 + shadcn 范式（`cn` + `cva` + `@radix-ui/react-*`）+ `sonner`**，**严禁业务层直接使用原生 `<button>` / `<input>` / `<select>` / `<option>` / `<textarea>`**。

## 1. 容器选型铁律（不打断心流原则）

| 优先级 | 容器形态 | 尺寸与行为 | 适用场景 | 禁忌 |
|---|---|---|---|---|
| **1（首选）** | **行内展开 / Inline Edit** | 直接在卡片/列表行内展开编辑区 | L2 审批单内微调文案、改标签、快速开关 | 严禁为了改一句话弹出 Modal |
| **2（次选）** | **右侧抽屉 Drawer** | 宽 `480px~640px`，右缘贴边无多余左圆角，左侧 `border-l border-hairline shadow-overlay`，`ESC` 可关 | 查看线索交接单、编辑品牌知识库、门店/账号配置 | 避免跳离当前主工作台页面 |
| **3（克制）** | **居中弹窗 Modal** | 宽 `420px~520px`，`12px` 圆角（`rounded-xl`），头部/正文 `px-6 py-5`，底部 `px-6 py-4` 右对齐左次右主，关闭按钮为 `28px×28px` Lucide `X` 图标 | 高危不可逆确认、9.9 元 KYB/支付扫码、积分不足强提醒 | **严禁超过 5 个字段的长表单塞进 Modal** |

## 2. 按钮与表单控件规范

- **Button**：圆角 `6px`（`rounded-sm`）；高度 `28 / 32 / 36px`（登录主提交 `40px` `h-control-auth`）；`primary` 纯净品牌蓝（无脏阴影）；单视觉区块最多 1 个 `primary` 按钮；加载态采用 grid 叠层保持宽度不抖动。
- **表单控件（`TextInput` / `PhoneInput` / `PasswordInput` / `SmsCodeInput` / `SelectInput` / `Textarea`）**：
  - 圆角 `6px`（`rounded-sm`），外壳必须用 `cn()` 合并 `className` 确保外部高度类（如 `h-control-auth`）确定生效。
  - 默认描边 `#D0D3D6`（`border-control-outline`），Hover/Focus 描边 `#3370FF` + `2px` 柔和蓝光环（`ring-2 ring-brand/15`）；占位符使用 `text-content-subtle`。
  - `SmsCodeInput` 倒计时强制 `font-mono tabular-nums` 防数字抖动。
  - `UnderlineTabs` 列表容器带通栏 `1px` 底基线 `border-b border-hairline`，激活态 `2px` 品牌蓝底条贴合基线。
  - `SelectInput` / `DropdownMenu` 下拉面板采用 `8px` 圆角（`rounded-md`）+ `shadow-overlay` + `32px` 行高选项（`h-8 rounded-sm`）。

## 3. Toast / 通知 / 告警 4 级反馈体系（严禁混用）

统一封装在 `packages/ui`（`AppToaster` **严禁开启 `richColors`**），严禁业务代码调用 `window.alert` / `window.confirm` 或直引 `sonner`：

| 层级 | 组件 | 位置与时长 | 视觉样式 | 适用场景 |
|---|---|---|---|---|
| **L1 轻反馈** | **Toast** | 顶部居中（`offset={20}`）；`2.5s` 自动消失，同屏最多 3 条 | **纯白背景 `#FFFFFF` + `1px` `#EBEDF0` 细描边 + `shadow-overlay` + `8px` 圆角 + 左侧语义实心图标（绿/蓝/橙/红）+ `#1F2329` 主字** | 复制成功、保存成功、指令已发送 |
| **L2 异步通知** | **Notification 浮卡** | 右上角；`6s` 自动关（Hover/Focus 暂停），Lucide `X` 关闭 | 白底 `rounded-lg`（`10px`）`1px` 细框 + `shadow-overlay` + 1 个直达动作链接 | 异步任务完成、捕获高意向线索、新增 L2 待审批 |
| **L3 系统告警** | **TopBanner 通栏** | 挂载于 `AppShell.topBanner` 贴合纯白画布顶缘吸顶；高 `40px`；不自动消失 | 浅暖橙（预警）/ 浅红（阻断）+ 底细线 `border-b border-hairline` | 租户冻结只读、桌面端离线、算力透支 |
| **L4 局部提示** | **InlineCallout** | 紧贴触发源（表单顶部或 A2UI 块内部） | `8px` 圆角（`rounded-md`）+ 左侧 4 态语义图标 + 浅语义底 | 表单接口错误、违禁词高亮改写、局部说明 |

## 4. 竖向步骤轨、轻表格与状态兜底

- **`StepRail` 四态区分**：`pending`（浅灰空心圆 + `text-content-subtle`）、`current`（品牌蓝实心圆 + `ring-4 ring-brand/15`）、`complete`（纯净绿实心圆 + `text-success`）、`blocked`（珊瑚红圆点 + `ring-4 ring-danger/15`）。
- **`LightTable`**：无竖向边框、仅保留 `#EBEDF0` 水平轻线、表头 `#F5F6F7` `12px` 灰字、Hover `#F5F6F7/60`。
- **三态兜底（`PageSkeleton` / `EmptyState` / `ComingSoonState` / `ErrorPage`）**：容器圆角统一收敛至 `rounded-lg`（`10px`），空态与异常态必须给出明确下一步动作。
