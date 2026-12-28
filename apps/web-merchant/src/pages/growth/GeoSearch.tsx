import { useMemo, useState } from 'react';
import { MoreHorizontal, Plus, Search } from 'lucide-react';
import {
  Button,
  Checkbox,
  Divider,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  FormField,
  LightTable,
  Modal,
  SegmentedControl,
  SelectInput,
  StatusBadge,
  Surface,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import {
  GEO_KEYWORD_CATEGORY_LABELS as categories,
  GEO_PROBE_ENGINE_LABELS as engines,
  type GeoKeywordCategory,
  type GeoKeywordItemDto as Term,
  type GeoOverviewDto,
  type GeoProbeEvidenceDto,
} from '@lingshu/shared';
import { geoApi } from '../../api/geo-api';
import { GeoDiagnoseButton } from './GeoDiagnoseButton';
import { GeoProofModal } from './GeoProofModal';
import { GeoProbeModal } from './GeoProbeModal';
import { keywordMentionState } from './geo-page-helpers';

type FilterMode = 'all' | 'unmentioned' | 'mentioned' | 'archived';

type Props = {
  items: Term[];
  report: GeoOverviewDto;
  storeId?: string;
  edit: boolean;
  desktop: boolean;
  desktopOnlineCount: number;
  reload: () => Promise<void>;
  compose: (ids: string | readonly string[]) => void;
  diagnose: () => void;
};

const CORE_ENGINES = ['DOUBAO', 'DEEPSEEK', 'YUANBAO'] as const;

function engineBadgeView(hit: GeoOverviewDto['recentProbes'][number] | undefined): {
  tone: 'green' | 'orange' | 'gray';
  text: string;
} {
  if (!hit) return { tone: 'gray', text: '未查' };
  if (hit.status === 'FAILED') return { tone: 'gray', text: '失败' };
  if (hit.status !== 'SUCCEEDED') return { tone: 'gray', text: '查询中' };
  if (hit.brandRank) return { tone: 'green', text: `排第 ${hit.brandRank}` };
  return hit.brandMentioned ? { tone: 'green', text: '提到了我' } : { tone: 'orange', text: '没提我' };
}

export function GeoSearch({
  items,
  report: r,
  storeId,
  edit,
  desktop,
  desktopOnlineCount,
  reload,
  compose,
  diagnose,
}: Props) {
  const [filter, setFilter] = useState<FilterMode>('all');
  const [query, setQuery] = useState('');
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [probeTargets, setProbeTargets] = useState<Term[]>([]);
  const [proofState, setProofState] = useState<{ proof: GeoProbeEvidenceDto; keywordId: string }>();
  const [editModal, setEditModal] = useState<{ kind: 'create' | 'edit' | 'eliminate'; item?: Term }>();
  const [word, setWord] = useState('');
  const [names, setNames] = useState('');
  const [category, setCategory] = useState('GENERAL');
  const [busy, setBusy] = useState(false);

  const activeItems = useMemo(() => items.filter((k) => k.status === 'ACTIVE'), [items]);
  const archivedItems = useMemo(() => items.filter((k) => k.status === 'ARCHIVED'), [items]);
  const stateMap = useMemo(
    () => new Map(activeItems.map((k) => [k.id, keywordMentionState(k.id, r.recentProbes)])),
    [activeItems, r.recentProbes],
  );

  const counts = useMemo(() => {
    let unmentioned = 0;
    let mentioned = 0;
    for (const k of activeItems) {
      const s = stateMap.get(k.id);
      if (s === 'mentioned') mentioned++;
      else unmentioned++;
    }
    return { all: activeItems.length, unmentioned, mentioned, archived: archivedItems.length };
  }, [activeItems, archivedItems, stateMap]);

  const rows = useMemo(() => {
    const base =
      filter === 'archived'
        ? archivedItems
        : activeItems.filter((k) => {
            const s = stateMap.get(k.id);
            if (filter === 'mentioned') return s === 'mentioned';
            if (filter === 'unmentioned') return s !== 'mentioned';
            return true;
          });
    const kw = query.trim().toLowerCase();
    const filtered = kw
      ? base.filter(
          (k) =>
            k.keyword.toLowerCase().includes(kw) ||
            (k.competitorNames ?? []).some((c) => c.toLowerCase().includes(kw)),
        )
      : base;
    if (filter === 'archived') return filtered;
    // 默认把「还没推荐我」的问题置顶
    return [...filtered].sort((a, b) => {
      const sa = stateMap.get(a.id) === 'mentioned' ? 1 : 0;
      const sb = stateMap.get(b.id) === 'mentioned' ? 1 : 0;
      return sa - sb;
    });
  }, [activeItems, archivedItems, filter, query, stateMap]);

  const visibleIdSet = useMemo(() => new Set(rows.map((k) => k.id)), [rows]);
  const selectedRows = useMemo(
    () => rows.filter((k) => checkedIds.includes(k.id)),
    [rows, checkedIds],
  );
  const allVisibleChecked = rows.length > 0 && selectedRows.length === rows.length;

  function openModal(kind: 'create' | 'edit' | 'eliminate', item?: Term) {
    setEditModal({ kind, item });
    setWord(kind === 'eliminate' ? '' : item?.keyword ?? '');
    setNames(item?.competitorNames.join('、') ?? '');
    setCategory(item?.category ?? 'GENERAL');
  }

  async function submitModal() {
    if (!editModal) return;
    setBusy(true);
    try {
      const body = {
        keyword: word.trim(),
        category,
        competitorNames: names.split(/[，、,]/).map((s) => s.trim()).filter(Boolean),
      };
      if (editModal.kind === 'eliminate' && editModal.item) {
        await geoApi.eliminate(editModal.item.id, word.trim() || undefined);
        toast.success('已停用该问题');
      } else if (editModal.kind === 'edit' && editModal.item) {
        await geoApi.edit(editModal.item.id, body);
        toast.success('问题已更新');
      } else {
        await geoApi.createKeyword({ ...body, storeId });
        toast.success('已新增监测问题');
      }
      setEditModal(undefined);
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '操作失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  }

  function toggleRow(id: string, checked: boolean) {
    setCheckedIds((prev) => (checked ? [...new Set([...prev, id])] : prev.filter((x) => x !== id)));
  }

  function handleBatchCompose() {
    if (!selectedRows.length) return;
    if (selectedRows.length > 10) {
      toast.warning('单次批量写文章最多勾选 10 个问题，请精简后再试');
      return;
    }
    compose(selectedRows.map((k) => k.id));
  }

  return (
    <Surface tone="plain" border="hairline" radius="lg" padding="lg">
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SegmentedControl
            aria-label="筛选顾客问题状态"
            value={filter}
            onValueChange={(v) => {
              setFilter(v as FilterMode);
              setCheckedIds([]);
            }}
            options={[
              { value: 'all', label: `全部 (${counts.all})` },
              { value: 'unmentioned', label: `还没推荐我 (${counts.unmentioned})` },
              { value: 'mentioned', label: `已推荐我 (${counts.mentioned})` },
              { value: 'archived', label: `已停用 (${counts.archived})` },
            ]}
          />
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-56">
              <TextInput
                aria-label="搜索问题或同行"
                autoComplete="off"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜问题或同行名称…"
                prefixIcon={<Search aria-hidden="true" />}
              />
            </div>
            {edit ? (
              <Button variant="secondary" onClick={() => openModal('create')}>
                <Plus aria-hidden="true" />
                新增问题
              </Button>
            ) : null}
          </div>
        </div>

        {filter !== 'archived' && edit && selectedRows.length > 0 ? (
          <Surface tone="selected" radius="md" border="hairline" padding="sm" className="flex flex-wrap items-center justify-between gap-2 px-3">
            <Text size="body" tone="brand" weight="medium">
              已选 {selectedRows.length} 个问题
            </Text>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" onClick={() => setProbeTargets(selectedRows)}>
                一起重新查一次
              </Button>
              <Button variant="primary" size="sm" onClick={handleBatchCompose}>
                一起写文章抢推荐
              </Button>
              <Button variant="text" size="sm" onClick={() => setCheckedIds([])}>
                取消选择
              </Button>
            </div>
          </Surface>
        ) : null}

        {!rows.length ? (
          <div className="flex flex-col items-center gap-3 py-10">
            <Text tone="muted">
              {query.trim()
                ? '没有找到匹配的问题，换个词试试。'
                : filter === 'archived'
                  ? '暂无已停用的问题。'
                  : '还没有监测中的顾客问题，先免费查一次看看 AI 怎么推荐你。'}
            </Text>
            {edit && filter !== 'archived' && !query.trim() ? <GeoDiagnoseButton onClick={diagnose} label="立即免费查一次" /> : null}
          </div>
        ) : (
          <LightTable label="顾客常问问题列表" stickyActions>
            <thead>
              <tr>
                {filter !== 'archived' && edit ? (
                  <th className="w-10">
                    <Checkbox
                      aria-label="全选当前列表问题"
                      checked={allVisibleChecked}
                      onCheckedChange={(checked) =>
                        setCheckedIds(checked ? [...visibleIdSet] : [])
                      }
                    />
                  </th>
                ) : null}
                <th>顾客怎么问 AI</th>
                <th>三大 AI 引擎推荐情况</th>
                <th>咨询 / 成交</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((k) => {
                const roi = r.keywordRoiRows.find((row) => row.groupKey === k.keyword);
                const mentioned = stateMap.get(k.id) === 'mentioned';
                return (
                  <tr key={k.id}>
                    {filter !== 'archived' && edit ? (
                      <td>
                        <Checkbox
                          aria-label={`勾选问题 ${k.keyword}`}
                          checked={checkedIds.includes(k.id)}
                          onCheckedChange={(checked) => toggleRow(k.id, checked === true)}
                        />
                      </td>
                    ) : null}
                    <td>
                      <div className="flex min-w-0 flex-col gap-1">
                        <Text weight="semibold">{k.keyword}</Text>
                        <Text size="label" tone="muted">
                          {categories[k.category as GeoKeywordCategory] ?? k.category}
                          {(k.competitorNames ?? []).length ? ` · 对比同行：${(k.competitorNames ?? []).join('、')}` : ''}
                        </Text>
                      </div>
                    </td>
                    <td>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {CORE_ENGINES.map((engine) => {
                          const hit = r.recentProbes.find((v) => v.keywordId === k.id && v.engine === engine);
                          const badge = engineBadgeView(hit);
                          const label = engines[engine] ?? engine;
                          return (
                            <Button
                              key={engine}
                              variant="text"
                              size="sm"
                              disabled={!hit}
                              onClick={() =>
                                hit &&
                                void geoApi
                                  .getProbeEvidence(hit.id)
                                  .then((a) => setProofState({ proof: a.data, keywordId: k.id }))
                                  .catch((e) => toast.error(e.message))
                              }
                            >
                              <StatusBadge tone={badge.tone}>
                                {label} · {badge.text}
                              </StatusBadge>
                            </Button>
                          );
                        })}
                      </div>
                    </td>
                    <td>
                      <Text mono>{r.allowFullRoiFunnel ? `${roi?.totalCount ?? 0} / ${roi?.wonCount ?? 0}` : '—'}</Text>
                    </td>
                    <td>
                      {filter !== 'archived' && edit ? (
                        <div className="flex items-center justify-end gap-1">
                          {mentioned ? (
                            <Button variant="text" size="sm" onClick={() => setProbeTargets([k])}>
                              重查一下
                            </Button>
                          ) : (
                            <Button variant="text" size="sm" onClick={() => compose(k.id)}>
                              写文章抢推荐
                            </Button>
                          )}
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button variant="text" size="icon" aria-label={`更多操作：${k.keyword}`}>
                                <MoreHorizontal aria-hidden="true" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent>
                              <DropdownMenuItem onSelect={() => openModal('edit', k)}>编辑问题</DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => setProbeTargets([k])}>重新查一次</DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => compose(k.id)}>写文章抢推荐</DropdownMenuItem>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem tone="danger" onSelect={() => openModal('eliminate', k)}>
                                不查这个问题了
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </LightTable>
        )}

        <Divider />
        <Text size="label" tone="muted" mono>
          监测问题 {r.activeKeywordCount} / {r.maxIntentKeywords} · 本月免费实查 {r.monthlyProbeUsed} / {r.monthlyProbeLimit} 次 · 店内电脑助手：{desktopOnlineCount > 0 ? `在线 ${desktopOnlineCount} 台` : '当前离线'}
        </Text>
      </div>

      <Modal
        open={!!editModal}
        title={
          editModal?.kind === 'eliminate'
            ? '确定不查这个问题了吗？'
            : editModal?.kind === 'edit'
              ? '编辑顾客问题'
              : '新增顾客常问问题'
        }
        onOpenChange={(open) => {
          if (!open) setEditModal(undefined);
        }}
        footer={
          <>
            <Button variant="secondary" disabled={busy} onClick={() => setEditModal(undefined)}>
              取消
            </Button>
            <Button
              variant={editModal?.kind === 'eliminate' ? 'danger' : 'primary'}
              disabled={busy || (editModal?.kind !== 'eliminate' && word.trim().length < 2)}
              onClick={() => void submitModal()}
            >
              {editModal?.kind === 'eliminate' ? '确认不查了' : '保存'}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          {editModal?.kind === 'eliminate' ? (
            <>
              <Text size="body" tone="muted">
                停用「{editModal.item?.keyword}」后，系统将不再定时查询该问题的 AI 推荐情况，但历史记录会保留。
              </Text>
              <FormField id="geo-kw-replace" label="换一个新问题来查（可选）">
                {(f) => (
                  <TextInput
                    {...f}
                    name="replaceKeyword"
                    autoComplete="off"
                    value={word}
                    onChange={(e) => setWord(e.target.value)}
                    placeholder="留空则仅停用，填写则顺手新增替补问题"
                  />
                )}
              </FormField>
            </>
          ) : (
            <>
              <FormField id="geo-kw-word" label="顾客常问的问题">
                {(f) => (
                  <TextInput
                    {...f}
                    name="keyword"
                    autoComplete="off"
                    value={word}
                    onChange={(e) => setWord(e.target.value)}
                    placeholder="例如：春熙路附近性价比高的川菜馆推荐"
                  />
                )}
              </FormField>
              <FormField id="geo-kw-cat" label="问题场景分类">
                {(f) => (
                  <SelectInput
                    {...f}
                    options={Object.entries(categories).map(([value, label]) => ({ value, label }))}
                    value={category}
                    onValueChange={setCategory}
                  />
                )}
              </FormField>
              <FormField id="geo-kw-rivals" label="顺带对比的周边同行（可选）">
                {(f) => (
                  <TextInput
                    {...f}
                    name="competitorNames"
                    autoComplete="off"
                    placeholder="用顿号分隔，最多 10 家"
                    value={names}
                    onChange={(e) => setNames(e.target.value)}
                  />
                )}
              </FormField>
            </>
          )}
        </div>
      </Modal>

      <GeoProbeModal
        keywords={probeTargets}
        desktopPerm={desktop}
        desktopOnlineCount={desktopOnlineCount}
        onClose={() => setProbeTargets([])}
        onSubmitted={reload}
      />
      <GeoProofModal
        proof={proofState?.proof}
        keywordId={proofState?.keywordId}
        onCompose={edit ? (kwId) => compose(kwId) : undefined}
        onClose={() => setProofState(undefined)}
      />
    </Surface>
  );
}
