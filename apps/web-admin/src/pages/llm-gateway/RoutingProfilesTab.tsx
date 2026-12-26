import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PricingMeterEntity } from '@lingshu/shared';
import {
  MODALITY_KEYS,
  MODALITY_MODE_LABELS,
  MODEL_TYPE_LABELS,
  MODEL_TYPES,
  SYSTEM_ROUTING_PROFILE_KEYS,
  THINKING_POLICY_LABELS,
  inferModelTypeFromCapabilities,
  type ModalityKey,
  type ModelTarget,
  type ModelType,
  type ModelWireProtocol,
} from '@lingshu/shared/model-runtime';
import { hasPermission } from '@lingshu/shared/permissions';
import {
  Button,
  EmptyState,
  Heading,
  InlineCallout,
  SegmentedControl,
  SelectInput,
  StatusBadge,
  Tag,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import { adminBillingApi } from '../../api/billing-api';
import {
  adminModelGatewayApi,
  type AdminModelAssetDto,
  type AdminRoutingProfileDto,
} from '../../api/model-gateway-api';
import { PricingMeterFormModal } from '../../components/pricing/PricingMeterFormModal';
import { useAdminSession } from '../../session/admin-session';
import {
  AssetImpactGuardModal,
  extractAssetImpactError,
  type AssetImpactGuardState,
} from './AssetImpactGuardModal';
import { RoutingProfileDetailModal } from './RoutingProfileDetailModal';
import { RoutingProfileFormModal } from './RoutingProfileFormModal';

export interface RoutingProfilesTabProps {
  readonly focusProfileKey?: string;
  readonly focusOnlyOpenCircuit?: boolean;
  readonly focusSeq?: number;
  readonly onGatewayMutated?: () => void;
  readonly onOpenPlayground: (target: ModelTarget, label: string, modelType?: ModelType) => void;
}

type ProfileGroupFilter = 'all' | 'chat' | 'specialized';
type ProfileStatusFilter = 'all' | 'ready' | 'unbound' | 'unpriced' | 'open_circuit';
type ProfileSortMode = 'domain' | 'unbound_first' | 'ready_first' | 'key_asc';

const MODALITY_SHORT_LABELS: Record<ModalityKey, string> = {
  image: '图',
  audio: '音',
  video: '视',
  document: '文',
};

/** 固定 17 条系统内置策略按业务主链路固定顺序排列，避免编辑保存后列表顺序跳动 */
const SYSTEM_PROFILE_ORDER: readonly string[] = Object.values(SYSTEM_ROUTING_PROFILE_KEYS);

function isProfileUnbound(p: AdminRoutingProfileDto): boolean {
  return p.fixedChainJson.length === 0 && p.fastChainJson.length === 0 && p.proChainJson.length === 0;
}

function hasProfileOpenCircuit(p: AdminRoutingProfileDto): boolean {
  return Object.values(p.circuitStates).some((s) => s === 'open');
}

/** 路由策略 Tab（固定 17 条内置策略：4 对话 + 13 系统专用，可读模型链 + 熔断恢复 + 保存并试跑 + 原位配价） */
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
  const [groupFilter, setGroupFilter] = useState<ProfileGroupFilter>('all');
  const [keyword, setKeyword] = useState('');
  const [statusFilter, setStatusFilter] = useState<ProfileStatusFilter>('all');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [sortMode, setSortMode] = useState<ProfileSortMode>('domain');
  const [profiles, setProfiles] = useState<readonly AdminRoutingProfileDto[]>([]);
  const [models, setModels] = useState<readonly AdminModelAssetDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [editing, setEditing] = useState<AdminRoutingProfileDto | null>(null);
  const [viewingProfile, setViewingProfile] = useState<AdminRoutingProfileDto | null>(null);
  const [impactGuard, setImpactGuard] = useState<AssetImpactGuardState | null>(null);

  const [pricingModalOpen, setPricingModalOpen] = useState(false);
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

  // 响应就绪度引导条的跨 Tab 聚焦指令（按 focusSeq 去重，避免列表刷新/保存后反复重开弹窗）
  useEffect(() => {
    if (!focusSeq || focusSeq <= handledFocusSeqRef.current) return;
    if (focusOnlyOpenCircuit) setStatusFilter('open_circuit');
    if (!focusProfileKey || focusOnlyOpenCircuit) {
      handledFocusSeqRef.current = focusSeq;
      return;
    }
    if (loading && profiles.length === 0) return;
    handledFocusSeqRef.current = focusSeq;
    const target = profiles.find((p) => p.profileKey === focusProfileKey);
    if (target) {
      if (canManageGateway) {
        setEditing(target);
        setDetailModalOpen(true);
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
    setPricingModalOpen(true);
  }

  const applyFilterAndSort = useCallback(
    (list: readonly AdminRoutingProfileDto[]) => {
      const kw = keyword.trim().toLowerCase();
      const filtered = list.filter((p) => {
        if (statusFilter === 'open_circuit' && !hasProfileOpenCircuit(p)) return false;
        if (statusFilter === 'unbound' && !isProfileUnbound(p)) return false;
        if (statusFilter === 'ready' && (isProfileUnbound(p) || hasProfileOpenCircuit(p) || p.status !== 'ACTIVE')) {
          return false;
        }
        if (statusFilter === 'unpriced' && (p.unpricedModelKeys?.length ?? 0) === 0) return false;
        if (typeFilter !== 'all' && inferModelTypeFromCapabilities(p.requiredCapabilities) !== typeFilter) {
          return false;
        }
        if (kw) {
          const chainModels = [...p.fixedChainJson, ...p.fastChainJson, ...p.proChainJson]
            .map((k) => modelNameMap.get(k) ?? k)
            .join(' ');
          const haystack = `${p.displayName} ${p.profileKey} ${p.description ?? ''} ${chainModels}`.toLowerCase();
          if (!haystack.includes(kw)) return false;
        }
        return true;
      });

      const rankDomain = (p: AdminRoutingProfileDto) => {
        const idx = SYSTEM_PROFILE_ORDER.indexOf(p.profileKey);
        return idx === -1 ? 999 : idx;
      };

      return [...filtered].sort((a, b) => {
        if (sortMode === 'unbound_first') {
          const diff = Number(isProfileUnbound(b)) - Number(isProfileUnbound(a));
          if (diff !== 0) return diff;
        } else if (sortMode === 'ready_first') {
          const diff = Number(!isProfileUnbound(b)) - Number(!isProfileUnbound(a));
          if (diff !== 0) return diff;
        } else if (sortMode === 'key_asc') {
          return a.profileKey.localeCompare(b.profileKey);
        }
        const domDiff = rankDomain(a) - rankDomain(b);
        if (domDiff !== 0) return domDiff;
        return a.profileKey.localeCompare(b.profileKey);
      });
    },
    [keyword, statusFilter, typeFilter, sortMode, modelNameMap],
  );

  const allChatProfiles = useMemo(() => profiles.filter((p) => p.profileGroup === 'chat'), [profiles]);
  const allSpecializedProfiles = useMemo(
    () => profiles.filter((p) => p.profileGroup !== 'chat'),
    [profiles],
  );
  const chatProfiles = useMemo(() => applyFilterAndSort(allChatProfiles), [applyFilterAndSort, allChatProfiles]);
  const specializedProfiles = useMemo(
    () => applyFilterAndSort(allSpecializedProfiles),
    [applyFilterAndSort, allSpecializedProfiles],
  );
  const hasActiveFilters = Boolean(keyword.trim() || statusFilter !== 'all' || typeFilter !== 'all');

  function renderPolicyTrack(label: string, keys: readonly string[], variant: 'fast' | 'pro' | 'fixed') {
    return (
      <div className={variant === 'pro' ? 'gw-policy-track is-pro' : 'gw-policy-track'}>
        <span>{label}</span>
        <i aria-hidden="true" />
        <b title={formatChainReadable(keys)}>{formatChainReadable(keys)}</b>
      </div>
    );
  }

  /** 单列策略行（精简展示）：仅展示标题、核心能力与轨道链，完整说明与治理参数收敛至详情弹窗 */
  function renderProfileCard(p: AdminRoutingProfileDto) {
    const hasOpenCircuit = Object.values(p.circuitStates).some((s) => s === 'open');
    const isUnbound =
      p.fixedChainJson.length === 0 && p.fastChainJson.length === 0 && p.proChainJson.length === 0;
    const isChat = p.profileGroup === 'chat';

    const modalityBadges: string[] = [];
    if (isChat && p.modalityPolicyJson) {
      for (const mod of MODALITY_KEYS) {
        const m = p.modalityPolicyJson[mod];
        if (m && m.mode !== 'OFF') {
          modalityBadges.push(`${MODALITY_SHORT_LABELS[mod]}·${MODALITY_MODE_LABELS[m.mode]}`);
        }
      }
    }

    const driftedModels = p.driftedModels ?? [];

    return (
      <div key={p.id} className="space-y-2">
        <div className="gw-policy-row">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <Text as="div" weight="semibold">{p.displayName}</Text>
              {isChat && p.boundAgentCount > 0 ? (
                <Tag tone="gray" size="sm">
                  {p.boundAgentCount} 位员工
                </Tag>
              ) : null}
              {p.status === 'DISABLED' ? <Tag tone="gray" size="sm">草稿/停用</Tag> : null}
              {(p.unpricedModelKeys?.length ?? 0) > 0 ? (
                <Tag tone="orange" size="sm">{p.unpricedModelKeys!.length} 个待配价</Tag>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {isChat ? (
                <Tag tone="blue" size="sm">
                  思考·{THINKING_POLICY_LABELS[p.thinkingPolicy ?? 'off']}
                </Tag>
              ) : (
                <Tag tone="gray" size="sm">
                  {p.embeddingDimensions
                    ? `固定 ${p.embeddingDimensions} 维`
                    : MODEL_TYPE_LABELS[inferModelTypeFromCapabilities(p.requiredCapabilities)]}
                </Tag>
              )}
              {modalityBadges.map((b) => (
                <Tag key={b} tone="wathet" size="sm">
                  {b}
                </Tag>
              ))}
              <Text as="span" size="label" tone="muted" mono>
                {p.profileKey}
              </Text>
            </div>
          </div>

          <div className="gw-policy-tracks">
            {p.routingMode === 'auto_tier' ? (
              <>
                {renderPolicyTrack('极速', p.fastChainJson, 'fast')}
                {renderPolicyTrack('旗舰', p.proChainJson, 'pro')}
              </>
            ) : (
              renderPolicyTrack(isUnbound ? '待绑定' : '主模型', p.fixedChainJson, 'fixed')
            )}
          </div>

          <div className="space-y-2">
            <StatusBadge tone={hasOpenCircuit ? 'red' : isUnbound ? 'orange' : 'green'}>
              {hasOpenCircuit ? '存在熔断' : isUnbound ? '待绑定' : '已就绪'}
            </StatusBadge>
            {hasOpenCircuit && canManageGateway ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void handleResetCircuit(p.profileKey)}
              >
                恢复主通道
              </Button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              variant="text"
              size="sm"
              onClick={() => setViewingProfile(p)}
            >
              详情
            </Button>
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
              试跑
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={!canManageGateway}
              onClick={() => {
                setEditing(p);
                setDetailModalOpen(true);
              }}
            >
              配置
            </Button>
          </div>
        </div>
        {driftedModels.length > 0 ? (
          <InlineCallout tone="warn">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                {driftedModels.length === 1
                  ? `依赖模型「${driftedModels[0]!.displayName}」已从上游列表消失，建议尽快替换`
                  : `依赖模型「${driftedModels[0]!.displayName}」等 ${driftedModels.length} 个模型已从上游列表消失，建议尽快替换`}
              </span>
              {canManageGateway ? (
                <Button
                  type="button"
                  variant="text"
                  size="sm"
                  onClick={() => {
                    setEditing(p);
                    setDetailModalOpen(true);
                  }}
                >
                  去替换 →
                </Button>
              ) : null}
            </div>
          </InlineCallout>
        ) : null}
      </div>
    );
  }

  return (
    <div className="gw-stage">
      <div className="gw-tools">
        <SegmentedControl
          aria-label="路由策略分组筛选"
          value={groupFilter}
          onValueChange={(v) => setGroupFilter(v as ProfileGroupFilter)}
          options={[
            { value: 'all', label: `全部（${profiles.length}）` },
            { value: 'chat', label: `数字员工对话（${allChatProfiles.length}）` },
            { value: 'specialized', label: `系统专用功能（${allSpecializedProfiles.length}）` },
          ]}
        />
        {statusFilter === 'open_circuit' ? (
          <Button type="button" variant="text" size="sm" onClick={() => setStatusFilter('all')}>
            清除筛选 ×
          </Button>
        ) : (
          <Button
            type="button"
            variant="text"
            size="sm"
            onClick={() => setStatusFilter('open_circuit')}
          >
            仅看熔断策略
          </Button>
        )}
      </div>

      <div className="gw-tools">
        <div className="min-w-52 flex-1 sm:max-w-72">
          <TextInput
            name="profileKeyword"
            aria-label="搜索路由策略"
            autoComplete="off"
            placeholder="搜索策略名、标识或模型…"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
        </div>
        <div className="w-40">
          <SelectInput
            aria-label="按能力类型筛选策略"
            value={typeFilter}
            onValueChange={setTypeFilter}
            options={[
              { value: 'all', label: '全部能力类型' },
              ...MODEL_TYPES.filter((t) => t !== 'realtime_voice').map((t) => ({
                value: t,
                label: MODEL_TYPE_LABELS[t],
              })),
            ]}
          />
        </div>
        <div className="w-36">
          <SelectInput
            aria-label="按配置状态筛选策略"
            value={statusFilter}
            onValueChange={(v) => setStatusFilter(v as ProfileStatusFilter)}
            options={[
              { value: 'all', label: '全部状态' },
              { value: 'unbound', label: '未绑定模型' },
              { value: 'ready', label: '通道健康' },
              { value: 'unpriced', label: '含待配价模型' },
              { value: 'open_circuit', label: '存在熔断' },
            ]}
          />
        </div>
        <div className="w-40">
          <SelectInput
            aria-label="路由策略排序方式"
            value={sortMode}
            onValueChange={(v) => setSortMode(v as ProfileSortMode)}
            options={[
              { value: 'domain', label: '按业务域排序' },
              { value: 'unbound_first', label: '待配置优先' },
              { value: 'ready_first', label: '已就绪优先' },
              { value: 'key_asc', label: '按标识 A–Z' },
            ]}
          />
        </div>
        {hasActiveFilters ? (
          <Button
            type="button"
            variant="text"
            size="sm"
            onClick={() => {
              setKeyword('');
              setTypeFilter('all');
              setStatusFilter('all');
            }}
          >
            重置筛选
          </Button>
        ) : null}
      </div>

      {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

      {!loading &&
      ((groupFilter === 'all' && chatProfiles.length === 0 && specializedProfiles.length === 0) ||
        (groupFilter === 'chat' && chatProfiles.length === 0) ||
        (groupFilter === 'specialized' && specializedProfiles.length === 0)) ? (
        <EmptyState
          title={hasActiveFilters ? '没有符合当前筛选条件的内置策略' : '尚未初始化系统内置策略'}
          description={
            hasActiveFilters
              ? '请尝试调整关键词或重置筛选条件。'
              : '请执行种子初始化脚本后刷新页面。'
          }
        />
      ) : (
        <div className="space-y-6">
          {(groupFilter === 'all' || groupFilter === 'chat') && chatProfiles.length > 0 ? (
            <section className="space-y-3" aria-label="数字员工对话策略">
              <div className="flex items-baseline justify-between gap-2">
                <Heading level={3} size="section">
                  数字员工对话策略（{chatProfiles.length}）
                </Heading>
                <Text size="label" tone="muted">
                  固定 4 档对话路由，供数字员工与后台对话任务按需绑定
                </Text>
              </div>
              <div className="gw-policy-list">{chatProfiles.map(renderProfileCard)}</div>
            </section>
          ) : null}

          {(groupFilter === 'all' || groupFilter === 'specialized') && specializedProfiles.length > 0 ? (
            <section className="space-y-3" aria-label="系统专用功能策略">
              <div className="flex items-baseline justify-between gap-2">
                <Heading level={3} size="section">
                  系统专用功能策略（{specializedProfiles.length}）
                </Heading>
                <Text size="label" tone="muted">
                  固定 13 条功能策略，支撑合规、知识库、审核、媒资语音与轻量裁决
                </Text>
              </div>
              <div className="gw-policy-list">{specializedProfiles.map(renderProfileCard)}</div>
            </section>
          ) : null}
        </div>
      )}

      <RoutingProfileDetailModal
        open={Boolean(viewingProfile)}
        onOpenChange={(open) => {
          if (!open) setViewingProfile(null);
        }}
        profile={viewingProfile}
        allProfiles={profiles}
        models={models}
        canManageGateway={canManageGateway}
        onEdit={(target) => {
          setEditing(target);
          setDetailModalOpen(true);
        }}
      />

      <RoutingProfileFormModal
        open={detailModalOpen}
        onOpenChange={setDetailModalOpen}
        editingProfile={editing}
        onSwitchProfile={(target) => setEditing(target)}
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
            setDetailModalOpen(true);
          }
        }}
      />

      <PricingMeterFormModal
        open={pricingModalOpen}
        onOpenChange={setPricingModalOpen}
        editingMeter={pricingEditingMeter}
        lockedModel={pricingLockedModel}
        activateImmediately
        onSaved={() => {
          void loadData();
          onGatewayMutated?.();
        }}
      />
    </div>
  );
}
