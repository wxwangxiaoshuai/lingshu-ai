# 门面布局、工作台空间层级与反粗糙自检清单（layout-shell）

> 适用场景：双端登录/认证页（`AuthLayout`）、工作台框架（`AppShell` / `PageContainer`）及默认首页（`WorkbenchPage`）。

## 1. 登录与认证门面规范（极简非对称双栏）

- **比例与留白**：桌面端采用 `42% / 58%` 非对称双栏（`lg:grid-cols-[minmax(400px,42%)_1fr]`），窄屏自动收敛为纯白单栏。
- **左栏秩序展示（`AuthVisualShowcase`）**：
  - 严禁堆砌 2×2 营销广告卡、渐变大字或一排胶囊标签。
  - 采用低饱和度蓝白弥散背景（`color-mix` 7% 品牌蓝 + 7% 轻盈青），仅保留：左上 `BrandLogo` + 双行克制品牌主张 + **1 块抽象产品秩序微缩视窗** + 底部单行低对比度安全注记。
- **右栏表单区（`AuthLayout`）**：
  - 表单最大宽 `380px`，垂直居中偏上（`pb-12 pt-4` 视觉黄金位），无多余嵌套卡片框。
  - 标题 `24px` 字重 `600` 炭黑主字（`#1F2329`），副标题 `14px` 中性灰（`#646A73`）。
  - 登录表单输入框与主提交按钮统一高度 `40px`（`h-control-auth`），通过 `cn()` 确保确定生效。
  - 底部信任信息收敛为极简低对比度一行文字（`12px` `#8F959E`），以 `·` 分隔，去掉拥挤图标徽章。
- **管理端硬约束**：管理端登录仅支持手机号 + 密码，严禁出现注册、自助找回、权益横条或帮助中心噪音。

## 2. 工作台一体化空间层级（`AppShell`）

- **底板灰托起纯白圆角画布**：
  - 外框、顶栏（高 `48px` `h-12`）与侧边栏共享统一浅灰底板 `--color-canvas`（`#F2F3F5`），**取消顶栏底边框与侧栏右边框的十字硬分割**。
  - 桌面端主内容区以纯白画布（`bg-surface`）+ 左上 `12px` 圆角（`lg:rounded-tl-xl`）+ 极细顶左描边（`lg:border-l lg:border-t lg:border-hairline`）嵌入右下主区域。
- **导航与折叠态**：
  - 展开宽 `220px`（商家端）/ `228px`（管理端），折叠宽 `60px`（`w-[60px]`）。
  - 导航项高 `36px`（`h-9`）、圆角 `6px`（`rounded-sm`）；激活态为纯白微影轻卡（`bg-surface text-brand shadow-xs`），分组小标题采用 `12px` 弱提示灰（`text-content-subtle`）。
- **告警条分层**：
  - **L3 阻断告警（`TopBanner`）**：通过 `AppShell.topBanner` 槽位贴合纯白画布顶缘吸顶渲染，不随内容滚动消失。
  - **可关闭福利/引导条（`DismissibleNoticeBar`）**：保留在 `<main>` 内容流顶部随页面滚动，避免矮屏视口长期被挤压。

## 3. 反粗糙与审美自检清单

- [ ] 无 `rounded-2xl` 泛滥（控件 6px、卡片/浮层 8~10px、弹窗与主画布 12px）
- [ ] 无彩色底 Toast（统一白底细框轻阴影胶囊 + 左侧语义实心图标）
- [ ] 无卡片套卡片双重边框（`WorkbenchPage` 等输入区一体化呈现）
- [ ] 无内部研发占位语（如需求编号 `007`、面向普通商家的 `A2UI`/`RLS`、后端裸枚举 `platform_admin`）
- [ ] 除 `packages/ui/src/tokens.css` 外无任何硬编码 Hex 色值；源码与注释零外部品牌名
- [ ] 编码提交前与代码评审阶段已完成 `web-design-guidelines` 离线逐行审计（直读 `.agents/skills/web-design-guidelines/references/command.md`）
