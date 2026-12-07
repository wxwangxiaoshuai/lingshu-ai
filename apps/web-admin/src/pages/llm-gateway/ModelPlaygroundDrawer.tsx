import { useRef, useState } from 'react';
import type { ModelTarget } from '@lingshu/shared';
import {
  AiConversation,
  AiDecisionCard,
  AiMessageBubble,
  AiPromptComposer,
  Button,
  Drawer,
  InlineCallout,
  SegmentedControl,
  Tag,
} from '@lingshu/ui';
import { adminModelGatewayApi } from '../../api/model-gateway-api';

export interface ModelPlaygroundDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly target: ModelTarget | null;
  readonly targetLabel: string;
}

interface PlaygroundTurn {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly content: string;
  readonly reasoning?: string;
  readonly streaming?: boolean;
  readonly meta?: string | null;
}

const CHAT_QUICK_PROMPTS = [
  '请用一句简洁合规的中文介绍灵枢 AI 智能增长工作台。',
  '把「全场最低价，三天见效包治百病」改写为合规的门店推广文案，并列出修改点。',
  '用 Markdown 表格对比固定主备路由与智能分级路由的适用场景。',
];

const DECISION_QUICK_PROMPTS = [
  '判断以下推广文案是否符合广告法规范：「精选天然草本配方，温和滋润肌肤」。',
  '判断以下推广文案是否符合广告法规范：「全网第一效果，七天根治敏感肌」。',
];

/** 720px 产品级上下文试跑抽屉：复用 @lingshu/ui AI 组件族，支持多轮流式对话、思考过程折叠与智能判定卡片 */
export function ModelPlaygroundDrawer(props: ModelPlaygroundDrawerProps) {
  const [mode, setMode] = useState<'stream' | 'jev'>('stream');
  const [prompt, setPrompt] = useState('');
  const [turns, setTurns] = useState<readonly PlaygroundTurn[]>([]);
  const [running, setRunning] = useState(false);
  const [jevResult, setJevResult] = useState<{
    readonly conclusion: string;
    readonly confidenceBps: number;
    readonly calibrated: boolean;
    readonly reason: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  function handleStop() {
    abortRef.current?.abort();
    abortRef.current = null;
    setRunning(false);
    setTurns((prev) =>
      prev.map((t) => (t.streaming ? { ...t, streaming: false, meta: t.meta ?? '已主动停止生成' } : t)),
    );
  }

  function handleClear() {
    handleStop();
    setTurns([]);
    setJevResult(null);
    setError(null);
  }

  async function handleRun() {
    const trimmed = prompt.trim();
    if (!props.target || running || !trimmed) return;
    setError(null);
    setRunning(true);

    if (mode === 'jev') {
      setJevResult(null);
      try {
        const res = await adminModelGatewayApi.playgroundJev({
          target: props.target,
          primitive: 'noul',
          prompt: trimmed,
        });
        setJevResult({
          conclusion: res.passed ? '判断通过（YES）' : '判断不通过（NO）',
          confidenceBps: res.confidenceBps,
          calibrated: res.calibrated,
          reason: res.degradedReason ? `${res.reason}（${res.degradedReason}）` : res.reason,
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : '智能判定试跑失败');
      } finally {
        setRunning(false);
      }
      return;
    }

    const userId = `u_${Date.now()}`;
    const assistantId = `a_${Date.now() + 1}`;
    setPrompt('');
    setTurns((prev) => [
      ...prev,
      { id: userId, role: 'user', content: trimmed },
      { id: assistantId, role: 'assistant', content: '', reasoning: '', streaming: true },
    ]);

    const ac = new AbortController();
    abortRef.current = ac;
    try {
      const res = await fetch('/api/v1/admin/model-gateway/playground/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ target: props.target, prompt: trimmed }),
        signal: ac.signal,
      });
      if (!res.ok || !res.body) {
        throw new Error(`流式试跑失败（HTTP ${res.status}）`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const payload = line.slice(6).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            const evt = JSON.parse(payload) as {
              type?: string;
              delta?: string;
              message?: string;
              meta?: { modelKey: string; latencyMs: number; ttftMs?: number };
            };
            if (evt.type === 'text-delta' && evt.delta) {
              setTurns((prev) =>
                prev.map((t) => (t.id === assistantId ? { ...t, content: t.content + evt.delta } : t)),
              );
            } else if (evt.type === 'reasoning-delta' && evt.delta) {
              setTurns((prev) =>
                prev.map((t) =>
                  t.id === assistantId ? { ...t, reasoning: (t.reasoning ?? '') + evt.delta } : t,
                ),
              );
            } else if (evt.type === 'finish' && evt.meta) {
              // 剥离内部拼接前缀 llm.<provider>. 仅展示真实模型名称，更贴合业务阅读习惯
              const displayModel = evt.meta.modelKey.startsWith('llm.')
                ? evt.meta.modelKey.split('.').slice(2).join('.') || evt.meta.modelKey
                : evt.meta.modelKey;
              const summary = `命中模型 ${displayModel} · 首字 ${evt.meta.ttftMs ?? '-'} ms · 总耗时 ${evt.meta.latencyMs} ms`;
              setTurns((prev) =>
                prev.map((t) => (t.id === assistantId ? { ...t, streaming: false, meta: summary } : t)),
              );
            } else if (evt.message) {
              setError(evt.message);
              // 若尚未输出任何文本或思考内容，移除空助手气泡避免界面留白卡住感
              setTurns((prev) =>
                prev.filter((t) => !(t.id === assistantId && !t.content && !t.reasoning)),
              );
            }
          } catch {
            // 忽略非 JSON 心跳行
          }
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setTurns((prev) =>
          prev.map((t) => (t.id === assistantId ? { ...t, streaming: false, meta: '已主动停止生成' } : t)),
        );
      } else {
        setError(err instanceof Error ? err.message : '流式试跑异常');
        setTurns((prev) =>
          prev.filter((t) => !(t.id === assistantId && !t.content && !t.reasoning)),
        );
      }
    } finally {
      abortRef.current = null;
      setRunning(false);
      setTurns((prev) => prev.map((t) => (t.id === assistantId ? { ...t, streaming: false } : t)));
    }
  }

  const lastTurn = turns[turns.length - 1];
  const scrollKey = `${turns.length}_${lastTurn?.content.length ?? 0}_${lastTurn?.reasoning?.length ?? 0}`;

  return (
    <Drawer
      open={props.open}
      onOpenChange={(open) => {
        if (!open) handleStop();
        props.onOpenChange(open);
      }}
      size="lg"
      title={`在线试跑 · ${props.targetLabel}`}
      description="平台内部测试免扣商家能量点，仅记录平台采购成本与脱敏观测明细"
    >
      <div className="flex h-full min-h-[520px] flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SegmentedControl
            aria-label="试跑能力模式"
            value={mode}
            onValueChange={(v) => {
              setMode(v as 'stream' | 'jev');
              setError(null);
            }}
            options={[
              { value: 'stream', label: '对话与思考' },
              { value: 'jev', label: '智能判定' },
            ]}
          />
          <div className="flex items-center gap-2">
            <Tag tone="wathet">平台内部测试（不扣商家积分）</Tag>
            {(turns.length > 0 || jevResult) ? (
              <Button type="button" variant="text" size="sm" onClick={handleClear}>
                清空记录
              </Button>
            ) : null}
          </div>
        </div>

        {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

        {mode === 'stream' ? (
          <AiConversation
            isEmpty={turns.length === 0}
            emptyTitle={`正在试跑：${props.targetLabel || '目标模型'}`}
            emptyDescription="点击下方快捷样例或直接输入业务提示词，实时观察深度思考过程、Markdown 排版与首字耗时。"
            autoScrollKey={scrollKey}
          >
            {turns.map((turn) => (
              <AiMessageBubble
                key={turn.id}
                role={turn.role}
                content={turn.content}
                reasoning={turn.reasoning}
                streaming={turn.streaming}
                meta={turn.meta}
              />
            ))}
          </AiConversation>
        ) : (
          <AiConversation
            isEmpty={!jevResult}
            emptyTitle="智能判定测试"
            emptyDescription="输入需要二元裁决的业务命题，查看置信度分布条与「高置信度校准 / 普通自评」状态。"
          >
            {jevResult ? (
              <AiDecisionCard
                conclusion={jevResult.conclusion}
                confidenceBps={jevResult.confidenceBps}
                calibrated={jevResult.calibrated}
                reason={jevResult.reason}
              />
            ) : null}
          </AiConversation>
        )}

        <AiPromptComposer
          value={prompt}
          onChange={setPrompt}
          onSubmit={() => void handleRun()}
          onStop={handleStop}
          running={running}
          quickPrompts={mode === 'stream' ? CHAT_QUICK_PROMPTS : DECISION_QUICK_PROMPTS}
          placeholder={
            mode === 'stream'
              ? '输入对话提示词，按 Enter 发送，Shift + Enter 换行…'
              : '输入待判定的合规或业务命题，按 Enter 发起判定…'
          }
        />
      </div>
    </Drawer>
  );
}
