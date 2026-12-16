import {
  Button,
  Checkbox,
  InlineCallout,
  SegmentedControl,
  Surface,
  Text,
} from '@lingshu/ui';
import { useNavigate } from 'react-router';
import type { AdminSkillDto } from '../../api/capability-api';

export type SkillBindingMode = 'AUTO' | 'WHITELIST';

interface AgentSkillBindingFieldProps {
  readonly mode: SkillBindingMode;
  readonly selectedCodes: readonly string[];
  readonly skills: readonly AdminSkillDto[];
  readonly onModeChange: (mode: SkillBindingMode) => void;
  readonly onSelectedCodesChange: (codes: string[]) => void;
  readonly onNavigateAway?: () => void;
}

/** 数字员工技能绑定区块：始终可见，区分「按需自动发现」与「白名单指定」两种策略 */
export function AgentSkillBindingField({
  mode,
  selectedCodes,
  skills,
  onModeChange,
  onSelectedCodesChange,
  onNavigateAway,
}: AgentSkillBindingFieldProps) {
  const navigate = useNavigate();

  const toggleCode = (code: string, checked: boolean) => {
    const next = checked
      ? selectedCodes.includes(code)
        ? [...selectedCodes]
        : [...selectedCodes, code]
      : selectedCodes.filter((item) => item !== code);
    onSelectedCodesChange(next);
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Text as="p" size="label" weight="medium">
          技能（Skill）装配策略
        </Text>
        <SegmentedControl<SkillBindingMode>
          aria-label="技能装配策略"
          value={mode}
          onValueChange={onModeChange}
          options={[
            { value: 'AUTO', label: '自动按需发现' },
            { value: 'WHITELIST', label: '仅限指定技能' },
          ]}
        />
      </div>

      {mode === 'AUTO' ? (
        <Text as="p" size="label" tone="muted">
          运行时将自动发现全部已启用的平台技能、匹配行业的行业技能及商家自建技能，由数字员工按需加载（推荐总管家与通用员工使用）。
        </Text>
      ) : skills.length === 0 ? (
        <InlineCallout tone="info">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>当前尚未创建平台或行业技能。若不勾选，该员工仅能使用商家门店自建技能。</span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                onNavigateAway?.();
                void navigate('/connectors?tab=skills');
              }}
            >
              去新建技能
            </Button>
          </div>
        </InlineCallout>
      ) : (
        <Surface tone="plain" border="hairline" radius="md" padding="sm" className="space-y-2">
          <Text as="p" size="label" tone="muted">
            已选 {selectedCodes.length} 项（仅允许加载所选平台/行业技能 + 商家门店自建技能；全不选表示不加载任何平台/行业技能）：
          </Text>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {skills.map((skill) => (
              <Checkbox
                key={skill.id}
                label={skill.title}
                checked={selectedCodes.includes(skill.skillCode)}
                onCheckedChange={(checked) => toggleCode(skill.skillCode, Boolean(checked))}
              />
            ))}
          </div>
        </Surface>
      )}
    </div>
  );
}
