import { useCallback, useEffect, useMemo, useState } from 'react';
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
import { ModelPlaygroundDrawer } from './ModelPlaygroundDrawer';
import { GatewayReadinessBar } from './GatewayReadinessBar';

type GatewayTabKey = 'overview' | 'providers' | 'profiles' | 'invocations' | 'async_jobs';

/** 管理端「模型网关」主页面（5 个一级 Tab 重排 + 就绪度引导条 + 720px 上下文试跑抽屉） */
export function LlmGatewayPage() {
  const { user } = useAdminSession();
  const canManageGateway = Boolean(user && hasPermission(user.role, 'admin.model_gateway.manage'));
  const canManagePricing = Boolean(user && hasPermission(user.role, 'admin.pricing.manage'));

  const [activeTab, setActiveTab] = useState<GatewayTabKey>('overview');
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
    unhealthyOnly: boolean;
    seq: number;
  }>({ subTab: 'providers', pricingFilter: 'all', unhealthyOnly: false, seq: 0 });
  const [profilesFocus, setProfilesFocus] = useState<{
    openProfileKey?: string;
    onlyOpenCircuit?: boolean;
    seq: number;
  }>({ seq: 0 });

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
                  unhealthyOnly: false,
                  seq: prev.seq + 1,
                }));
                setActiveTab('providers');
              }}
              onFixUnhealthyProviders={() => {
                setProvidersFocus((prev) => ({
                  subTab: 'providers',
                  pricingFilter: 'all',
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
            />
          }
          items={[
            {
              value: 'overview',
              label: '运行大盘',
              content: (
                <OverviewTab
                  onActiveAsyncCountChange={setActiveAsyncCount}
                  onJumpToAsyncJobs={handleJumpToAsyncJobs}
                  onJumpToInvocations={() => setActiveTab('invocations')}
                  onJumpToProviders={() => setActiveTab('providers')}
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
                  focusUnhealthyProviders={providersFocus.unhealthyOnly}
                  focusSeq={providersFocus.seq}
                  onGatewayMutated={loadGatewaySummary}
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
                  onGatewayMutated={loadGatewaySummary}
                  onOpenPlayground={handleOpenPlayground}
                />
              ),
            },
            {
              value: 'invocations',
              label: '调用明细',
              content: <InvocationsTab onJumpToAsyncJobs={handleJumpToAsyncJobs} />,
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

      <ModelPlaygroundDrawer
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
