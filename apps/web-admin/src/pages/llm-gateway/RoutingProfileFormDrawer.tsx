import { useEffect, useState } from 'react';
import {
  DEFAULT_AUTO_TIER_RULES,
  MODEL_CAPABILITY_LABELS,
  MODEL_CAPABILITIES,
  type ModelCapability,
  type RoutingMode,
} from '@lingshu/shared/model-runtime';
import {
  Button,
  Checkbox,
  Divider,
  Drawer,
  FormField,
  InlineCallout,
  SelectInput,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import {
  adminModelGatewayApi,
  type AdminModelAssetDto,
  type AdminRoutingProfileDto,
} from '../../api/model-gateway-api';

export interface RoutingProfileFormDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly editingProfile: AdminRoutingProfileDto | null;
  readonly models: readonly AdminModelAssetDto[];
  readonly onSaved: () => void;
}

/** 560px 路由策略编排抽屉：支持固定主备与 fast/pro 2 档智能分级 */
export function RoutingProfileFormDrawer(props: RoutingProfileFormDrawerProps) {
  const isEdit = Boolean(props.editingProfile);
  const [profileKey, setProfileKey] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [description, setDescription] = useState('');
  const [routingMode, setRoutingMode] = useState<RoutingMode>('fixed');
  const [requiredCaps, setRequiredCaps] = useState<ModelCapability[]>(['chat']);
  const [fixedPrimary, setFixedPrimary] = useState('');
  const [fixedBackup, setFixedBackup] = useState('');
  const [fastPrimary, setFastPrimary] = useState('');
  const [proPrimary, setProPrimary] = useState('');
  const [inputCharThreshold, setInputCharThreshold] = useState('4000');
  const [defaultMaxOut, setDefaultMaxOut] = useState('4096');
  const [attemptTimeoutMs, setAttemptTimeoutMs] = useState('45000');
  const [totalTimeoutMs, setTotalTimeoutMs] = useState('90000');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!props.open) return;
    setError(null);
    const p = props.editingProfile;
    if (p) {
      setProfileKey(p.profileKey);
      setDisplayName(p.displayName);
      setDescription(p.description);
      setRoutingMode(p.routingMode);
      setRequiredCaps([...p.requiredCapabilities]);
      setFixedPrimary(p.fixedChainJson[0] ?? '');
      setFixedBackup(p.fixedChainJson[1] ?? '');
      setFastPrimary(p.fastChainJson[0] ?? '');
      setProPrimary(p.proChainJson[0] ?? '');
      setInputCharThreshold(String(p.autoTierRulesJson?.inputCharThreshold ?? 4000));
      setDefaultMaxOut(String(p.defaultMaxOutputTokens));
      setAttemptTimeoutMs(String(p.attemptTimeoutMs));
      setTotalTimeoutMs(String(p.totalTimeoutMs));
    } else {
      setProfileKey('');
      setDisplayName('');
      setDescription('');
      setRoutingMode('fixed');
      setRequiredCaps(['chat']);
      setFixedPrimary('');
      setFixedBackup('');
      setFastPrimary('');
      setProPrimary('');
      setInputCharThreshold('4000');
      setDefaultMaxOut('4096');
      setAttemptTimeoutMs('45000');
      setTotalTimeoutMs('90000');
    }
  }, [props.open, props.editingProfile]);

  const activeModels = props.models.filter((m) => m.status === 'ACTIVE');
  const modelOptions = activeModels.map((m) => ({
    value: m.modelKey,
    label: `${m.displayName}（${m.meterStatus === 'ACTIVE' ? '已生效' : '未配价'}）`,
  }));
  // 备选故障切换模型禁止选择与主模型相同的模型
  const backupModelOptions = [
    { value: '__none__', label: '不配置备选模型' },
    ...activeModels.map((m) => ({
      value: m.modelKey,
      label:
        m.modelKey === fixedPrimary
          ? `${m.displayName}（已选为主模型）`
          : `${m.displayName}（${m.meterStatus === 'ACTIVE' ? '已生效' : '未配价'}）`,
      disabled: m.modelKey === fixedPrimary,
    })),
  ];

  function toggleCap(cap: ModelCapability) {
    setRequiredCaps((prev) =>
      prev.includes(cap) ? (prev.length > 1 ? prev.filter((c) => c !== cap) : prev) : [...prev, cap],
    );
  }

  async function handleSubmit() {
    if (submitting) return;
    setError(null);
    if (routingMode === 'fixed' && fixedPrimary && fixedBackup && fixedBackup !== '__none__' && fixedPrimary === fixedBackup) {
      setError('主模型与备选故障切换模型不能相同，请选择不同模型或不配置备选模型。');
      return;
    }
    setSubmitting(true);
    try {
      const fixedChain = [fixedPrimary, fixedBackup].filter((v) => v && v !== '__none__');
      const payload = {
        profileKey: profileKey.trim(),
        displayName: displayName.trim(),
        description: description.trim(),
        requiredCapabilities: requiredCaps,
        routingMode,
        fixedChainJson: routingMode === 'fixed' ? fixedChain : [],
        fastChainJson: routingMode === 'auto_tier' && fastPrimary ? [fastPrimary] : [],
        proChainJson: routingMode === 'auto_tier' && proPrimary ? [proPrimary] : [],
        autoTierRulesJson:
          routingMode === 'auto_tier'
            ? {
                ...DEFAULT_AUTO_TIER_RULES,
                inputCharThreshold: Math.max(200, Number.parseInt(inputCharThreshold, 10) || 4000),
              }
            : null,
        defaultMaxOutputTokens: Math.max(64, Number.parseInt(defaultMaxOut, 10) || 4096),
        attemptTimeoutMs: Math.max(3000, Number.parseInt(attemptTimeoutMs, 10) || 45000),
        totalTimeoutMs: Math.max(5000, Number.parseInt(totalTimeoutMs, 10) || 90000),
      };

      const res = isEdit
        ? await adminModelGatewayApi.updateProfile(props.editingProfile!.profileKey, payload)
        : await adminModelGatewayApi.createProfile(payload);

      if (res.warnings.length > 0) {
        toast.warning(res.warnings[0]);
      } else {
        toast.success(isEdit ? '路由策略已更新并热生效' : '自定义路由策略已创建');
      }
      props.onOpenChange(false);
      props.onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存路由策略失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Drawer
      open={props.open}
      onOpenChange={props.onOpenChange}
      size="sm"
      title={isEdit ? `配置路由策略 · ${props.editingProfile?.displayName}` : '新建自定义路由策略'}
      description="保存时强制校验候选模型能力与已生效计价规则，变更在 5 秒内全节点生效"
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" variant="primary" loading={submitting} onClick={() => void handleSubmit()}>
            保存策略
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField label="策略唯一标识" id="prf-key">
            {(c) => (
              <TextInput
                {...c}
                name="profileKey"
                autoComplete="off"
                spellCheck={false}
                disabled={isEdit}
                value={profileKey}
                onChange={(e) => setProfileKey(e.target.value)}
                placeholder="如 marketing.copywriter…"
              />
            )}
          </FormField>
          <FormField label="策略展示名称" id="prf-name">
            {(c) => (
              <TextInput
                {...c}
                name="displayName"
                autoComplete="off"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="如 营销文案专员策略…"
              />
            )}
          </FormField>
        </div>

        <FormField label="业务用途说明" id="prf-desc">
          {(c) => (
            <TextInput
              {...c}
              name="description"
              autoComplete="off"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="简述该策略适用场景，便于团队理解…"
            />
          )}
        </FormField>

        <FormField label="路由模式" id="prf-mode">
          {(c) => (
            <SelectInput
              {...c}
              value={routingMode}
              onValueChange={(v) => setRoutingMode(v as RoutingMode)}
              options={[
                { value: 'fixed', label: '固定主备链（主模型故障自动切备）' },
                { value: 'auto_tier', label: '2 档智能分级（极速省钱档 ↔ 旗舰强推理档）' },
              ]}
            />
          )}
        </FormField>

        {routingMode === 'fixed' ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField label="主模型" id="prf-fixed-1">
              {(c) => (
                <SelectInput
                  {...c}
                  value={fixedPrimary}
                  onValueChange={(nextPrimary) => {
                    setFixedPrimary(nextPrimary);
                    if (fixedBackup === nextPrimary) setFixedBackup('');
                  }}
                  options={modelOptions}
                  placeholder="选择主模型"
                />
              )}
            </FormField>
            <FormField label="备选故障切换模型" id="prf-fixed-2">
              {(c) => (
                <SelectInput
                  {...c}
                  value={fixedBackup && fixedBackup !== fixedPrimary ? fixedBackup : '__none__'}
                  onValueChange={setFixedBackup}
                  options={backupModelOptions}
                />
              )}
            </FormField>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField label="极速省钱档模型" id="prf-fast-1">
                {(c) => (
                  <SelectInput
                    {...c}
                    value={fastPrimary}
                    onValueChange={setFastPrimary}
                    options={modelOptions}
                    placeholder="选择极速省钱档模型"
                  />
                )}
              </FormField>
              <FormField label="旗舰强推理档模型" id="prf-pro-1">
                {(c) => (
                  <SelectInput
                    {...c}
                    value={proPrimary}
                    onValueChange={setProPrimary}
                    options={modelOptions}
                    placeholder="选择旗舰强推理档模型"
                  />
                )}
              </FormField>
            </div>
            <FormField label="自动升档输入字符阈值" id="prf-threshold">
              {(c) => (
                <TextInput
                  {...c}
                  name="inputCharThreshold"
                  autoComplete="off"
                  type="number"
                  value={inputCharThreshold}
                  onChange={(e) => setInputCharThreshold(e.target.value)}
                />
              )}
            </FormField>
          </div>
        )}

        <div className="space-y-2">
          <Text size="label" weight="medium">必需模型能力约束</Text>
          <div className="flex flex-wrap gap-3">
            {MODEL_CAPABILITIES.map((cap) => (
              <Checkbox
                key={cap}
                checked={requiredCaps.includes(cap)}
                onCheckedChange={() => toggleCap(cap)}
                label={MODEL_CAPABILITY_LABELS[cap]}
              />
            ))}
          </div>
        </div>

        <Divider />

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <FormField label="默认最大输出长度" id="prf-max-out">
            {(c) => <TextInput {...c} name="defaultMaxOutputTokens" autoComplete="off" type="number" value={defaultMaxOut} onChange={(e) => setDefaultMaxOut(e.target.value)} />}
          </FormField>
          <FormField label="单次超时（ms）" id="prf-attempt-to">
            {(c) => <TextInput {...c} name="attemptTimeoutMs" autoComplete="off" type="number" value={attemptTimeoutMs} onChange={(e) => setAttemptTimeoutMs(e.target.value)} />}
          </FormField>
          <FormField label="总预算超时（ms）" id="prf-total-to">
            {(c) => <TextInput {...c} name="totalTimeoutMs" autoComplete="off" type="number" value={totalTimeoutMs} onChange={(e) => setTotalTimeoutMs(e.target.value)} />}
          </FormField>
        </div>
      </div>
    </Drawer>
  );
}
