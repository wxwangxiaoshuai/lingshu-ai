import { useState } from 'react';
import { Button, Card, Drawer, FormField, InlineCallout, Text, TextInput, toast } from '@lingshu/ui';
import { adminCreditApi } from '../../api/credit-api';
import { ApiHttpError } from '../../api-client';

type CalibrationJobKey = 'hold-expiry' | 'bucket-expiry' | 'reconciliation';

const CALIBRATION_TASKS: readonly {
  readonly key: CalibrationJobKey;
  readonly title: string;
  readonly description: string;
}[] = [
  {
    key: 'hold-expiry',
    title: '释放超时暂扣额度',
    description: '清理长时间未结束的任务暂扣记录，将对应积分退回可用额度。',
  },
  {
    key: 'bucket-expiry',
    title: '清理已过期积分',
    description: '结算已过有效期的积分并记入过期明细，更新账户可用余额。',
  },
  {
    key: 'reconciliation',
    title: '账本核对与额度同步',
    description: '核验账户余额与明细流水是否一致，并自动校准实时扣费额度。',
  },
];

function summarizeJobResult(job: CalibrationJobKey, res: Record<string, unknown>): string {
  const scanned = Number(res.scannedTenants ?? 0);
  const failed = Number(res.failedTenants ?? 0);
  const failSuffix = failed > 0 ? `（${failed} 个租户处理失败）` : '';

  if (job === 'hold-expiry') {
    const expiredCount = Number(res.expiredCount ?? 0);
    return `本次扫描 ${scanned} 个租户，释放 ${expiredCount} 笔超时暂扣记录${failSuffix}`;
  }
  if (job === 'bucket-expiry') {
    const expiredPoints = Number(res.expiredPointsTotal ?? 0);
    return `本次扫描 ${scanned} 个租户，清理 ${expiredPoints.toLocaleString()} 点已过期积分${failSuffix}`;
  }
  const driftCount = Number(res.driftCount ?? 0);
  const anomalyCount = Number(res.anomalyCount ?? 0);
  const anomalyPart = anomalyCount > 0 ? `、发现 ${anomalyCount} 处账本异常` : '';
  return `本次核验 ${scanned} 个租户账户，修正 ${driftCount} 处额度偏差${anomalyPart}${failSuffix}`;
}

/** 管理端「手动账务校准」抽屉：明确一次性临时执行语义，全面去英文与研发术语（FR-10 / COPY-12） */
export function AdminCreditCalibrationDrawer(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCompleted: () => void;
}) {
  const [tenantId, setTenantId] = useState('');
  const [runningJob, setRunningJob] = useState<CalibrationJobKey | null>(null);
  const [lastResults, setLastResults] = useState<Partial<Record<CalibrationJobKey, string>>>({});

  const handleRun = async (job: CalibrationJobKey) => {
    setRunningJob(job);
    try {
      const res = await adminCreditApi.runMaintenanceJob(job, {
        tenantId: tenantId.trim() || undefined,
      });
      const summary = summarizeJobResult(job, res);
      setLastResults((prev) => ({ ...prev, [job]: summary }));
      toast.success(summary);
      props.onCompleted();
    } catch (err) {
      toast.error(err instanceof ApiHttpError ? err.message : '执行失败，请稍后重试');
    } finally {
      setRunningJob(null);
    }
  };

  return (
    <Drawer open={props.open} onOpenChange={props.onOpenChange} title="手动账务校准">
      <div className="space-y-4">
        <InlineCallout tone="info">
          以下维护任务由系统在后台定时自动运行；如需不等定时周期立即处理（例如排查单个租户卡单或余额偏差），可在此临时执行一次。
        </InlineCallout>

        <FormField label="指定租户 ID（留空则全量执行一次）">
          {(ctrl) => (
            <TextInput
              {...ctrl}
              name="calibrationTenantId"
              autoComplete="off"
              spellCheck={false}
              placeholder="可选，如 ten_01J9X2K8A1…"
              value={tenantId}
              onChange={(e) => setTenantId(e.target.value)}
            />
          )}
        </FormField>

        <div className="space-y-3">
          {CALIBRATION_TASKS.map((task) => (
            <Card key={task.key} className="space-y-2">
              <div className="flex items-center justify-between gap-3">
                <Text as="h3" size="body" weight="semibold">{task.title}</Text>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={runningJob !== null}
                  loading={runningJob === task.key}
                  onClick={() => void handleRun(task.key)}
                >
                  立即执行
                </Button>
              </div>
              <Text as="p" size="label" tone="muted">{task.description}</Text>
              {lastResults[task.key] ? (
                <Text as="div" size="label" tone="success">{lastResults[task.key]}</Text>
              ) : null}
            </Card>
          ))}
        </div>
      </div>
    </Drawer>
  );
}
