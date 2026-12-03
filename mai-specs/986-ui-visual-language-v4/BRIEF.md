# 986: AI-Native 视觉语言 v4 与组件体系全面升级

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/ui,apps/web-merchant,apps/web-admin,.agents/skills/lingshu-ui-ux,scripts/check-constraints.mjs |

## 一句话描述

以 docs/ui 设计稿作为品质下限（而非目标），重建 Token 与设计语言真源，重做双端登录页与 AppShell 壳层，交付 L1 组件体系与全组件画廊，并以评审清单和扩展门禁防止后续 UI 走偏。

## 背景

998 视觉专项评审确认：现有规范偏离设计稿且仅有禁止项，Token 缺少科技感维度，组件仅约 22 个，登录页与壳层观感不达标。承接并替代 988。

## 关键决策

- 2026-12-03 Stage 0 对齐：
  1. 承接并替代 988；998 保持 done；L2/L3 组件按消费驱动延后（L2 随 991/992/987 等开工，L3 随 007）。
  2. 字体采用 Inter + HarmonyOS Sans（HarmonyOS Sans 约束：不修改、不单独售卖、保留版权声明、嵌入软件显著声明）；网页端中文子集化/WOFF2 是否算修改待向华为确认，确认前网页端中文降级为系统字体栈。
  3. **设计基线调整**：`docs/ui` 六张稿是「品质下限」而非目标，负责人要求给出优于稿的更好设计；不再以「对稿还原」作为验收，改为「不低于稿的信息完整度 + 明显高于稿的质感与 AI-Native 体验」。素材（主视觉、形象、头像、Logo）由设计方案阶段一并产出，不以稿素材为准。
  4. 商家端侧栏允许「一层分组、点击展开」，分组须专业、按业务闭环组织（具体分组由方案阶段给出并经负责人确认）；放开 998 的类型约束但不做无限树。
  5. **设计方向（待最终确认范围）**：负责人选定「A 光感空间」视觉 + 「C 生成式画布」交互范式（不选精密仪表）。Demo：`context/demo/direction-demo.html`（A/B 对比，B 已否决）、`context/demo/generative-canvas-demo.html`（A+C）。C 对 998 路由与导航体系的影响范围待在方案阶段确认。
  6. **范式定稿（2026-12-03）**：A 光感视觉 + C 生成式画布仅用于商家首页与总管家页，其余页面固定页面，管理端采用异常优先仪表盘，保持 998 路由；默认「阅读优先」（实白内容面、低饱和氛围、仅状态类动效，禁无限循环装饰动画），「展示效果」为可选；986 只交付画布容器与块组件，不含 AI 编排（属 007）。
  7. 桌面端 `desktop-agent` 本次不纳入；Token 与组件保持可复用，桌面端后续单独 Feature。
- 2026-12-03 视觉定稿：经 V1~V4 Demo 迭代，负责人确认 V4 方向（科技蓝 `#1A66FF` + 青绿、干净中性底 + 多彩语义、轻阴影层次、Logo「枢纽三叶」精修方向、次要 / 删除按钮加重）。定稿 Demo：`context/demo/tone-v4-demo.html`。后续每个 UI 需求须先按此方向细化精修稿再编码（PRD FR-14 / BR-14）。
- 2026-12-03 **商家端定稿（覆盖上文第 5、6 条中商家端部分）**：负责人确认商家端沿用「侧栏壳层 + 现有工作台首页」为定稿，不再交付图标轨与生成式画布首页；画布组件、块契约（`canvas.ts`）、`rail-shell`、`WorkspaceTabs` 及相关画廊样张、一次性迁移脚本等未使用代码已于同日删除（无技术债）；`docs/design/` 重复的字体与设计稿改为符号链接。PRD 已同步（FR-05、FR-07、CR-01、UI-02、AC-07/08/11/12）；技术方案 D-06 / D-07 / D-08 / D-10、任务 T-10 / T-12 与 §4 的商家端测试选择器描述待按此调整（`merchant-nav` 分组映射、门店切换入顶栏、账本摘要入头像菜单已落地）。商家端 `review/screenshots/` 旧图已标注为历史方向稿，待按定稿重拍。
- 2026-12-03 设计源文件改为离线 HTML：负责人决定不为 Figma 额外付费，精修稿与规格统一沉淀在 `spec/design/lingshu-design-v4.html`；Figma 中已建的部分不再维护。

## 阶段产物

| 阶段 | 产物 | 状态 | 说明 |
|---|---|---|---|
| PRD | [spec/PRD.md](spec/PRD.md) | 已生效 | 有效需求与 AC 维护源；模板 `mai-specs/_templates/PRD.tmpl.md`；Q-01 已定为离线 HTML 设计源文件；2026-12-03 已按「商家端侧栏 + 现有工作台定稿」修订 |
| 技术方案 | [design/TECH_DESIGN.md](design/TECH_DESIGN.md)（[HTML 审阅版](design/TECH_DESIGN.html)） | 已完成 | 20 项任务全部收口（T-07 / T-11 / T-12 随商家端定稿取消）；17 项决策，D-07 / D-08 / D-10 作废，D-16 / D-17 新增 |
| 设计源文件 | [spec/design/lingshu-design-v4.html](spec/design/lingshu-design-v4.html) | 已采用 | 离线 HTML，不依赖付费设计工具；`?v=login / merchant / admin / spec` 四个视图：三屏精修稿 + 设计规格页（令牌、投影、字号、图标、组件状态矩阵、布局规格） |

## 上下文索引

- [素材索引](context/_INDEX.md)
- 2026-12-03 实施进度：T-01（令牌 v4 + 字体 + 圆角类名迁移 + 对比度单测）、T-02（门禁 ui-rules / ui-gate + 棘轮基线）已完成并通过 `pnpm check:constraints`、`pnpm typecheck`、ui / 两应用测试。下一步 T-03（品牌标志）→ T-04（Button / Input 升级）。
- 2026-12-03 代码评审：见 [review/code_review.md](review/code_review.md)，结论有条件合并；条件为 PRD / 截图 / BRIEF 同步（PRD 与 BRIEF 本次已处理，截图待重拍，技术方案待同步）。
- 2026-12-03 收口：全部任务完成并通过 `pnpm check:constraints`、`pnpm typecheck` 及 ui / shared / 两应用测试；顶栏图标与头像触发按钮统一用 `Button` 的 `ghost`（D-17）。**遗留（不阻塞）**：商家端定稿截图重拍、登录页生产构建 FCP 实测、向华为确认字体子集化口径（Q-02）、负责人 AC-12 评审签字。详见技术方案 §6「收口遗留」。
