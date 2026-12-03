# 壳层、认证页与首页布局（layout-shell · v4）

> 适用：`AppShell` / `Topbar` / `PageContainer` / `AuthLayout` / `AuthHero`。源码在 `packages/ui/src/shell/`、`auth/`。

## 1. 壳层布局（权威基准：`docs/design/lingshu-design-v4.html`）

| 布局 | 使用端 | 宽度 | 导航形态 |
|---|---|---|---|
| `sidebar`（merchant） | 商家端（默认） | 220px（折叠 60px） | 透明融入冷灰微光底板（`bg-app-backdrop`）；「AI 经营总管家」顶部 `featured`（`ai-border` / 激活 `bg-ai-solid` + 青绿在线点）；普通选中项纯白浮雕胶囊；「设置」沉底固定（`footerGroup`） |
| `sidebar`（admin） | 管理端 | 232px（折叠 60px） | 文字侧栏，分组小标题 + 折叠；激活项纯白浮雕胶囊 |

- **共用材质与空间**：48px 三段式顶栏（`Topbar`：左侧品牌与折叠 · 居中 288px 微凹槽 `⌘K` 命令栏 · 右侧 `trailing`），取消生硬十字分割线；主画布为带 `12px` 圆角、极轻描边、蓝调微影与顶部微光（`bg-canvas-stage`）的悬浮容器，距右侧与底部留 `8px` 呼吸缝。
- **顶栏右侧控件规范**：
  - 门店切换器使用 `Button variant="subtle"`（32px 柔和微胶囊，悬停浮起纯白与极轻阴影，不突兀变蓝描边，不弹重复 Tooltip）；单店且无管理权限时隐藏。
  - 通知、帮助图标使用 `Button variant="ghost" size="icon"`。
  - 头像菜单使用 `Button variant="ghost"` + 32px 品牌蓝渐变实心 `Avatar`（`bg-avatar-brand` + 2px 白环）+ `14px`（`size="body"`）中粗用户名 + 下拉箭头；弹层含套餐/积分摘要卡、「关于灵枢」、退出登录。
- **空态与即将上线状态页（`ComingSoonState`）**：叠加 `bg-tech-grid` 精密点阵肌理、`ai-border` 图标容器、「能力接入中」微标、能力预告胶囊与 `Button variant="ai"` 主按钮；外层 `PageContainer` 已展示副标题时，卡片内改用行动引导语，避免文案复读。
- **键盘与响应**：`Ctrl/⌘ + K` 打开 `CommandPalette`；页面首位是「跳到主内容」`skip-link`；`<main>` 可程序化聚焦；`lg` 以下导航收进抽屉；认证页主视觉在 1000px 以下隐藏，只留表单。

## 2. 认证页

- 左：`AuthHero`（放大的品标 + 光环 + 4 张说明标签，入场只播放一次，装饰层整体 `aria-hidden`）；右：表单，最大宽 380px，标题 24px 半粗。
- 输入与主按钮统一 `control-auth`（40px）；错误信息写在字段下方；手机号错误文案「请输入 11 位手机号」。
- 管理端登录只有手机号 + 密码，不出现注册、找回、权益与帮助噪音。

## 3. 商家首页：现有工作台

- 居中标题区（当前门店胶囊 + 标题 + 一句说明）+ 一体化输入容器（多行输入、场景示例、发送；Enter 发送、Shift+Enter 换行、输入法组字期间不发送）+ 按权限显示的「快捷场景入口」卡片。
- 发送在 AI 对话能力（007）接入前仅提示「接入中」，不触发任何执行。

## 4. 管理端概览

- 顶部「待处理事务」条（无接口时计数显示「—」，不得写成“暂无”）→ 4 个 `StatCard` → 两张「数据接入中」占位卡 → 最新入驻商家 `DataTable`。

## 5. 自检清单

- [ ] 无卡片套卡片；圆角 `sm 6 / md 8 / lg 12 / xl 16` 对应用途（见 tokens.md）
- [ ] 无彩色底 Toast；成功 / 失败反馈走 4 级体系（见 components.md）
- [ ] 无研发占位语、裸枚举、需求编号
- [ ] `apps/*` 零颜色 / 字阶 / 圆角 / 阴影类，零原生表单控件
- [ ] 1000 / 1280 / 1440 / 1920 宽无横向滚动、无裁切
