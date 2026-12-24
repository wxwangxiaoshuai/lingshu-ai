import { useEffect, useRef, useState } from 'react';
import {
  AiMarkdown,
  Button,
  Heading,
  InlineCallout,
  Modal,
  SegmentedControl,
  SelectInput,
  Text,
  TextInput,
  Textarea,
  linkClassName,
  toast,
} from '@lingshu/ui';
import {
  GEO_SYNDICATE_CHANNEL_LABELS as channels,
  type GeoSyndicateChannel,
  type GeoSyndicateItemDto as Item,
} from '@lingshu/shared';
import { geoApi } from '../../api/geo-api';
import { GeoPublicationCode } from './GeoPublicationCode';

const STATES: Record<string, string> = {
  PUBLISHED: '已发布',
  DRAFT: '草稿',
  APPROVED: '待回填',
  PENDING_APPROVAL: '待审核',
  SCHEDULED: '定时排队中',
  FAILED: '失败',
  DISPATCHING: '桌面处理中',
  DRAFT_SAVED: '已存草稿箱',
  NEED_HUMAN: '需人工操作',
  CANCELLED: '已取消',
};

const INFOCARD_CHANNELS = new Set<string>(['XIAOHONGSHU', 'DOUYIN_IMAGETEXT']);

export function GeoContentReviewModal({
  open,
  item,
  title,
  body,
  url,
  mode,
  busy,
  edit,
  publish,
  generating,
  generateStatus,
  generateError,
  onTitle,
  onBody,
  onUrl,
  onMode,
  onClose,
  onAct,
  onReload,
}: {
  open: boolean;
  item?: Item;
  title: string;
  body: string;
  url: string;
  mode: string;
  busy: boolean;
  edit: boolean;
  publish: boolean;
  generating: boolean;
  generateStatus: string;
  generateError: string;
  onTitle: (value: string) => void;
  onBody: (value: string) => void;
  onUrl: (value: string) => void;
  onMode: (value: string) => void;
  onClose: () => void;
  onAct: (fn: () => Promise<unknown>, msg: string, closeModal?: boolean) => Promise<void>;
  onReload: () => Promise<void>;
}) {
  const [pane, setPane] = useState<'preview' | 'edit'>('preview');
  const previewRef = useRef<HTMLDivElement>(null);
  const manual = item?.channel === 'MANUAL_PACK';
  const supportsInfoCards = item ? INFOCARD_CHANNELS.has(item.channel) : false;
  const canEdit = Boolean(edit && item && !['PUBLISHED', 'DISPATCHING'].includes(item.publishStatus) && !generating);

  useEffect(() => {
    if (open) setPane('preview');
  }, [open, generating, item?.id]);

  useEffect(() => {
    if (!generating) return;
    previewRef.current?.scrollTo({ top: previewRef.current.scrollHeight });
  }, [body, generating, title]);

  return (
    <Modal
      size="xl"
      viewport="stable"
      scroll="pane"
      open={open}
      onOpenChange={onClose}
      title={generating ? '正在生成稿件' : '稿件审核与发布'}
      description={generating ? generateStatus || '正在撰写，写完后可直接修改再发布' : undefined}
      footer={
        item && !generating ? (
          <div className="flex flex-wrap justify-end gap-2">
            {canEdit ? (
              <Button
                variant="text"
                disabled={busy}
                onClick={() =>
                  void onAct(
                    () =>
                      geoApi.updateVariant(item.id, {
                        title,
                        bodyMarkdown: body,
                        expectedUpdatedAt: item.updatedAt ?? new Date().toISOString(),
                      }),
                    '已保存稿件修改并重新完成合规检查',
                    false,
                  )
                }
              >
                保存修改
              </Button>
            ) : null}
            {edit && supportsInfoCards && item.complianceState === 'PASS' ? (
              <Button
                variant="text"
                disabled={busy}
                onClick={() => void onAct(() => geoApi.regenerateInfoCards(item.id), '已重新生成 3:4 干货信息卡', false)}
              >
                重新生成信息卡
              </Button>
            ) : null}
            {item.complianceState === 'PASS' ? (
              <Button
                variant="text"
                onClick={() =>
                  void navigator.clipboard
                    .writeText(`${title}\n${body}`)
                    .then(() => toast.success('已复制当前稿件'))
                    .catch(() => toast.error('复制失败'))
                }
              >
                复制稿件
              </Button>
            ) : null}
            {publish && !['PUBLISHED', 'DISPATCHING', 'APPROVED'].includes(item.publishStatus) ? (
              <Button
                variant="primary"
                disabled={busy || item.complianceState !== 'PASS'}
                onClick={() =>
                  void onAct(
                    () => geoApi.publish(item.id, { editedTitle: title, editedBodyMarkdown: body, publishMode: mode }),
                    manual ? '已核准，可复制并回填' : '已提交桌面端，请等待执行结果',
                  )
                }
              >
                {manual
                  ? '审核图文包'
                  : mode === 'WECHAT_MASS_SEND'
                    ? '确认向全部关注者群发'
                    : mode === 'WECHAT_DRAFT_ONLY' || mode === 'AUTO_DRAFT'
                      ? '确认存入草稿箱'
                      : '确认发布'}
              </Button>
            ) : null}
          </div>
        ) : null
      }
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        {generateError ? <InlineCallout tone="error">{generateError}</InlineCallout> : null}
        {item ? (
          <Text>
            {channels[item.channel as GeoSyndicateChannel] ?? item.channel} · {STATES[item.publishStatus] ?? item.publishStatus}
            {item.softAttributionCode ? ` · 咨询暗号：${item.softAttributionCode}` : ''}
          </Text>
        ) : generating ? (
          <Text tone="muted" aria-live="polite">
            {generateStatus || '正在根据本店资料撰写稿件…'}
          </Text>
        ) : null}

        {canEdit ? (
          <SegmentedControl
            aria-label="稿件查看方式"
            value={pane}
            onValueChange={setPane}
            options={[
              { value: 'preview', label: '阅读预览' },
              { value: 'edit', label: '修改原文' },
            ]}
          />
        ) : null}

        {pane === 'edit' && canEdit ? (
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
            <TextInput aria-label="稿件标题" value={title} onChange={(e) => onTitle(e.target.value)} />
            <Textarea aria-label="正文" rows={16} value={body} onChange={(e) => onBody(e.target.value)} />
          </div>
        ) : (
          <div ref={previewRef} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
            {title ? <Heading level={2} size="section">{title}</Heading> : null}
            {body ? (
              <AiMarkdown content={body} streaming={generating} />
            ) : (
              <Text tone="muted">{generating ? '稿件正在写出，请稍候…' : '暂无正文'}</Text>
            )}
          </div>
        )}

        {item?.channel === 'WECHAT_MP' && !generating ? (
          <>
            <SelectInput
              aria-label="公众号发布方式"
              value={mode}
              onValueChange={onMode}
              options={[
                { value: 'WECHAT_DRAFT_ONLY', label: '仅存草稿箱' },
                { value: 'WECHAT_MASS_SEND', label: '正式群发 · 每日一次，需管理员扫码' },
              ]}
            />
            {item.desktopExecutionId && publish && ['DISPATCHING', 'NEED_HUMAN'].includes(item.publishStatus) ? (
              <GeoPublicationCode
                id={item.desktopExecutionId}
                finish={() => {
                  onClose();
                  void onReload();
                }}
              />
            ) : null}
          </>
        ) : null}

        {item?.publishedUrl && /^https?:\/\//i.test(item.publishedUrl) ? (
          <a className={linkClassName()} rel="noreferrer" target="_blank" href={item.publishedUrl}>
            查看已发布内容 ↗
          </a>
        ) : null}
        {item &&
        publish &&
        ['PUBLISHED', 'APPROVED', 'DRAFT_SAVED', 'NEED_HUMAN'].includes(item.publishStatus) &&
        item.complianceState === 'PASS' ? (
          <div className="flex gap-2">
            <TextInput aria-label="发布链接" placeholder="https://…" value={url} onChange={(e) => onUrl(e.target.value)} />
            <Button
              variant="text"
              disabled={busy || !/^https?:\/\//i.test(url)}
              onClick={() => void onAct(() => geoApi.submitBacklink(item.id, url), '已回填链接')}
            >
              回填链接
            </Button>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
