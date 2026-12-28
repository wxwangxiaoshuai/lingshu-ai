import { SlidersHorizontal, Sparkles, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { BRAND_ANCHOR_LABELS, type BrandAnchorSlot } from '@lingshu/shared';
import { Button, SelectInput, Text, TextInput } from '@lingshu/ui';

export const SHOT_ROLE_LABELS: Record<string, string> = {
  HOOK: '钩子吸睛',
  PAIN_POINT: '痛点场景',
  DEMO: '产品展示',
  PROOF: '信任背书',
  CTA: '行动号召',
  GENERAL: '通用画面',
};

export const FILTER_OPTIONS = {
  mediaType: { '': '全部类型', IMAGE: '图片', VIDEO: '视频', AUDIO: '音频' },
  shotRole: { '': '全部镜头角色', ...SHOT_ROLE_LABELS },
  aspectRatio: { '': '全部画幅', '1:1': '1:1', '3:4': '3:4', '4:3': '4:3', '9:16': '9:16', '16:9': '16:9' },
  compliance: { '': '全部合规状态', PASS: '合规通过', WARNING: '建议优化', BLOCKED: '违规拦截', UNCHECKED: '未体检' },
  analysis: { '': '全部理解状态', STORED_ONLY: '待 AI 理解', PROCESSING: 'AI 理解中', READY: '已完成理解', FAILED: '理解失败' },
  source: { '': '全部来源', WEB_UPLOAD: '网页上传', DESKTOP_SYNC: '桌面同步', CHAT_UPLOAD: '对话入库', OPEN_MEDIA: 'AI 生成', WORKFLOW_OUTPUT: '业务成片' },
  sort: { latest: '按最新上传', usage: '按使用最多', leads: '按线索贡献最高' },
} as const;

interface QuickPreset {
  readonly key: string;
  readonly label: string;
  readonly active: (c: Record<string, string>) => boolean;
  readonly apply: (c: Record<string, string>) => Record<string, string>;
}

const QUICK_PRESETS: readonly QuickPreset[] = [
  {
    key: 'ALL',
    label: '全部',
    active: (c) => !c.mediaType && !c.analysis && !c.compliance,
    apply: (c) => {
      const next = { ...c };
      delete next.mediaType;
      delete next.analysis;
      delete next.compliance;
      return next;
    },
  },
  {
    key: 'IMAGE',
    label: '图片',
    active: (c) => c.mediaType === 'IMAGE',
    apply: (c) => ({ ...c, mediaType: 'IMAGE' }),
  },
  {
    key: 'VIDEO',
    label: '视频',
    active: (c) => c.mediaType === 'VIDEO',
    apply: (c) => ({ ...c, mediaType: 'VIDEO' }),
  },
  {
    key: 'AUDIO',
    label: '音频',
    active: (c) => c.mediaType === 'AUDIO',
    apply: (c) => ({ ...c, mediaType: 'AUDIO' }),
  },
  {
    key: 'STORED_ONLY',
    label: '待 AI 理解',
    active: (c) => c.analysis === 'STORED_ONLY',
    apply: (c) => ({ ...c, analysis: c.analysis === 'STORED_ONLY' ? '' : 'STORED_ONLY' }),
  },
  {
    key: 'BLOCKED',
    label: '合规拦截',
    active: (c) => c.compliance === 'BLOCKED',
    apply: (c) => ({ ...c, compliance: c.compliance === 'BLOCKED' ? '' : 'BLOCKED' }),
  },
];

export interface AssetFilterBarProps {
  readonly status: string;
  readonly criteria: Record<string, string>;
  readonly searchText: string;
  readonly stores: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly isOwner: boolean;
  readonly onSearchTextChange: (value: string) => void;
  readonly onCriteriaChange: (next: Record<string, string>) => void;
  readonly onResetAll: () => void;
}

export function AssetFilterBar({
  status,
  criteria,
  searchText,
  stores,
  isOwner,
  onSearchTextChange,
  onCriteriaChange,
  onResetAll,
}: AssetFilterBarProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  const popRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!moreOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (popRef.current && !popRef.current.contains(e.target as Node)) setMoreOpen(false);
    };
    const onEsc = (e: KeyboardEvent) => { if (e.key === 'Escape') setMoreOpen(false); };
    document.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onEsc);
    };
  }, [moreOpen]);

  function setField(field: string, value: string) {
    const next = { ...criteria };
    if (value) next[field] = value;
    else delete next[field];
    onCriteriaChange(next);
  }

  function handleStoreChange(value: string) {
    const next = { ...criteria };
    delete next.storeId;
    delete next.anchorSlot;
    delete next.scope;
    if (value === 'BRAND_SHARED') next.scope = value;
    else if (value) {
      next.storeId = value;
      next.scope = 'STORE_ONLY';
    }
    onCriteriaChange(next);
  }

  const advancedCount = [
    criteria.shotRole,
    criteria.aspectRatio,
    criteria.source,
    criteria.storeId || criteria.scope,
    criteria.compliance && criteria.compliance !== 'BLOCKED' ? criteria.compliance : '',
    criteria.analysis && criteria.analysis !== 'STORED_ONLY' ? criteria.analysis : '',
  ].filter(Boolean).length;

  const chips: Array<{ key: string; label: string; clear: () => void }> = [];
  if (criteria.anchorSlot) {
    const label = BRAND_ANCHOR_LABELS[criteria.anchorSlot as BrandAnchorSlot] ?? criteria.anchorSlot;
    chips.push({ key: 'anchorSlot', label: '锚点：' + label, clear: () => setField('anchorSlot', '') });
  }
  if (criteria.mediaType) {
    chips.push({ key: 'mediaType', label: '类型：' + FILTER_OPTIONS.mediaType[criteria.mediaType as keyof typeof FILTER_OPTIONS.mediaType], clear: () => setField('mediaType', '') });
  }
  if (criteria.shotRole) {
    chips.push({ key: 'shotRole', label: '镜头角色：' + (SHOT_ROLE_LABELS[criteria.shotRole] ?? criteria.shotRole), clear: () => setField('shotRole', '') });
  }
  if (criteria.aspectRatio) {
    chips.push({ key: 'aspectRatio', label: '画幅：' + criteria.aspectRatio, clear: () => setField('aspectRatio', '') });
  }
  if (criteria.compliance) {
    chips.push({ key: 'compliance', label: '合规：' + FILTER_OPTIONS.compliance[criteria.compliance as keyof typeof FILTER_OPTIONS.compliance], clear: () => setField('compliance', '') });
  }
  if (criteria.analysis) {
    chips.push({ key: 'analysis', label: '理解：' + FILTER_OPTIONS.analysis[criteria.analysis as keyof typeof FILTER_OPTIONS.analysis], clear: () => setField('analysis', '') });
  }
  if (criteria.source) {
    chips.push({ key: 'source', label: '来源：' + FILTER_OPTIONS.source[criteria.source as keyof typeof FILTER_OPTIONS.source], clear: () => setField('source', '') });
  }
  if (criteria.scope === 'BRAND_SHARED') {
    chips.push({ key: 'scope', label: '门店：全品牌通用', clear: () => handleStoreChange('') });
  } else if (criteria.storeId) {
    const name = stores.find((s) => s.id === criteria.storeId)?.name ?? '指定门店';
    chips.push({ key: 'storeId', label: '门店：' + name, clear: () => handleStoreChange('') });
  }

  return (
    <section aria-label="筛选素材" className="mt-4 grid gap-2.5">
      <div className="library-filters flex flex-wrap items-center gap-2">
        <TextInput
          type="search"
          name="q"
          autoComplete="off"
          aria-label="搜索素材"
          className="library-search flex-1"
          prefixIcon={
            <span className="flex items-center gap-1">
              <Sparkles aria-hidden size={14} />
              <Text weight="semibold" tone="brand" size="label">AI 搜索</Text>
            </span>
          }
          suffix={
            searchText ? (
              <Button variant="ghost" size="sm" aria-label="清空搜索词" onClick={() => onSearchTextChange('')}>
                <X aria-hidden size={14} />
              </Button>
            ) : undefined
          }
          placeholder="描述你想找的画面、声音、标题或标签…"
          value={searchText}
          onChange={(e) => onSearchTextChange(e.target.value)}
        />

        <div className="flex flex-wrap items-center gap-1.5">
          {QUICK_PRESETS.filter((p) => status === 'ACTIVE' || !['STORED_ONLY', 'BLOCKED'].includes(p.key)).map((preset) => (
            <Button
              key={preset.key}
              variant="ghost"
              size="sm"
              className="library-chip h-9 px-3"
              data-active={preset.active(criteria)}
              aria-pressed={preset.active(criteria)}
              onClick={() => {
                const next = preset.apply(criteria);
                for (const k of Object.keys(next)) {
                  if (!next[k]) delete next[k];
                }
                onCriteriaChange(next);
              }}
            >
              {preset.label}
            </Button>
          ))}

          <div ref={popRef} className="relative">
            <Button
              variant="ghost"
              size="sm"
              className="library-chip h-9 gap-1.5 px-3"
              data-active={advancedCount > 0}
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((v) => !v)}
            >
              <SlidersHorizontal aria-hidden size={14} />
              <span>更多筛选{advancedCount > 0 ? ` (${advancedCount})` : ''}</span>
            </Button>
            {moreOpen && (
              <div role="dialog" aria-label="更多筛选条件" className="library-popover absolute right-0 top-full z-30 mt-2 grid w-72 gap-3 p-4">
                <label className="grid gap-1">
                  <Text size="label" weight="medium">镜头角色</Text>
                  <SelectInput
                    aria-label="镜头角色"
                    controlSize="md"
                    value={criteria.shotRole ?? ''}
                    options={Object.entries(FILTER_OPTIONS.shotRole).map(([value, label]) => ({ value, label }))}
                    onValueChange={(v) => setField('shotRole', v)}
                  />
                </label>
                <label className="grid gap-1">
                  <Text size="label" weight="medium">画幅比例</Text>
                  <SelectInput
                    aria-label="画幅比例"
                    controlSize="md"
                    value={criteria.aspectRatio ?? ''}
                    options={Object.entries(FILTER_OPTIONS.aspectRatio).map(([value, label]) => ({ value, label }))}
                    onValueChange={(v) => setField('aspectRatio', v)}
                  />
                </label>
                {status === 'ACTIVE' && (
                  <>
                    <label className="grid gap-1">
                      <Text size="label" weight="medium">合规状态</Text>
                      <SelectInput
                        aria-label="合规状态"
                        controlSize="md"
                        value={criteria.compliance ?? ''}
                        options={Object.entries(FILTER_OPTIONS.compliance).map(([value, label]) => ({ value, label }))}
                        onValueChange={(v) => setField('compliance', v)}
                      />
                    </label>
                    <label className="grid gap-1">
                      <Text size="label" weight="medium">AI 理解状态</Text>
                      <SelectInput
                        aria-label="AI 理解状态"
                        controlSize="md"
                        value={criteria.analysis ?? ''}
                        options={Object.entries(FILTER_OPTIONS.analysis).map(([value, label]) => ({ value, label }))}
                        onValueChange={(v) => setField('analysis', v)}
                      />
                    </label>
                  </>
                )}
                <label className="grid gap-1">
                  <Text size="label" weight="medium">素材来源</Text>
                  <SelectInput
                    aria-label="素材来源"
                    controlSize="md"
                    value={criteria.source ?? ''}
                    options={Object.entries(FILTER_OPTIONS.source).map(([value, label]) => ({ value, label }))}
                    onValueChange={(v) => setField('source', v)}
                  />
                </label>
                {stores.length > 1 && isOwner && (
                  <label className="grid gap-1">
                    <Text size="label" weight="medium">归属门店</Text>
                    <SelectInput
                      aria-label="门店"
                      controlSize="md"
                      value={criteria.storeId ?? criteria.scope ?? ''}
                      options={[
                        { value: '', label: '全部门店与全品牌' },
                        { value: 'BRAND_SHARED', label: '全品牌通用' },
                        ...stores.map((s) => ({ value: s.id, label: s.name })),
                      ]}
                      onValueChange={handleStoreChange}
                    />
                  </label>
                )}
                <div className="flex items-center justify-between pt-2.5">
                  <Button variant="ghost" size="sm" onClick={() => { onResetAll(); setMoreOpen(false); }}>
                    重置全部
                  </Button>
                  <Button variant="primary" size="sm" onClick={() => setMoreOpen(false)}>完成</Button>
                </div>
              </div>
            )}
          </div>
        </div>

        <SelectInput
          aria-label="排序"
          controlSize="md"
          value={criteria.sort ?? 'latest'}
          options={Object.entries(FILTER_OPTIONS.sort).map(([value, label]) => ({ value, label }))}
          onValueChange={(value) => setField('sort', value === 'latest' ? '' : value)}
          className="ml-auto w-auto"
        />
      </div>

      {chips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5" role="region" aria-label="已生效筛选条件">
          <Text size="label" tone="muted">已选条件：</Text>
          {chips.map((chip) => (
            <span key={chip.key} className="library-active-chip inline-flex items-center gap-1 px-2.5 py-0.5">
              <Text size="label" tone="brand" weight="medium">{chip.label}</Text>
              <Button variant="ghost" size="sm" className="h-5 px-1" aria-label={'移除' + chip.label} onClick={chip.clear}>
                <X aria-hidden size={12} />
              </Button>
            </span>
          ))}
          <Button variant="ghost" size="sm" onClick={onResetAll}>清空全部</Button>
        </div>
      )}
    </section>
  );
}
