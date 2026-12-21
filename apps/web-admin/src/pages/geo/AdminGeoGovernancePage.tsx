import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import {
  GEO_CONTENT_FORM_LABELS,
  GEO_INDEX_STATE_LABELS,
  GEO_INDUSTRY_LABELS,
  GEO_PROBE_ENGINE_LABELS,
  type GeoIndexState,
  type GeoProbeEngine,
} from '@lingshu/shared';
import {
  Button,SelectInput,
  EmptyState,
  FormField,
  Heading,
  Modal,
  PageContainer,
  StatusBadge,
  Surface,
  Tabs,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import { adminFetch } from '../../api-client';
import { useAdminSession } from '../../session/admin-session';

interface AdminAnchorRow {
  readonly id: string;
  readonly tenantId: string;
  readonly planCode:string|null;
  readonly adminOfflineReason:string|null;
  readonly updatedAt:string;
  readonly tenantName: string;
  readonly storeName: string | null;
  readonly tenantSlug: string;
  readonly storeSlug: string | null;
  readonly city: string | null;
  readonly indexState: string;
  readonly complianceState: string;
  readonly adminForceOffline: boolean;
  readonly crawlerHits30d: number;
}

interface SourceGraphRow {
  readonly id: string;
  readonly industryCode: string;
  readonly engine: string;
  readonly citedDomain: string;
  readonly contentFormTag: string;
  readonly windowDays: number;
  readonly citationCount: number;
  readonly weightedRankScore: number;
}

/**
 * 管理端 GEO 托管域风控与平台脱敏信源图谱视图：/geo-governance
 * 主行严格展示可读商家/门店名称，紧急下线走二次确认居中 Modal，严禁 Drawer
 */
export function AdminGeoGovernancePage() {
  const { permissions } = useAdminSession();
  const canManageCompliance = permissions.includes('admin.compliance.manage');

  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get('tab') ?? 'anchors';
  const tab = rawTab === 'source-graph' ? 'source-graph' : 'anchors';
  const setTab = (next: string) => {
    setSearchParams((prev) => {
      const sp = new URLSearchParams(prev);
      sp.set('tab', next);
      return sp;
    });
  };

  const [anchors, setAnchors] = useState<AdminAnchorRow[]>([]);
  const [graphRows, setGraphRows] = useState<SourceGraphRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [targetRow, setTargetRow] = useState<AdminAnchorRow | null>(null);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const closeModal = () => {
    setTargetRow(null);
    setReason('');
  };

  const [industry,industryChange]=useState(''),[engine,engineChange]=useState(''),[days,period]=useState('30'),[page,paginate]=useState(0)
  const [detail,inspect]=useState<AdminAnchorRow>()
  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [aRes, gRes] = await Promise.all([
        adminFetch<{ data: AdminAnchorRow[] }>(`/api/v1/admin/geo/anchor-pages?limit=50&offset=${page*50}`),
        adminFetch<{ data: SourceGraphRow[] }>(`/api/v1/admin/geo/source-graph?${new URLSearchParams({windowDays:days,...industry?{industryCode:industry}:{},...engine?{engine}:{}})}`),
      ]);
      setAnchors(aRes.data);
      setGraphRows(gRes.data);
    } catch {
      toast.error('加载 GEO 治理数据失败');
    } finally {
      setLoading(false);
    }
  }, [industry,engine,days,page]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function handleConfirmOffline() {
    if (!targetRow || reason.trim().length < 2) {
      toast.error('请填写下线或恢复原因');
      return;
    }
    setSubmitting(true);
    try {
      await adminFetch(`/api/v1/admin/geo/anchor-pages/${targetRow.id}/force-offline`, {
        method: 'POST',
        body: JSON.stringify({ offline: !targetRow.adminForceOffline, reason: reason.trim() }),
      });
      toast.success(targetRow.adminForceOffline ? '已解除风控下线' : '已紧急下线并同步清除公开缓存');
      closeModal();
      await loadData();
    } catch {
      toast.error('操作失败，请确认具备合规风控管理权限');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <PageContainer>
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-1">
          <Heading level={1} size="heading">
            GEO 托管域治理
          </Heading>
          <Text size="body" tone="muted">
            巡检全平台托管名片页防连坐收录状态、执行 3 秒内生效的紧急下线，并观测脱敏信源权重图谱。
          </Text>
        </div>

        <Tabs
          ariaLabel="GEO 治理视图切换"
          value={tab}
          onChange={setTab}
          items={[
            { value: 'anchors', label: `托管名片页 (${anchors.length})` },
            { value: 'source-graph', label: `脱敏信源图谱 (${graphRows.length})` },
          ]}
        />

        {tab==='source-graph'?<div className="flex flex-wrap gap-3">
 <div><SelectInput aria-label="行业" value={industry} onValueChange={industryChange} options={[{label:'全部行业',value:''},...Object.entries(GEO_INDUSTRY_LABELS).map(([value,label])=>({value,label}))]}/></div>
 <div><SelectInput aria-label="引擎" value={engine} onValueChange={engineChange} options={[{label:'全部引擎',value:''},...Object.entries(GEO_PROBE_ENGINE_LABELS).map(([value,label])=>({value,label}))]}/></div>
 <div><SelectInput aria-label="统计周期" value={days} onValueChange={period} options={['7','30','90'].map(value=>({label:'近 '+value+' 天',value}))}/></div></div>:<div className="flex gap-3 items-center"><Button variant="secondary" disabled={!page||loading} onClick={()=>paginate(page-1)}>上一页</Button><Text>第 {page+1} 页</Text><Button variant="secondary" disabled={anchors.length<50||loading} onClick={()=>paginate(page+1)}>下一页</Button></div>}
 <Modal open={!!detail} title="名片合规详情" onOpenChange={()=>inspect(undefined)}>{detail&&<div className="flex flex-col gap-3"><Text>{detail.tenantName} · {detail.storeName} · {detail.city} · {detail.planCode}</Text><Text>合规检查　{detail.complianceState==='PASS'?'通过':detail.complianceState==='REJECTED'?'未通过':'待检查'}</Text><Text>风控记录　{detail.adminOfflineReason||'暂无'}</Text><Text>最近更新　{new Date(detail.updatedAt).toLocaleString()}</Text></div>}</Modal>
 {loading ? (
          <Surface padding="lg">
            <Text size="body" tone="muted">
              正在加载治理列表…
            </Text>
          </Surface>
        ) : tab === 'anchors' ? (
          anchors.length === 0 ? (
            <EmptyState title="暂无托管名片页" description="商家创建托管名片页后将自动汇总至此风控视图。" />
          ) : (
            <Surface padding="md">
              <div className="flex flex-col divide-y">
                {anchors.map((row) => (
                  <div key={row.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                    <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                      <Text size="body" className="truncate">
                        {row.tenantName}
                        {row.storeName ? ` · ${row.storeName}` : ''}
                      </Text>
                      <Text size="label" tone="muted" className="tabular-nums break-all">
                        /{row.tenantSlug}
                        {row.storeSlug ? `/${row.storeSlug}` : ''} · 30 天抓取 {row.crawlerHits30d} 次
                      </Text>
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusBadge tone={row.adminForceOffline ? 'red' : row.indexState === 'INDEXABLE' ? 'green' : 'orange'}>
                        {row.adminForceOffline
                          ? '风控强制下线'
                          : (GEO_INDEX_STATE_LABELS[row.indexState as GeoIndexState] ?? row.indexState)}
                      </StatusBadge>
                      <Button size="sm" variant="ghost" onClick={()=>inspect(row)}>合规详情</Button>{canManageCompliance ? (
                        <Button
                          variant={row.adminForceOffline ? 'secondary' : 'danger'}
                          size="sm"
                          onClick={() => setTargetRow(row)}
                        >
                          {row.adminForceOffline ? '解除下线' : '紧急下线'}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            </Surface>
          )
        ) : graphRows.length === 0 ? (
          <EmptyState title="暂无脱敏信源权重样本" description="每日定时聚合任务完成后将在此展示行业信源权重排行。" />
        ) : (
          <Surface padding="md">
            <div className="flex flex-col divide-y">
              {graphRows.map((g) => (
                <div key={g.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                  <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                    <Text size="body" className="break-all">{g.citedDomain}</Text>
                    <Text size="label" tone="muted">
                      {GEO_INDUSTRY_LABELS[g.industryCode] ?? '综合服务'} ·{' '}
                      {GEO_PROBE_ENGINE_LABELS[g.engine as GeoProbeEngine] ?? g.engine} ·{' '}
                      {GEO_CONTENT_FORM_LABELS[g.contentFormTag] ?? '权威内容'}
                    </Text>
                  </div>
                  <Text size="label" tone="muted" className="tabular-nums">
                    近 {g.windowDays} 天引用 {g.citationCount} 次
                  </Text>
                </div>
              ))}
            </div>
          </Surface>
        )}
      </div>

      <Modal
        open={Boolean(targetRow)}
        onOpenChange={(open) => {
          if (!open) closeModal();
        }}
        title={targetRow?.adminForceOffline ? '确认解除风控下线' : '确认紧急下线托管名片页'}
        description={
          targetRow
            ? `目标商家：${targetRow.tenantName}${targetRow.storeName ? ` · ${targetRow.storeName}` : ''}（/${targetRow.tenantSlug}）。下线后本站返回 410，外部搜索引擎的缓存更新时间由各平台决定。`
            : ''
        }
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={closeModal}>
              取消
            </Button>
            <Button
              variant={targetRow?.adminForceOffline ? 'primary' : 'danger'}
              disabled={submitting}
              onClick={() => void handleConfirmOffline()}
            >
              {submitting
                ? '处理中…'
                : targetRow?.adminForceOffline
                  ? '确认解除'
                  : '确认紧急下线'}
            </Button>
          </div>
        }
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleConfirmOffline();
          }}
        >
          <FormField label="风控处置原因" id="admin-geo-offline-reason">
            {(field) => (
              <TextInput
                {...field}
                name="offlineReason"
                placeholder="请输入明确的合规或风控处置原因…"
                autoComplete="off"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            )}
          </FormField>
        </form>
      </Modal>
    </PageContainer>
  );
}
