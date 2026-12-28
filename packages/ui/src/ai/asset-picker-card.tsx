import { useState } from 'react';
import type { AssetId, AssetPickerCardProps, AssetUnderstandCardProps } from '@lingshu/shared';
import { Check, Maximize2 } from 'lucide-react';
import { Text } from '../primitives.js';
import { StatusBadge } from '../tag.js';
import { A2uiMetaBar } from './a2ui-card-chrome.js';
import { LiquidSurfaceFrame, LiquidActionButton } from './liquid-action-button.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';

function AssetPickerCardInner({ items, readonlyMode }: AssetPickerCardProps & { readonly readonlyMode?: boolean }) {
  const [selected, setSelected] = useState<AssetId[]>([]);
  const selectedIds = items.filter((item) => selected.includes(item.assetId)).map((item) => item.assetId);
  const toggleItem = (assetId: AssetId) => {
    if (readonlyMode) return;
    setSelected((prev) => (prev.includes(assetId) ? prev.filter((id) => id !== assetId) : [...prev, assetId]));
  };

  return (
    <LiquidSurfaceFrame
      title="从门店素材库挑选"
      state="interactive"
      headerExtra={
        <Text role="status" size="label" tone="brand">
          已选 {selectedIds.length} / {items.length} 条
        </Text>
      }
      footerActions={
        <>
          <LiquidActionButton
            variant="link"
            className="mr-auto"
            label="打开素材库看全部"
            action={{ kind: 'INSPECT_NAV', target: { routePath: '/assets' } }}
          />
          <LiquidActionButton
            variant="primary"
            label={`使用选中素材继续生成（${selectedIds.length}）`}
            disabled={readonlyMode || !selectedIds.length}
            action={{
              kind: 'AGENT_CONTINUE',
              actionName: 'assets_continue',
              readableIntent: '请用我选中的门店素材继续创作',
              formValues: { selectedIds },
            }}
          />
        </>
      }
    >
      <Text size="label" tone="muted">
        已自动筛掉有合规风险的素材，点击图片即可勾选或取消。
      </Text>
      <div className="a2ui-asset-grid">
        {items.map(({ assetId, title, mediaType, light, aspectRatio, durationMs, leads }) => {
          const checked = selectedIds.includes(assetId);
          const seconds = Math.floor((durationMs ?? 0) / 1000);
          const time = [Math.floor(seconds / 60), seconds % 60].map((v) => String(v).padStart(2, '0')).join(':');
          const info = [aspectRatio, durationMs ? time : mediaType === 'IMAGE' ? '图片' : '', leads != null ? `${leads} 条线索` : ''];
          const isWarning = light === 'WARNING';

          return (
            <div
              key={assetId}
              role="checkbox"
              tabIndex={readonlyMode ? -1 : 0}
              aria-checked={checked}
              aria-label={`选择${title}`}
              data-selected={checked}
              onClick={() => toggleItem(assetId)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  toggleItem(assetId);
                }
              }}
              className={checked ? 'a2ui-asset-item a2ui-asset-item-on' : 'a2ui-asset-item'}
            >
              <div className="relative aspect-[2.16] overflow-hidden rounded-lg bg-surface-subtle">
                <span className="a2ui-asset-check" aria-hidden="true">
                  {checked ? <Check className="h-3.5 w-3.5" strokeWidth={2.5} /> : null}
                </span>
                {mediaType !== 'AUDIO' ? (
                  <img
                    width={260}
                    height={120}
                    alt=""
                    loading="lazy"
                    className="size-full object-cover"
                    src={`/api/v1/merchant/assets/${assetId}/preview${mediaType === 'VIDEO' ? '?cover=1' : ''}`}
                  />
                ) : (
                  <div className="grid h-full place-items-center text-label text-content-muted">音频</div>
                )}
                <div
                  className="absolute bottom-2 right-2 z-10"
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => e.stopPropagation()}
                >
                  <LiquidActionButton
                    label={
                      <span className="inline-flex items-center gap-1">
                        <Maximize2 className="h-3 w-3" aria-hidden="true" />
                        预览
                      </span>
                    }
                    aria-label={`预览${title}`}
                    variant="secondary"
                    size="sm"
                    action={{ kind: 'INSPECT_NAV', target: { modalKind: 'media_preview', source: 'asset', refId: assetId } }}
                  />
                </div>
              </div>
              <Text size="label" weight="medium" truncate>
                {title}
              </Text>
              <div className="flex items-center justify-between gap-2">
                <Text size="label" tone="muted" mono truncate>
                  {info.filter(Boolean).join(' · ')}
                </Text>
                <Text size="label" tone={isWarning ? 'warning' : 'success'}>
                  {isWarning ? '建议优化' : '合规可用'}
                </Text>
              </div>
            </div>
          );
        })}
      </div>
    </LiquidSurfaceFrame>
  );
}

const progress = {
  STORED_ONLY: '待 AI 识别',
  FAILED: '识别未完成',
  QUEUED: '已排队识别',
  PROCESSING: 'AI 正在看懂画面…',
  READY: '已识别可用',
};
const lights = { PASS: '合规可用', BLOCKED: '违规拦截', WARNING: '建议优化', UNCHECKED: '待体检' };

function AssetUnderstandCardInner({
  id,
  title,
  revision,
  analysis,
  light,
  readonlyMode,
}: AssetUnderstandCardProps & { readonly readonlyMode?: boolean }) {
  const [queued, setQueued] = useState<number>();
  const [errMsg, setErrMsg] = useState('');
  const state = queued === revision ? 'QUEUED' : analysis;

  return (
    <LiquidSurfaceFrame
      title="已存入门店素材库"
      state="interactive"
      footerActions={
        <>
          <LiquidActionButton
            variant="link"
            className="mr-auto"
            label="在素材库查看"
            action={{ kind: 'INSPECT_NAV', target: { routePath: '/assets?assetId=' + id } }}
          />
          {(state === 'STORED_ONLY' || state === 'FAILED') && (
            <LiquidActionButton
              variant="primary"
              disabled={readonlyMode}
              label={state === 'FAILED' ? '重新识别素材内容' : '让 AI 识别素材内容'}
              action={{ kind: 'DIRECT_API', handlerKey: 'assets.trigger_understand', payload: { assetId: id, revision } }}
              onSuccess={(result) => {
                setErrMsg('');
                if (result && typeof result === 'object' && 'queued' in result && result.queued === true) setQueued(revision);
              }}
              onError={(error) => setErrMsg(error instanceof Error ? error.message : '提交识别失败，请稍后重试')}
            />
          )}
        </>
      }
    >
      <Text size="body" weight="medium" truncate>
        {title}
      </Text>
      <div className="flex flex-wrap items-center gap-2" role="status">
        <StatusBadge tone={state === 'FAILED' ? 'red' : state === 'READY' ? 'green' : state === 'PROCESSING' || state === 'QUEUED' ? 'blue' : 'gray'}>
          {progress[state]}
        </StatusBadge>
        <StatusBadge tone={light === 'BLOCKED' ? 'red' : light === 'WARNING' ? 'orange' : light === 'PASS' ? 'green' : 'gray'}>
          {lights[light]}
        </StatusBadge>
      </div>
      {(state === 'STORED_ONLY' || state === 'FAILED') ? (
        <Text size="label" tone="muted">
          识别后，管家写文案、发朋友圈时会自动帮你配对这张素材。
        </Text>
      ) : null}
      {errMsg ? (
        <Text role="alert" size="label" tone="danger">
          {errMsg}
        </Text>
      ) : null}
    </LiquidSurfaceFrame>
  );
}

export function AssetPickerCard(props: Parameters<typeof AssetPickerCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="asset_picker_card">
      <AssetPickerCardInner {...props} />
    </A2uiCardNameProvider>
  );
}

export function AssetUnderstandCard(props: Parameters<typeof AssetUnderstandCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="asset_understand_card">
      <AssetUnderstandCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
