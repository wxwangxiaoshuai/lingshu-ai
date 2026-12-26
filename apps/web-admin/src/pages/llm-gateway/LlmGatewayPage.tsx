import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import type { ModelConfigJson, ModelTarget, ModelType } from '@lingshu/shared';
import { inferModelTypeFromCapabilities } from '@lingshu/shared/model-runtime';
import { hasPermission } from '@lingshu/shared/permissions';
import { PageContainer, Tabs, toast } from '@lingshu/ui';
import { useAdminSession } from '../../session/admin-session';
import {
  adminModelGatewayApi,
  type AdminGatewayReadinessDto,
  type AdminModelAssetDto,
  type AdminRoutingProfileDto,
} from '../../api/model-gateway-api';
import { OverviewTab } from './OverviewTab';
import { InvocationsTab } from './InvocationsTab';
import { AsyncJobsTab } from './AsyncJobsTab';
import { RoutingProfilesTab } from './RoutingProfilesTab';
import { ProvidersAndModelsTab } from './ProvidersAndModelsTab';
import { ModelPlaygroundModal } from './ModelPlaygroundModal';
import { GatewayReadinessBar } from './GatewayReadinessBar';
import { RoutingProfileFormModal } from './RoutingProfileFormModal';

type GatewayTabKey = 'overview' | 'providers' | 'profiles' | 'invocations' | 'async_jobs';

/** 管理端「模型网关」主页面（5 个一级 Tab 重排 + 就绪度引导条 + 720px 上下文试跑弹窗） */
export function LlmGatewayPage() {
  const { user } = useAdminSession();
  const canManageGateway = Boolean(user && hasPermission(user.role, 'admin.model_gateway.manage'));
  const canManagePricing = Boolean(user && hasPermission(user.role, 'admin.pricing.manage'));

  const [searchParams, setSearchParams] = useSearchParams();
  const initialTabParam = searchParams.get('tab');
  const [activeTab, setActiveTab] = useState<GatewayTabKey>(
    initialTabParam === 'profiles' ||
      initialTabParam === 'providers' ||
      initialTabParam === 'invocations' ||
      initialTabParam === 'async_jobs'
      ? initialTabParam
      : 'overview',
  );
  const [activeAsyncCount, setActiveAsyncCount] = useState(0);
  const [asyncActiveOnly, setAsyncActiveOnly] = useState(false);
  const [asyncFocusJobId, setAsyncFocusJobId] = useState<string | null>(null);

  const [readiness, setReadiness] = useState<AdminGatewayReadinessDto | null>(null);
  const [allModels, setAllModels] = useState<readonly AdminModelAssetDto[]>([]);
  const [allProfiles, setAllProfiles] = useState<readonly AdminRoutingProfileDto[]>([]);

  // 引导条跨 Tab 联动聚焦状态
  const [providersFocus, setProvidersFocus] = useState<{
    subTab: 'providers' | 'models';
    pricingFilter: 'all' | 'unpriced';
    driftOnly: boolean;
    unhealthyOnly: boolean;
    seq: number;
  }>({ subTab: 'providers', pricingFilter: 'all', driftOnly: false, unhealthyOnly: false, seq: 0 });
  const [profilesFocus, setProfilesFocus] = useState<{
    openProfileKey?: string;
    onlyOpenCircuit?: boolean;
    seq: number;
  }>({ seq: 0 });
  const [invocationsFocus, setInvocationsFocus] = useState<{
    profileKey?: string;
    trafficLane?: 'all' | 'primary' | 'canary' | 'canary_fallback' | 'jev_fallback';
    status?: 'FAILED' | 'SUCCEEDED' | 'ABORTED';
    seq: number;
  }>({ seq: 0 });

  // 955 UI-01：大盘原地打开策略配置 XL 大弹窗（不跳 Tab）及原地变更后的大盘刷新序号
  const [overviewProfileModalOpen, setOverviewProfileModalOpen] = useState(false);
  const [overviewEditingProfile, setOverviewEditingProfile] = useState<AdminRoutingProfileDto | null>(null);
  const [overviewRefreshSeq, setOverviewRefreshSeq] = useState(0);

  const [playgroundOpen, setPlaygroundOpen] = useState(false);
  const [playgroundTarget, setPlaygroundTarget] = useState<ModelTarget | null>(null);
  const [playgroundLabel, setPlaygroundLabel] = useState('');
  const [playgroundModelType, setPlaygroundModelType] = useState<ModelType>('llm');
  const [playgroundConfigJson, setPlaygroundConfigJson] = useState<ModelConfigJson | undefined>();

  const loadGatewaySummary = useCallback(() => {
    void adminModelGatewayApi
      .getReadiness()
      .then((res) => setReadiness(res))
      .catch(() => setReadiness(null));
    void adminModelGatewayApi
      .listModels()
      .then((list) => setAllModels(list))
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : '加载模型资产列表失败', {
          id: 'gateway-summary-models-err',
        });
      });
    void adminModelGatewayApi
      .listProfiles()
      .then((list) => setAllProfiles(list))
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : '加载路由策略列表失败', {
          id: 'gateway-summary-profiles-err',
        });
      });
  }, []);

  useEffect(() => {
    loadGatewaySummary();
  }, [loadGatewaySummary]);

  // 响应外部深链（如数字员工页跳转 /model-gateway?tab=profiles&profileKey=chat.standard）
  useEffect(() => {
    const tabParam = searchParams.get('tab');
    const profileKeyParam = searchParams.get('profileKey');
    if (tabParam === 'profiles') {
      setActiveTab('profiles');
    }
    if (profileKeyParam) {
      setActiveTab('profiles');
      setProfilesFocus((prev) => ({
        openProfileKey: profileKeyParam,
        onlyOpenCircuit: false,
        seq: prev.seq + 1,
      }));
      const next = new URLSearchParams(searchParams);
      next.delete('profileKey');
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  const handleGatewayMutated = useCallback(() => {
    loadGatewaySummary();
    setOverviewRefreshSeq((prev) => prev + 1);
  }, [loadGatewaySummary]);

  const modelsByKey = useMemo(
    () => new Map<string, AdminModelAssetDto>(allModels.map((m) => [m.modelKey, m])),
    [allModels],
  );
  const profilesByKey = useMemo(
    () => new Map<string, AdminRoutingProfileDto>(allProfiles.map((p) => [p.profileKey, p])),
    [allProfiles],
  );

  function handleOpenPlayground(
    target: ModelTarget,
    label: string,
    modelType: ModelType = 'llm',
    configJson?: ModelConfigJson,
  ) {
    setPlaygroundTarget(target);
    setPlaygroundLabel(label);
    setPlaygroundModelType(modelType);
    setPlaygroundConfigJson(configJson);
    setPlaygroundOpen(true);
  }

  function handleJumpToAsyncJobs(opts?: { activeOnly?: boolean; jobId?: string }) {
    setAsyncActiveOnly(Boolean(opts?.activeOnly));
    setAsyncFocusJobId(opts?.jobId ?? null);
    setActiveTab('async_jobs');
  }

  return (
    <PageContainer
      title="模型网关"
      description="配置全模态模型渠道、配价规则与智能路由策略，实时观测调用质量与成本。"
    >
      <div className="gw-stage">
        <Tabs<GatewayTabKey>
          ariaLabel="模型网关模块切换"
          value={activeTab}
          onChange={setActiveTab}
          beforeContent={
            <GatewayReadinessBar
              readiness={readiness}
              canManageGateway={canManageGateway}
              canManagePricing={canManagePricing}
              onFixUnboundProfiles={(firstKey) => {
                setProfilesFocus((prev) => ({
                  openProfileKey: firstKey,
                  onlyOpenCircuit: false,
                  seq: prev.seq + 1,
                }));
                setActiveTab('profiles');
              }}
              onFixUnpricedModels={() => {
                setProvidersFocus((prev) => ({
                  subTab: 'models',
                  pricingFilter: 'unpriced',
                  driftOnly: false,
                  unhealthyOnly: false,
                  seq: prev.seq + 1,
                }));
                setActiveTab('providers');
              }}
              onFixUnhealthyProviders={() => {
                setProvidersFocus((prev) => ({
                  subTab: 'providers',
                  pricingFilter: 'all',
                  driftOnly: false,
                  unhealthyOnly: true,
                  seq: prev.seq + 1,
                }));
                setActiveTab('providers');
              }}
              onFixOpenCircuitProfiles={(firstKey) => {
                setProfilesFocus((prev) => ({
                  openProfileKey: firstKey,
                  onlyOpenCircuit: true,
                  seq: prev.seq + 1,
                }));
                setActiveTab('profiles');
              }}
              onFixUpstreamMissingModels={() => {
                setProvidersFocus((prev) => ({
                  subTab: 'models',
                  pricingFilter: 'all',
                  driftOnly: true,
                  unhealthyOnly: false,
                  seq: prev.seq + 1,
                }));
                setActiveTab('providers');
              }}
            />
          }
          items={[
            {
              value: 'overview',
              label: '运行大盘',
              content: (
                <OverviewTab
                  allProfiles={allProfiles}
                  allModels={allModels}
                  canManageGateway={canManageGateway}
                  refreshSeq={overviewRefreshSeq}
                  onActiveAsyncCountChange={setActiveAsyncCount}
                  onJumpToAsyncJobs={handleJumpToAsyncJobs}
                  onJumpToInvocations={(opts) => {
                    setInvocationsFocus((prev) => ({
                      profileKey: opts?.profileKey,
                      trafficLane: opts?.trafficLane ?? 'all',
                      status: opts?.status,
                      seq: prev.seq + 1,
                    }));
                    setActiveTab('invocations');
                  }}
                  onJumpToProviders={() => setActiveTab('providers')}
                  onOpenProfileConfig={(pk) => {
                    const target = pk
                      ? (allProfiles.find((p) => p.profileKey === pk) ?? allProfiles[0] ?? null)
                      : (allProfiles[0] ?? null);
                    if (!target) {
                      toast.info('暂无可配置的路由策略');
                      return;
                    }
                    setOverviewEditingProfile(target);
                    setOverviewProfileModalOpen(true);
                  }}
                  onGatewayMutated={handleGatewayMutated}
                />
              ),
            },
            {
              value: 'providers',
              label: '渠道与模型',
              content: (
                <ProvidersAndModelsTab
                  initialSubTab={providersFocus.subTab}
                  initialPricingFilter={providersFocus.pricingFilter}
                  initialDriftOnly={providersFocus.driftOnly}
                  focusUnhealthyProviders={providersFocus.unhealthyOnly}
                  focusSeq={providersFocus.seq}
                  onGatewayMutated={handleGatewayMutated}
                  onGoToProfiles={(profileKey) => {
                    if (profileKey) {
                      setProfilesFocus((prev) => ({
                        openProfileKey: profileKey,
                        onlyOpenCircuit: false,
                        seq: prev.seq + 1,
                      }));
                    }
                    setActiveTab('profiles');
                  }}
                  onOpenPlayground={handleOpenPlayground}
                />
              ),
            },
            {
              value: 'profiles',
              label: '路由策略',
              content: (
                <RoutingProfilesTab
                  focusProfileKey={profilesFocus.openProfileKey}
                  focusOnlyOpenCircuit={profilesFocus.onlyOpenCircuit}
                  focusSeq={profilesFocus.seq}
                  onGatewayMutated={handleGatewayMutated}
                  onOpenPlayground={handleOpenPlayground}
                />
              ),
            },
            {
              value: 'invocations',
              label: '调用明细',
              content: (
                <InvocationsTab
                  initialProfileKey={invocationsFocus.profileKey}
                  initialTrafficLane={invocationsFocus.trafficLane}
                  initialStatus={invocationsFocus.status}
                  focusSeq={invocationsFocus.seq}
                  onJumpToAsyncJobs={handleJumpToAsyncJobs}
                />
              ),
            },
            {
              value: 'async_jobs',
              label: activeAsyncCount > 0 ? `异步任务 (${activeAsyncCount})` : '异步任务',
              content: (
                <AsyncJobsTab
                  initialActiveOnly={asyncActiveOnly}
                  initialJobId={asyncFocusJobId}
                  onActiveCountChange={setActiveAsyncCount}
                  onGoToProviders={() => setActiveTab('providers')}
                />
              ),
            },
          ]}
        />
      </div>

      <RoutingProfileFormModal
        open={overviewProfileModalOpen}
        onOpenChange={setOverviewProfileModalOpen}
        editingProfile={overviewEditingProfile}
        allowProfileSwitch
        onSwitchProfile={(p) => setOverviewEditingProfile(p)}
        allProfiles={allProfiles}
        models={allModels}
        canManagePricing={canManagePricing}
        onSaved={handleGatewayMutated}
      />

      <ModelPlaygroundModal
        open={playgroundOpen}
        onOpenChange={setPlaygroundOpen}
        target={playgroundTarget}
        targetLabel={playgroundLabel}
        modelType={playgroundModelType}
        configJson={playgroundConfigJson}
        modelsByKey={modelsByKey}
        profilesByKey={profilesByKey}
        onSwitchToProfile={(profile) => {
          handleOpenPlayground(
            { mode: 'profile', profileKey: profile.profileKey },
            profile.displayName,
            inferModelTypeFromCapabilities(profile.requiredCapabilities),
          );
        }}
      />
    </PageContainer>
  );
}
