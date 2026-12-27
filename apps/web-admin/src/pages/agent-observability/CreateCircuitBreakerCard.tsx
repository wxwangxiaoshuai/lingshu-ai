import { OFFICIAL_AI_AGENT_CATALOG, type AgentCircuitBreakerTarget } from '@lingshu/shared';
import {
  Button,
  Card,
  Combobox,
  Heading,
  InlineCallout,
  SelectInput,
  TextInput,
  toast,
  type SelectOption,
} from '@lingshu/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { adminTenantsApi } from '../../api-client';

const AGENT_OPTIONS: readonly SelectOption[] = Object.entries(OFFICIAL_AI_AGENT_CATALOG).map(
  ([code, meta]) => ({ value: code, label: meta.name, description: code }),
);

const TTL_OPTIONS: readonly SelectOption[] = [
  { value: 'NONE', label: '不自动过期（手动解除）' },
  { value: '900', label: '15 分钟后自动恢复' },
  { value: '3600', label: '1 小时后自动恢复' },
  { value: '21600', label: '6 小时后自动恢复' },
  { value: '86400', label: '24 小时后自动恢复' },
];

export interface CreateBreakerDraft {
  readonly targetType: AgentCircuitBreakerTarget;
  readonly targetId: string;
  readonly reason: string;
  readonly ttlSeconds?: number;
  readonly label: string;
}

/** 发起实时熔断表单卡片：按租户熔断通过 Combobox 远程搜索名称，防回显丢失与竞态覆盖 */
export function CreateCircuitBreakerCard({
  canManage,
  reason,
  onReasonChange,
  onRequestEnable,
}: {
  readonly canManage: boolean;
  readonly reason: string;
  readonly onReasonChange: (v: string) => void;
  readonly onRequestEnable: (draft: CreateBreakerDraft) => void;
}) {
  const [targetType, setTargetType] = useState<AgentCircuitBreakerTarget>('AGENT_PRESET');
  const [targetId, setTargetId] = useState('orchestrator');
  const [selectedTenantOption, setSelectedTenantOption] = useState<SelectOption | null>(null);
  const [tenantOptions, setTenantOptions] = useState<readonly SelectOption[]>([]);
  const [tenantSearch, setTenantSearch] = useState('');
  const [ttlValue, setTtlValue] = useState('NONE');
  const reqSeqRef = useRef(0);

  const fetchTenants = useCallback(async (keyword: string) => {
    const seq = ++reqSeqRef.current;
    try {
      const res = await adminTenantsApi.list({ keyword: keyword.trim() || undefined, page: 1, pageSize: 20 });
      if (seq !== reqSeqRef.current) return;
      setTenantOptions(res.items.map((t) => ({ value: t.id, label: t.name, description: t.id })));
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      toast.error(err instanceof Error ? err.message : '搜索企业租户失败');
    }
  }, []);

  useEffect(() => {
    if (targetType !== 'TENANT' || !canManage) return;
    const timer = window.setTimeout(() => void fetchTenants(tenantSearch), 250);
    return () => window.clearTimeout(timer);
  }, [targetType, tenantSearch, canManage, fetchTenants]);

  const mergedTenantOptions = useMemo(() => {
    if (!selectedTenantOption || tenantOptions.some((o) => o.value === selectedTenantOption.value)) {
      return tenantOptions;
    }
    return [selectedTenantOption, ...tenantOptions];
  }, [tenantOptions, selectedTenantOption]);

  const selectedLabel =
    targetType === 'AGENT_PRESET'
      ? AGENT_OPTIONS.find((o) => o.value === targetId)?.label ?? '所选数字员工'
      : selectedTenantOption?.label ?? '所选企业租户';

  return (
    <Card>
      <div className="space-y-4">
        <Heading level={4}>发起实时熔断</Heading>
        {!canManage ? (
          <InlineCallout tone="info">当前账号仅具只读权限，无法开启或解除实时熔断开关。</InlineCallout>
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <SelectInput
                aria-label="熔断目标类型"
                value={targetType}
                onValueChange={(val) => {
                  const next = val as AgentCircuitBreakerTarget;
                  setTargetType(next);
                  setTargetId(next === 'AGENT_PRESET' ? 'orchestrator' : (selectedTenantOption?.value ?? ''));
                }}
                options={[
                  { value: 'AGENT_PRESET', label: '按数字员工熔断' },
                  { value: 'TENANT', label: '按企业租户熔断' },
                ]}
              />

              {targetType === 'AGENT_PRESET' ? (
                <SelectInput
                  aria-label="选择数字员工"
                  value={targetId}
                  onValueChange={setTargetId}
                  options={AGENT_OPTIONS}
                />
              ) : (
                <Combobox
                  aria-label="按名称搜索企业租户"
                  placeholder="搜索并选择企业租户"
                  searchPlaceholder="输入租户名称搜索…"
                  emptyText="未找到匹配的企业租户"
                  shouldFilter={false}
                  options={mergedTenantOptions}
                  value={targetId}
                  onSearchChange={setTenantSearch}
                  onValueChange={(val) => {
                    setTargetId(val);
                    setSelectedTenantOption(mergedTenantOptions.find((o) => o.value === val) ?? null);
                  }}
                />
              )}

              <SelectInput
                aria-label="自动恢复时长"
                value={ttlValue}
                onValueChange={setTtlValue}
                options={TTL_OPTIONS}
              />
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-64 flex-1">
                <TextInput
                  name="circuitBreakerReason"
                  autoComplete="off"
                  aria-label="熔断原因说明"
                  placeholder="填写熔断原因（必填，将写入平台审计日志）…"
                  value={reason}
                  onChange={(e) => onReasonChange(e.target.value)}
                />
              </div>
              <Button
                variant="danger"
                size="sm"
                disabled={!targetId.trim() || !reason.trim()}
                onClick={() =>
                  onRequestEnable({
                    targetType,
                    targetId: targetId.trim(),
                    reason: reason.trim(),
                    ttlSeconds: ttlValue === 'NONE' ? undefined : Number(ttlValue),
                    label: selectedLabel,
                  })
                }
              >
                开启熔断
              </Button>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}
