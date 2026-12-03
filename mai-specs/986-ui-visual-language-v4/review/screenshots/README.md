# 986 截图证据

> 2026-12-04：商家端按定稿（侧栏 + 现有工作台）重拍。会话为截图时拦截的本地接口响应，只用于出图。

## 有效
- `merchant-workbench-{1280,1440,1920,1000}.png`：商家首页定稿。1440 / 1280 / 1920 为侧栏完整布局；1000 宽侧栏收进抽屉，顶栏保留菜单按钮。
- `merchant-login-1440.png`：商家端登录页（本地生产构建预览）
- `admin-overview-{1280,1440,1920,1000}.png`：管理端系统概览
- `design-login-1440.png`、`design-admin-1440.png`：设计源文件同视口渲染
- `compare-{login,admin}-1440.png`：精修稿（左）与实现（右）并排

## 历史方向稿（已作废）
- `design-merchant-1440.png`、`compare-merchant-1440.png`：图标轨 + 画布方向，不作为验收依据。

## 首屏时间（NFR-03）
- 2026-12-04 本地生产构建 `vite preview`（`http://localhost:4173/login`），Chrome 无缓存：首次内容绘制 180ms，最大内容绘制 404ms，低于 1.5s。页面已加载 Inter 与 HarmonyOS Sans SC（400 / 500–600 / 700）。未做弱网限速。

负责人设计评审清单签字见 [design_signoff.md](../design_signoff.md)。
