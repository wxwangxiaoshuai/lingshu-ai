# 970: 双端登录会话严格隔离

| 项 | 值 |
|---|---|
| Phase | done |
| 完成日期 | 2026-12-10 |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | apps/api,apps/web-merchant,apps/web-admin,packages/shared |

## 一句话描述

商家端与管理端可同时保持登录且互不覆盖，API 重启后 Redis 中仍有效的会话继续可用。

## 背景

现在登录商家端或管理端会互相挤掉，重启服务也会退出登录。997 虽按 scope 分了 Redis 会话键，但浏览器仍共用一枚 ls_sid；本地两端都在 localhost 不同端口，Cookie 不按端口隔离。需要修复为两端互不影响，且服务重启不丢仍有效的登录。

## 关键决策

- 继续使用 Host-Only Cookie `ls_sid`，不设置父域 `Domain`。两端靠不同主机名隔离：生产为各自二级域名，本地为 `merchant.localhost:5173` 与 `admin.localhost:5174`。
- `localhost`、`127.0.0.1`、`::1` 在开发服务里重定向到本端主机，避免浏览器按主机共享 Cookie。
- API 进程重启且 Redis 会话仍在时，前端把网络错误和 5xx 视为暂时失败并重试，不把登录态清掉。
- 接口返回 401（未登录、会话失效）时，提示一次并回到本端登录页。403 不退出登录，只进入无权限页。密码错误留在登录表单；企业认证、门店或企业冻结、额度与套餐等业务拒绝留在当前页。

## 验收记录

- 本地开发入口把 `localhost`、`127.0.0.1`、`::1` 重定向到 `merchant.localhost:5173` 与 `admin.localhost:5174`，Cookie 保持 Host-Only `ls_sid`。
- 网络错误和 5xx 不清登录态；401 提示一次并回到登录页；无权访问的 403 进入无权限页且不退出登录。
- 2026-12-10 通过 `@lingshu/shared` 会话去向单测，以及商家端、管理端的页面测试与会话探测测试。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [技术设计方案](design/TECH_DESIGN.md)
