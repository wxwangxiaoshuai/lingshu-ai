import type { DesktopAssetSyncCardProps } from '@lingshu/shared';
import { FolderSync, Image as ImageIcon, Film, Volume2 } from 'lucide-react';
import { StatusBadge } from '../tag.js';
import {
  LiquidActionButton,
  LiquidSurfaceFrame,
  type LiquidSurfaceState,
} from './liquid-action-button.js';

export interface DesktopAssetSyncCardRenderProps extends DesktopAssetSyncCardProps {
  readonly readonlyMode?: boolean;
  readonly surfaceState?: LiquidSurfaceState;
}

const STATE_BADGE: Readonly<
  Record<DesktopAssetSyncCardProps['state'], { readonly label: string; readonly tone: 'blue' | 'green' | 'orange' | 'red' }>
> = {
  SYNCING: { label: '同步中', tone: 'blue' },
  COMPLETED: { label: '同步完成', tone: 'green' },
  PARTIAL_BLOCKED: { label: '部分拦截', tone: 'orange' },
  OFFLINE_GUIDANCE: { label: '待连接桌面端', tone: 'orange' },
  FAILED: { label: '同步失败', tone: 'red' },
};

const LIGHT_BADGE: Readonly<Record<'UNCHECKED' | 'PASS' | 'WARNING' | 'BLOCKED', { readonly label: string; readonly tone: 'gray' | 'green' | 'orange' | 'red' }>> = {
  UNCHECKED: { label: '待体检', tone: 'gray' },
  PASS: { label: '合规可用', tone: 'green' },
  WARNING: { label: '建议复核', tone: 'orange' },
  BLOCKED: { label: '合规拦截', tone: 'red' },
};

/** 922 桌面素材同步工作台 A2UI 业务卡（严格收口五类动作与单卡单态单操作栏） */
export function DesktopAssetSyncCard({
  batchId,
  state,
  deviceName,
  folderName,
  folderId,
  stats,
  previewAssets = [],
  passAssetIds = [],
  summaryZh,
  guidanceActionPath,
  readonlyMode = false,
  surfaceState,
}: DesktopAssetSyncCardRenderProps) {
  if (surfaceState === 'skeleton' || surfaceState === 'streaming') {
    return <LiquidSurfaceFrame state={surfaceState} title="桌面素材同步" />;
  }

  const badge = STATE_BADGE[state];
  const titleText = folderName ? `桌面素材同步 · ${folderName}` : '桌面素材同步';

  const footerActions = readonlyMode ? undefined : (
    <>
      {(state === 'COMPLETED' || state === 'PARTIAL_BLOCKED') && (
        <>
          <LiquidActionButton
            label="前往素材库查看"
            variant={passAssetIds.length > 0 ? 'secondary' : 'primary'}
            action={{
              kind: 'INSPECT_NAV',
              target: { routePath: '/assets?source=DESKTOP_SYNC' },
            }}
          />
          {passAssetIds.length > 0 ? (
            <LiquidActionButton
              label="用这批新图写追爆"
              variant="primary"
              action={{
                kind: 'AGENT_CONTINUE',
                actionName: 'assets.create_viral_from_sync',
                readableIntent: '用这批刚同步并通过体检的实拍素材生成同城追爆内容',
                formValues: { syncedAssetIds: passAssetIds },
              }}
            />
          ) : null}
        </>
      )}
      {state === 'OFFLINE_GUIDANCE' ? (
        <LiquidActionButton
          label="查看桌面端绑定与授权"
          variant="primary"
          action={{
            kind: 'INSPECT_NAV',
            target: { routePath: guidanceActionPath ?? '/settings/desktop' },
          }}
        />
      ) : null}
      {state === 'FAILED' ? (
        <LiquidActionButton
          label="重新触发同步"
          variant="primary"
          action={{
            kind: 'DIRECT_API',
            handlerKey: 'desktop.trigger_folder_sync',
            payload: folderId ? { folderId } : {},
            idempotencyKey: batchId ? `retry_${batchId}` : undefined,
          }}
        />
      ) : null}
    </>
  );

  return (
    <LiquidSurfaceFrame
      state="interactive"
      title={titleText}
      headerExtra={<StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>}
      footerActions={state === 'SYNCING' ? undefined : footerActions}
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-label text-content-muted">
          <FolderSync className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
          <span>{deviceName ? `来源设备：${deviceName}` : '灵枢桌面助手'}</span>
          {folderName ? <span>· 目录：{folderName}</span> : null}
        </div>

        <p className="text-body text-content leading-relaxed">{summaryZh}</p>

        {stats ? (
          <div className="grid grid-cols-2 gap-3 border-y border-hairline py-2.5 sm:grid-cols-4">
            <div>
              <p className="text-label text-content-muted">新入库</p>
              <p className="mt-0.5 font-mono tabular-nums text-section font-semibold text-content">{stats.uploaded}</p>
            </div>
            <div>
              <p className="text-label text-content-muted">已去重跳过</p>
              <p className="mt-0.5 font-mono tabular-nums text-section font-semibold text-content">{stats.dedupSkipped}</p>
            </div>
            <div>
              <p className="text-label text-content-muted">空间拦截</p>
              <p className="mt-0.5 font-mono tabular-nums text-section font-semibold text-content">{stats.quotaBlocked}</p>
            </div>
            <div>
              <p className="text-label text-content-muted">合规拦截</p>
              <p className="mt-0.5 font-mono tabular-nums text-section font-semibold text-content">{stats.complianceBlocked}</p>
            </div>
          </div>
        ) : null}

        {previewAssets.length > 0 ? (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {previewAssets.slice(0, 6).map((item) => {
              const lightMeta = LIGHT_BADGE[item.light];
              return (
                <div
                  key={item.assetId}
                  className="flex items-center justify-between gap-2 rounded-control border border-hairline bg-surface-primary px-2.5 py-2"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {item.mediaType === 'VIDEO' ? (
                      <Film className="h-4 w-4 shrink-0 text-content-muted" aria-hidden="true" />
                    ) : item.mediaType === 'AUDIO' ? (
                      <Volume2 className="h-4 w-4 shrink-0 text-content-muted" aria-hidden="true" />
                    ) : (
                      <ImageIcon className="h-4 w-4 shrink-0 text-content-muted" aria-hidden="true" />
                    )}
                    <span className="truncate text-label text-content">{item.title}</span>
                  </div>
                  <StatusBadge tone={lightMeta.tone}>{lightMeta.label}</StatusBadge>
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    </LiquidSurfaceFrame>
  );
}
