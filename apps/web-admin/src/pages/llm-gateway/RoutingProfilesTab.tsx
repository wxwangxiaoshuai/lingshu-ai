import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PricingMeterEntity } from '@lingshu/shared';
import {
  THINKING_POLICY_LABELS,
  inferModelTypeFromCapabilities,
  MODEL_RESOURCE_POOL_LABELS,
  type ModelTarget,
  type ModelType,
  type ModelWireProtocol,
} from '@lingshu/shared/model-runtime';
import { hasPermission } from '@lingshu/shared/permissions';
import {
  AlertDialog,
  Button,
  Card,
  EmptyState,
  InlineCallout,
  SegmentedControl,
  StatusBadge,
  Tag,
  Text,
  toast,
} from '@lingshu/ui';
import { adminBillingApi } from '../../api/billing-api';
import {
  adminModelGatewayApi,
  type AdminModelAssetDto,
  type AdminRoutingProfileDto,
} from '../../api/model-gateway-api';
import { PricingMeterFormDrawer } from '../../components/pricing/PricingMeterFormDrawer';
import { useAdminSession } from '../../session/admin-session';
import {
  AssetImpactGuardModal,
  extractAssetImpactError,
  type AssetImpactGuardState,
} from './AssetImpactGuardModal';
import { RoutingProfileFormDrawer } from './RoutingProfileFormDrawer';

export interface RoutingProfilesTabProps {
  readonly focusProfileKey?: string;
  readonly focusOnlyOpenCircuit?: boolean;
  readonly focusSeq?: number;
  readonly onGatewayMutated?: () => void;
  readonly onOpenPlayground: (target: ModelTarget, label: string, modelType?: ModelType) => void;
}

/** 路由策略 Tab（系统内置 + 自定义 + 可读模型链 + 熔断恢复 + 保存并试跑 + 原位配价） */
export function RoutingProfilesTab({
  focusProfileKey,
  focusOnlyOpenCircuit,
  focusSeq,
  onGatewayMutated,
  onOpenPlayground,
}: RoutingProfilesTabProps) {
  const { user } = useAdminSession();
  const canManageGateway = Boolean(user && hasPermission(user.role, 'admin.model_gateway.manage'));
  const canManagePricing = Boolean(user && hasPermission(user.role, 'admin.pricing.manage'));
  const [subTab, setSubTab] = useState<'system' | 'custom'>('system');
  const [onlyOpenCircuit, setOnlyOpenCircuit] = useState(false);
  const [profiles, setProfiles] = useState<readonly AdminRoutingProfileDto[]>([]);
  const [models, setModels] = useState<readonly AdminModelAssetDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<AdminRoutingProfileDto | null>(null);
  const [deleting, setDeleting] = useState<AdminRoutingProfileDto | null>(null);
  const [impactGuard, setImpactGuard] = useState<AssetImpactGuardState | null>(null);

  const [pricingDrawerOpen, setPricingDrawerOpen] = useState(false);
  const [pricingEditingMeter, setPricingEditingMeter] = useState<PricingMeterEntity | null>(null);
  const [pricingLockedModel, setPricingLockedModel] = useState<{
    modelKey: string;
    displayName: string;
    modelType: ModelType;
    protocol: ModelWireProtocol;
  } | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [pList, mList] = await Promise.all([
        adminModelGatewayApi.listProfiles(),
        adminModelGatewayApi.listModels(),
      ]);
      setProfiles(pList);
      setModels(mList);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载路由策略失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handledFocusSeqRef = useRef(0);

  // 响应就绪度引导条的跨 Tab 聚焦指令（按 focusSeq 去重，避免列表刷新/保存后反复重开抽屉）
  useEffect(() => {
    if (!focusSeq || focusSeq <= handledFocusSeqRef.current) return;
    setOnlyOpenCircuit(Boolean(focusOnlyOpenCircuit));
    if (!focusProfileKey || focusOnlyOpenCircuit) {
      handledFocusSeqRef.current = focusSeq;
      return;
    }
    if (loading && profiles.length === 0) return;
    handledFocusSeqRef.current = focusSeq;
    const target = profiles.find((p) => p.profileKey === focusProfileKey);
    if (target) {
      setSubTab(target.profileType === 'system' ? 'system' : 'custom');
      if (canManageGateway) {
        setEditing(target);
        setDrawerOpen(true);
      }
    }
  }, [focusSeq, focusProfileKey, focusOnlyOpenCircuit, profiles, loading, canManageGateway]);

  const modelNameMap = useMemo(
    () => new Map(models.map((m) => [m.modelKey, m.displayName])),
    [models],
  );

  function formatChainReadable(keys: readonly string[]): string {
    if (keys.length === 0) return '未配置模型';
    return keys.map((k) => modelNameMap.get(k) ?? `${k}（已归档）`).join(' → ');
  }

  async function handleResetCircuit(profileKey: string) {
    try {
      await adminModelGatewayApi.resetProfileCircuit(profileKey);
      toast.success('已清除该策略下所有模型的熔断状态并恢复主通道');
      void loadData();
      onGatewayMutated?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '恢复主通道失败');
    }
  }

  async function handleConfirmDelete() {
    if (!deleting) return;
    try {
      await adminModelGatewayApi.deleteProfile(deleting.profileKey);
      toast.success(`已删除自定义策略 ${deleting.displayName}`);
      setDeleting(null);
      void loadData();
      onGatewayMutated?.();
    } catch (err) {
      const guard = extractAssetImpactError(err, '无法删除该辅助策略');
      if (guard) {
        setDeleting(null);
        setImpactGuard(guard);
        return;
      }
      toast.error(err instanceof Error ? err.message : '删除策略失败');
    }
  }

  async function handleConfigurePricing(asset: AdminModelAssetDto) {
    if (!canManagePricing) {
      toast.warning('当前账号无定价管理权限，请联系定价管理员配置单价');
      return;
    }
    setPricingLockedModel({
      modelKey: asset.modelKey,
      displayName: asset.displayName,
      modelType: asset.modelType,
      protocol: asset.protocol,
    });
    if (asset.meterStatus !== 'UNPRICED') {
      try {
        const res = await adminBillingApi.listMeters({ keyword: asset.modelKey, page: 1, pageSize: 20 });
        setPricingEditingMeter(res.items.find((m) => m.meterKey === asset.modelKey) ?? null);
      } catch {
        setPricingEditingMeter(null);
      }
    } else {
      setPricingEditingMeter(null);
    }
    setPricingDrawerOpen(true);
  }

  const filterByCircuit = (list: readonly AdminRoutingProfileDto[]) =>
    onlyOpenCircuit ? list.filter((p) => Object.values(p.circuitStates).some((s) => s === 'open')) : list;

  const systemProfiles = filterByCircuit(profiles.filter((p) => p.profileType === 'system'));
  const customProfiles = filterByCircuit(profiles.filter((p) => p.profileType === 'custom'));

  function renderProfileCard(p: AdminRoutingProfileDto) {
    const hasOpenCircuit = Object.values(p.circuitStates).some((s) => s === 'open');
    const isUnbound =
      p.fixedChainJson.length === 0 && p.fastChainJson.length === 0 && p.proChainJson.length === 0;
    const chainSummary =
      p.routingMode === 'fixed'
        ? formatChainReadable(p.fixedChainJson)
        : `极速档：${formatChainReadable(p.fastChainJson)} ｜ 旗舰档：${formatChainReadable(p.proChainJson)}`;

    return (
      <Card key={p.id} padding="md" className="flex flex-col justify-between gap-3">
        <div className="space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Text weight="semibold">{p.displayName}</Text>
                <Tag tone={p.profileType === 'system' ? 'wathet' : 'turquoise'}>
                  {p.profileType === 'system' ? '系统内置' : '自定义'}
                </Tag>
                <Tag tone={p.routingMode === 'auto_tier' ? 'blue' : 'gray'}>
                  {p.routingMode === 'auto_tier' ? '2 档智能分级' : '固定主备'}
                </Tag>
                {p.requiredCapabilities.includes('chat') ? (
                  <Tag tone="blue">思考：{THINKING_POLICY_LABELS[p.thinkingPolicy ?? 'off']}</Tag>
                ) : null}
                {(p.unpricedModelKeys?.length ?? 0) > 0 ? (
                  <Tag tone="orange">{p.unpricedModelKeys!.length} 个待配价</Tag>
                ) : null}
                {p.status === 'DISABLED' ? <Tag tone="gray">草稿/停用</Tag> : null}
                {p.embeddingDimensions ? <Tag tone="gray">固定 {p.embeddingDimensions} 维</Tag> : null}
                {p.poolOverride ? (
                  <Tag tone={p.poolOverride === 'kb_ingest' ? 'wathet' : 'gray'}>
                    {MODEL_RESOURCE_POOL_LABELS[p.poolOverride]}
                  </Tag>
                ) : null}
              </div>
              <Text size="label" tone="muted" mono>
                {p.profileKey}
              </Text>
            </div>
            <StatusBadge tone={hasOpenCircuit ? 'red' : isUnbound ? 'orange' : 'green'}>
              {hasOpenCircuit ? '存在熔断通道' : isUnbound ? '未绑定模型' : '通道健康'}
            </StatusBadge>
          </div>

          {p.description ? (
            <div>
              <Text size="label" tone="muted">
                {p.description}
              </Text>
            </div>
          ) : null}
          <div>
            <Text size="label">{chainSummary}</Text>
          </div>
        </div>

        {canManageGateway ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            {hasOpenCircuit ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void handleResetCircuit(p.profileKey)}
              >
                一键恢复主通道
              </Button>
            ) : null}
            <Button
              type="button"
              variant="text"
              size="sm"
              disabled={isUnbound}
              onClick={() =>
                onOpenPlayground(
                  { mode: 'profile', profileKey: p.profileKey },
                  p.displayName,
                  inferModelTypeFromCapabilities(p.requiredCapabilities),
                )
              }
            >
              测试策略
            </Button>
            <Button
              type="button"
              variant="text"
              size="sm"
              onClick={() => {
                setEditing(p);
                setDrawerOpen(true);
              }}
            >
              配置策略
            </Button>
            {p.profileType === 'custom' ? (
              <Button type="button" variant="danger-outline" size="sm" onClick={() => setDeleting(p)}>
                删除
              </Button>
            ) : null}
          </div>
        ) : null}
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            aria-label="路由策略分类切换"
            value={subTab}
            onValueChange={(v) => setSubTab(v as 'system' | 'custom')}
            options={[
              { value: 'system', label: `系统内置策略（${systemProfiles.length}）` },
              { value: 'custom', label: `自定义策略（${customProfiles.length}）` },
            ]}
          />
          {onlyOpenCircuit ? (
            <Button type="button" variant="secondary" size="sm" onClick={() => setOnlyOpenCircuit(false)}>
              仅看熔断策略 · 清除筛选
            </Button>
          ) : null}
        </div>
        {canManageGateway ? (
          <Button
            type="button"
            variant="primary"
            onClick={() => {
              setEditing(null);
              setDrawerOpen(true);
            }}
          >
            新建自定义策略
          </Button>
        ) : null}
      </div>

      {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

      {subTab === 'system' ? (
        !loading && systemProfiles.length === 0 ? (
          <EmptyState
            title={onlyOpenCircuit ? '当前无熔断中的系统策略' : '尚未初始化系统内置策略'}
            description={onlyOpenCircuit ? '全部系统策略通道健康。' : '请执行种子初始化脚本后刷新页面。'}
          />
        ) : (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">{systemProfiles.map(renderProfileCard)}</div>
        )
      ) : !loading && customProfiles.length === 0 ? (
        <EmptyState
          title={onlyOpenCircuit ? '当前无熔断中的自定义策略' : '暂无自定义路由策略'}
          description={
            onlyOpenCircuit
              ? '全部自定义策略通道健康。'
              : '点击右上角「新建自定义策略」，可按业务场景编排固定主备或 2 档智能分级。'
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">{customProfiles.map(renderProfileCard)}</div>
      )}

      <RoutingProfileFormDrawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        editingProfile={editing}
        allProfiles={profiles}
        models={models}
        canManagePricing={canManagePricing}
        onConfigurePricing={(asset) => void handleConfigurePricing(asset)}
        onImpactGuard={setImpactGuard}
        onSaved={() => {
          void loadData();
          onGatewayMutated?.();
        }}
        onSavedAndTest={(saved) => {
          onOpenPlayground(
            { mode: 'profile', profileKey: saved.profileKey },
            saved.displayName,
            inferModelTypeFromCapabilities(saved.requiredCapabilities),
          );
        }}
      />

      <AssetImpactGuardModal
        state={impactGuard}
        onClose={() => setImpactGuard(null)}
        onJumpToProfile={(profileKey) => {
          const target = profiles.find((p) => p.profileKey === profileKey);
          if (target) {
            setEditing(target);
            setDrawerOpen(true);
          }
        }}
      />

      <PricingMeterFormDrawer
        open={pricingDrawerOpen}
        onOpenChange={setPricingDrawerOpen}
        editingMeter={pricingEditingMeter}
        lockedModel={pricingLockedModel}
        activateImmediately
        onSaved={() => {
          void loadData();
          onGatewayMutated?.();
        }}
      />

      <AlertDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title="确认删除自定义策略"
        description={`删除策略「${deleting?.displayName ?? ''}」后，引用该策略标识的调用将返回策略不存在错误。`}
        confirmLabel="确认删除"
        tone="danger"
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  );
}
