/**
 * 灵枢 AI UI 走样写法规则（Feature 986 / FR-13，纯函数，无 I/O，可单测）。
 *
 * 目标：颜色、圆角、阴影、字号只来自 Token；apps/* 只写布局类（D-13 严格口径）；AI 渐变只经 @lingshu/ui 的 AI 组件使用（BR-03）。
 * 命中后由 ui-gate.mjs 结合「棘轮基线」判定：存量只许减少，新增一律失败。
 */

/** 规则表：id 用于基线键与报错前缀，appsOnly 表示仅 apps/* 生效 */
export const UI_RULES = [
  {
    id: 'U1-hex',
    title: '硬编码色值',
    hint: '颜色只能来自 tokens.css 的语义 Token，禁止在组件 / 页面里写十六进制或 rgb()/hsl() 字面量',
    patterns: [
      /(?<![\w&])#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{4}|[\da-f]{3})(?![\w-])/gi,
      /\b(?:rgba?|hsla?)\(\s*\d/gi,
    ],
  },
  {
    id: 'U2-arbitrary',
    title: '任意值写法',
    hint: '字号 / 圆角 / 阴影 / 颜色 / 间距必须使用 Token 类（如 text-body、rounded-md、shadow-card、p-4），缺档先到 tokens.css 补 Token',
    patterns: [
      /(?<![\w-])(?:text|rounded(?:-[a-z]{1,2})?|shadow|bg|border(?:-[trblxy])?|ring|ring-offset|fill|stroke|from|via|to|divide|outline|decoration|accent|caret|p[trblxy]?|m[trblxy]?|gap(?:-[xy])?|space-[xy])-\[/g,
    ],
  },
  {
    id: 'U3-palette',
    title: '调色板色（含紫粉）',
    hint: '禁止直接使用 Tailwind 调色板色；业务色走语义 Token（brand / hue-* / success …）。紫、粉、靛、玫红系违反零紫粉红线（BR-01）',
    patterns: [
      /(?<![\w-])(?:bg|text|border(?:-[trblxy])?|ring|ring-offset|from|via|to|fill|stroke|divide|outline|decoration|accent|caret|shadow|placeholder)-(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone)-\d{2,3}(?:\/\d+)?(?![\w-])/g,
    ],
  },
  {
    id: 'U4-apps-layout-only',
    title: 'apps 只允许布局类',
    appsOnly: true,
    hint: 'apps/* 不得直接写颜色、圆角、阴影、渐变、字阶类；请改用 @lingshu/ui 的 Text / Heading / Surface / Divider / Tag 等语义组件（缺失时先沉淀到 packages/ui）',
    patterns: [
      // 渐变与 AI 专用类（BR-03：AI 渐变只经 ui 组件使用）
      /(?<![\w-])bg-(?:gradient|linear|radial|conic)-[\w[\]./-]+/g,
      /(?<![\w-])(?:from|via|to)-(?:brand|accent|surface|hue|canvas|workspace)[\w-]*/g,
      /(?<![\w-])(?:bg-ai-solid|text-ai-gradient|ai-border)(?![\w-])/g,
      // 阴影与圆角（none 允许）
      /(?<![\w-])shadow(?:-(?!none(?![\w-]))[a-z\d-]+)?(?![\w-])/g,
      /(?<![\w-])rounded(?:-[a-z]{1,2})?(?:-(?!none(?![\w-]))(?:xs|sm|md|lg|xl|2xl|3xl|full))?(?![\w-])/g,
      // 语义颜色类
      /(?<![\w-])(?:bg|text|border(?:-[trblxy])?|ring|ring-offset|fill|stroke|divide|outline|decoration|placeholder|accent|caret|from|via|to)-(?:brand|content|surface|canvas|workspace|outline|hairline|control-outline|focus|success|warning|danger|hue|overlay|on-action|dataviz)[\w-]*(?:\/\d+)?(?![\w-])/g,
      // 自定义字阶类
      /(?<![\w-])text-(?:label|body|section|heading|metric|display-(?:sm|md|lg))(?![\w-])/g,
    ],
  },
  {
    id: 'U7-workbench-no-drawer',
    title: '工作台零抽屉门禁',
    scopeFilter: (rel) =>
      rel.startsWith('apps/web-merchant/src/pages/workbench/') ||
      rel === 'apps/web-merchant/src/pages/WorkbenchPage.tsx' ||
      rel.startsWith('packages/ui/src/ai/'),
    hint: '聊天工作台与 A2UI 对话流组件严禁使用 Drawer（侧滑抽屉），重型检视与配置请统一使用居中 Modal 或 AlertDialog',
    patterns: [/\bDrawer\b/g],
  },
  {
    id: 'U8-ai-no-direct-network',
    title: 'A2UI 禁直调底层网络与外链导航',
    scopeFilter: (rel) => rel.startsWith('packages/ui/src/ai/'),
    hint: 'packages/ui/src/ai/** 禁止直接调用 fetch / apiClient / window.open / window.location，所有副作用必须经 5 类动作契约与宿主 Dispatcher 注入',
    patterns: [/\bfetch\s*\(/g, /\bapiClient\b/g, /\bwindow\.open\s*\(/g, /\bwindow\.location\b/g],
  },
];

/** 把注释替换为等长空白，保持行号不变；避免注释里的示例触发误报 */
export function stripComments(source, isCss = false) {
  const blank = (m) => m.replace(/[^\n]/g, ' ');
  const noBlock = source.replace(/\/\*[\s\S]*?\*\//g, blank);
  return isCss ? noBlock : noBlock.replace(/(^|[\s;{(,])\/\/[^\n]*/gm, (m, lead) => lead + blank(m.slice(lead.length)));
}

/** 是否应跳过扫描：测试、声明、Token 文件、生成的字体 CSS */
export function isUiScanExempt(rel) {
  return (
    /\.(?:test|spec)\.[tj]sx?$/.test(rel) ||
    rel.endsWith('.d.ts') ||
    rel === 'packages/ui/src/tokens.css' ||
    rel.startsWith('packages/ui/src/fonts/')
  );
}

/** 扫描单个文件，返回 [{ rule, line, snippet, hint, title }]；rel 为相对仓库根的 POSIX 路径 */
export function scanUiSource(rel, text) {
  if (isUiScanExempt(rel)) return [];
  const isApp = rel.startsWith('apps/');
  const code = stripComments(text, rel.endsWith('.css'));
  const found = [];
  for (const rule of UI_RULES) {
    if (rule.appsOnly && !isApp) continue;
    if (rule.scopeFilter && !rule.scopeFilter(rel)) continue;
    for (const pattern of rule.patterns) {
      for (const match of code.matchAll(new RegExp(pattern.source, pattern.flags))) {
        const line = code.slice(0, match.index).split('\n').length;
        found.push({ rule: rule.id, title: rule.title, hint: rule.hint, line, snippet: match[0] });
      }
    }
  }
  return found;
}

/** U6：新增文件体量提示（> 300 行仅警告，不阻断存量） */
export function oversizeWarning(rel, text, limit = 300) {
  const lines = text.split('\n').length;
  return lines > limit ? `[体量提示 U6] ${rel} 共 ${lines} 行，超过 ${limit} 行上限，建议拆分` : null;
}
