# 998: 管理端与商家端页面框架

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | apps/web-admin,apps/web-merchant,packages/ui |

## 一句话描述

为管理端和商家端建立各自的页面框架，定义全局导航、场景路由、页面容器和通用状态，为后续场景提供稳定的接入方式。管理端围绕平台运营组织入口，商家端以 AI 总管家工作台为默认入口，按角色和权益组织场景入口。

## 背景

当前管理端在 App 内用本地 Tab 切换租户与 KYB、计价倍率，缺少可直接访问的场景地址。Phase 1 已规划商家 Web 工作台，当前工作区尚无 web-merchant 应用。现有 999 前端设计 Token 与共享组件需求为双端提供视觉和组件基础。首期用管理端已有场景和商家端工作台入口验证框架，具体业务页面及流程由各自 Feature 承接。

## 关键决策

- 2026-12-01 架构拍板：
  1. **商家端骨架**：采用 `docs/ui` 设计稿的「顶栏 + 左侧单层可折叠侧边栏（门店切换 + 10 个一级入口 + 底部套餐/双账本摘要卡）+ 主工作区」布局，并同步更新 `lingshu-ui-ux/references/scenarios-domain.md`。
  2. **管理端骨架**：采用 `docs/ui/灵枢AI平台运营总览 马会-3.png` 的「顶栏 + 左侧 4 领域轻分组可折叠侧边栏（系统概览 + 租户与客户 / AI 能力与运行 / 运营与风控 / 系统配置）+ 主工作区」，无损迁移现有总览/租户/计价页面。
  3. **未上线场景落位**：导航按完整架构落位（按角色权限裁剪），尚未开发的模块进入统一「即将上线」占位页，供 997/996/002/007/008 等后续 Feature 直接替换组件接入。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD，当前有效需求源）](spec/PRD.md)
- [技术方案（TECH_DESIGN）](design/TECH_DESIGN.md)
- [供评审代码设计附录（CODE_DESIGN）](design/CODE_DESIGN.md)
- [技术方案开发者审阅版（HTML）](design/TECH_DESIGN.html)
- [技术方案评审报告](review/design_review.md)
- [代码评审报告](review/code_review.md)
