import { useEffect, useState } from 'react';
import { Film, Image as ImageIcon, Upload } from 'lucide-react';
import { EmptyState, Surface, Tag, Text, TextInput, ViralButton, ViralSelect } from '@lingshu/ui';
import { viralApi, type ViralCandidateAssetView } from '../../api/viral';

export interface ViralAssetPickerPanelProps {
  readonly storeId?: string;
  readonly selectedAssetId?: string | null;
  readonly defaultMediaType?: 'ALL' | 'IMAGE' | 'VIDEO';
  readonly onChoose: (asset: { readonly id: string; readonly title: string }) => void;
  readonly onClose: () => void;
  readonly onGoUpload?: () => void;
}

/** 门店实拍素材可视化选择器（短视频分镜与图文笔记共用，严格对齐 /api/v1/merchant/assets .strict() 查询契约） */
export function ViralAssetPickerPanel(props: ViralAssetPickerPanelProps) {
  const [mediaType, setMediaType] = useState<'ALL' | 'IMAGE' | 'VIDEO'>(props.defaultMediaType ?? 'ALL');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [items, setItems] = useState<readonly ViralCandidateAssetView[]>([]);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void viralApi
      .listCandidateAssets(
        {
          storeId: props.storeId,
          mediaType: mediaType === 'ALL' ? undefined : mediaType,
          q: query || undefined,
          limit: 24,
        },
        controller.signal,
      )
      .then((res) => {
        if (!controller.signal.aborted) setItems(res.items ?? []);
      })
      .catch(() => {
        if (!controller.signal.aborted) setItems([]);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [props.storeId, mediaType, query]);

  useEffect(() => {
    const urlsToRevoke: string[] = [];
    const controller = new AbortController();
    const visible = items.slice(0, 12);
    void Promise.all(
      visible.map(async (asset) => {
        try {
          const res = await fetch(`/api/v1/merchant/assets/${encodeURIComponent(asset.id)}/preview`, {
            credentials: 'include',
            signal: controller.signal,
          });
          if (!res.ok) return [asset.id, ''] as const;
          const blob = await res.blob();
          const url = URL.createObjectURL(blob);
          urlsToRevoke.push(url);
          return [asset.id, url] as const;
        } catch {
          return [asset.id, ''] as const;
        }
      }),
    ).then((pairs) => {
      if (!controller.signal.aborted) {
        setThumbs(Object.fromEntries(pairs.filter(([, u]) => Boolean(u))));
      }
    });
    return () => {
      controller.abort();
      for (const u of urlsToRevoke) URL.revokeObjectURL(u);
    };
  }, [items]);

  return (
    <Surface tone="subtle" radius="lg" border="hairline" padding="sm" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Text size="label" weight="medium">
          选择门店实拍素材
        </Text>
        <div className="flex items-center gap-2">
          {props.onGoUpload ? (
            <ViralButton size="card" variant="ghost" onClick={props.onGoUpload}>
              <Upload aria-hidden="true" />
              去素材库上传
            </ViralButton>
          ) : null}
          <ViralButton size="card" variant="ghost" onClick={props.onClose}>
            收起
          </ViralButton>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_140px]">
        <TextInput
          aria-label="搜索素材标题"
          name="viralAssetSearch"
          autoComplete="off"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索素材名称…"
        />
        <ViralSelect
          compact={false}
          aria-label="筛选素材类型"
          value={mediaType}
          onValueChange={(v) => setMediaType(v as 'ALL' | 'IMAGE' | 'VIDEO')}
          options={[
            { value: 'ALL', label: '全部类型' },
            { value: 'IMAGE', label: '仅实拍图' },
            { value: 'VIDEO', label: '仅短视频' },
          ]}
        />
      </div>

      {loading ? (
        <Text size="label" tone="muted" role="status" aria-live="polite">
          正在加载本店素材…
        </Text>
      ) : items.length === 0 ? (
        <EmptyState
          title="暂未找到可用实拍素材"
          description="可先前往素材库上传门店实拍图或短视频片段，上传后即可直接选用。"
          action={
            props.onGoUpload ? (
              <ViralButton size="card" variant="primary" onClick={props.onGoUpload}>
                去素材库上传
              </ViralButton>
            ) : undefined
          }
        />
      ) : (
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4">
          {items.map((asset) => {
            const selected = props.selectedAssetId === asset.id;
            const thumb = thumbs[asset.id];
            const isVideo = asset.mediaType === 'VIDEO';
            return (
              <Surface
                key={asset.id}
                tone="plain"
                radius="md"
                border={selected ? 'outline' : 'hairline'}
                padding="sm"
                className="flex flex-col gap-1.5"
              >
                <div className="relative flex h-20 w-full items-center justify-center overflow-hidden">
                  {thumb ? (
                    <img src={thumb} alt="" width={160} height={80} className="h-full w-full object-cover" />
                  ) : isVideo ? (
                    <Film aria-hidden="true" />
                  ) : (
                    <ImageIcon aria-hidden="true" />
                  )}
                </div>
                <Text size="label" weight="medium" className="truncate">
                  {asset.title}
                </Text>
                <div className="flex items-center justify-between gap-1">
                  <Tag tone={isVideo ? 'blue' : 'gray'}>{isVideo ? '视频' : '图片'}</Tag>
                  <ViralButton
                    size="card"
                    variant={selected ? 'primary' : 'secondary'}
                    onClick={() => props.onChoose({ id: asset.id, title: asset.title })}
                  >
                    {selected ? '已选' : '选用'}
                  </ViralButton>
                </div>
              </Surface>
            );
          })}
        </div>
      )}
    </Surface>
  );
}
