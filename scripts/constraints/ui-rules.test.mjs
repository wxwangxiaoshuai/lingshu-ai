import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateAgainstBaseline } from './ui-gate.mjs';
import { scanUiSource } from './ui-rules.mjs';

const rules = (rel, text) => scanUiSource(rel, text).map((v) => v.rule);

test('AC-02 反例：apps 中的 rounded-[10px] / text-[13px] / bg-blue-500 必须被拦截', () => {
  assert.ok(rules('apps/web-merchant/src/A.tsx', '<div className="rounded-[10px]" />').includes('U2-arbitrary'));
  assert.ok(rules('apps/web-merchant/src/A.tsx', '<div className="text-[13px]" />').includes('U2-arbitrary'));
  assert.ok(rules('apps/web-merchant/src/A.tsx', '<div className="bg-blue-500" />').includes('U3-palette'));
});

test('任意值：颜色 / 阴影 / 间距同样被拦截，宽高与栅格任意值允许', () => {
  assert.ok(rules('packages/ui/src/a.tsx', '<i className="shadow-[0_1px_2px_black] p-[7px] bg-[var(--x)]" />').length >= 3);
  assert.deepEqual(rules('packages/ui/src/a.tsx', '<i className="w-[240px] max-w-[760px] grid-cols-[1fr_2fr] top-[3px]" />'), []);
});

test('零紫粉：purple / pink / violet / indigo / rose 调色板类被拦截', () => {
  for (const name of ['purple', 'pink', 'violet', 'indigo', 'rose', 'fuchsia']) {
    assert.ok(rules('packages/ui/src/a.tsx', `<i className="text-${name}-500" />`).includes('U3-palette'), name);
  }
});

test('十六进制与 rgb() 字面量被拦截；tokens.css、测试文件、注释内示例不拦截', () => {
  assert.ok(rules('packages/ui/src/a.tsx', 'const c = "#1A66FF";').includes('U1-hex'));
  assert.ok(rules('packages/ui/src/a.css', '.a{color:#fff}').includes('U1-hex'));
  assert.ok(rules('apps/web-admin/src/a.tsx', 'style={{ color: "rgb(1,2,3)" }}').includes('U1-hex'));
  assert.deepEqual(rules('packages/ui/src/tokens.css', ':root{--a:#1a66ff}'), []);
  assert.deepEqual(rules('packages/ui/src/a.test.tsx', 'const c = "#1A66FF";'), []);
  assert.deepEqual(rules('packages/ui/src/a.tsx', '// 品牌色 #1A66FF\n/* #fff */\nconst a = 1;'), []);
  assert.deepEqual(rules('apps/web-admin/src/a.tsx', 'const url = "https://a.com/#section"; const e = "&#39;";'), []);
});

test('U4 仅对 apps 生效：语义色、字阶、圆角、阴影、渐变、AI 专用类', () => {
  const cls = 'text-content-muted bg-surface border-hairline text-body rounded-lg shadow-card bg-gradient-to-r from-brand bg-ai-solid ai-border';
  const inApp = rules('apps/web-merchant/src/A.tsx', `<div className="${cls}" />`);
  assert.ok(inApp.every((r) => r === 'U4-apps-layout-only'));
  assert.ok(inApp.length >= 10);
  assert.deepEqual(rules('packages/ui/src/a.tsx', `<div className="${cls}" />`), []);
});

test('U4 放行布局类与 rounded-none / shadow-none', () => {
  const layout = 'flex items-center gap-2 px-4 py-2 w-full max-w-[760px] grid grid-cols-2 sm:grid-cols-3 truncate border-b rounded-none shadow-none';
  assert.deepEqual(rules('apps/web-merchant/src/A.tsx', `<div className="${layout}" />`), []);
});

test('U4 不误伤标识符：shadowRoot、roundedCorners、textBody 等', () => {
  assert.deepEqual(rules('apps/web-merchant/src/A.tsx', 'const shadowRoot = 1; const roundedCorners = 2; const textBody = 3;'), []);
});

test('棘轮基线：新增文件命中失败，超过基线失败，不超过基线通过并提示可下调', () => {
  const hit = (file, n, rule = 'U4-apps-layout-only') =>
    Array.from({ length: n }, (_, i) => ({ file, rule, line: i + 1, snippet: 'rounded-lg', hint: 'h' }));
  assert.equal(evaluateAgainstBaseline(hit('apps/a.tsx', 1), {}).errors.length, 1);
  assert.equal(evaluateAgainstBaseline(hit('apps/a.tsx', 3), { 'apps/a.tsx': { 'U4-apps-layout-only': 2 } }).errors.length, 1);
  const ok = evaluateAgainstBaseline(hit('apps/a.tsx', 1), { 'apps/a.tsx': { 'U4-apps-layout-only': 2 } });
  assert.equal(ok.errors.length, 0);
  assert.equal(ok.hints.length, 1);
});

test('U7 工作台零抽屉门禁：拦截工作台与 packages/ui/src/ai 中的 Drawer，放行审批中心', () => {
  assert.ok(rules('apps/web-merchant/src/pages/workbench/Foo.tsx', 'import { Drawer } from "@lingshu/ui";').includes('U7-workbench-no-drawer'));
  assert.ok(rules('apps/web-merchant/src/pages/WorkbenchPage.tsx', '<Drawer open />').includes('U7-workbench-no-drawer'));
  assert.ok(rules('packages/ui/src/ai/a2ui-renderer.tsx', '<Drawer open />').includes('U7-workbench-no-drawer'));
  assert.deepEqual(rules('apps/web-merchant/src/pages/approvals/ApprovalDetailDrawer.tsx', '<Drawer open />'), []);
});

test('U8 A2UI 禁直调底层网络：拦截 packages/ui/src/ai 中的 fetch/apiClient/window.open/window.location', () => {
  assert.ok(rules('packages/ui/src/ai/card.tsx', 'await fetch("/api/v1/x")').includes('U8-ai-no-direct-network'));
  assert.ok(rules('packages/ui/src/ai/card.tsx', 'apiClient.post("/x")').includes('U8-ai-no-direct-network'));
  assert.ok(rules('packages/ui/src/ai/card.tsx', 'window.open("https://a.com")').includes('U8-ai-no-direct-network'));
  assert.ok(rules('packages/ui/src/ai/card.tsx', 'window.location.href = "/"').includes('U8-ai-no-direct-network'));
  assert.deepEqual(rules('apps/web-merchant/src/api/sse-stream.ts', 'await fetch("/api/v1/x")'), []);
});
