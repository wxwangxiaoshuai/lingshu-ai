import { useEffect, useRef, useState } from 'react';
import type { StoreId, WecomProbeResult } from '@lingshu/shared';
import {
  Accordion,
  Button,
  FormField,
  Modal,
  SelectInput,
  StatusBadge,
  Surface,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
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

/** 两步接入弹窗：应用与回调（含一键复制回调 URL + 同主体留空密钥沿用原值） → 接待与检测 */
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
  const [probeResult, setProbeResult] = useState<WecomProbeResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const wasOpenRef = useRef(false);

  // 仅在弹窗从关闭转为打开时初始化，避免 Step 1 落库后 connection 刷新把用户弹回 Step 1
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    setStep(1);
    setError('');
    setProbeResult(null);
    setCorpName(connection?.corpName ?? '');
    setCorpId(connection?.corpId ?? '');
    setAgentId(connection ? String(connection.agentId) : '');
    setCorpSecret('');
    setCallbackToken('');
    setEncodingAesKey('');
  }, [open, connection]);

  useEffect(() => {
    if (!open) return;
    const routes: Record<string, string> = {};
    for (const kf of connection?.kfAccounts ?? []) {
      routes[kf.id] = kf.defaultServicerWecomUserId ?? connection?.members[0]?.wecomUserId ?? '';
    }
    setKfRoutes(routes);
  }, [open, connection]);

  const isSameCorpUpdate = Boolean(connection && corpId.trim() && connection.corpId === corpId.trim());
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const callbackUrl = `${origin}/api/v1/webhooks/wecom/callback/${corpId.trim() || '<填写企业ID后自动生成>'}`;

  const payload = () => ({
    connectMode: 'SELF_BUILT' as const,
    corpId: corpId.trim(),
    corpName: corpName.trim(),
    agentId: Number(agentId),
    ...(corpSecret.trim() ? { corpSecret: corpSecret.trim() } : {}),
    ...(callbackToken.trim() ? { callbackToken: callbackToken.trim() } : {}),
    ...(encodingAesKey.trim() ? { encodingAesKey: encodingAesKey.trim() } : {}),
  });

  const goNext = async () => {
    if (!corpName.trim() || !corpId.trim() || !agentId.trim()) {
      setError('请填写企业名称、企业 ID 与应用编号');
      return;
    }
    if (!isSameCorpUpdate && (!corpSecret.trim() || !callbackToken.trim() || !encodingAesKey.trim())) {
      setError('首次接入或更换企业主体时，请填写应用密钥与回调参数');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await scrmApi.probeConnection(payload());
      setProbeResult(result);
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
      toast.success('连接检测通过，已保存企微配置');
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
      title={connection ? '更换企业微信配置' : '接入企业微信'}
      size="lg"
      viewport="stable"
      footer={
        <div className="flex justify-end gap-2">
          {step === 1 ? (
            <>
              <Button variant="secondary" onClick={onClose}>取消</Button>
              <Button variant="primary" loading={busy} onClick={() => void goNext()}>检测并下一步</Button>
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
            <Text size="label" weight="medium">①　应用与回调参数</Text>
          </Surface>
          <Surface tone={step === 2 ? 'selected' : 'subtle'} radius="md" padding="sm">
            <Text size="label" weight="medium">②　默认接待与权限检测</Text>
          </Surface>
        </div>

        {step === 1 ? (
          <div className="flex flex-col gap-3">
            <Accordion
              type="single"
              items={[
                {
                  value: 'guide',
                  title: '在哪里找到这些参数？（企微管理后台路径）',
                  content: (
                    <Text as="p" size="label" tone="muted">
                      1) 企业 ID：企微后台 → 我的企业 → 企业信息底部；2) 应用编号与密钥：应用管理 → 自建应用详情页；3) 接收消息回调：应用详情页 → 接收消息 → 设置 API 接收，填入下方回调 URL 与令牌/密钥。
                    </Text>
                  ),
                },
              ]}
            />
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <FormField id="scrm-corp-name" label="企业名称">
                {(field) => <TextInput {...field} name="corpName" autoComplete="organization" value={corpName} onChange={(e) => setCorpName(e.target.value)} />}
              </FormField>
              <FormField id="scrm-corp-id" label="企业 ID（CorpID）">
                {(field) => <TextInput {...field} name="corpId" autoComplete="off" spellCheck={false} value={corpId} onChange={(e) => setCorpId(e.target.value)} />}
              </FormField>
              <FormField id="scrm-agent-id" label="应用编号（AgentId）">
                {(field) => <TextInput {...field} name="agentId" inputMode="numeric" autoComplete="off" value={agentId} onChange={(e) => setAgentId(e.target.value)} />}
              </FormField>
              <FormField id="scrm-secret" label="应用密钥（Secret）">
                {(field) => (
                  <TextInput
                    {...field}
                    name="corpSecret"
                    type="password"
                    autoComplete="new-password"
                    placeholder={isSameCorpUpdate ? '留空则沿用已保存密钥…' : '粘贴自建应用 Secret…'}
                    value={corpSecret}
                    onChange={(e) => setCorpSecret(e.target.value)}
                  />
                )}
              </FormField>
            </div>
            <Surface tone="subtle" border="hairline" radius="md" padding="sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <Text size="label" tone="muted">回调服务器 URL（粘贴到企微后台「接收消息」）</Text>
                  <Text as="p" size="label" mono truncate>{callbackUrl}</Text>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!corpId.trim()}
                  onClick={() => {
                    void navigator.clipboard?.writeText(callbackUrl).catch(() => undefined);
                    toast.success('已复制回调服务器 URL');
                  }}
                >
                  复制 URL
                </Button>
              </div>
            </Surface>
            <div className="flex items-center justify-between">
              <Text size="body" weight="medium">消息回调加密参数</Text>
              <Button
                variant="link"
                size="sm"
                onClick={() => {
                  setCallbackToken(randomToken(24));
                  setEncodingAesKey(randomToken(43));
                }}
              >
                随机生成回调参数
              </Button>
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <FormField id="scrm-token" label="回调令牌（Token）">
                {(field) => (
                  <TextInput
                    {...field}
                    name="callbackToken"
                    type="password"
                    autoComplete="off"
                    placeholder={isSameCorpUpdate ? '留空则沿用已保存令牌…' : '粘贴或随机生成…'}
                    value={callbackToken}
                    onChange={(e) => setCallbackToken(e.target.value)}
                  />
                )}
              </FormField>
              <FormField id="scrm-aes" label="回调密钥（EncodingAESKey）">
                {(field) => (
                  <TextInput
                    {...field}
                    name="encodingAesKey"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={isSameCorpUpdate ? '留空则沿用已保存密钥…' : '43 位字符…'}
                    value={encodingAesKey}
                    onChange={(e) => setEncodingAesKey(e.target.value)}
                  />
                )}
              </FormField>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <Text size="body" weight="medium">默认客服接待人</Text>
            <Text size="label" tone="muted">未识别活码来源时，按客服账号分配默认顾问；保存后可在「连接与成员」批量绑定员工门店。</Text>
            {(connection?.kfAccounts ?? []).map((kf) => (
              <FormField key={kf.id} id={`scrm-kf-${kf.id}`} label={kf.name}>
                {(field) => (
                  <SelectInput
                    {...field}
                    value={kfRoutes[kf.id] ?? ''}
                    onValueChange={(value) => setKfRoutes((prev) => ({ ...prev, [kf.id]: value }))}
                    options={(connection?.members ?? []).map((member) => ({
                      value: member.wecomUserId,
                      label: member.name,
                    }))}
                  />
                )}
              </FormField>
            ))}
            <Text size="body" weight="medium">分项权限检测结果</Text>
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
        {error ? <Text size="label" tone="danger" role="alert">{error}</Text> : null}
      </div>
    </Modal>
  );
}
