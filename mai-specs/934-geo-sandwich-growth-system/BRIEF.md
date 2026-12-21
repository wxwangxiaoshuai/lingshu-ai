# 934: 无官网 GEO 三明治获客系统与 GEO 数字员工重构

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/db,packages/billing,packages/core-domains,packages/agent-runtime,packages/ui,apps/api,apps/agent-worker,apps/job-worker,apps/desktop-agent,apps/web-merchant,apps/web-admin |

## 结项说明

按用户指示以当前交付范围结项。商家名片审核、公开预约入池及管理端下线恢复已在本机验证。结项不代表全量 PRD 验收通过或生产上线。

- 当前环境未验证真实付费探测、外部平台发布与回执、实体手机企微扫码和通话。
- 模型起草及实际扣费、自动 POI 核查、企业跨店 ROI 汇总仍有实现缺口。第三版逐屏比对、工作台到桌面完整联调及剩余类型错误见[验收记录](test/implementation-acceptance.md)。

## 一句话描述

交付面向无官网中小企业的端到端 GEO 三明治获客闭环（AI 搜店首诊、豆包/DeepSeek/元宝双模探针、SSR+JSON-LD+llms.txt 平台托管名片页、知乎/百家号/公众号矩阵分发、944 线索 ROI 归因）并重构 geo 数字员工、5 个生产级 Skill 与 sys_geo 能力包

## 背景

944 统一线索模块与 935 桌面端执行端已全面验收，需在此底座上一次交付能 3 分钟建立付费感知、具备活页事实与信源图谱行业壁垒、且可量化线索 ROI 的无官网 GEO 三明治系统，同时彻底替换前期粗陋的测试占位 geo 数字员工与 Skill。

## 关键决策

- **风险分级**：L4（涉及四档套餐配额防穿仓、多租户公开托管页防连坐门禁、桌面端执行协议扩展、公众号不可逆群发 HITL 与存量员工/Skill 迁移；方案与代码评审须各派发 3 位独立评审者并执行双 UI 门禁）。
- **微信公众号系统内一键群发**：控制权 100% 留在灵枢系统内，审批卡默认提供「确认正式群发」（含不可撤回提示与当日配额）并保留「仅存草稿」次选项；遇微信官方管理员扫码验证通过 935 `NEED_HUMAN` 推送二维码到工作台内完成。
- **PRO 降级 LITE 多门店收敛**：7 天宽限期 + 居中 Modal 指定保留 1 家主力门店，超时按近 30 天线索优先、访问次之自动保留 1 家，其余分店切回 `noindex` 不硬删数据。
- **全环境无 `/p/` 前缀 URL 契约与公开名录页**：由单一配置 `GEO_PUBLIC_BASE_URL` 统一根路径 `/{tenantSlug}`（本地使用独立测试端口如 `http://localhost:3010/{tenantSlug}`，生产 `https://p.lingshu.ai/{tenantSlug}`）；首期纳入公开「城市/行业合规名录聚合页」`/directory` 加速平台主域聚权。
- **声明式行业模板可扩展**：首期交付 `GeoIndustryTemplateRegistry`，内置 `LOCAL_STORE`、`B2B_SERVICE` 与 `GENERAL` 兜底；其余细分行业精选模板统一登记至 `933` 扩展。
- **TRIAL 转化钩子**：首诊完成后在体检卡与预览名片页顶部突出展示「已就绪但未收录保护状态，升级 LITE 一键开启全网 AI 收录与首篇纠偏稿自动发布」（跳转 `/settings/billing`）。
- **桌面端真探针词次计量口径**：1 个意图词发起 1 轮全引擎并行探测（豆包 + DeepSeek + 腾讯元宝）计 **1 词次**（0 积分扣减，鼓励多用并沉淀平台信源图谱）；整轮全部失败未发出时原子退还 1 词次。
- **商家端获客菜单与路由抽象**：侧栏仅激活唯一一级获客入口「全域获客」（`/growth`，加入白名单），934 交付子路由 `/growth/geo`（「AI 搜索获客」），首期 `/growth` 直接重定向 `/growth/geo` 且不显示多余切换栏；后续追爆内容（`/growth/content`）、社交截流（`/growth/intercept`）统一收敛在 `/growth/*` 下渐进呈现。

## 上下文索引

- [产品规格 PRD（有效需求与 AC 真源）](spec/PRD.md)
- [静态高保真原型](spec/prototype/index.html)
- [技术方案 TECH_DESIGN（待 L4 方案评审）](design/TECH_DESIGN.md)
- [供评审代码设计附录 CODE_DESIGN](design/CODE_DESIGN.md)
- [技术方案 HTML 审阅版](design/TECH_DESIGN.html)
- [素材索引](context/_INDEX.md)
- [原始需求与决策](context/REQUIREMENTS.md)
