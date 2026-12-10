# 双端登录会话严格隔离 技术方案

> Feature：970 | 有效需求来源：[BRIEF.md](../BRIEF.md) 与 2026-12-10 会话确认 | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：工作区未提交改动 | 状态：已确认

无独立 PRD。需求与验收以本文为准。997 的 Cookie 契约仍然有效：统一 Host-Only `ls_sid`，不设父域。

## 需求依据与验收

来源：用户要求登录严格分端、互不影响，并按「设置域名」的方案实现；管理端与商家端后续使用不同二级域名。重启服务不应退出仍有效的登录。

- AC-01：同一浏览器打开商家端与管理端，两边登录后各自保持会话。后登录的一端不覆盖先登录的一端。
- AC-02：Cookie 名保持 `ls_sid`，不设置父域 `Domain`。隔离边界是主机名。
- AC-03：本地开发打开 `localhost:5173` / `localhost:5174` 时，分别进入 `http://merchant.localhost:5173` 与 `http://admin.localhost:5174`。
- AC-04：只重启 API、Redis 会话仍在时，页面停留在加载或已登录，并在 API 恢复后继续使用原会话。网络错误和 5xx 不清登录态。本端会话真正过期仍退出本端。
- AC-05：已进入工作台后，接口返回 401 时提示一次并回到本端登录页。接口返回无权访问这类 403 时不退出登录，只进入无权限页。密码错误、企业认证、冻结、额度与套餐拒绝仍留在当前页。登录、注册、找回密码和邀请页上的请求不触发这两次跳转。

不做：不拆 Cookie 名；不把 `Domain` 设成 `.localhost` 或注册域的父域；不改 Redis 会话键和 TTL。

## 1. 方案概述

生产部署时，商家端和管理端各自占用一个二级域名，浏览器只访问该域名，`/api` 由该域名反代到 API。`Set-Cookie` 不带 `Domain`，Cookie 只属于当前主机。两个二级域名因此各有一枚 `ls_sid`。

本地以前两端都是 `localhost` 的不同端口。浏览器忽略端口，所以两枚 Host-Only Cookie 实际落在同一个主机上，后写入的覆盖先写入的。某一端按自己的 Redis scope 查不到会话时还会清掉这枚共享 Cookie。

本地用 `merchant.localhost` 与 `admin.localhost` 对齐以后的两个二级域名。开发服务器监听所有本机地址，遇到 `localhost`、`127.0.0.1`、`::1` 时 302 到本端主机。Cookie 仍是 Host-Only，由浏览器按主机隔离。

会话数据本来就在 Redis。API 进程重启不会删除它。前端 `getMe` 以前把任何失败都当成未登录。网络错误和 5xx 改为保持当前登录态；首次进入时停在加载并每 1.5 秒重试，API 恢复后恢复会话。

## 2. 详细设计

### 2.1 开发主机

| 端 | 本机入口 | 重定向目标 |
| --- | --- | --- |
| 商家端 | `localhost:5173`、`127.0.0.1:5173`、`[::1]:5173` | `http://merchant.localhost:5173` |
| 管理端 | `localhost:5174`、`127.0.0.1:5174`、`[::1]:5174` | `http://admin.localhost:5174` |

已经位于目标主机，或使用局域网 IP 访问时，不重定向。请求路径必须以 `/` 开头，拒绝 `//` 开头的协议相对地址。

慧眼回跳的开发默认地址改为 `http://merchant.localhost:5173/settings/kyb/face-callback`。非生产环境允许 `localhost`、`127.0.0.1` 和 `*.localhost`。

### 2.2 会话探测

`isTransientMerchantSessionProbe` / `isTransientAdminSessionProbe`：HTTP 0、`network` 或状态码 ≥ 500 返回继续重试。401 等明确失败清除本端登录态。过期清理仍只作用于当前主机上的 `ls_sid`。

### 2.4 401 回登录页，403 进无权限页

`shouldEndPortalSession` 只认 401。`AUTH_INVALID_CREDENTIALS` 留在登录表单。命中后清本端会话，用固定 toast id 提示一次服务端文案，再由外壳跳到 `/login?redirect=`。

`shouldOpenForbiddenPage` 只认 403，且不清理会话。企业认证、门店或企业冻结、额度、套餐、文件场景和知识库挂载要求留在当前页。其余 403 进入本端 `/forbidden` 无权限页。

登录、注册、找回密码、短信和邀请请求带 `skipAuthRedirect`，失败留在表单里。

### 2.3 供评审的代码设计

现有 `setSessionCookie` 继续不传 `domain`。新增开发态重定向：

```ts
export function resolveDevPortalRedirect(
  hostHeader: string | undefined,
  requestUrl: string | undefined,
  canonicalHost: string,
): string | null
```

这是设计已落地的行为，验证状态见对应单测，不在这里当作运行证据。

## 3. 风险

| 风险 | 影响 | 处理 |
| --- | --- | --- |
| 用户书签仍指向 `localhost:5173` | 旧地址会继续共用 Cookie | 开发服务器 302 到本端主机 |
| 误把 Cookie `Domain` 设成父域 | 两端再次共享 `ls_sid` | 保持 Host-Only，不新增 `COOKIE_DOMAIN` |
| API 长时间不可用 | 首次进入会一直停在骨架屏 | 只在探测失败时每 1.5 秒重试；明确 401 仍进入登录 |

## 4. 兼容性

已部署在不同二级域名上的生产环境行为不变：Cookie 仍是 Host-Only `ls_sid`。本地入口从「直接使用 localhost 不同端口」改为「回环地址重定向到 `*.localhost`」。两端需要同时重新打开新地址后，旧的共享 `localhost` Cookie 不再被两边使用。
