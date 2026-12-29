# 灵枢 AI 设计系统 V4（唯一权威视觉真源）

[打开 V4 设计稿](./lingshu-design-v4.html)。直接用浏览器打开，保留同目录脚本、样式、场景及字体。所有样例离线运行，未接入真实数据。页面使用原生控件演示，产品代码通过 `@lingshu/ui` 实现。

**已正式定稿**：默认态「灵动版（`studio`）+ 明亮科技蓝（`--signal: #0085FF` / `--brand: #0073EB` / `--accent: #00D6B9`）」已固化为灵枢 AI 全端唯一权威视觉真源；右上角保留「基础版」与「原清透蓝」仅作历史对照。可在通用控件暂停任务，在表单填写内容查看实时预览，在 AI 工作台聚焦输入查看波纹变化。完整场景顶部选择页面，桌面可独立打开。按 ⌘ K 或 Ctrl K 搜索目录，场景内快捷键由场景自身处理。

## 通用组件与组合

| 入口 | 内容 |
|---|---|
| [视觉基础](./lingshu-design-v4.html#spec) | 品牌蓝对照、冷调蓝灰、字体、图标、间距 |
| [品标与语义色](./lingshu-design-v4.html#brand) | 飞燕尺寸、深浅背景、功能图标、层次、布局、字体许可 |
| [通用控件](./lingshu-design-v4.html#controls) | 主次操作、选择、菜单、开关、色点、进度、提示、弹窗、行内展开 |
| [按钮与输入矩阵](./lingshu-design-v4.html#matrix) | 变体、尺寸、悬停、按下、禁用、只读、输入状态 |
| [表单与校验](./lingshu-design-v4.html#forms) | 左侧与顶部标签、日期、说明、首错聚焦 |
| [验证与上传](./lingshu-design-v4.html#fields) | 手机、密码、验证码、可搜索选择、日期范围、文件拖放 |
| [表格与筛选](./lingshu-design-v4.html#table) | 搜索、下划线页签、固定列、分页、明细、空结果恢复 |
| [数据与展示](./lingshu-design-v4.html#data) | 面包屑、指标、折线、环形、条形、时间线、滚动区、代码复制、折叠 |
| [反馈与状态](./lingshu-design-v4.html#feedback) | 原位、轻提示、危险确认、横幅、空态、骨架、无权限、网络恢复 |
| [浮层与通知](./lingshu-design-v4.html#overlay) | 命令搜索、异步通知、可关闭公告、局部提示、接入中、错误边界 |
| [AI 场景卡片](./lingshu-design-v4.html#blocks) | 目标、执行计划、协作成员、成果、审批、线索、洞察、未授权、固定与续写 |
| [管理端概览](./lingshu-design-v4.html#admin) | 待办、指标、平台趋势、系统健康、商家列表 |

## 场景样板

| 入口 | 主要路径 |
|---|---|
| [AI 工作台](./lingshu-design-v4.html#merchant) | 输入优先、历史会话、协作播放、步骤折叠、成果、审批、断线、归档 |
| [经营驾驶舱](./lingshu-design-v4.html#dashboard) | 早报摘要、问数生图、异常雷达、北极星 KPI、AI 省人 ROI、全域漏斗与个人 Pin |
| [审批中心](./lingshu-design-v4.html#approvals) | 待审批、全部记录、自动授权、居中详情、行内展开、修改与驳回 |
| [知识库](./lingshu-design-v4.html#knowledge) | 分组书架、文档、片段、原件、问答与检索 |
| [技能库](./lingshu-design-v4.html#skills) | 双视图、来源筛选、编辑、连接依赖 |
| [连接器](./lingshu-design-v4.html#connectors) | 连接、管理、导入、可见范围与授权状态 |
| [员工与资源](./lingshu-design-v4.html#resources) | 团队、角色卡、能力与资源切换 |
| [机甲与职业档案](./lingshu-design-v4.html#team) | 眨眼、唤醒、能力、成果、协作与边界 |
| [团队成员](./lingshu-design-v4.html#org) | 成员、邀请、角色、申请、单店与多店 |
| [门店管理](./lingshu-design-v4.html#stores) | 列表、编辑与范围 |
| [企业认证](./lingshu-design-v4.html#kyb) | 宽屏核对、窄屏填写、核验、异常、档案、流水、解除 |
| [登录与注册](./lingshu-design-v4.html#merchant-login) | 商家认证、验证码、注册、邀请与校验 |

旧查询参数 merchant、admin、login、merchant-login、spec 均可打开相应组合。历史需求稿仅供追溯。订阅与计费及全部组件沿用现行产品，经营驾驶舱已合入 `#dashboard` 样板。抽屉仍按工程宪章限制，不作为通用选择。字体见 [许可](./fonts/LICENSE.txt)。

## 通用组件评审

先看验证与上传、按钮与输入矩阵、浮层与通知。各样板共用 kit.css 与 kit.js，文件队列和选择器分别由 uploads.js、pickers.js 演示。业务实现优先对照 packages/ui/src 的 FileUploader、Button、DatePicker 与 Notification。

- 上传支持点击、拖放、多选、继续、重试、替换与移除。初始三条为示例。失败替换可取消并恢复原文件。仅模拟进度，不读取文件内容，不上传。文件类型与单个 20 MB 为展示配置，正式业务按能力传入限制。
- 员工搜索支持键盘选择。日期范围使用单个入口、跨月日历、近 7 天和近 30 天快捷操作。
- 简单切换使用原位反馈。保存轻提示持续 2.5 秒。一般通知显示 6 秒，悬停或焦点进入时暂停。风险与失败通知保留至处理或关闭。
