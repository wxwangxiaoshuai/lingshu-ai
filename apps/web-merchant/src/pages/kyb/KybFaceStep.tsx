import { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { RefreshCw } from 'lucide-react';
import { Button, Divider, InlineCallout, Surface, Text } from '@lingshu/ui';
import { kybApi, type FaceSessionStart } from '../../api/kyb-api';
import { KYB_COPY } from './kyb-copy';
import { formatClock } from './kyb-flow';
import { useFacePoll } from './use-face-poll';

function sessionOpen(expiresAt: string): boolean {
  return new Date(expiresAt).getTime() > Date.now();
}

function useRemain(expiresAt: string | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  if (!expiresAt) return 0;
  return Math.max(0, Math.ceil((new Date(expiresAt).getTime() - now) / 1000));
}

/** 法人刷脸：本地生成二维码，2.5 秒轮询，失败或过期覆盖遮罩且不扣次数。 */
export function KybFaceStep(props: {
  legalPersonName: string;
  legalPersonIdNo: string;
  onPassed: (faceSessionId: string) => void;
  onBack: () => void;
}) {
  const [session, setSession] = useState<FaceSessionStart | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [terminal, setTerminal] = useState<'failed' | 'expired' | null>(null);
  const passed = useRef(false);
  const remain = useRemain(session?.expiresAt ?? null);

  const load = useCallback(async () => {
    setHint(null);
    setTerminal(null);
    setQr(null);
    passed.current = false;
    try {
      setSession(await kybApi.initFace({
        legalPersonName: props.legalPersonName,
        legalPersonIdNo: props.legalPersonIdNo,
      }));
    } catch (err) {
      setSession(null);
      setHint(err instanceof Error ? err.message : '二维码生成失败，请重试');
    }
  }, [props.legalPersonName, props.legalPersonIdNo]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!session?.verifyUrl) return;
    let cancelled = false;
    void QRCode.toDataURL(session.verifyUrl, { margin: 1, width: 180 }).then((url) => {
      if (!cancelled) setQr(url);
    });
    return () => {
      cancelled = true;
    };
  }, [session?.verifyUrl]);

  const onTick = useCallback(async () => {
    if (!session) return 'PENDING' as const;
    if (!sessionOpen(session.expiresAt)) {
      setTerminal((current) => current ?? 'expired');
      return 'EXPIRED' as const;
    }
    const polled = await kybApi.pollFace(session.faceSessionId);
    if (!sessionOpen(session.expiresAt)) {
      setTerminal((current) => current ?? 'expired');
      return 'EXPIRED' as const;
    }
    if (polled.status === 'PASSED' && !passed.current) {
      passed.current = true;
      props.onPassed(session.faceSessionId);
    }
    if (polled.status === 'FAILED') setTerminal('failed');
    if (polled.status === 'EXPIRED') setTerminal('expired');
    return polled.status;
  }, [props, session]);

  const isExpired = terminal !== 'failed' && (terminal === 'expired' || (session !== null && remain === 0));
  const needsRegenerate = terminal !== null || Boolean(hint) || isExpired;

  useFacePoll({
    enabled: Boolean(session) && terminal === null && remain > 0 && !hint,
    sessionId: session?.faceSessionId ?? null,
    onTick,
    onError: () => setHint('网络波动，暂未获取到刷脸结果，请重新生成二维码重试'),
  });

  return (
    <div className="space-y-4">
      {hint ? <InlineCallout tone="error">{hint}</InlineCallout> : null}

      <Surface tone="subtle" radius="lg" border="hairline" padding="lg" className="flex flex-col items-center gap-4 text-center">
        <Text as="p" weight="medium">{KYB_COPY.faceHint}</Text>

        <Surface tone="plain" radius="lg" border="hairline" padding="sm" className="relative flex h-[204px] w-[204px] items-center justify-center">
          {qr ? (
            <img src={qr} alt="法人刷脸二维码" width={180} height={180} />
          ) : (
            <Text size="label" tone="muted">正在生成二维码…</Text>
          )}
          {(terminal === 'failed' || isExpired) ? (
            <Surface
              tone="plain"
              radius="lg"
              className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4"
            >
              <Text size="label" weight="medium">
                {terminal === 'failed' ? '刷脸未通过，本次不扣次数' : '二维码已过期'}
              </Text>
              <Button type="button" variant="primary" size="sm" onClick={() => void load()}>
                <RefreshCw className="size-3.5" aria-hidden="true" />
                重新生成二维码
              </Button>
            </Surface>
          ) : null}
        </Surface>

        {terminal === null && !isExpired && remain > 0 ? (
          <Text size="label" tone="muted">
            二维码 <Text mono weight="semibold">{formatClock(remain)}</Text> 后过期，完成后自动进入下一步
          </Text>
        ) : null}
      </Surface>

      <Divider />
      <div className="flex items-center justify-between gap-2">
        <Button type="button" variant="text" onClick={props.onBack}>返回修改信息</Button>
        {needsRegenerate && !isExpired && terminal !== 'failed' ? (
          <Button type="button" variant="secondary" onClick={() => void load()}>重新生成二维码</Button>
        ) : null}
      </div>
    </div>
  );
}
