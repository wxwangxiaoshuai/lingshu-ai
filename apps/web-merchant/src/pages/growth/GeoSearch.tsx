import { useState } from 'react';
import {
  Button,
  Heading,
  LightTable,
  Modal,
  SelectInput,
  StatusBadge,
  Surface,
  Text,
  TextInput,
  linkClassName,
  toast,
} from '@lingshu/ui';
import {
  GEO_KEYWORD_CATEGORY_LABELS as categories,
  GEO_PROBE_ENGINE_LABELS as engines,
  type GeoKeywordCategory,
  type GeoKeywordItemDto as Term,
  type GeoOverviewDto,
  type GeoProbeEngine,
  type GeoProbeEvidenceDto,
} from '@lingshu/shared';
import { previewUploadedFile } from '../../api/file-api';
import { geoApi } from '../../api/geo-api';
import { GeoDiagnoseButton } from './GeoDiagnoseButton';

type Props = {
  items: Term[];
  report: GeoOverviewDto;
  storeId?: string;
  edit: boolean;
  desktop: boolean;
  reload: () => Promise<void>;
  compose: (id: string) => void;
  diagnose: () => void;
};

function probeLabel(hit: GeoOverviewDto['recentProbes'][number] | undefined): string {
  if (!hit) return '—';
  if (hit.status === 'FAILED') return '失败';
  if (hit.status !== 'SUCCEEDED') return '探测中';
  if (hit.brandRank) return '#' + hit.brandRank;
  return hit.brandMentioned ? '提及' : '未提及';
}

export function GeoSearch({ items, report: r, storeId, edit, desktop, reload, compose, diagnose }: Props) {
  const [selected, pick] = useState<Term>();
  const [mode, set] = useState('');
  const [word, write] = useState('');
  const [names, change] = useState('');
  const [category, choose] = useState('GENERAL');
  const [shot, image] = useState('');
  const [busy, wait] = useState(false);
  const [proof, show] = useState<GeoProbeEvidenceDto>();
  const [archive, toggle] = useState(false);

  function open(action: string, item?: Term) {
    pick(item);
    set(action);
    write(action === '淘汰搜索词' ? '' : item?.keyword ?? '');
    change(item?.competitorNames.join('、') ?? '');
    choose(item?.category ?? 'GENERAL');
  }

  async function submit() {
    wait(true);
    try {
      const body = {
        keyword: word.trim(),
        category,
        competitorNames: names.split(/[，、,]/).map((s) => s.trim()).filter(Boolean),
      };
      if (mode === '淘汰搜索词' && selected) await geoApi.eliminate(selected.id, word.trim() || undefined);
      else if (mode === '发起探测' && selected) await geoApi.probe(selected.id, category);
      else if (selected) await geoApi.edit(selected.id, body);
      else await geoApi.createKeyword({ ...body, storeId });
      toast.success(mode === '发起探测' ? '已提交探测，请刷新查看最新存证' : '搜索词已更新');
      set('');
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '操作失败');
    } finally {
      wait(false);
    }
  }

  const rows = items.filter((k) => k.status === (archive ? 'ARCHIVED' : 'ACTIVE'));

  return (
    <Surface tone="plain" border="hairline" radius="lg" padding="lg">
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <Heading level={2} size="section">{archive ? '已淘汰搜索词' : '监测中的搜索词'}</Heading>
            <Text size="label" tone="muted">
              搜索词 {r.activeKeywordCount} / {r.maxIntentKeywords} · 本月桌面探测 {r.monthlyProbeUsed} / {r.monthlyProbeLimit} 词次
            </Text>
          </div>
          <Button variant="text" onClick={() => toggle(!archive)}>{archive ? '返回监测' : '已淘汰'}</Button>
          {edit ? <Button variant="text" onClick={() => open('新增搜索词')}>新增搜索词</Button> : null}
        </div>
        {!rows.length ? (
          <div className="flex flex-col items-center gap-3 py-10">
            <Text tone="muted">{archive ? '暂无淘汰记录' : '顾客会怎样搜索你的门店？先从一次搜店诊断开始。'}</Text>
            {edit && !archive ? <GeoDiagnoseButton onClick={diagnose} label="立即首诊" /> : null}
          </div>
        ) : (
          <LightTable label={archive ? '已淘汰搜索词' : '监测中的搜索词'} stickyActions>
            <thead>
              <tr>
                <th>搜索问题</th>
                <th>各引擎结果</th>
                <th>咨询 / 成交</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((k) => {
                const roi = r.keywordRoiRows.find((row) => row.groupKey === k.keyword);
                return (
                  <tr key={k.id}>
                    <td>
                      <div className="flex min-w-0 flex-col gap-1">
                        <Text weight="semibold">{k.keyword}</Text>
                        <Text size="label" tone="muted">
                          {categories[k.category as GeoKeywordCategory]}
                          {(k.competitorNames ?? []).length ? ' · ' + (k.competitorNames ?? []).join(' · ') : ''}
                        </Text>
                      </div>
                    </td>
                    <td>
                      <div className="flex flex-wrap gap-1">
                        {Object.entries(engines).map(([engine, label]) => {
                          const hit = r.recentProbes.find((v) => v.keywordId === k.id && v.engine === engine);
                          return (
                            <Button
                              key={engine}
                              variant="text"
                              size="sm"
                              disabled={!hit}
                              onClick={() =>
                                hit &&
                                void geoApi.getProbeEvidence(hit.id).then((a) => show(a.data)).catch((e) => toast.error(e.message))
                              }
                            >
                              {label} {probeLabel(hit)}
                            </Button>
                          );
                        })}
                      </div>
                    </td>
                    <td>
                      {r.allowFullRoiFunnel
                        ? `${roi?.totalCount ?? 0} / ${roi?.wonCount ?? 0}`
                        : '—'}
                    </td>
                    <td>
                      {!archive && edit ? (
                        <div className="flex flex-wrap justify-end gap-1">
                          {['编辑', '淘汰搜索词', '发起探测'].map((action) => (
                            <Button
                              key={action}
                              variant="text"
                              size="sm"
                              onClick={() => {
                                open(action, k);
                                if (action === '发起探测') choose('CLOUD_LIGHT');
                              }}
                            >
                              {action}
                            </Button>
                          ))}
                          <Button size="sm" variant="text" onClick={() => compose(k.id)}>起草</Button>
                        </div>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </LightTable>
        )}
      </div>
      <Modal
        open={!!mode}
        title={mode}
        onOpenChange={() => set('')}
        footer={<Button variant="primary" disabled={busy} onClick={() => void submit()}>确认{mode}</Button>}
      >
        <div className="flex flex-col gap-3">
          {mode === '发起探测' ? (
            <>
              <Text>{word}</Text>
              <SelectInput
                aria-label="探测方式"
                value={category}
                onValueChange={choose}
                options={[
                  { label: '云端快检 · 5 积分 / 词', value: 'CLOUD_LIGHT' },
                  ...(desktop ? [{ label: '桌面实测 · 三引擎共 1 词次 · 0 积分', value: 'DESKTOP_REAL' }] : []),
                ]}
              />
            </>
          ) : (
            <>
              <TextInput
                aria-label="搜索词"
                value={word}
                onChange={(e) => write(e.target.value)}
                placeholder={mode === '淘汰搜索词' ? '替补词（留空则只归档）' : '输入顾客会搜索的问题'}
              />
              {mode !== '淘汰搜索词' ? (
                <>
                  <SelectInput
                    aria-label="意图分类"
                    options={Object.entries(categories).map(([value, label]) => ({ value, label }))}
                    value={category}
                    onValueChange={choose}
                  />
                  <TextInput
                    aria-label="竞品"
                    placeholder="竞品名称，用顿号分隔，最多 10 个"
                    value={names}
                    onChange={(e) => change(e.target.value)}
                  />
                </>
              ) : null}
            </>
          )}
        </div>
      </Modal>
      <Modal open={!!proof} onOpenChange={() => { show(undefined); image(''); }} title="搜店存证">
        {proof ? (
          <div className="flex flex-col gap-3">
            <Text>{engines[proof.engine as GeoProbeEngine]} · {new Date(proof.updatedAt).toLocaleString()}</Text>
            <StatusBadge tone={proof.brandMentioned ? 'green' : 'orange'}>
              {proof.status !== 'SUCCEEDED' ? '尚未取得有效结果' : proof.brandMentioned ? '已提及' : '未提及'}
            </StatusBadge>
            <Text>{proof.answerSummary}</Text>
            {proof.screenshotCosKey?.startsWith('file:') ? (
              <Button
                variant="text"
                onClick={() =>
                  void previewUploadedFile(proof.screenshotCosKey!.slice(5)).then(image).catch(() => toast.error('无法读取存证图片'))
                }
              >
                查看截图
              </Button>
            ) : null}
            {shot ? <img src={shot} alt="原始搜店截图" width={640} height={360} /> : null}
            <Text tone="muted">引用来源　{proof.citedDomains.join('、') || '暂无'}</Text>
            <Text>提及竞品　{proof.competitorsMentioned?.join('、') || '暂无'}</Text>
            {proof.citedUrlsJson?.filter((l) => /^https?:\/\//i.test(l.url)).map((l, i) => (
              <a className={linkClassName()} href={l.url} key={i} rel="noreferrer" target="_blank">
                {l.title || l.domain} ↗
              </a>
            ))}
          </div>
        ) : null}
      </Modal>
    </Surface>
  );
}
