# 907: 内置数字员工精修、原生能力装配与入口收口

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/db,packages/agent-runtime,apps/agent-worker,apps/api,apps/web-merchant |

## 一句话描述

围绕 8 位正式数字员工（7 位核心实战员工精修 + 保留 1 位法务官，含销冠重塑为 AI 销冠教练、多店大脑升级为经营分析大脑）落地统一 6 段式生产级提示词、18 个原生能力包按岗精准装配、26 个通用生产级技能重写、全套餐放开全部正式员工并退役 `growth_trial`、种子平滑升级机制，以及入口级隐藏直播场控、AI 外呼与商家端企业认证。

## 背景

当前除总管家与 GEO 专员外，其余官方数字员工仍停留在 1~2 句占位提示词与占位技能阶段，且未装配平台已建成的 18 个原生能力包（追爆、素材库、企微、线索、地图、桌面执行端、驾驶舱等）；同时旧“按套餐锁人”与新业务配额阶梯存在冲突，且直播场控、AI 外呼与企业认证暂无实际业务场景，需收口入口聚焦核心经营闭环。

## 关键决策

- **岗位命名与重塑**：`wecom_basic` → 企微私域管家、`radar` → 全域拓客雷达、`private_skill` → AI 销冠教练（话术萃取/异议攻防/聊单救急/新人对练，资产经 L2 确认卡反哺企业私有技能/团队规范/知识库）、`multi_store_brain` → 经营分析大脑（单店/多店自适应）。
- **交互形态**：坚持单一对话 Hub（总管家）+ 嵌入式业务轻工作台 + 同工作台连续多轮协同（如 AI 销冠教练多轮实战对练），不做多员工独立聊天窗口。
- **全套餐放开与退役**：四档套餐（`TRIAL`/`LITE`/`PRO`/`ENTERPRISE`）代码与 DB `catalog_skus` 同步全量放开全部 8 位正式数字员工，取消按次临时雇佣（`TEMP_HIRE`），商业化分档收口至各业务域配额、自动化巡检、门店数与积分；彻底退役删除 `growth_trial`（历史回放宽容降级）。
- **入口级收口**：商家端隐藏 `live_host`、`voice_outbound` 与 KYB 企业认证（直访 `/settings/kyb` 重定向回工作台、解除主流程 KYB 强拦截）；管理端将 `live_host`/`voice_outbound` 种子置停用并保留 KYB 历史审核只读能力。

## 上下文索引

- [产品规格 PRD](spec/PRD.md)（有效需求与 AC 维护源，standard Profile）
- [技术设计方案](design/TECH_DESIGN.md)（[HTML 审阅版](design/TECH_DESIGN.html)）
- [素材索引](context/_INDEX.md)
