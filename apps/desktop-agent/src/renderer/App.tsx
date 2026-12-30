import { useEffect, useRef, useState, type DragEvent } from 'react';
import type { OverlengthVideoDecision, PreprocessPreferences } from '@lingshu/shared';
import {
  AlertDialog, BrandLogo, Button, DesktopIdentity, DesktopRunState, DesktopWorkspace, InlineCallout,
  Surface, Tag, Text,
} from '@lingshu/ui';
import type { DesktopStateSnapshot, FolderStageOnePreview } from '../preload/types.js';
import { DesktopAccounts } from './DesktopAccounts.js';
import { DesktopAssetDropPane } from './DesktopAssetDropPane.js';
import { DesktopFirstSyncModal } from './DesktopFirstSyncModal.js';
import { DesktopPairing } from './DesktopPairing.js';
import { DesktopPendingDecisionModal } from './DesktopPendingDecisionModal.js';
import { DesktopCapacity, DesktopSyncQueuePane } from './DesktopSyncQueuePane.js';
import { formatDesktopError } from './format-error.js';

export interface LingshuDesktopBridge {
  getState(): Promise<DesktopStateSnapshot>;
  pairClaim(input: { code: string; deviceName?: string }): Promise<{ claimTicket: string; claimFingerprint: string }>;
  pairPoll(claimTicket: string): Promise<{ status: string }>;
  setPaused(paused: boolean): Promise<{ paused: boolean }>;
  createSlot(input: { platform: string; accountLabel: string; purpose?: string; storeId?: string | null }): Promise<unknown>;
  deleteSlot(slotId: string): Promise<{ ok: boolean }>;
  openSlot(slotId: string): Promise<{ ok: boolean }>;
  resolveTakeover(input: { executionId: string; decision: 'RESUMED' | 'ABORTED' }): Promise<{ ok: boolean }>;
  onStateChanged(listener: (state: DesktopStateSnapshot) => void): () => void;
  getDroppedFilePaths?(files: readonly File[]): string[];
  dropFiles?(filePaths: readonly string[]): Promise<{ ok: boolean; copiedCount: number; skippedCount: number }>;
  createDefaultDropBox?(input?: { storeId?: string | null; scope?: 'BRAND_SHARED' | 'STORE_ONLY' }): Promise<{ ok: boolean }>;
  pickAndPreviewFolder?(): Promise<{ cancelled: boolean; preview?: FolderStageOnePreview; error?: string }>;
  bindFolderAndSync?(input: {
    realPath: string;
    displayName: string;
    locationHint: string;
    scope: 'BRAND_SHARED' | 'STORE_ONLY';
    storeId: string | null;
    autoWatchEnabled: boolean;
    onlyRecent30d: boolean;
    understandMode: 'LATEST_20' | 'ALL' | 'STORED_ONLY';
    preprocessPrefs?: Partial<PreprocessPreferences>;
  }): Promise<{ ok: boolean }>;
  updateFolder?(input: { folderId: string; autoWatchEnabled?: boolean; isDefaultDropBox?: boolean }): Promise<{ ok: boolean }>;
  removeFolder?(folderId: string): Promise<{ ok: boolean }>;
  syncFolderNow?(folderId: string): Promise<{ ok: boolean }>;
  cancelSync?(): Promise<{ ok: boolean }>;
  openFolderInExplorer?(folderId: string): Promise<{ ok: boolean }>;
  rebuildMissingFolder?(folderId: string): Promise<{ ok: boolean }>;
  setPreprocessPrefs?(patch: Partial<PreprocessPreferences>): Promise<{ ok: boolean; prefs: PreprocessPreferences }>;
  resolvePendingVideos?(decisions: ReadonlyArray<{ id: string; decision: OverlengthVideoDecision }>): Promise<{ ok: boolean }>;
  resolvePendingImages?(decision: 'ENABLE_AND_SYNC' | 'KEEP_ORIGINAL_SKIP'): Promise<{ ok: boolean }>;
  retryPreprocessBin?(): Promise<{ ok: boolean }>;
}

type ScreenProps = { state: DesktopStateSnapshot; bridge: LingshuDesktopBridge };
type Command = Promise<{ ok?: boolean; paused?: boolean }> | undefined;

/** 单条处理后若仍有剩余待确认视频或待确认图片，保持弹窗打开以便继续处理（C-04） */
export function shouldClosePendingModalAfterVideoResolve(
  resolvedCount: number,
  totalVideos: number,
  totalImages: number,
): boolean {
  return resolvedCount >= totalVideos && totalImages === 0;
}

export function DesktopTrayApp() {
  const bridge = (globalThis as { lingshuDesktop?: LingshuDesktopBridge }).lingshuDesktop;
  const [state, setState] = useState<DesktopStateSnapshot>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!bridge) return;
    let current = true;
    // 首次读取可能晚于状态推送返回，不让旧快照盖住最新状态。
    const unsubscribe = bridge.onStateChanged(next => { current = false; setState(next); });
    void bridge.getState().then(next => {
      if (current) setState(next);
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; unsubscribe(); };
  }, [bridge]);

  if (!bridge || !state) return <main className="flex h-screen flex-col items-center justify-center gap-4">
    <BrandLogo />
    {!bridge || failed ? <>
      <Text role="alert" size="body">无法连接桌面执行端，请重新加载。</Text>
      <Button variant="primary" onClick={() => window.location.reload()}>重新加载</Button>
    </> : <Text size="body" tone="muted" role="status">正在读取设备信息…</Text>}
  </main>;
  return state.paired ? <DesktopConsole {...{ bridge, state }} />
    : <DesktopPairing bridge={bridge} device={state.defaultDeviceName} />;
}

function useDesktopActions({ bridge, state }: ScreenProps) {
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [preview, setPreview] = useState<FolderStageOnePreview>();
  const [pendingModalOpen, setPendingModalOpen] = useState(false);
  const [tab, setTab] = useState<'assets' | 'accounts'>('assets');
  const prevPendingCountRef = useRef(0);

  const pendingVideos = state.pendingDecisions?.videos ?? [];
  const pendingImages = state.pendingDecisions?.images ?? [];
  const pendingTotal = pendingVideos.length + pendingImages.length;

  useEffect(() => {
    if (pendingTotal > prevPendingCountRef.current && pendingTotal > 0 && !preview) {
      setPendingModalOpen(true);
    }
    if (pendingTotal === 0) {
      setPendingModalOpen(false);
    }
    prevPendingCountRef.current = pendingTotal;
  }, [pendingTotal, preview]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 3000);
    return () => clearTimeout(timer);
  }, [notice]);

  async function run(action: Command, kind = 'command') {
    setPending(kind);
    setError('');
    setNotice('');
    try {
      if (!action || (await action).ok === false) {
        setError('操作未完成，请检查当前任务状态后重试。');
        return false;
      }
      return true;
    } catch (err) {
      setError(formatDesktopError(err, '操作失败，请稍后重试。'));
      return false;
    } finally {
      setPending('');
    }
  }

  const pick = () => run(bridge.pickAndPreviewFolder?.().then(result => {
    if (result.error) throw new Error(result.error);
    if (!result.cancelled && result.preview) setPreview(result.preview);
    return { ok: true };
  }), 'pick');

  function deliver(files: File[]) {
    if (!files.length || pending || preview || pendingModalOpen || !state.connected) return;
    setTab('assets');
    void run(deliverFiles(bridge, files, setNotice), 'upload');
  }

  return {
    tab,
    setTab,
    pending,
    error,
    notice,
    run,
    pick,
    deliver,
    preview,
    setPreview,
    setError,
    pendingModalOpen,
    setPendingModalOpen,
    pendingTotal,
  };
}
type Actions = ReturnType<typeof useDesktopActions>;

async function deliverFiles(bridge: LingshuDesktopBridge, files: File[], report: (message: string) => void) {
  const paths = bridge.getDroppedFilePaths?.(files);
  if (!paths?.length || !bridge.dropFiles) throw new Error('无法读取本机文件，请重新选择。');
  const result = await bridge.dropFiles(paths);
  const { copiedCount, skippedCount } = result;
  if (result.ok) report(copiedCount
    ? `已投递 ${copiedCount} 份素材${skippedCount ? `，跳过 ${skippedCount} 份` : ''}。`
    : '文件已存在或格式不支持，请选择其他图片、视频或音频。');
  return result;
}

function TaskList({ bridge, state, actions }: ScreenProps & { actions: Actions }) {
  const [abort, setAbort] = useState<string>();
  const opener = useRef<HTMLButtonElement>(null);
  const disabled = !!actions.pending;
  return <>
    {!state.connected && <InlineCallout tone="warn">连接已断开，请检查网络。恢复后将自动重连。</InlineCallout>}
    {actions.error && !actions.preview && <InlineCallout tone="error">{actions.error}</InlineCallout>}
    {actions.notice && <InlineCallout tone="info">{actions.notice}</InlineCallout>}
    {state.activeExecutions.map(task => {
      const verify = task.status === 'NEED_HUMAN';
      const executionId = task.executionId;
      return <Surface key={executionId} radius="md" tone={verify ? 'warning' : 'subtle'} padding="sm"
        className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1" role="status">
          <div className="flex items-center gap-2">
            <Tag tone={verify ? 'orange' : 'blue'} className="shrink-0">{verify ? '需人工验证' : '执行中'}</Tag>
            <Text truncate weight="medium" title={task.taskTitle}>{task.taskTitle}</Text>
          </div>
          <Text as="p" size="label" tone="muted">{task.humanHint || task.stepLabel}</Text>
        </div>
        {verify && <div className="flex items-center gap-1">
          <Button size="sm" variant="primary" disabled={disabled}
            onClick={() => void actions.run(bridge.resolveTakeover({ executionId, decision: 'RESUMED' }))}>
            验证完成，继续
          </Button>
          <Button size="sm" variant="text" disabled={disabled} onClick={e => { opener.current = e.currentTarget; setAbort(executionId); }}>放弃</Button>
        </div>}
      </Surface>;
    })}
    <AlertDialog returnFocusRef={opener} open={!!abort} onOpenChange={open => { if (!open) setAbort(undefined); }} title="放弃当前任务？"
      description="放弃后，本次任务将停止执行。" tone="danger" confirmLabel="放弃任务" onConfirm={() => {
        if (abort) void actions.run(bridge.resolveTakeover({ executionId: abort, decision: 'ABORTED' }));
        setAbort(undefined);
      }} />
  </>;
}

function Assets({ state, bridge, actions }: ScreenProps & { actions: Actions }) {
  const { run, preview, setPreview, pending } = actions;
  const storeId = state.deviceStoreId ?? (state.stores.length === 1 ? state.stores[0]?.id : null);
  return <>
    <DesktopAssetDropPane state={state} busy={!!pending} uploading={pending === 'upload'}
      onPickFiles={actions.deliver} onPickFolder={actions.pick}
      onCreateDefaultDropBox={() => void run(bridge.createDefaultDropBox?.({
        scope: storeId ? 'STORE_ONLY' : 'BRAND_SHARED', storeId,
      }))}
      onSyncFolder={id => void run(bridge.syncFolderNow?.(id))}
      onOpenFolder={id => void run(bridge.openFolderInExplorer?.(id))}
      onToggleAutoWatch={folder => void run(bridge.updateFolder?.({
        folderId: folder.folderId, autoWatchEnabled: !folder.autoWatchEnabled,
      }))}
      onRebuildFolder={id => void run(bridge.rebuildMissingFolder?.(id))}
      onRemoveFolder={folder => void run(bridge.removeFolder?.(folder.folderId))}
      onChangePreprocessPrefs={patch => void run(bridge.setPreprocessPrefs?.(patch), 'prefs')}
      onRetryPreprocessBin={() => void run(bridge.retryPreprocessBin?.(), 'bin')} />
    {preview && <DesktopFirstSyncModal preview={preview} stores={state.stores} deviceStoreId={state.deviceStoreId}
      allowAutoWatch={state.syncEntitlements?.allowAutoWatch ?? false}
      initialPreprocessPrefs={state.preprocessPrefs ?? { compressVideo: true, compressImage: false }}
      submitting={pending === 'bind'}
      connected={state.connected} error={actions.error} onClose={() => { actions.setError(''); setPreview(undefined); }}
      onConfirm={opts => {
        const { displayName, locationHint, realPath } = preview;
        void run(bridge.bindFolderAndSync?.({ realPath, displayName, locationHint, ...opts }), 'bind')
          .then(ok => { if (ok) setPreview(undefined); });
      }} />}
  </>;
}

function DesktopConsole(props: ScreenProps) {
  const { state, bridge } = props;
  const actions = useDesktopActions(props);
  const [dragging, setDragging] = useState(false);
  const { run, pending } = actions;
  function inWindow(event: DragEvent<HTMLDivElement>) {
    return event.target instanceof Node && event.currentTarget.contains(event.target);
  }
  function dragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    if (!event.dataTransfer.types.includes('Files')) return;
    // 弹窗通过 Portal 渲染。阻止拖入弹窗触发后台投递，避免切页丢失正在编辑的表单（F-10）。
    const allowed = state.connected && !pending && !actions.preview && !actions.pendingModalOpen && inWindow(event);
    event.dataTransfer.dropEffect = allowed ? 'copy' : 'none';
    setDragging(allowed);
  }
  return <div className="h-screen" onDragOver={dragOver}
    onDragLeave={event => {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
      setDragging(false);
    }}
    onDrop={event => {
      event.preventDefault();
      setDragging(false);
      if (inWindow(event)) actions.deliver([...event.dataTransfer.files]);
    }}>
    <DesktopWorkspace value={actions.tab} onChange={actions.setTab} dragging={dragging}
      accountCount={state.slots.length} capacity={<DesktopCapacity quota={state.assetQuota} />}
      header={<>
        <DesktopIdentity tenant={state.tenantName || '畅营家'} store={state.storeName || '全店通用'} />
        <DesktopRunState paused={state.paused} connected={state.connected} running={state.activeExecutions.length}
          needsHuman={state.activeExecutions.some(task => task.status === 'NEED_HUMAN')}
          pending={pending === 'pause'} disabled={!!pending} onToggle={() => void run(bridge.setPaused(!state.paused), 'pause')} />
      </>}
      alerts={<TaskList {...props} actions={actions} />}
      assets={<Assets {...props} actions={actions} />}
      accounts={<DesktopAccounts {...props} />}
      queue={<DesktopSyncQueuePane
        queue={state.syncQueue}
        pendingCount={actions.pendingTotal}
        onCancelSync={() => void run(bridge.cancelSync?.())}
        onOpenPendingDecisions={() => actions.setPendingModalOpen(true)}
      />}
    />
    {/* 挂载在工作台顶层，保证在账号管理 Tab 点击底部“处理待确认”同样可打开弹窗（C-04） */}
    <DesktopPendingDecisionModal
      open={actions.pendingModalOpen}
      videos={state.pendingDecisions?.videos ?? []}
      images={state.pendingDecisions?.images ?? []}
      submitting={pending === 'pending-decision'}
      onClose={() => actions.setPendingModalOpen(false)}
      onResolveVideos={decisions => {
        const currentVideos = state.pendingDecisions?.videos ?? [];
        const currentImages = state.pendingDecisions?.images ?? [];
        void run(bridge.resolvePendingVideos?.(decisions), 'pending-decision')
          .then(ok => {
            if (ok && shouldClosePendingModalAfterVideoResolve(decisions.length, currentVideos.length, currentImages.length)) {
              actions.setPendingModalOpen(false);
            }
          });
      }}
      onResolveImages={decision => {
        const currentVideos = state.pendingDecisions?.videos ?? [];
        void run(bridge.resolvePendingImages?.(decision), 'pending-decision')
          .then(ok => {
            if (ok && currentVideos.length === 0) actions.setPendingModalOpen(false);
          });
      }}
    />
  </div>;
}
