# 素材索引 — 986

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|
| [design_review.md](./design_review.md) | md | 998 第 4 轮视觉语言与组件体系专项评审（含负责人决策记录） | 根因分析、T-A~T-D 方案、L1/L2/L3 组件分级、对稿验收清单、待决策与已确认决策 | 2026-12-03 | — |
| [灵枢 AI 企业经营平台登录页-5.png](./%E7%81%B5%E6%9E%A2%20AI%20%E4%BC%81%E4%B8%9A%E7%BB%8F%E8%90%A5%E5%B9%B3%E5%8F%B0%E7%99%BB%E5%BD%95%E9%A1%B5-5.png) | png | 负责人认可的登录页设计稿 | 登录页视觉基线 | 2026-12-03 | — |
| [灵枢AI企业智能运营界面总览-1.png](./%E7%81%B5%E6%9E%A2AI%E4%BC%81%E4%B8%9A%E6%99%BA%E8%83%BD%E8%BF%90%E8%90%A5%E7%95%8C%E9%9D%A2%E6%80%BB%E8%A7%88-1.png) | png | 负责人认可的双端与桌面端总览设计稿 | 壳层、KPI、图表、圆角 4/8/12/16 规范基线 | 2026-12-03 | — |
| [灵枢 AI 全域经营设计规范-6.png](./%E7%81%B5%E6%9E%A2%20AI%20%E5%85%A8%E5%9F%9F%E7%BB%8F%E8%90%A5%E8%AE%BE%E8%AE%A1%E8%A7%84%E8%8C%83-6.png) | png | 负责人认可的品牌与视觉规范稿 | 色板、字体（HarmonyOS Sans + Inter）、基础组件规范基线 | 2026-12-03 | — |
| [demo/direction-demo.html](./demo/direction-demo.html) | html | 方向 Demo（A 光感空间 / B 精密仪表对比） | A 视觉被采纳，B 否决 | 2026-12-03 | — |
| [demo/generative-canvas-demo.html](./demo/generative-canvas-demo.html) | html | A + C 生成式画布交互 Demo | 交互范式定稿依据 | 2026-12-03 | direction-demo |
| [demo/polished-demo.html](./demo/polished-demo.html)、[demo/polished-demo-v2.html](./demo/polished-demo-v2.html) | html | 精修 V1 / V2 | 偏淡，未采纳 | 2026-12-03 | generative-canvas-demo |
| [demo/tone-v3-demo.html](./demo/tone-v3-demo.html) | html | V3 配色重做（中性底 + 多彩语义） | 方向认可，蓝色偏暖、偏扁平 | 2026-12-03 | polished-demo-v2 |
| [demo/tone-v4-demo.html](./demo/tone-v4-demo.html) | html | **V4 定稿方向**（科技蓝、轻阴影、Logo 精修、按钮加重） | PRD 设计依据；已被 `spec/design/lingshu-design-v4.html`（设计源文件）取代为验收基准 | 2026-12-03 | tone-v3-demo |

## 关键发现

- 规范真源 layout-shell.md 与 docs/ui 设计稿背离且仅有禁止项，是登录页观感变差的根因
- Token 缺少渐变、光晕、玻璃、数据可视化色板、动效阶梯、Display 字阶
- 已确认：988 被替代、998 保持 done；L2/L3 组件按消费驱动延后；新增依赖同意；字体采用 Inter + HarmonyOS Sans
- HarmonyOS Sans 约束：不得修改字体、不得单独售卖、保留版权声明、嵌入软件需显著声明

## 开放问题

- 网页端中文字体子集化与 WOFF2 转换是否属于 HarmonyOS Sans 协议禁止的修改（待向华为官方确认）
- 是否引入 Playwright 作为画廊截图基线（新增依赖，待确认）
