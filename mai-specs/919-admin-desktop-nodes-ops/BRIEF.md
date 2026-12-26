# 919: 管理端桌面端与节点运维台

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | apps/web-admin,apps/api,packages/db,packages/shared |

## 一句话描述

为平台运营交付跨租户桌面执行端健康观测、设备检索与紧急解绑强踢，并接通系统概览在线节点与离线待办。

## 背景

桌面执行端已支撑 GEO、追爆发布与评论巡检，但管理端 /desktop-nodes 仍为即将上线占位，运营无法跨租户查看心跳、版本与派发健康度，也无法在设备丢失或凭证泄露时紧急切断。

## 关键决策

- 定位为平台运维观测台，不复制商家端设备资产管理页。
- 首期：跨租户只读观测 + 系统概览 KPI/离线待办 + 紧急解绑强踢。
- 交互：健康大盘 + 设备表 + 居中详情弹窗；不用抽屉。
- 不做版本灰度、代商家配对、远程查看凭据或截图。
- 查看权限 `admin.overview.read`，紧急解绑 `admin.tenants.manage`。
- 有效需求来源：[PRD](spec/PRD.md)。

## 上下文索引

- [PRD 产品规格](spec/PRD.md)
- [交互原型](spec/prototype/index.html)
- [技术方案](design/TECH_DESIGN.md)（[HTML 审阅版](design/TECH_DESIGN.html) | [代码设计附录](design/CODE_DESIGN.md)）
- [方案评审](review/design_review.md)
- [测试计划](test/TEST_PLAN.md)
- [代码评审](review/code_review.md)
- [素材索引](context/_INDEX.md)
- [需求确认](context/REQUIREMENTS.md)

## 交付结果

管理端 `/desktop-nodes` 已交付跨租户健康大盘、设备检索、居中详情与紧急解绑；系统概览接通真实在线数与离线待办。真机 PG + Redis 集成测试、商家解绑回归、前端测试、约束门禁与浏览器走查已通过。已完成本地结项提交，未推送。
