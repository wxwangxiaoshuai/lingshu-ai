# 品牌与字体（brand）

## 品标「枢纽三叶」

- 组件：`BrandMark`（`color` / `dark` / `mono` 三变体）、`BrandLogo`（横版组合标：标志 +「灵枢 AI」+ 英文副标 + 可选端标签）。内联 SVG，无外部图片请求；多实例渐变 id 唯一。
- 16px 小尺寸下仍须可辨；浅底用 `color`，深底用 `dark`，单色场景用 `mono`（随 `currentColor`）。
- 叶片渐变端点与枢点在 `tokens.css` 的 `--brand-petal-*` / `--brand-hub`，组件内不得写十六进制。

## 品牌主张与 AI 标识

- 登录页主张：「让经营，有一位全天候总管家」，“全天候总管家”使用 `text-ai-gradient`。
- AI 入口（AI 按钮、AI 输入坞、状态胶囊）才使用 AI 渐变；其他位置一律品牌蓝。

## 字体与许可

- `Inter Variable` 负责拉丁与数字，`HarmonyOS Sans SC` 负责汉字，其余回退系统字体。
- 两套字体的许可文本随构建产物发布：`fonts/harmonyos-sans-sc/LICENSE.txt`、`fonts/inter/LICENSE.txt`。
- 产品内显著声明入口：头像菜单「关于灵枢」（`AboutDialog`，含许可链接）。
- 字体子集化口径需向权利方确认（遗留事项 Q-02）。
