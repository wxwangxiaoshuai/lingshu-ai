import { DesktopAccounts } from './DesktopAccounts.js';
import { formatDesktopError } from './format-error.js';
import { useEffect, useState, type ChangeEvent } from 'react';
import {
  BrandMark,
  Button,
  Card,
  AlertDialog, DesktopIdentity, DesktopRunState, DesktopPrivacy,
  Heading,
  InlineCallout,

  StatusBadge,
  Surface,

  Text,
  TextInput,
} from '@lingshu/ui';
import type { DesktopStateSnapshot } from '../preload/types.js';

export interface LingshuDesktopBridge {
  getState(): Promise<DesktopStateSnapshot>;
  pairClaim(input: { code: string; deviceName?: string }): Promise<{ claimTicket: string; claimFingerprint: string }>;
  pairPoll(claimTicket: string): Promise<{ status: string }>;
  setPaused(paused: boolean): Promise<{ paused: boolean }>;
  createSlot(input: { platform: string; accountLabel: string; purpose?: string; storeId?: string | null }): Promise<unknown>;
  deleteSlot(slotId: string): Promise<{ ok: boolean }>;
  openSlot(slotId: string): Promise<{ ok: boolean }>;
  resolveTakeover(input: { executionId: string; decision: 'RESUMED' | 'ABORTED' }): Promise<{ ok: boolean }>;
  onStateChanged(listener: (state: DesktopStateSnapshot) => void): () => void;
}

function getBridge(): LingshuDesktopBridge | undefined {
  return (globalThis as { lingshuDesktop?: LingshuDesktopBridge }).lingshuDesktop;
}

/**
 * 灵枢桌面执行端 400×580 托盘控制台（严格对齐原型与 @lingshu/ui V4 原语，零原生控件、零紫色）
 */
export function DesktopTrayApp() {
  const [state, setState] = useState<DesktopStateSnapshot | null>(null);
  const [pending, setPending] = useState(false);
  const [abort, setAbort] = useState<string | null>(null);
  const run = async (action: Promise<{ ok?: boolean; paused?: boolean }> | undefined) => {
    setPending(true);
    setErrorMsg(null);
    try {
      if (!action || (await action).ok === false) setErrorMsg('操作未完成，请检查当前任务状态');
    } catch {
      setErrorMsg('操作失败，请稍后重试');
    } finally {
      setPending(false);
    }
  };
  const [pairCode, setPairCode] = useState('');
  const [deviceName, setDeviceName] = useState('');
  const [waitingTicket, setWaitingTicket] = useState<string | null>(null);
  const [claimFingerprint, setClaimFingerprint] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submittingPair, setSubmittingPair] = useState(false);
  useEffect(() => {
    const bridge = getBridge();
    if (!bridge) return;
    void bridge.getState().then(setState);
    return bridge.onStateChanged(setState);
  }, []);

  useEffect(() => {
    const bridge = getBridge();
    if (!bridge || !waitingTicket) return;
    const timer = setInterval(async () => {
      try {
        const res = await bridge.pairPoll(waitingTicket);
        if (res.status === 'CONFIRMED' || res.status === 'EXPIRED') {
          if (res.status === 'EXPIRED') setErrorMsg('配对码已过期，请在网页重新获取');
          setWaitingTicket(null);
          setClaimFingerprint(null);
        }
      } catch {
        setErrorMsg("无法确认配对状态，请检查网络后重试");
        setWaitingTicket(null);
      }
    }, 2_000);
    return () => clearInterval(timer);
  }, [waitingTicket]);

  const handlePairSubmit = async () => {
    const bridge = getBridge();
    if (!bridge) {
      setErrorMsg('桌面端通信桥接未就绪，请重启桌面端后重试');
      return;
    }
    setErrorMsg(null);
    setSubmittingPair(true);
    try {
      const res = await bridge.pairClaim({ code: pairCode.trim(), deviceName: deviceName.trim() || undefined });
      setWaitingTicket(res.claimTicket);
      setClaimFingerprint(res.claimFingerprint);
    } catch (err) {
      setErrorMsg(formatDesktopError(err, '配对失败，请检查配对码后重试'));
    } finally {
      setSubmittingPair(false);
    }
  };

  if (!state || !state.paired) {
    return (
      <Surface className="flex min-h-screen flex-col justify-between">
        <div className="flex flex-1 flex-col justify-center gap-6 px-6 py-8">
          <div className="flex flex-col items-center gap-3 text-center">
            <BrandMark size={40} />
            <div className="space-y-1">
              <Heading level={1} size="section">连接企业</Heading>
              <Text as="p" size="label" tone="muted">
                在企业设置 → 桌面执行端，点击「绑定新电脑」
              </Text>
            </div>
          </div>

          <div className="flex flex-col gap-3">
            <label className="block space-y-1.5">
              <Text size="label" weight="medium">6 位配对码</Text>
              <TextInput
                id="pairCode" name="pairCode"
                aria-label="6 位配对码"
                inputMode="numeric"
                spellCheck={false}
                value={pairCode}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setPairCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="请输入 6 位数字配对码…"
                disabled={!!waitingTicket || submittingPair}
                autoComplete="one-time-code"
              />
            </label>

            <label className="block space-y-1.5">
              <Text size="label" weight="medium">电脑名称（选填）</Text>
              <TextInput
                id="deviceName" name="deviceName" disabled={!!waitingTicket || submittingPair}
                aria-label="电脑名称（选填）"
                value={deviceName}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setDeviceName(e.target.value)}
                placeholder={state?.defaultDeviceName ? `留空将默认使用「${state.defaultDeviceName}」` : '留空将默认使用当前电脑名称'}
                autoComplete="off"
              />
              {state?.defaultDeviceName ? (
                <Text size="label" tone="muted" className="block truncate">
                  不填写时默认使用本机名称：{state.defaultDeviceName}
                </Text>
              ) : null}
            </label>

            {errorMsg ? (
              <InlineCallout tone="warn">
                <Text size="label" role="alert">{errorMsg}</Text>
              </InlineCallout>
            ) : null}

            {waitingTicket ? (
              <Surface tone="plan" radius="lg" padding="md" className="flex flex-col gap-1 text-center">
                <Text size="body" weight="semibold">请在网页核对设备指纹并确认</Text>
                <Text size="label" tone="muted" mono>设备指纹　{claimFingerprint}</Text>
              </Surface>
            ) : (
              <Button
                variant="primary"
                size="lg"
                className="mt-1 w-full"
                loading={submittingPair}
                onClick={() => void handlePairSubmit()}
                disabled={pairCode.trim().length !== 6}
              >
                连接企业
              </Button>
            )}
          </div>
        </div>

        <DesktopPrivacy />
      </Surface>
    );
  }

  return (
    <Surface className="flex h-screen flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-5">
        <DesktopIdentity tenant={state.tenantName ?? '灵枢执行端'} store={state.storeName ?? '全店通用'} online={state.connected} />
        <DesktopRunState paused={state.paused} connected={state.connected} running={state.activeExecutions.length}
          needsHuman={state.activeExecutions.some((task) => task.status === 'NEED_HUMAN')}
          pending={pending} onToggle={() => void run(getBridge()?.setPaused(!state.paused))} />
        {errorMsg && <Text tone="danger" role="alert">{errorMsg}</Text>}
        {state.activeExecutions.map((exec) => (
          <Card key={exec.executionId} padding="sm" className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <Text size="body" weight="medium" className="truncate">{exec.taskTitle}</Text>
              <StatusBadge tone={exec.status === 'NEED_HUMAN' ? 'orange' : 'blue'}>
                {exec.status === 'NEED_HUMAN' ? '需人工验证' : '执行中'}
              </StatusBadge>
            </div>
            <Text size="label" tone="muted">{exec.humanHint ?? exec.stepLabel}</Text>
            {exec.status !== 'NEED_HUMAN' ? (
              <Text size="label" tone="muted">只读低频安全护航中</Text>
            ) : null}
            {exec.status === 'NEED_HUMAN' ? (
              <div className="flex items-center gap-2 pt-1">
                <Button
                  size="sm"
                  variant="primary"
                  disabled={pending} onClick={() => void run(getBridge()?.resolveTakeover({ executionId: exec.executionId, decision: 'RESUMED' }))}
                >
                  验证完成，继续执行
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={pending} onClick={() => setAbort(exec.executionId)}
                >
                  放弃任务
                </Button>
              </div>
            ) : null}
          </Card>
        ))}

        <DesktopAccounts state={state} bridge={getBridge()} />
      </div>

      <DesktopPrivacy />
      <AlertDialog open={!!abort} onOpenChange={(open) => { if (!open) setAbort(null); }}
        title="放弃当前任务？" description="放弃后，本次任务将停止执行。" tone="danger" confirmLabel="放弃任务"
        onConfirm={() => {
          if (abort) void run(getBridge()?.resolveTakeover({ executionId: abort, decision: 'ABORTED' }));
          setAbort(null);
        }} />
    </Surface>
  );
}
