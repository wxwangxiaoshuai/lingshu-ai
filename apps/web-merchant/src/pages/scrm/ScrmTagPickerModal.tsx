import { useEffect, useMemo, useState } from 'react';
import { Button, Checkbox, FormField, Modal, SelectInput, Text, TextInput, toast } from '@lingshu/ui';
import type { ScrmTagsResponseDto } from './scrm.api';

interface ScrmTagPickerModalProps {
  readonly open: boolean;
  readonly mode: 'AUTH' | 'RULE';
  readonly title: string;
  readonly description: string;
  readonly tagsData: ScrmTagsResponseDto;
  readonly selectedIds: readonly string[];
  readonly locked: boolean;
  readonly saving: boolean;
  readonly onClose: () => void;
  readonly onSync: () => void;
  readonly onSave: (ids: string[], exclusiveGroupId: string | null) => void;
}

/** 居中弹窗：授权标签组或为固定规则多选标签 */
export function ScrmTagPickerModal({
  open,
  mode,
  title,
  description,
  tagsData,
  selectedIds,
  locked,
  saving,
  onClose,
  onSync,
  onSave,
}: ScrmTagPickerModalProps) {
  const [query, setQuery] = useState('');
  const [pending, setPending] = useState<string[]>([]);
  const [exclusive, setExclusive] = useState(tagsData.tagPolicy.exclusiveGroupId ?? '');

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setPending([...selectedIds]);
    setExclusive(tagsData.tagPolicy.exclusiveGroupId ?? '');
  }, [open, selectedIds, tagsData.tagPolicy.exclusiveGroupId]);

  const groups = useMemo(() => {
    const map = new Map<string, { groupId: string; groupName: string; tags: ScrmTagsResponseDto['tags'] }>();
    for (const tag of tagsData.tags) {
      const prev = map.get(tag.wecomGroupId);
      if (prev) prev.tags = [...prev.tags, tag];
      else map.set(tag.wecomGroupId, { groupId: tag.wecomGroupId, groupName: tag.groupName, tags: [tag] });
    }
    return [...map.values()];
  }, [tagsData.tags]);

  const visibleGroups = groups.filter((group) => {
    if (mode === 'RULE' && !tagsData.tagPolicy.groupIds.includes(group.groupId)) return false;
    const hay = `${group.groupName} ${group.tags.map((t) => t.tagName).join(' ')}`;
    return hay.includes(query.trim());
  });

  const toggle = (id: string) => {
    setPending((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  return (
    <Modal
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={title}
      size="lg"
      viewport="stable"
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          {!locked ? (
            <Button variant="link" onClick={() => setPending([])}>清空选择</Button>
          ) : (
            <Text size="label" tone="muted">由企业老板统一管理</Text>
          )}
          <Button variant="secondary" onClick={onClose}>{locked ? '关闭' : '取消'}</Button>
          {!locked ? (
            <Button
              variant="primary"
              loading={saving}
              onClick={() => onSave(pending, exclusive || null)}
            >
              {mode === 'AUTH' && pending.length === 0 ? '暂停自动打标' : `保存${mode === 'AUTH' ? '选择' : '规则'}（${pending.length}）`}
            </Button>
          ) : null}
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        <Text size="body" tone="muted">{description}</Text>
        {mode === 'AUTH' && !locked ? (
          <div className="flex items-center justify-between gap-2">
            <Text size="label" tone="muted">在企微新建了标签？</Text>
            <Button variant="link" size="sm" onClick={onSync}>从企微更新标签</Button>
          </div>
        ) : null}
        <TextInput
          type="search"
          name="tagSearch"
          autoComplete="off"
          aria-label="搜索标签组或标签"
          placeholder="搜索标签组或标签…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {visibleGroups.length === 0 ? (
          <Text size="label" tone="muted">没有匹配的标签，请更换关键词。</Text>
        ) : (
          visibleGroups.map((group) =>
            mode === 'AUTH' ? (
              <Checkbox
                key={group.groupId}
                checked={pending.includes(group.groupId)}
                disabled={locked}
                onCheckedChange={() => toggle(group.groupId)}
                label={`${group.groupName}（${group.tags.map((t) => t.tagName).join('、')}）`}
              />
            ) : (
              <div key={group.groupId} className="flex flex-col gap-2">
                <Text size="label" tone="muted">
                  {group.groupName}
                  {tagsData.tagPolicy.exclusiveGroupId === group.groupId ? ' · 单选' : ''}
                </Text>
                <div className="flex flex-wrap gap-3">
                  {group.tags.map((tag) => (
                    <Checkbox
                      key={tag.wecomTagId}
                      checked={pending.includes(tag.wecomTagId)}
                      disabled={locked}
                      onCheckedChange={() => {
                        if (
                          tagsData.tagPolicy.exclusiveGroupId === group.groupId &&
                          !pending.includes(tag.wecomTagId)
                        ) {
                          const groupTagIds = new Set(group.tags.map((item) => item.wecomTagId));
                          setPending((prev) => [...prev.filter((id) => !groupTagIds.has(id)), tag.wecomTagId]);
                          return;
                        }
                        toggle(tag.wecomTagId);
                      }}
                      label={tag.tagName}
                    />
                  ))}
                </div>
              </div>
            ),
          )
        )}
        {mode === 'AUTH' && !locked ? (
          <FormField id="scrm-exclusive-group" label="哪个组每位客户只能选一个标签？">
            {(field) => (
              <SelectInput
                {...field}
                value={exclusive || '__NONE__'}
                onValueChange={(value) => setExclusive(value === '__NONE__' ? '' : value)}
                options={[
                  { value: '__NONE__', label: '不指定' },
                  ...groups
                    .filter((group) => pending.includes(group.groupId))
                    .map((group) => ({ value: group.groupId, label: group.groupName })),
                ]}
              />
            )}
          </FormField>
        ) : null}
        {mode === 'AUTH' && tagsData.tagPolicy.groupIds.some((id) => !pending.includes(id)) ? (
          <Text size="label" tone="warning">撤销授权会移除相关固定规则中的标签。</Text>
        ) : null}
      </div>
    </Modal>
  );
}
