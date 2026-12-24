import { Button, Divider, Heading, StatusBadge, Surface, Text, toast } from '@lingshu/ui';
import {
  GEO_POI_PLATFORM_LABELS as platforms,
  type GeoPoiAuditItemDto,
  type GeoPoiPlatform,
} from '@lingshu/shared';
import { displayPoiCopy } from './geo-page-helpers';

function statusView(audit: GeoPoiAuditItemDto | undefined) {
  if (!audit) return { tone: 'gray' as const, label: '未体检' };
  if (audit.auditStatus === 'CONSISTENT') return { tone: 'green' as const, label: '已一致' };
  if (audit.auditStatus === 'MISMATCH') return { tone: 'orange' as const, label: '信息不一致' };
  return { tone: 'orange' as const, label: '未找到该店' };
}

export function GeoPoiPanel({
  audits,
  storeId,
  edit,
  busy,
  onRun,
  onResolve,
}: {
  audits: GeoPoiAuditItemDto[];
  storeId?: string;
  edit: boolean;
  busy: boolean;
  onRun: () => void;
  onResolve: (auditId: string) => void;
}) {
  return (
    <Surface tone="plain" border="hairline" radius="lg" padding="lg">
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <Heading level={2} size="section">地图信息核查</Heading>
          <Text size="label" tone="muted">
            系统会检索高德、百度地图、大众点评和抖音门店的公开信息，对照本店名称、地址、电话和营业时间。发现不一致时给出可复制的修改文案，不会自动改这些平台。
          </Text>
        </div>
        {edit ? (
          <Button variant="text" disabled={busy || !storeId} onClick={onRun}>开始体检</Button>
        ) : null}
        {Object.entries(platforms).map(([key, label], index) => {
          const audit = (audits ?? []).find((item) => item.platform === (key as GeoPoiPlatform));
          const status = statusView(audit);
          const copy = displayPoiCopy(audit?.fixCopyPack);
          const diffs = audit?.diffItemsJson ?? [];
          return (
            <div className="flex flex-col gap-2" key={key}>
              {index > 0 ? <Divider /> : null}
              <div className="flex items-center justify-between gap-3">
                <Text>{label}</Text>
                <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
              </div>
              {audit ? (
                <>
                  {diffs.map((item) => (
                    <Text key={item.field} size="label" tone="muted">
                      {item.field}：本店「{item.expected}」，平台「{item.observed}」
                    </Text>
                  ))}
                  {copy ? <Text size="label" tone="muted">{copy}</Text> : null}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="text"
                      size="sm"
                      onClick={() =>
                        void navigator.clipboard
                          .writeText(copy)
                          .then(() => toast.success('已复制修改文案'))
                          .catch(() => toast.error('请手动复制'))
                      }
                    >
                      复制修改文案
                    </Button>
                    {edit && audit.auditStatus !== 'CONSISTENT' ? (
                      <Button variant="text" size="sm" disabled={busy} onClick={() => onResolve(audit.id)}>
                        我已按文案改好
                      </Button>
                    ) : null}
                  </div>
                </>
              ) : null}
            </div>
          );
        })}
      </div>
    </Surface>
  );
}
