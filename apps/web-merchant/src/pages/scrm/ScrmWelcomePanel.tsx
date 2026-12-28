import { useMemo, useRef } from 'react';
import { renderWelcomeTemplate, validateWelcomeTemplate } from '@lingshu/shared';
import { Button, FormField, Heading, SelectInput, Surface, Text, Textarea } from '@lingshu/ui';
import { WELCOME_INSERT_TOKENS } from './scrm-labels';
import type { ScrmChannelEntryDto } from './scrm.api';

interface ScrmWelcomePanelProps {
  readonly draft: string;
  readonly saved: string;
  readonly canManage: boolean;
  readonly entries: readonly ScrmChannelEntryDto[];
  readonly previewEntryId: string;
  readonly storeName: string;
  readonly saving: boolean;
  readonly onDraftChange: (value: string) => void;
  readonly onPreviewEntryChange: (id: string) => void;
  readonly onEditOffer: () => void;
  readonly onGoCodes: () => void;
  readonly onSave: () => void;
}

/** 新好友欢迎语：插入变量、按活码预览、编辑福利 */
export function ScrmWelcomePanel({
  draft,
  saved,
  canManage,
  entries,
  previewEntryId,
  storeName,
  saving,
  onDraftChange,
  onPreviewEntryChange,
  onEditOffer,
  onGoCodes,
  onSave,
}: ScrmWelcomePanelProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const previewEntry = entries.find((item) => item.id === previewEntryId) ?? entries[0] ?? null;
  const validation = useMemo(() => validateWelcomeTemplate(draft), [draft]);
  const previewText = useMemo(
    () =>
      renderWelcomeTemplate(
        draft,
        {
          customerName: '孙女士',
          storeName: storeName || '门店',
          sourceIntent: previewEntry?.intentTag ?? previewEntry?.sourceChannel ?? '门店咨询',
          promisedOffer: previewEntry?.promisedOffer ?? '',
        },
        true,
      ),
    [draft, previewEntry, storeName],
  );

  const insertToken = (key: string) => {
    const input = textareaRef.current;
    const token = `{${key}}`;
    if (!input) {
      onDraftChange(`${draft}${token}`);
      return;
    }
    const start = input.selectionStart ?? draft.length;
    const end = input.selectionEnd ?? draft.length;
    onDraftChange(`${draft.slice(0, start)}${token}${draft.slice(end)}`);
    requestAnimationFrame(() => {
      input.focus();
      const cursor = start + token.length;
      input.setSelectionRange(cursor, cursor);
    });
  };

  return (
    <Surface tone="plain" border="hairline" radius="lg" padding="md">
      <div className="flex h-full flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <Heading level={2} size="section">新好友欢迎语</Heading>
          <Text size="label" tone="success">0 积分</Text>
        </div>
        <Text size="label" tone="muted">客户通过活码添加顾问后，自动发送一次。</Text>
        {canManage ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <Text size="label" tone="muted">点击插入变量</Text>
            {WELCOME_INSERT_TOKENS.map((token) => (
              <Button key={token.key} variant="secondary" size="sm" onClick={() => insertToken(token.key)}>
                ＋ {token.label}
              </Button>
            ))}
          </div>
        ) : null}
        <FormField id="scrm-welcome-template" label="欢迎语">
          {(field) => (
            <Textarea
              {...field}
              ref={textareaRef}
              name="welcome"
              rows={3}
              readOnly={!canManage}
              value={draft}
              onChange={(e) => onDraftChange(e.target.value)}
            />
          )}
        </FormField>
        {!validation.valid ? <Text size="label" tone="danger">{validation.error}</Text> : null}
        <Surface tone="subtle" radius="md" padding="sm">
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Text size="label" tone="muted">客户收到的消息</Text>
              {entries.length > 0 ? (
                <SelectInput
                  aria-label="预览好友活码"
                  value={previewEntry?.id ?? ''}
                  onValueChange={onPreviewEntryChange}
                  options={entries.map((item) => ({ value: item.id, label: item.name }))}
                />
              ) : (
                <Text size="label" tone="muted">通用预览 · 暂无可用好友活码</Text>
              )}
            </div>
            <Text as="p" size="body" className="break-words whitespace-pre-wrap">{previewText}</Text>
          </div>
        </Surface>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Text size="label" tone="muted">
            {previewEntry ? `福利取自所选活码 · ${previewEntry.promisedOffer || '未设置'}` : '福利由每张好友活码单独设置'}
          </Text>
          {previewEntry ? (
            <Button variant="link" size="sm" onClick={onEditOffer}>编辑福利</Button>
          ) : (
            <Button variant="link" size="sm" onClick={onGoCodes}>前往活码与入口</Button>
          )}
        </div>
        <div className="mt-auto flex items-center justify-between gap-2">
          <Text size="label" tone="muted">{canManage ? '保存时检查内容合规性' : '企业欢迎语由老板维护'}</Text>
          <Button
            variant="primary"
            size="sm"
            disabled={!canManage || !validation.valid || draft === saved}
            loading={saving}
            onClick={onSave}
          >
            保存欢迎语
          </Button>
        </div>
      </div>
    </Surface>
  );
}
