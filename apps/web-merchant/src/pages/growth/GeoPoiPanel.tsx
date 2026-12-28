import { CheckCircle2, Copy, MapPin, RefreshCw, Video } from 'lucide-react';
import { Button, Heading, Icon, StatusBadge, Surface, Text, toast } from '@lingshu/ui';
import {
  GEO_POI_PLATFORM_LABELS as platforms,
  type GeoPoiAuditItemDto,
  type GeoPoiPlatform,
  type MapPoiRadarSnapshotDto,
} from '@lingshu/shared';
import { displayPoiCopy } from './geo-page-helpers';

function statusView(audit: GeoPoiAuditItemDto | undefined) {
  if (!audit) return { tone: 'gray' as const, label: '未核对' };
  if (audit.auditStatus === 'CONSISTENT') return { tone: 'green' as const, label: '已一致' };
  if (audit.auditStatus === 'MISMATCH') return { tone: 'orange' as const, label: '信息写错了' };
  return { tone: 'orange' as const, label: '还没收录' };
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
  readonly audits: GeoPoiAuditItemDto[];
  readonly latestSnapshot?: MapPoiRadarSnapshotDto | null;
  readonly storeId?: string;
  readonly edit: boolean;
  readonly busy: boolean;
  readonly onRun: () => void;
  readonly onResolve: (auditId: string) => void;
  readonly onCreateViralVideo?: (compName: string, weakness: string, counterAngle: string) => void;
}) {
  const radiusKm = latestSnapshot ? (latestSnapshot.actualRadiusMeters / 1000).toFixed(0) : '3';

  return (
    <div className="flex flex-col gap-5">
      <Surface tone="plain" border="hairline" radius="lg" padding="lg">
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-1">
              <Heading level={2} size="section">4 大平台门店信息核对</Heading>
              <Text size="label" tone="muted">
                对照高德地图、百度地图、大众点评与抖音门店的地址、电话和营业时间，改齐后能减少 AI 搜店抓错信息。
              </Text>
            </div>
            {edit ? (
              <Button variant="secondary" disabled={busy || !storeId} onClick={onRun}>
                <RefreshCw aria-hidden="true" />
                {busy ? '核对中…' : '重新核对一次'}
              </Button>
            ) : null}
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {Object.entries(platforms).map(([key, label]) => {
              const audit = (audits ?? []).find((item) => item.platform === (key as GeoPoiPlatform));
              const status = statusView(audit);
              const copy = displayPoiCopy(audit?.fixCopyPack);
              const diffs = audit?.diffItemsJson ?? [];
              const consistent = audit?.auditStatus === 'CONSISTENT';

              return (
                <Surface
                  key={key}
                  tone={consistent ? 'plain' : audit ? 'warning' : 'subtle'}
                  border="hairline"
                  radius="lg"
                  padding="md"
                  className="flex flex-col gap-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="inline-flex items-center gap-2">
                      <Icon tone={consistent ? 'success' : audit ? 'warning' : 'muted'}>
                        <MapPin aria-hidden="true" />
                      </Icon>
                      <Text weight="semibold">{label}</Text>
                    </div>
                    <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
                  </div>

                  {!audit ? (
                    <Text size="body" tone="muted">尚未核对该平台，点击右上角「重新核对一次」自动对比门店信息。</Text>
                  ) : consistent ? (
                    <div className="flex items-center gap-1.5">
                      <Icon tone="success">
                        <CheckCircle2 aria-hidden="true" />
                      </Icon>
                      <Text size="body" tone="success">平台上的名称、地址、电话与本店一致，无需修改。</Text>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2">
                      {diffs.length > 0 ? (
                        <div className="flex flex-col gap-1.5">
                          {diffs.map((item) => (
                            <Surface key={item.field} tone="plain" radius="md" border="hairline" padding="sm" className="flex flex-col gap-1">
                              <Text size="label" weight="semibold">{item.field}</Text>
                              <Text size="label" tone="success">本店标准：{item.expected}</Text>
                              <Text size="label" tone="danger">平台上写的是：{item.observed || '未填写'}</Text>
                            </Surface>
                          ))}
                        </div>
                      ) : copy ? (
                        <Text size="label" tone="muted">{copy}</Text>
                      ) : null}
                    </div>
                  )}

                  {audit ? (
                    <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
                      {copy ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() =>
                            void navigator.clipboard
                              .writeText(copy)
                              .then(() => toast.success('已复制修改内容'))
                              .catch(() => toast.error('复制失败，请手动复制'))
                          }
                        >
                          <Copy aria-hidden="true" />
                          复制修改内容
                        </Button>
                      ) : null}
                      {edit && !consistent ? (
                        <Button variant="primary" size="sm" disabled={busy} onClick={() => onResolve(audit.id)}>
                          我已经改好了
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </Surface>
              );
            })}
          </div>
        </div>
      </Surface>

      {latestSnapshot && latestSnapshot.competitors.length > 0 ? (
        <Surface tone="plain" border="hairline" radius="lg" padding="lg">
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-col gap-1">
                <Heading level={3} size="section">
                  看看周边 {radiusKm} 公里同行，顾客都在吐槽什么
                </Heading>
                <Text size="label" tone="muted">
                  直接借周边同行的顾客槽点拍一条门店短视频，最容易打动附近想换店的顾客。
                </Text>
              </div>
              <div className="flex items-center gap-2">
                <StatusBadge tone={latestSnapshot.healthScore >= 80 ? 'green' : 'orange'}>
                  地图信息健康分 {latestSnapshot.healthScore}
                </StatusBadge>
                {latestSnapshot.desktopEnhanced ? (
                  <StatusBadge tone="green">电脑助手已核验</StatusBadge>
                ) : null}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              {latestSnapshot.competitors.slice(0, 3).map((comp, idx) => {
                const pain = !comp.locked ? comp.painPoints[0] : undefined;
                return (
                  <Surface
                    key={`${comp.name}_${idx}`}
                    tone="subtle"
                    border="hairline"
                    radius="lg"
                    padding="md"
                    className="flex flex-col gap-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <Text weight="semibold">{comp.name}</Text>
                      <Text size="label" tone="muted" mono>
                        {(comp.distanceMeters / 1000).toFixed(1)}km
                        {comp.rating !== null ? ` · ${comp.rating.toFixed(1)}分` : ''}
                      </Text>
                    </div>
                    {pain ? (
                      <>
                        <div className="flex flex-col gap-1">
                          <Text size="label" tone="danger" weight="medium">顾客常吐槽</Text>
                          <Text size="body">{pain.weakness}</Text>
                        </div>
                        <div className="flex flex-col gap-1">
                          <Text size="label" tone="brand" weight="medium">咱们主打</Text>
                          <Text size="body">{pain.counterAngle}</Text>
                        </div>
                        <div className="mt-auto pt-1">
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => onCreateViralVideo?.(comp.name, pain.weakness, pain.counterAngle)}
                          >
                            <Video aria-hidden="true" />
                            按这个卖点拍条短视频 →
                          </Button>
                        </div>
                      </>
                    ) : (
                      <Text size="label" tone="muted">升级套餐可查看该同行的顾客吐槽详情与主打建议。</Text>
                    )}
                  </Surface>
                );
              })}
            </div>
          </div>
        </Surface>
      ) : null}
    </div>
  );
}
