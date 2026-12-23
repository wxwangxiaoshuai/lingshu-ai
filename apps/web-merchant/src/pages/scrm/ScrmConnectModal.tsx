import { useState } from 'react';
import type { WecomProbeResult } from '@lingshu/shared';
import { Button, FormField, Modal, StatusBadge, Surface, Text, TextInput, toast } from '@lingshu/ui';
import { scrmApi } from './scrm.api';

interface ScrmConnectModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}

/** 居中 Modal：企业微信自建应用接入与分项连通性探测（零 Drawer） */
export function ScrmConnectModal({ open, onClose, onSaved }: ScrmConnectModalProps) {
  const [corpId, setCorpId] = useState('');
  const [corpName, setCorpName] = useState('');
  const [agentId, setAgentId] = useState('');
  const [corpSecret, setCorpSecret] = useState('');
  const [callbackToken, setCallbackToken] = useState('');
  const [encodingAesKey, setEncodingAesKey] = useState('');
  const [probing, setProbing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [probeResult, setProbeResult] = useState<WecomProbeResult | null>(null);

  const buildPayload = () => ({
    connectMode: 'SELF_BUILT' as const,
    corpId: corpId.trim(),
    corpName: corpName.trim(),
    agentId: Number(agentId),
    corpSecret: corpSecret.trim(),
    callbackToken: callbackToken.trim(),
    encodingAesKey: encodingAesKey.trim(),
  });

  const handleProbe = async () => {
    setProbing(true);
    try {
      const res = await scrmApi.probeConnection(buildPayload());
      setProbeResult(res);
      if (res.ok) toast.success('分项权限探测全部通过');
      else toast.error('部分权限探测未通过，请按提示排查');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '探测失败');
    } finally {
      setProbing(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await scrmApi.saveConnection(buildPayload());
      toast.success('企微连接已保存并完成首次资源同步');
      onSaved();
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onOpenChange={(v) => !v && onClose()} title="接入企业微信自建应用" size="lg">
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <FormField id="scrm-connect-corp-name" label="企业名称">
            {(field) => (
              <TextInput
                {...field}
                name="corpName"
                autoComplete="organization"
                placeholder="例如：灵枢生活美学…"
                value={corpName}
                onChange={(e) => setCorpName(e.target.value)}
              />
            )}
          </FormField>
          <FormField id="scrm-connect-corp-id" label="企业微信 CorpID">
            {(field) => (
              <TextInput
                {...field}
                name="corpId"
                autoComplete="off"
                spellCheck={false}
                placeholder="例如：wwxxxxxxxxxxxxxxxx…"
                value={corpId}
                onChange={(e) => setCorpId(e.target.value)}
              />
            )}
          </FormField>
          <FormField id="scrm-connect-agent-id" label="自建应用 AgentId">
            {(field) => (
              <TextInput
                {...field}
                name="agentId"
                inputMode="numeric"
                autoComplete="off"
                spellCheck={false}
                placeholder="例如：1000002…"
                value={agentId}
                onChange={(e) => setAgentId(e.target.value)}
              />
            )}
          </FormField>
          <FormField id="scrm-connect-corp-secret" label="自建应用 Secret">
            {(field) => (
              <TextInput
                {...field}
                name="corpSecret"
                type="password"
                autoComplete="new-password"
                placeholder="输入后将密文托管…"
                value={corpSecret}
                onChange={(e) => setCorpSecret(e.target.value)}
              />
            )}
          </FormField>
          <FormField id="scrm-connect-token" label="回调 Token">
            {(field) => (
              <TextInput
                {...field}
                name="callbackToken"
                autoComplete="off"
                spellCheck={false}
                placeholder="企微后台接收消息 Token…"
                value={callbackToken}
                onChange={(e) => setCallbackToken(e.target.value)}
              />
            )}
          </FormField>
          <FormField id="scrm-connect-aes-key" label="EncodingAESKey（43 位）">
            {(field) => (
              <TextInput
                {...field}
                name="encodingAesKey"
                autoComplete="off"
                spellCheck={false}
                placeholder="43 位回调加解密密钥…"
                value={encodingAesKey}
                onChange={(e) => setEncodingAesKey(e.target.value)}
              />
            )}
          </FormField>
        </div>

        <div aria-live="polite">
          {probeResult && (
            <Surface tone="subtle" radius="md" padding="md">
              <div className="flex flex-col gap-2">
                <Text size="body" weight="medium">分项权限与互斥探测结果</Text>
                {probeResult.items.map((item) => (
                  <div key={item.key} className="flex flex-col gap-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <Text size="label">{item.label}</Text>
                      <StatusBadge tone={item.status === 'PASS' ? 'green' : item.status === 'FAIL' ? 'red' : 'orange'}>
                        {item.status === 'PASS' ? '通过' : item.status === 'FAIL' ? '未通过' : '提示'}
                      </StatusBadge>
                    </div>
                    <Text size="label" tone="muted">{item.message}</Text>
                    {item.guide && <Text size="label" tone="muted">排查指引：{item.guide}</Text>}
                  </div>
                ))}
              </div>
            </Surface>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={onClose}>取消</Button>
          <Button variant="secondary" loading={probing} onClick={handleProbe}>
            分项连通探测
          </Button>
          <Button variant="primary" loading={saving} onClick={handleSave}>
            保存并同步资源
          </Button>
        </div>
      </div>
    </Modal>
  );
}
