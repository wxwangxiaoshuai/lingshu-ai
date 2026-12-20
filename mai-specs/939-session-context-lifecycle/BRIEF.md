# 939: P06 会话与上下文生命周期管理

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P0 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | apps/web-merchant、apps/api、packages/shared |

## 一句话描述

第二阶段第二批。明确租户、用户、门店和会话变化时的失效与取消规则。试点为商家端团队设置页退出后切换租户账号。

## 背景

会话切换后旧缓存与晚到响应可能回显，页面各自清理易遗漏（D6、D7、D15、D16）。前置依赖为P04。风险初判为 L4 鉴权与跨租户数据可见性。本项仅迁移一个试点，其余业务迁移留至第三阶段。

## 关键决策

统一登录身份、标签页独立切店。退出立即本地生效，远端未确认时提示并允许重试。重新登录仅保留非敏感偏好。详见[已确认的产品决策](context/REQUIREMENTS.md#已确认的产品决策stage-0)。

## 上下文索引

- [原始需求与决策记录](context/REQUIREMENTS.md)

- [素材索引](context/_INDEX.md)

- [有效需求与验收](spec/PRD.md)
- [技术设计](design/TECH_DESIGN.md)
