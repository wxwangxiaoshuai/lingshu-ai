import { useState } from 'react';
import type { TtsVoiceEntry } from '@lingshu/shared';
import { Button, SelectInput, Surface, Text, TextInput } from '@lingshu/ui';

export interface VoiceCatalogEditorProps {
  readonly value: readonly TtsVoiceEntry[];
  readonly onChange: (next: TtsVoiceEntry[]) => void;
}

const GENDER_OPTIONS = [
  { value: 'female', label: '女声' },
  { value: 'male', label: '男声' },
  { value: 'neutral', label: '中性' },
];

/** 语音合成模型音色清单可视化编辑器（100% 复用 @lingshu/ui，支持按模型增删自定义音色） */
export function VoiceCatalogEditor({ value, onChange }: VoiceCatalogEditorProps) {
  const [newId, setNewId] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [newGender, setNewGender] = useState<'female' | 'male' | 'neutral'>('female');

  function handleAdd() {
    const id = newId.trim();
    const label = newLabel.trim() || id;
    if (!id) return;
    if (value.some((v) => v.id === id)) return;
    onChange([...value, { id, label, gender: newGender }]);
    setNewId('');
    setNewLabel('');
  }

  function handleRemove(id: string) {
    onChange(value.filter((v) => v.id !== id));
  }

  return (
    <div className="space-y-2">
      <div className="space-y-1.5">
        {value.length === 0 ? (
          <Text size="label" tone="muted">当前无预设音色，可在下方新增或通过自定义音色标识调用。</Text>
        ) : (
          value.map((entry) => (
            <Surface
              key={entry.id}
              tone="plain" border="hairline"
              padding="sm"
              radius="md"
              className="flex items-center justify-between gap-2"
            >
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                <Text size="label" weight="medium">{entry.label}</Text>
                <Text size="label" mono tone="muted">{entry.id}</Text>
              </div>
              <Button
                type="button"
                variant="text"
                size="sm"
                onClick={() => handleRemove(entry.id)}
              >
                移除
              </Button>
            </Surface>
          ))
        )}
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
        <TextInput
          name="newVoiceId"
          autoComplete="off"
          spellCheck={false}
          aria-label="新增音色标识"
          placeholder="音色标识（如 my_brand_v1）…"
          value={newId}
          onChange={(e) => setNewId(e.target.value)}
        />
        <TextInput
          name="newVoiceLabel"
          autoComplete="off"
          aria-label="新增音色名称"
          placeholder="展示名称（如 品牌专属女声）…"
          value={newLabel}
          onChange={(e) => setNewLabel(e.target.value)}
        />
        <SelectInput
          aria-label="音色性别"
          value={newGender}
          onValueChange={(v) => setNewGender(v as 'female' | 'male' | 'neutral')}
          options={GENDER_OPTIONS}
        />
        <Button type="button" variant="secondary" size="sm" onClick={handleAdd}>
          添加音色
        </Button>
      </div>
    </div>
  );
}
