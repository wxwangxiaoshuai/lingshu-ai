import { useCallback, useEffect, useState } from 'react';
import {
  inferModelTypeFromCapabilities,
  MODEL_RESOURCE_POOL_LABELS,
  type ModelTarget,
  type ModelType,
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
import {
  adminModelGatewayApi,
  type AdminModelAssetDto,
  type AdminRoutingProfileDto,
} from '../../api/model-gateway-api';
import { useAdminSession } from '../../session/admin-session';
import { RoutingProfileFormDrawer } from './RoutingProfileFormDrawer';

export interface RoutingProfilesTabProps {
  readonly onOpenPlayground: (target: ModelTarget, label: string, modelType?: ModelType) => void;
}

/** Tab 2：路由策略（系统内置不可删 + 自定义策略 + 熔断状态与一键恢复） */
export function RoutingProfilesTab({ onOpenPlayground }: RoutingProfilesTabProps) {
  const { user } = useAdminSession();
  const canManageGateway = Boolean(user && hasPermission(user.role, 'admin.model_gateway.manage'));
  const [subTab, setSubTab] = useState<'system' | 'custom'>('system');
  const [profiles, setProfiles] = useState<readonly AdminRoutingProfileDto[]>([]);
  const [models, setModels] = useState<readonly AdminModelAssetDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<AdminRoutingProfileDto | null>(null);
  const [deleting, setDeleting] = useState<AdminRoutingProfileDto | null>(null);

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

  async function handleResetCircuit(profileKey: string) {
    try {
      await adminModelGatewayApi.resetProfileCircuit(profileKey);
      toast.success('已清除该策略下所有模型的熔断状态并恢复主通道');
      void loadData();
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
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除策略失败');
    }
  }

  const systemProfiles = profiles.filter((p) => p.profileType === 'system');
  const customProfiles = profiles.filter((p) => p.profileType === 'custom');

  function renderProfileCard(p: AdminRoutingProfileDto) {
    const hasOpenCircuit = Object.values(p.circuitStates).some((s) => s === 'open');
    const chainSummary =
      p.routingMode === 'fixed'
        ? p.fixedChainJson.join(' → ') || '未配置模型'
        : `极速档：${p.fastChainJson.join(' → ') || '未配置'} ｜ 旗舰档：${p.proChainJson.join(' → ') || '未配置'}`;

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
                {p.embeddingDimensions ? (
                  <Tag tone="gray">固定 {p.embeddingDimensions} 维</Tag>
                ) : null}
                {p.poolOverride ? (
                  <Tag tone={p.poolOverride === 'kb_ingest' ? 'wathet' : 'gray'}>
                    {MODEL_RESOURCE_POOL_LABELS[p.poolOverride]}
                  </Tag>
                ) : null}
              </div>
              <Text size="label" tone="muted" mono>{p.profileKey}</Text>
            </div>
            <StatusBadge tone={hasOpenCircuit ? 'orange' : 'green'}>
              {hasOpenCircuit ? '存在熔断通道' : '通道健康'}
            </StatusBadge>
          </div>

          {p.description ? (
            <div>
              <Text size="label" tone="muted">{p.description}</Text>
            </div>
          ) : null}
          <div>
            <Text size="label" mono>{chainSummary}</Text>
          </div>
        </div>

        {canManageGateway ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            {hasOpenCircuit ? (
              <Button type="button" variant="secondary" size="sm" onClick={() => void handleResetCircuit(p.profileKey)}>
                一键恢复主通道
              </Button>
            ) : null}
            <Button
              type="button"
              variant="text"
              size="sm"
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
        <SegmentedControl
          aria-label="路由策略分类切换"
          value={subTab}
          onValueChange={(v) => setSubTab(v as 'system' | 'custom')}
          options={[
            { value: 'system', label: `系统内置策略（${systemProfiles.length}）` },
            { value: 'custom', label: `自定义策略（${customProfiles.length}）` },
          ]}
        />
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
          <EmptyState title="尚未初始化系统内置策略" description="请执行种子初始化脚本后刷新页面。" />
        ) : (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {systemProfiles.map(renderProfileCard)}
          </div>
        )
      ) : !loading && customProfiles.length === 0 ? (
        <EmptyState
          title="暂无自定义路由策略"
          description="点击右上角「新建自定义策略」，可按业务场景编排固定主备或 2 档智能分级。"
        />
      ) : (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {customProfiles.map(renderProfileCard)}
        </div>
      )}

      <RoutingProfileFormDrawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        editingProfile={editing}
        models={models}
        onSaved={() => void loadData()}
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
