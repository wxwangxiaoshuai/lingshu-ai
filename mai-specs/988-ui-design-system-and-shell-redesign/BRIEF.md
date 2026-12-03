# 988: 共享 UI 组件样式体系对齐、UI Skill 生命周期集成与登录/工作台门面重构

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/ui,apps/web-merchant,apps/web-admin,.agents/skills/lingshu-ui-ux,.agents/skills/my-* |

## 一句话描述

以飞书视觉语言（参考 https://www.feishu.cn/?from_site=lark）为审美基准，全面对齐 @lingshu/ui 共享组件库样式体系；基于新组件体系升级 lingshu-ui-ux 技能并将其显式嵌入 mai SDD 全生命周期流程；以设计总监级审美彻底重构登录页与工作台框架（AppShell）两块核心门面。

## 背景

当前已完成 989 Radix+shadcn 底层组件封装与 998 双端基础页面框架，但现有共享组件视觉精致度不足，登录页与工作台框架整体样式仍显粗糙；同时 lingshu-ui-ux 技能尚未系统性嵌入 mai SDD 生命周期各阶段入口，导致涉及 UI 的需求在方案与开发时容易偏离统一视觉与体验标准。需建立对齐飞书级质感的组件视觉基准，打通 Skill 治理闭环，并率先以高审美标准重构登录与工作台两大核心门面。

## 关键决策

- 2026-12-03：**被替代（Superseded）**。负责人在 [998 视觉专项评审](../998-dual-web-app-shell/review/design_review.md)中确认，由新建的「视觉语言 v4 与组件体系升级」Feature 承接本范围；本 Feature 的 D3「极简非对称双栏」登录方案作废，不再推进。承接 Feature：[986 AI-Native 视觉语言 v4 与组件体系全面升级](../986-ui-visual-language-v4/BRIEF.md)。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD）](spec/PRD.md)（有效需求与 AC 维护源，Profile: standard）
- [技术方案](design/TECH_DESIGN.md)（[HTML 审阅版](design/TECH_DESIGN.html)，状态：待评审）
