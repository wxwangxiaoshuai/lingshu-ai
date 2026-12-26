import { Button, Divider, Heading, StatusBadge, Surface, Text, toast } from '@lingshu/ui';
import {
  GEO_POI_PLATFORM_LABELS as platforms,
  type GeoPoiAuditItemDto,
  type GeoPoiPlatform,
  type MapPoiRadarSnapshotDto,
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
  latestSnapshot,
  storeId,
  edit,
  busy,
  onRun,
  onResolve,
  onCreateViralVideo,
}: {
  audits: GeoPoiAuditItemDto[];
  latestSnapshot?: MapPoiRadarSnapshotDto | null;
  storeId?: string;
  edit: boolean;
  busy: boolean;
  onRun: () => void;
  onResolve: (auditId: string) => void;
  onCreateViralVideo?: (compName: string, counterAngle: string) => void;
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
        {latestSnapshot && latestSnapshot.competitors.length > 0 ? (
          <>
            <Divider />
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Heading level={3} size="section">
                  周边 {(latestSnapshot.actualRadiusMeters / 1000).toFixed(0)} 公里商圈竞品雷达摘要
                </Heading>
                <div className="flex items-center gap-2">
                  <StatusBadge tone={latestSnapshot.healthScore >= 80 ? 'green' : 'orange'}>
                    POI 健康分 {latestSnapshot.healthScore}
                  </StatusBadge>
                  {latestSnapshot.desktopEnhanced ? (
                    <StatusBadge tone="green">桌面端已核验</StatusBadge>
                  ) : null}
                </div>
              </div>
              {latestSnapshot.competitors.slice(0, 3).map((comp, idx) => (
                <div key={`${comp.name}_${idx}`} className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-2">
                    <Text size="body">{comp.name}</Text>
                    <Text size="label" tone="muted">
                      {(comp.distanceMeters / 1000).toFixed(1)}km
                      {comp.rating !== null ? ` · ${comp.rating.toFixed(1)}分` : ''}
                    </Text>
                  </div>
                  {!comp.locked && comp.painPoints[0] ? (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Text size="label" tone="muted">
                        痛点：{comp.painPoints[0].weakness} → 反杀：{comp.painPoints[0].counterAngle}
                      </Text>
                      <Button
                        variant="text"
                        size="sm"
                        onClick={() => {
                          const angle = comp.painPoints[0]!.counterAngle;
                          if (onCreateViralVideo) {
                            onCreateViralVideo(comp.name, angle);
                          } else if (typeof window !== 'undefined') {
                            window.location.assign('/workbench');
                          }
                        }}
                      >
                        按痛点拍条追爆视频
                      </Button>
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          </>
        ) : null}
      </div>
    </Surface>
  );
}
