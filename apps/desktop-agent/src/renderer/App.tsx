import { useEffect, useState, type ChangeEvent, type DragEvent } from 'react';
import {
  AlertDialog,
  BrandMark,
  Button,
  Card,
  DesktopIdentity,
  DesktopPrivacy,
  DesktopRunState,
  Heading,
  InlineCallout,
  SegmentedControl,
  StatusBadge,
  Surface,
  Text,
  TextInput,
} from '@lingshu/ui';
import type {
  DesktopAssetFolderSnapshot,
  DesktopStateSnapshot,
  FolderStageOnePreview,
} from '../preload/types.js';
import { DesktopAccounts } from './DesktopAccounts.js';
import { DesktopAssetDropPane } from './DesktopAssetDropPane.js';
import { DesktopFirstSyncModal } from './DesktopFirstSyncModal.js';
import { DesktopSyncQueuePane } from './DesktopSyncQueuePane.js';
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
  }): Promise<{ ok: boolean }>;
  updateFolder?(input: { folderId: string; autoWatchEnabled?: boolean; isDefaultDropBox?: boolean }): Promise<{ ok: boolean }>;
  removeFolder?(folderId: string): Promise<{ ok: boolean }>;
  syncFolderNow?(folderId: string): Promise<{ ok: boolean }>;
  cancelSync?(): Promise<{ ok: boolean }>;
  openFolderInExplorer?(folderId: string): Promise<{ ok: boolean }>;
  rebuildMissingFolder?(folderId: string): Promise<{ ok: boolean }>;
}

function getBridge(): LingshuDesktopBridge | undefined {
  return (globalThis as { lingshuDesktop?: LingshuDesktopBridge }).lingshuDesktop;
}

/**
 * 灵枢桌面助手 780×560 顶部双段 Tab 控制台（素材投递 ｜ 平台账号 + 全局按需接管条 + 全窗拖拽穿透）
 */
export function DesktopTrayApp() {
  const [state, setState] = useState<DesktopStateSnapshot | null>(null);
  const [activeTab, setActiveTab] = useState<'assets' | 'accounts'>('assets');
  const [pending, setPending] = useState(false);
  const [abort, setAbort] = useState<string | null>(null);
  const [removeFolderTarget, setRemoveFolderTarget] = useState<DesktopAssetFolderSnapshot | null>(null);
  const [dragging, setDragging] = useState(false);
  const [previewModal, setPreviewModal] = useState<FolderStageOnePreview | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [pairCode, setPairCode] = useState('');
  const [deviceName, setDeviceName] = useState('');
  const [waitingTicket, setWaitingTicket] = useState<string | null>(null);
  const [claimFingerprint, setClaimFingerprint] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submittingPair, setSubmittingPair] = useState(false);

  const run = async (action: Promise<{ ok?: boolean; paused?: boolean }> | undefined, fallbackErr = '操作失败，请稍后重试') => {
    setPending(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      if (!action || (await action).ok === false) setErrorMsg('操作未完成，请检查当前任务状态');
    } catch (err) {
      setErrorMsg(formatDesktopError(err, fallbackErr));
    } finally {
      setPending(false);
    }
  };

  useEffect(() => {
    const bridge = getBridge();
    if (!bridge) return;
    void bridge.getState().then(setState);
    return bridge.onStateChanged(setState);
  }, []);

  useEffect(() => {
    const bridge = getBridge();
    if (!bridge || !waitingTicket) return;
    const timer = setInterval(async () => {
      try {
        const res = await bridge.pairPoll(waitingTicket);
        if (res.status === 'CONFIRMED' || res.status === 'EXPIRED') {
          if (res.status === 'EXPIRED') setErrorMsg('配对码已过期，请在网页重新获取');
          setWaitingTicket(null);
          setClaimFingerprint(null);
        }
      } catch {
        setErrorMsg('无法确认配对状态，请检查网络后重试');
        setWaitingTicket(null);
      }
    }, 2_000);
    return () => clearInterval(timer);
  }, [waitingTicket]);

  const handlePairSubmit = async () => {
    const bridge = getBridge();
    if (!bridge) {
      setErrorMsg('桌面端通信桥接未就绪，请重启桌面端后重试');
      return;
    }
    setErrorMsg(null);
    setSubmittingPair(true);
    try {
      const res = await bridge.pairClaim({ code: pairCode.trim(), deviceName: deviceName.trim() || undefined });
      setWaitingTicket(res.claimTicket);
      setClaimFingerprint(res.claimFingerprint);
    } catch (err) {
      setErrorMsg(formatDesktopError(err, '配对失败，请检查配对码后重试'));
    } finally {
      setSubmittingPair(false);
    }
  };

  const handleDrop = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const bridge = getBridge();
    if (!bridge?.getDroppedFilePaths || !bridge?.dropFiles || !state?.paired) return;
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length === 0) return;
    const paths = bridge.getDroppedFilePaths(files);
    if (paths.length === 0) return;
    setPending(true);
    setErrorMsg(null);
    try {
      const res = await bridge.dropFiles(paths);
      setActiveTab('assets');
      setNoticeMsg(
        res.copiedCount > 0
          ? `已投递 ${res.copiedCount} 份实拍进入同步队列${res.skippedCount > 0 ? `（跳过 ${res.skippedCount} 份重复或非媒体文件）` : ''}`
          : '拖入的文件已存在或非支持的图片/音视频格式',
      );
    } catch (err) {
      setErrorMsg(formatDesktopError(err, '拖拽投递失败，请稍后重试'));
    } finally {
      setPending(false);
    }
  };

  const handlePickFolder = async () => {
    const bridge = getBridge();
    if (!bridge?.pickAndPreviewFolder) return;
    setErrorMsg(null);
    const res = await bridge.pickAndPreviewFolder();
    if (res.cancelled) return;
    if (res.error) {
      setErrorMsg(res.error);
      return;
    }
    if (res.preview) setPreviewModal(res.preview);
  };

  if (!state || !state.paired) {
    return (
      <Surface className="flex min-h-screen flex-col justify-between">
        <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 px-6 py-8">
          <div className="flex flex-col items-center gap-3 text-center">
            <BrandMark size={40} />
            <div className="space-y-1">
              <Heading level={1} size="section">连接企业</Heading>
              <Text as="p" size="label" tone="muted">
                在企业设置 → 桌面执行端，点击「绑定新电脑」
              </Text>
            </div>
          </div>

          <div className="flex flex-col gap-3">
            <label className="block space-y-1.5">
              <Text size="label" weight="medium">6 位配对码</Text>
              <TextInput
                id="pairCode"
                name="pairCode"
                aria-label="6 位配对码"
                inputMode="numeric"
                spellCheck={false}
                value={pairCode}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setPairCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="请输入 6 位数字配对码…"
                disabled={!!waitingTicket || submittingPair}
                autoComplete="one-time-code"
              />
            </label>

            <label className="block space-y-1.5">
              <Text size="label" weight="medium">电脑名称（选填）</Text>
              <TextInput
                id="deviceName"
                name="deviceName"
                disabled={!!waitingTicket || submittingPair}
                aria-label="电脑名称（选填）"
                value={deviceName}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setDeviceName(e.target.value)}
                placeholder={state?.defaultDeviceName ? `留空将默认使用「${state.defaultDeviceName}」` : '留空将默认使用当前电脑名称'}
                autoComplete="off"
              />
            </label>

            {errorMsg ? (
              <InlineCallout tone="warn">
                <Text size="label" role="alert">{errorMsg}</Text>
              </InlineCallout>
            ) : null}

            {waitingTicket ? (
              <Surface tone="plan" radius="lg" padding="md" className="flex flex-col gap-1 text-center">
                <Text size="body" weight="semibold">请在网页核对设备指纹并确认</Text>
                <Text size="label" tone="muted" mono>设备指纹　{claimFingerprint}</Text>
              </Surface>
            ) : (
              <Button
                variant="primary"
                size="lg"
                className="mt-1 w-full"
                loading={submittingPair}
                onClick={() => void handlePairSubmit()}
                disabled={pairCode.trim().length !== 6}
              >
                连接企业
              </Button>
            )}
          </div>
        </div>

        <DesktopPrivacy />
      </Surface>
    );
  }

  return (
    <Surface
      className="relative flex h-screen flex-col"
      onDragOver={(e: DragEvent<HTMLDivElement>) => {
        e.preventDefault();
        if (!dragging) setDragging(true);
      }}
      onDragLeave={(e: DragEvent<HTMLDivElement>) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setDragging(false);
      }}
      onDrop={(e: DragEvent<HTMLDivElement>) => void handleDrop(e)}
    >
      <div className="flex items-center justify-between gap-3 px-5 py-3">
        <DesktopIdentity
          tenant={state.tenantName ?? '畅营家助手'}
          store={state.storeName ?? '全店通用'}
          online={state.connected}
        />
        <SegmentedControl
          aria-label="桌面助手功能切换"
          value={activeTab}
          onValueChange={(v) => setActiveTab(v as 'assets' | 'accounts')}
          options={[
            { value: 'assets', label: '素材投递' },
            { value: 'accounts', label: '平台账号' },
          ]}
        />
        <DesktopRunState
          paused={state.paused}
          connected={state.connected}
          running={state.activeExecutions.length}
          needsHuman={state.activeExecutions.some((task) => task.status === 'NEED_HUMAN')}
          pending={pending}
          onToggle={() => void run(getBridge()?.setPaused(!state.paused))}
        />
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pb-4">
        {errorMsg ? (
          <InlineCallout tone="warn">
            <Text size="label" role="alert">{errorMsg}</Text>
          </InlineCallout>
        ) : null}
        {noticeMsg ? (
          <InlineCallout tone="info">
            <Text size="label">{noticeMsg}</Text>
          </InlineCallout>
        ) : null}

        {state.activeExecutions.map((exec) => (
          <Card key={exec.executionId} padding="sm" className="flex items-center justify-between gap-3">
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-2">
                <Text size="body" weight="medium" className="truncate">{exec.taskTitle}</Text>
                <StatusBadge tone={exec.status === 'NEED_HUMAN' ? 'orange' : 'blue'}>
                  {exec.status === 'NEED_HUMAN' ? '需人工验证' : '执行中'}
                </StatusBadge>
              </div>
              <Text size="label" tone="muted">{exec.humanHint ?? exec.stepLabel}</Text>
            </div>
            {exec.status === 'NEED_HUMAN' ? (
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  size="sm"
                  variant="primary"
                  disabled={pending}
                  onClick={() => void run(getBridge()?.resolveTakeover({ executionId: exec.executionId, decision: 'RESUMED' }))}
                >
                  验证完成，继续
                </Button>
                <Button size="sm" variant="secondary" disabled={pending} onClick={() => setAbort(exec.executionId)}>
                  放弃
                </Button>
              </div>
            ) : null}
          </Card>
        ))}

        {activeTab === 'assets' ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
            <div className="md:col-span-7">
              <DesktopAssetDropPane
                state={state}
                busy={pending}
                onCreateDefaultDropBox={() => {
                  const targetStoreId = state.deviceStoreId ?? (state.stores.length === 1 ? state.stores[0]!.id : null);
                  void run(
                    getBridge()?.createDefaultDropBox?.({
                      scope: targetStoreId ? 'STORE_ONLY' : 'BRAND_SHARED',
                      storeId: targetStoreId,
                    }),
                  );
                }}
                onPickFolder={() => void handlePickFolder()}
                onSyncFolder={(folderId) => void run(getBridge()?.syncFolderNow?.(folderId))}
                onOpenFolder={(folderId) => void getBridge()?.openFolderInExplorer?.(folderId)}
                onToggleAutoWatch={(folder: DesktopAssetFolderSnapshot) =>
                  void run(getBridge()?.updateFolder?.({ folderId: folder.folderId, autoWatchEnabled: !folder.autoWatchEnabled }))
                }
                onRebuildFolder={(folderId) => void run(getBridge()?.rebuildMissingFolder?.(folderId))}
                onRemoveFolder={(folderId) => {
                  const found = (state.folders ?? []).find((f) => f.folderId === folderId) ?? null;
                  setRemoveFolderTarget(found);
                }}
              />
            </div>
            <div className="md:col-span-5">
              <DesktopSyncQueuePane state={state} onCancelSync={() => void getBridge()?.cancelSync?.()} />
            </div>
          </div>
        ) : (
          <DesktopAccounts state={state} bridge={getBridge()} />
        )}
      </div>

      {dragging ? (
        <Surface tone="plan" className="pointer-events-none absolute inset-3 flex items-center justify-center">
          <div className="space-y-1 text-center">
            <Heading level={2} size="section">松开鼠标，立即投递到畅营家素材箱</Heading>
            <Text size="label" tone="muted">支持 JPG / PNG / WebP / HEIC / MP4 / MOV，自动去重入库</Text>
          </div>
        </Surface>
      ) : null}

      <DesktopPrivacy />

      <DesktopFirstSyncModal
        open={Boolean(previewModal)}
        preview={previewModal}
        stores={state.stores}
        deviceStoreId={state.deviceStoreId}
        allowAutoWatch={state.syncEntitlements?.allowAutoWatch ?? false}
        submitting={pending}
        onClose={() => setPreviewModal(null)}
        onConfirm={(opts) => {
          if (!previewModal) return;
          void run(
            getBridge()?.bindFolderAndSync?.({
              realPath: previewModal.realPath,
              displayName: previewModal.displayName,
              locationHint: previewModal.locationHint,
              ...opts,
            }),
          ).then(() => setPreviewModal(null));
        }}
      />

      <AlertDialog
        open={Boolean(removeFolderTarget)}
        onOpenChange={(open) => { if (!open) setRemoveFolderTarget(null); }}
        title={removeFolderTarget ? `确认解除「${removeFolderTarget.displayName}」的同步授权？` : '确认解除目录授权？'}
        description="解除后将停止同步该目录，绝不会删除您电脑本地的原文件，也不会删除云端已入库的素材。"
        tone="danger"
        confirmLabel="解除授权"
        onConfirm={() => {
          if (removeFolderTarget) void run(getBridge()?.removeFolder?.(removeFolderTarget.folderId));
          setRemoveFolderTarget(null);
        }}
      />

      <AlertDialog
        open={!!abort}
        onOpenChange={(open) => { if (!open) setAbort(null); }}
        title="放弃当前任务？"
        description="放弃后，本次任务将停止执行。"
        tone="danger"
        confirmLabel="放弃任务"
        onConfirm={() => {
          if (abort) void run(getBridge()?.resolveTakeover({ executionId: abort, decision: 'ABORTED' }));
          setAbort(null);
        }}
      />
    </Surface>
  );
}
