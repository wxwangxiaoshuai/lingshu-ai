# 997: 认证、自助注册、短信与多租户 RLS 底座

| 项 | 值 |
|---|---|
| Phase | draft |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | 汪小帅 |
| 目标日期 | 待填 |
| 涉及子系统 | apps/api,apps/web-admin,apps/web-merchant,packages/db,packages/shared,packages/redis |

## 一句话描述

建立 PG16+Redis 真库鉴权、商家手机号自助注册（自动建 UNVERIFIED 租户与默认总店）、区分 dev/prod 的短信验证码体系、双端隔离登录与 Redis Session 强踢、X-Store-Id 门店切换及跨租户 RLS 隔离验证。

## 背景

对应 Phase 1 产品规划项 001。当前 apps/api 仍为 M1 内存态与 Header 注入，缺少真实登录注册、短信验证码、Redis Session 会话治理、UNVERIFIED 体验引导与 PG RLS 跨租户真库验证。

## 关键决策

- 商家自助注册采用标准 6 字段（手机号、短信验证码、密码、企业/品牌名、主理人姓名、所属行业），单事务自动建 `UNVERIFIED` 租户、默认总店「{企业/品牌名}（总店）」及 `tenant_owner` 账号。
- Redis Session 采用滑动续期（商家端 7 天 / 管理端 24 小时），单账号最多 5 个并发活跃会话（FIFO 挤出），支持单账号与整租户即时强踢下线。
- 按需触发企业认证（KYB）：**仅 AI 外呼与直播**两项强监管能力强制要求企业认证，基础经营能力（门店、团队、知识库、AI 工作台、内容增长等）免认证全开放；未认证主理人首次登录在顶部展示可关闭的「9.9 元认证立返 50 元算力积分」轻盈福利引导条，触发直播/外呼时再原位弹出 KYB 引导弹窗（后端仅对声明 `requireKyb: true` 的路由返回 `403 TENANT_UNVERIFIED` + `action: COMPLETE_KYB`）。
- 短信验证码实行标准防刷（5 分钟有效、60 秒冷却、单手机号 10 次/日、单 IP 30 次/小时、连续输错 5 次作废）；管理端仅支持手机号+密码登录，由运维初始化脚本维护。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格 (PRD)](spec/PRD.md)（有效需求与 AC 维护源）
- [技术设计方案](design/TECH_DESIGN.md)（含 [代码设计附录](design/CODE_DESIGN.md) 与 [HTML 图解审阅版](design/TECH_DESIGN.html)）
- [技术方案评审报告](review/design_review.md)（第 2 轮复评结论：**通过**）
