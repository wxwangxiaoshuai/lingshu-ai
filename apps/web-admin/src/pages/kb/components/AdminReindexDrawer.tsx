import { useCallback, useEffect, useMemo, useState } from 'react';
import type { KbId, KbReindexBillingOwner } from '@lingshu/shared';
import {
  KB_REINDEX_ACTIVE_STATUSES,
  KB_REINDEX_BILLING_OWNER_LABELS,
  KB_REINDEX_STATUS_LABELS,
} from '@lingshu/shared/kb-labels';
import {
  Button,
  DataTable,
  Divider,
  Drawer,
  FormField,
  InlineCallout,
  RadioGroup,
  SelectInput,
  StatusBadge,
  Tag,
  Text,
  toast,
  type DataTableColumn,
  type TagTone,
} from '@lingshu/ui';
import { adminKbApi, type AdminKbReindexJobDto } from '../../../api/kb-api';
import { adminModelGatewayApi, type AdminModelAssetDto } from '../../../api/model-gateway-api';
import {
  formatDateTime,
  resolveEmbeddingDimensions,
  useAdminSilentPolling,
} from '../kb-admin-helpers';

interface AdminReindexDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly kbId: KbId | null;
  readonly kbName: string;
  readonly canManage: boolean;
}

const DEFAULT_MODEL_KEY = 'embedding.default';

function jobTone(status: AdminKbReindexJobDto['status']): TagTone {
  if (status === 'COMPLETED') return 'green';
  if (status === 'FAILED') return 'red';
  if (status === 'RUNNING') return 'blue';
  return 'gray';
}

/** 640px 向量索引平滑重建（Re-index）抽屉：加载已启用 embedding 模型 + 4s 轮询任务历史 */
export function AdminReindexDrawer(props: AdminReindexDrawerProps) {
  const [models, setModels] = useState<readonly AdminModelAssetDto[]>([]);
  const [targetModelKey, setTargetModelKey] = useState<string>(DEFAULT_MODEL_KEY);
  const [targetDimensions, setTargetDimensions] = useState<string>('1024');
  const [billingOwner, setBillingOwner] = useState<KbReindexBillingOwner>('PLATFORM');
  const [jobs, setJobs] = useState<readonly AdminKbReindexJobDto[]>([]);
  const [loadingJobs, setLoadingJobs] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const loadJobs = useCallback(async (silent = false) => {
    if (!props.kbId) return;
    if (!silent) setLoadingJobs(true);
    try {
      const data = await adminKbApi.listReindexJobs(props.kbId);
      setJobs(data);
    } catch (err) {
      if (!silent) toast.error(err instanceof Error ? err.message : '加载重建任务失败');
    } finally {
      if (!silent) setLoadingJobs(false);
    }
  }, [props.kbId]);

  useEffect(() => {
    if (!props.open || !props.kbId) return;
    setTargetModelKey(DEFAULT_MODEL_KEY);
    setTargetDimensions('1024');
    setBillingOwner('PLATFORM');
    void loadJobs(false);
    void adminModelGatewayApi
      .listModels({ status: 'ACTIVE', modelType: 'embedding' })
      .then((list) => setModels(list))
      .catch(() => setModels([]));
  }, [props.open, props.kbId, loadJobs]);

  const selectedModel = useMemo(
    () => models.find((m) => m.modelKey === targetModelKey) ?? null,
    [models, targetModelKey],
  );

  const dimConfig = useMemo(() => resolveEmbeddingDimensions(selectedModel), [selectedModel]);

  useEffect(() => {
    setTargetDimensions(String(dimConfig.defaultDimension));
  }, [dimConfig.defaultDimension, targetModelKey]);

  const hasActiveJob = useMemo(
    () => jobs.some((j) => KB_REINDEX_ACTIVE_STATUSES.includes(j.status)),
    [jobs],
  );

  useAdminSilentPolling(props.open && hasActiveJob, async () => {
    await loadJobs(true);
  });

  const handleTrigger = async () => {
    if (!props.kbId) return;
    setSubmitting(true);
    try {
      await adminKbApi.triggerReindex(props.kbId, {
        targetModelKey,
        targetDimensions: Number(targetDimensions) || 1024,
        billingOwner,
      });
      toast.success('已触发后台双版本索引重建，完成后将原子切换');
      await loadJobs(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '触发重建失败');
    } finally {
      setSubmitting(false);
    }
  };

  const modelOptions = useMemo(
    () => [
      { value: DEFAULT_MODEL_KEY, label: '系统默认向量路由（embedding.default）' },
      ...models.map((m) => ({
        value: m.modelKey,
        label: `${m.displayName}（${m.modelKey}）`,
      })),
    ],
    [models],
  );

  const dimOptions = dimConfig.supportedDimensions.map((d) => ({ value: String(d), label: `${d} 维` }));

  const columns: readonly DataTableColumn<AdminKbReindexJobDto>[] = [
    {
      key: 'version',
      header: '版本迁移',
      cell: (row) => (
        <Text size="label" mono>
          v{row.fromIndexVersion} → v{row.toIndexVersion}
        </Text>
      ),
    },
    {
      key: 'model',
      header: '目标模型 / 维度',
      cell: (row) => (
        <Text size="label" mono>
          {row.targetModelKey} ({row.targetDimensions})
        </Text>
      ),
    },
    {
      key: 'billingOwner',
      header: '计费归属',
      cell: (row) => (
        <Tag tone={row.billingOwner === 'PLATFORM' ? 'blue' : 'gray'}>
          {KB_REINDEX_BILLING_OWNER_LABELS[row.billingOwner]}
        </Tag>
      ),
    },
    {
      key: 'status',
      header: '状态 / 进度',
      cell: (row) => (
        <div className="max-w-[220px] space-y-0.5">
          <StatusBadge tone={jobTone(row.status)}>{KB_REINDEX_STATUS_LABELS[row.status]}</StatusBadge>
          <Text as="p" size="label" tone="muted" mono>
            {row.processedChunks}/{row.totalChunks}
          </Text>
          {row.status === 'FAILED' && row.errorMessage ? (
            <Text as="p" size="label" tone="danger" truncate>
              {row.errorMessage}
            </Text>
          ) : null}
        </div>
      ),
    },
    {
      key: 'createdAt',
      header: '发起时间',
      cell: (row) => (
        <Text size="label" tone="muted" mono>
          {formatDateTime(row.createdAt)}
        </Text>
      ),
    },
  ];

  return (
    <Drawer
      open={props.open}
      onOpenChange={props.onOpenChange}
      size="md"
      title={`重建向量索引 · ${props.kbName}`}
      description={props.kbId ? `知识库标识：${props.kbId}` : undefined}
      footer={
        props.canManage ? (
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>
              关闭
            </Button>
            <Button type="button" variant="primary" loading={submitting} onClick={() => void handleTrigger()}>
              发起重建任务
            </Button>
          </div>
        ) : undefined
      }
    >
      <div className="space-y-4">
        <InlineCallout tone="info">
          后台双版本重建并在完成后原子切换，期间检索零停机。选择「平台承担」时免扣租户算力积分。
        </InlineCallout>

        {props.canManage ? (
          <div className="space-y-4">
            <FormField label="目标向量模型">
              {(control) => (
                <SelectInput
                  id={control.id}
                  value={targetModelKey}
                  options={modelOptions}
                  onValueChange={setTargetModelKey}
                />
              )}
            </FormField>

            <FormField label="向量维度">
              {(control) => (
                <SelectInput
                  id={control.id}
                  value={targetDimensions}
                  options={dimOptions}
                  onValueChange={setTargetDimensions}
                />
              )}
            </FormField>

            <FormField label="算力计费归属">
              {() => (
                <RadioGroup
                  value={billingOwner}
                  onValueChange={(v) => setBillingOwner(v as KbReindexBillingOwner)}
                  options={[
                    { value: 'PLATFORM', label: KB_REINDEX_BILLING_OWNER_LABELS.PLATFORM },
                    { value: 'TENANT', label: KB_REINDEX_BILLING_OWNER_LABELS.TENANT },
                  ]}
                />
              )}
            </FormField>

            {billingOwner === 'TENANT' ? (
              <InlineCallout tone="warn">
                注意：选择「租户承担」将按目标模型定价从该租户算力账本扣减积分，请确认已与客户沟通。
              </InlineCallout>
            ) : null}
          </div>
        ) : null}

        <Divider />

        <div className="space-y-2">
          <Text as="h3" size="body" weight="semibold">
            重建任务历史{hasActiveJob ? '（每 4 秒自动刷新）' : ''}
          </Text>
          <DataTable
            label="向量重建任务历史"
            columns={columns}
            rows={jobs}
            getRowKey={(r) => r.id}
            loading={loadingJobs}
            emptyText="暂无历史重建任务"
          />
        </div>
      </div>
    </Drawer>
  );
}
