# 902: 发版前多租户安全加固、并发压测防穿仓与首批种子商家内测发版

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P0 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | apps/api,apps/agent-worker,apps/job-worker,apps/desktop-agent,packages/db,packages/billing,packages/shared,docker |

## 一句话描述

完成 Phase 1 内测发版前全站多租户越权渗透测试、积分/配额/桌面端并发压测防穿仓验证，以及首批种子商家内测发版清单、监控告警与回滚演练验收。

## 背景

Phase 1 Wave 1–Wave 4 核心业务功能已全部交付，进入首批种子商家内测发版前最后一道 P0 质量与安全关口，需要通过自动化渗透测试、真实中间件并发压测及生产运维就绪度核查，确保多租户零串数、账本零穿仓、故障可观测可回滚。

## 关键决策

- **交付定位**：自动化验证 + 发现 P0/P1 安全或并发缺陷就地修复 + 固化回归脚本与内测发版/回滚 Runbook，零新建业务表、零 SQL 迁移。
- **部署形态**：单台本机 Docker Compose 完整栈（PostgreSQL 16 + Redis 7 仅内网监听 + `api`/`agent-worker`/`job-worker` + Nginx 静态托管与反代）。
- **告警通道**：轻量级企业微信群机器人 Webhook（`OPS_ALERT_WECOM_WEBHOOK_URL`），带 Redis 指纹静默去重与 3s 超时 fail-open。
- **压测水位**：单租户 20–50 并发抢扣积分/配额、全站 50–100 并发请求，基于真机 PG 16 + Redis 7 执行并保证 0 穿仓、0 越权、0 脏数据残留。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [技术方案（TECH_DESIGN）](design/TECH_DESIGN.md)（[HTML 审阅版](design/TECH_DESIGN.html)）
