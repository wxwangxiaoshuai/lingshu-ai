import { useEffect, useRef, useState } from 'react';
import {
  BrandLogo, Button, DesktopPrivacy, FormField, Heading, InlineCallout, Surface, Text, TextInput,
} from '@lingshu/ui';
import type { LingshuDesktopBridge } from './App.js';
import { formatDesktopError } from './format-error.js';

function usePairing(bridge: LingshuDesktopBridge) {
  const [claim, setClaim] = useState<Awaited<ReturnType<typeof bridge.pairClaim>>>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!claim) return;
    let disposed = false;
    // 等上一轮返回后再计时，避免网络缓慢时同时确认同一台电脑。
    const poll = async () => {
      try {
        const { status } = await bridge.pairPoll(claim.claimTicket);
        if (disposed || status === 'CONFIRMED') return;
        if (status !== 'EXPIRED') {
          timer = setTimeout(poll, 2000);
          return;
        }
        setError('配对码已过期，请在网页重新获取。');
      } catch {
        if (disposed) return;
        setError('无法确认配对状态，请检查网络后重试。');
      }
      setClaim(undefined);
    };
    let timer = setTimeout(poll, 2000);
    return () => { disposed = true; clearTimeout(timer); };
  }, [bridge, claim]);

  async function pair(code: string, name: string) {
    setPending(true);
    setError('');
    try {
      setClaim(await bridge.pairClaim({ code, deviceName: name.trim() || undefined }));
    } catch (err) {
      setError(formatDesktopError(err, '配对失败，请检查配对码后重试。'));
    } finally {
      setPending(false);
    }
  }
  return { claim, pending, error, pair };
}

function PairingGuide() {
  return <aside className="desk-pair-art">
    <BrandLogo size="lg" />
    <ol>
      <li>在网页端打开「企业设置」中的「桌面执行端」</li>
      <li>点击「绑定新电脑」，获取配对码</li>
      <li>在这里输入配对码，再回到网页确认</li>
    </ol>
    <DesktopPrivacy />
  </aside>;
}

export function DesktopPairing({ bridge, device }: { bridge: LingshuDesktopBridge; device?: string }) {
  const { claim, pending, error, pair } = usePairing(bridge);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [invalid, setInvalid] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const disabled = !!claim || pending;
  return <main className="desk-pair">
    <PairingGuide />
    <form className="mx-auto flex w-full max-w-sm flex-col justify-center gap-4 px-8 py-6" onSubmit={event => {
      event.preventDefault();
      if (disabled) return;
      if (code.length !== 6) {
        setInvalid(true);
        input.current?.focus();
        return;
      }
      void pair(code, name);
    }}>
      <Heading level={1}>连接企业</Heading>
      <FormField id="pairCode" label="6 位配对码" error={invalid && '请输入完整的 6 位数字配对码。'}>
        {field => <TextInput {...field} ref={input} name="pairCode" autoComplete="one-time-code" inputMode="numeric"
          value={code} placeholder="请输入 6 位数字…" spellCheck={false} disabled={disabled}
          onChange={e => { setInvalid(false); setCode(e.target.value.replace(/\D/g, '').slice(0, 6)); }} />}
      </FormField>
      <FormField id="deviceName" label="电脑名称（选填）">
        {field => <TextInput {...field} name="deviceName" disabled={disabled} autoComplete="off" value={name}
          onChange={e => setName(e.target.value)} placeholder={device ? `默认使用 ${device}…` : '例如，前台电脑…'} />}
      </FormField>
      {error && <InlineCallout tone="error">{error}</InlineCallout>}
      {claim ? <Surface tone="selected" padding="sm" radius="md" className="space-y-1" role="status">
        <Text as="p" size="body" weight="semibold">请在网页核对设备指纹并确认</Text>
        <Text as="p" tone="muted" size="label" mono className="break-all">{claim.claimFingerprint}</Text>
      </Surface> : <Button type="submit" size="lg" variant="primary" loading={pending}>连接企业</Button>}
    </form>
  </main>;
}
