# 911: 素材库全量体验与视觉升级

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | apps/web-merchant,packages/ui,packages/shared,apps/api,packages/core-domains |

## 一句话描述

围绕首屏减负（方案A紧凑锚点条+收拢筛选栏）、缩略图锚点选图、可翻页/一键合规替换详情、智能上传队列、自动轮询与全量批量管理（打标/镜头角色/门店/回收站批量清理）对素材库进行系统性 UX 与 V4 视觉升级。

## 背景

现有素材库首屏被大块锚点与多排下拉框挤压，锚点管理纯文字盲选、详情页无左右翻页与镜头角色编辑、上传追加文件会关闭AI理解开关且无缩略图队列、批量理解遇混合勾选静默消失、回收站缺少批量清理，整体使用不顺手且视觉愉悦感不足。

## 关键决策

- 首屏品牌视觉锚点采用**方案 A（默认单行紧凑胶囊条，可一键展开大图并本地记忆偏好）**。
- 范围确认为**全量升级（P0 + P1 + P2）**，同步补齐轻量后端筛选与批量管理接口，并按畅营家 V4 视觉规范进行通透愉悦的画廊视觉升级。

## 产物索引

- 有效需求来源：[PRD](spec/PRD.md)（AC-01 ~ AC-08）
- 交互原型：[prototype/index.html](spec/prototype/index.html)
- 技术方案：[TECH_DESIGN.md](design/TECH_DESIGN.md)
- 设计评审：[DESIGN_REVIEW.md](review/DESIGN_REVIEW.md)
- 代码评审：[CODE_REVIEW.md](review/CODE_REVIEW.md)

## 上下文索引

- [素材索引](context/_INDEX.md)
