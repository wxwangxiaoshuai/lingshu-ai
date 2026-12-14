import { useEffect, useState } from 'react';
import {
  Divider,
  EmptyState,
  InlineCallout,
  Modal,
  Skeleton,
  StatusBadge,
  Surface,
  Tag,
  Text,
  VersionDiffTable,
} from '@lingshu/ui';
import { adminBillingApi } from '../../api/billing-api';
import { CATALOG_STATUS_META, formatAdminDateTime } from './billing-labels';
import { buildVersionDiffRows, extractSnapshotFields } from './version-snapshot-helpers';

export interface VersionRecordItem {
  readonly id: string;
  readonly version: number;
  readonly changeNote: string;
  readonly createdBy: string;
  readonly createdAt: string | Date;
  readonly snapshot: unknown;
}

export interface AdminVersionHistoryDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly targetKind: 'sku' | 'meter';
  readonly targetKey: string | null;
  readonly targetTitle?: string;
}

/** 管理端不可变历史版本快照弹窗（对齐原型 opsDialog.wide + VersionDiffTable，FR-11） */
export function AdminVersionHistoryDrawer(props: AdminVersionHistoryDrawerProps) {
  const [items, setItems] = useState<readonly VersionRecordItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!props.open || !props.targetKey) return;
    setLoading(true);
    setError(null);
    let cancelled = false;
    const req =
      props.targetKind === 'sku'
        ? adminBillingApi.listSkuVersions(props.targetKey, 1, 30)
        : adminBillingApi.listMeterVersions(props.targetKey, 1, 30);

    void req
      .then((res) => {
        if (!cancelled) setItems(res.items as readonly VersionRecordItem[]);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : '加载版本历史失败');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [props.open, props.targetKind, props.targetKey]);

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      size="xl"
      title={`版本 · ${props.targetTitle ?? props.targetKey ?? ''}`}
      description="结构化字段前后对照，不暴露底层 JSON 原始快照。"
    >
      {loading ? (
        <div className="space-y-3">
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      ) : error ? (
        <InlineCallout tone="error">{error}</InlineCallout>
      ) : items.length === 0 ? (
        <EmptyState title="暂无版本记录" description="保存新配置后将自动归档版本快照。" />
      ) : (
        <div className="space-y-4">
          {items.map((item, idx) => {
            const parsed = extractSnapshotFields(props.targetKind, item.snapshot);
            const prevItem = items[idx + 1];
            const prevParsed = prevItem
              ? extractSnapshotFields(props.targetKind, prevItem.snapshot)
              : null;
            const diffRows = buildVersionDiffRows(parsed.fields, prevParsed ? prevParsed.fields : null);
            const statusTone =
              parsed.statusKey && parsed.statusKey in CATALOG_STATUS_META
                ? CATALOG_STATUS_META[parsed.statusKey as keyof typeof CATALOG_STATUS_META].tone
                : 'gray';

            return (
              <Surface
                key={item.id}
                tone="plain"
                border="outline"
                radius="lg"
                padding="md"
                className="space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Tag tone={idx === 0 ? 'blue' : 'gray'}>
                      v{item.version}{idx === 0 ? ' · 当前' : ''}
                    </Tag>
                    <Text size="body" weight="semibold">
                      {item.changeNote || '常规配置更新'}
                    </Text>
                  </div>
                  <Text size="label" mono tone="subtle">
                    {formatAdminDateTime(item.createdAt)}
                  </Text>
                </div>

                {prevItem && diffRows.length > 0 ? (
                  <VersionDiffTable
                    fromVersionLabel={`v${prevItem.version}`}
                    toVersionLabel={`v${item.version}`}
                    rows={diffRows}
                    onlyChangedDefault
                  />
                ) : (
                  <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 sm:grid-cols-3">
                    {parsed.fields.map((f) => (
                      <div key={f.key} className="space-y-0.5">
                        <Text as="div" size="label" tone="muted">{f.label}</Text>
                        {f.key === 'status' ? (
                          <StatusBadge tone={statusTone}>{f.value}</StatusBadge>
                        ) : (
                          <Text as="div" size="label" weight="medium" mono={f.mono}>
                            {f.value}
                          </Text>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {parsed.features.length > 0 ? (
                  <div className="space-y-1.5">
                    <Text as="div" size="label" tone="muted">包含 AI 能力</Text>
                    <div className="flex flex-wrap gap-1.5">
                      {parsed.features.map((feat) => (
                        <Tag key={feat} tone="turquoise">{feat}</Tag>
                      ))}
                    </div>
                  </div>
                ) : null}

                <Divider />

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Text size="label" tone="subtle">
                    操作人账号：<Text size="label" mono tone="muted">{item.createdBy}</Text>
                  </Text>
                </div>
              </Surface>
            );
          })}
        </div>
      )}
    </Modal>
  );
}
