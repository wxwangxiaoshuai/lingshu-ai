import { useEffect, useState } from 'react';
import type { StoreId, UserId, WecomProbeResult } from '@lingshu/shared';
import { Button, FormField, Modal, SelectInput, StatusBadge, Surface, Text, TextInput, toast } from '@lingshu/ui';
import { merchantTeamApi } from '../../api-client';
import { useMerchantSession } from '../../session/merchant-session';
import { scrmApi, type ScrmConnectionSummaryDto } from './scrm.api';

interface ScrmConnectModalProps {
  readonly open: boolean;
  readonly connection: ScrmConnectionSummaryDto | null;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}

function randomToken(length: number): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

/** 两步接入弹窗：应用与回调 → 接待与检测 */
export function ScrmConnectModal({ open, connection, onClose, onSaved }: ScrmConnectModalProps) {
  const { stores } = useMerchantSession();
  const [step, setStep] = useState<1 | 2>(1);
  const [corpName, setCorpName] = useState('');
  const [corpId, setCorpId] = useState('');
  const [agentId, setAgentId] = useState('');
  const [corpSecret, setCorpSecret] = useState('');
  const [callbackToken, setCallbackToken] = useState('');
  const [encodingAesKey, setEncodingAesKey] = useState('');
  const [kfRoutes, setKfRoutes] = useState<Record<string, string>>({});
  const [bindMemberId, setBindMemberId] = useState('');
  const [bindUserId, setBindUserId] = useState('');
  const [teamUsers, setTeamUsers] = useState<Array<{ id: string; name: string }>>([]);
  const [probeResult, setProbeResult] = useState<WecomProbeResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setStep(1);
    setError('');
    setProbeResult(null);
    setCorpName(connection?.corpName ?? '');
    setCorpId(connection?.corpId ?? '');
    setAgentId(connection ? String(connection.agentId) : '');
    setCorpSecret('');
    setCallbackToken('');
    setEncodingAesKey('');
    void merchantTeamApi.listMembers().then((res) => {
      setTeamUsers(res.items.map((item) => ({ id: item.id, name: item.displayName })));
    }).catch(() => setTeamUsers([]));
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const routes: Record<string, string> = {};
    for (const kf of connection?.kfAccounts ?? []) {
      routes[kf.id] = kf.defaultServicerWecomUserId ?? connection?.members[0]?.wecomUserId ?? '';
    }
    setKfRoutes(routes);
    setBindMemberId(connection?.members[0]?.id ?? '');
    setBindUserId(connection?.members[0]?.boundUserId ?? '');
  }, [open, connection]);

  const payload = () => ({
    connectMode: 'SELF_BUILT' as const,
    corpId: corpId.trim(),
    corpName: corpName.trim(),
    agentId: Number(agentId),
    corpSecret: corpSecret.trim(),
    callbackToken: callbackToken.trim(),
    encodingAesKey: encodingAesKey.trim(),
  });

  const goNext = async () => {
    if (![corpName, corpId, agentId, corpSecret, callbackToken, encodingAesKey].every((v) => v.trim())) {
      setError('请填写应用与回调的全部字段');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await scrmApi.probeConnection(payload());
      setProbeResult(result);
      // 首次接入先落库并同步客服/成员，第二步才能配置默认接待
      if (!connection) {
        await scrmApi.saveConnection(payload());
        onSaved();
      }
      setStep(2);
    } catch (err) {
      setError(err instanceof Error ? err.message : '探测失败');
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      await scrmApi.saveConnection(payload());
      const latest = await scrmApi.getConnection();
      await Promise.all(
        (latest?.kfAccounts ?? []).flatMap((kf) => {
          const servicer = kfRoutes[kf.id];
          if (!servicer) return [];
          return [
            scrmApi.updateKfAccount(kf.id, {
              defaultStoreId: (stores[0]?.id ?? null) as StoreId | null,
              defaultServicerWecomUserId: servicer,
            }),
          ];
        }),
      );
      if (bindMemberId) {
        await scrmApi.bindMember(bindMemberId, {
          boundUserId: bindUserId ? (bindUserId as UserId) : null,
        });
      }
      toast.success('连接检测通过，已保存接待配置');
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title="企业微信接入"
      size="lg"
      viewport="stable"
      footer={
        <div className="flex justify-end gap-2">
          {step === 1 ? (
            <>
              <Button variant="secondary" onClick={onClose}>取消</Button>
              <Button variant="primary" loading={busy} onClick={() => void goNext()}>下一步</Button>
            </>
          ) : (
            <>
              <Button variant="secondary" onClick={() => setStep(1)}>上一步</Button>
              <Button variant="primary" loading={busy} onClick={() => void save()}>保存配置</Button>
            </>
          )}
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-2">
          <Surface tone={step === 1 ? 'selected' : 'subtle'} radius="md" padding="sm">
            <Text size="label" weight="medium">①　应用与回调</Text>
          </Surface>
          <Surface tone={step === 2 ? 'selected' : 'subtle'} radius="md" padding="sm">
            <Text size="label" weight="medium">②　接待与检测</Text>
          </Surface>
        </div>
        {step === 1 ? (
          <div className="flex flex-col gap-3">
            <Text size="body" weight="medium">企业自建应用</Text>
            <Text size="label" tone="muted">代开发扫码授权暂未开放。</Text>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <FormField id="scrm-corp-name" label="企业名称">
                {(field) => <TextInput {...field} name="corpName" autoComplete="organization" value={corpName} onChange={(e) => setCorpName(e.target.value)} />}
              </FormField>
              <FormField id="scrm-corp-id" label="企业 ID">
                {(field) => <TextInput {...field} name="corpId" autoComplete="off" spellCheck={false} value={corpId} onChange={(e) => setCorpId(e.target.value)} />}
              </FormField>
              <FormField id="scrm-agent-id" label="应用编号">
                {(field) => <TextInput {...field} name="agentId" inputMode="numeric" autoComplete="off" value={agentId} onChange={(e) => setAgentId(e.target.value)} />}
              </FormField>
              <FormField id="scrm-secret" label="应用密钥">
                {(field) => <TextInput {...field} name="corpSecret" type="password" autoComplete="new-password" value={corpSecret} onChange={(e) => setCorpSecret(e.target.value)} />}
              </FormField>
            </div>
            <div className="flex items-center justify-between">
              <Text size="body" weight="medium">消息回调</Text>
              <Button
                variant="link"
                size="sm"
                onClick={() => {
                  setCallbackToken(randomToken(24));
                  setEncodingAesKey(randomToken(43));
                }}
              >
                生成回调参数
              </Button>
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <FormField id="scrm-token" label="回调令牌">
                {(field) => <TextInput {...field} name="callbackToken" type="password" autoComplete="off" value={callbackToken} onChange={(e) => setCallbackToken(e.target.value)} />}
              </FormField>
              <FormField id="scrm-aes" label="回调密钥">
                {(field) => <TextInput {...field} name="encodingAesKey" autoComplete="off" spellCheck={false} value={encodingAesKey} onChange={(e) => setEncodingAesKey(e.target.value)} />}
              </FormField>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <Text size="body" weight="medium">客服接待安排</Text>
            <Text size="label" tone="muted">无法识别来源时，按客服账号分配默认接待人。</Text>
            {(connection?.kfAccounts ?? []).map((kf) => (
              <FormField key={kf.id} id={`scrm-kf-${kf.id}`} label={kf.name}>
                {(field) => (
                  <SelectInput
                    {...field}
                    value={kfRoutes[kf.id] ?? ''}
                    onValueChange={(value) => setKfRoutes((prev) => ({ ...prev, [kf.id]: value }))}
                    options={(connection?.members ?? []).map((member) => ({
                      value: member.wecomUserId,
                      label: `${stores.find((s) => s.id === member.storeId)?.name ?? '门店'} · ${member.name}`,
                    }))}
                  />
                )}
              </FormField>
            ))}
            <FormField id="scrm-bind-member" label="企微成员">
              {(field) => (
                <SelectInput
                  {...field}
                  value={bindMemberId}
                  onValueChange={setBindMemberId}
                  options={(connection?.members ?? []).map((member) => ({ value: member.id, label: member.name }))}
                />
              )}
            </FormField>
            <FormField id="scrm-bind-user" label="绑定灵枢账号（选填）">
              {(field) => (
                <SelectInput
                  {...field}
                  value={bindUserId || '__NONE__'}
                  onValueChange={(value) => setBindUserId(value === '__NONE__' ? '' : value)}
                  options={[{ value: '__NONE__', label: '不绑定' }, ...teamUsers.map((user) => ({ value: user.id, label: user.name }))]}
                />
              )}
            </FormField>
            <Text size="body" weight="medium">连接检测</Text>
            {(probeResult?.items ?? []).map((item) => (
              <div key={item.key} className="flex items-center justify-between gap-2">
                <Text size="label">{item.label}</Text>
                <StatusBadge tone={item.status === 'PASS' ? 'green' : 'red'}>
                  {item.status === 'PASS' ? '正常' : '缺少权限'}
                </StatusBadge>
              </div>
            ))}
          </div>
        )}
        {error ? <Text size="label" tone="danger">{error}</Text> : null}
      </div>
    </Modal>
  );
}
