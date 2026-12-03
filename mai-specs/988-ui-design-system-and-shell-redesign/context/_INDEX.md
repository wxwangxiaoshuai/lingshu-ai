# 素材索引 — 988

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|


## 关键发现

- 参考基准：https://www.feishu.cn/?from_site=lark 的视觉语言与组件样式体系（保持代码标识符与源码注释零外部品牌名，严禁出现 Feishu*/Lark* 等命名）。
- 当前前置基础：989 已完成 @lingshu/ui 基于 Radix UI + shadcn/ui 的底层封装与双端原生控件清零；998/999 已建成基础 Token（packages/ui/src/tokens.css）、AppShell（packages/ui/src/app-shell.tsx）与登录布局（packages/ui/src/auth-layout.tsx、auth-visual-showcase.tsx）。
- 三大交付范围：（1）packages/ui 共享组件库全量样式对齐飞书质感；（2）升级 .agents/skills/lingshu-ui-ux 规范与参考文档，并将其显式嵌入 mai SDD 生命周期（my-create-prd / my-create-design / my-review-design / my-implement-code / my-review-code / my-auto-* 等，遵循 my-ai-infra 维护方式）；（3）以 UI 设计总监标准重构登录页与工作台框架（AppShell）两块核心门面。
- 仓库约束提醒：必须严格遵守 AGENTS.md 硬约束——零紫色、零原生 HTML 表单/交互控件、代码标识符与注释零外部品牌名。

## 开放问题

- 登录页与工作台框架重构范围是同时覆盖商家端（apps/web-merchant）与管理端（apps/web-admin），还是优先商家端、管理端次之？
- 将 lingshu-ui-ux 嵌入 mai 生命周期时，是仅在当前项目 .agents/skills/ 中配置/挂载项目级钩子，还是需要同步调整 my-ai-infra 个人库/项目配置以防 mai sync 覆盖？
- 对齐飞书官网及工作台风格时，桌面端默认浅色主题为主，是否需要同步预留或实现暗色主题 Token 映射？
- 登录页重构是否调整左侧/背景品牌视觉区、登录方式切换形态（验证码/密码/扫码占位）以及工作台顶栏/侧边导航轨的信息密度与折叠交互？
