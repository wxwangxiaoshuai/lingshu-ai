import type { AgentInteractionMode } from '@lingshu/shared';
import { FormField, SelectInput, Surface, Text, Textarea, TextInput } from '@lingshu/ui';

const INTERACTION_MODE_OPTIONS = [
  { value: 'orchestrator_delegated', label: '由总管家调度（推荐）' },
  { value: 'dedicated_workspace', label: '岗位专属空间（扩展预留）' },
];

export interface AgentInteractionConfigFieldsProps {
  readonly isProtectedOrchestrator: boolean;
  readonly agentName: string;
  readonly interactionMode: AgentInteractionMode;
  readonly delegationPrompt: string;
  readonly workspaceRoutePath: string;
  readonly workspaceActionLabel: string;
  readonly onInteractionModeChange: (next: AgentInteractionMode) => void;
  readonly onDelegationPromptChange: (next: string) => void;
  readonly onWorkspaceRoutePathChange: (next: string) => void;
  readonly onWorkspaceActionLabelChange: (next: string) => void;
}

/** 管理端数字员工「商家端交互配置」受控字段组（零原生控件、零视觉字面量） */
export function AgentInteractionConfigFields({
  isProtectedOrchestrator,
  agentName,
  interactionMode,
  delegationPrompt,
  workspaceRoutePath,
  workspaceActionLabel,
  onInteractionModeChange,
  onDelegationPromptChange,
  onWorkspaceRoutePathChange,
  onWorkspaceActionLabelChange,
}: AgentInteractionConfigFieldsProps) {
  const displayName = agentName.trim() || '该员工';

  return (
    <Surface tone="plain" border="hairline" padding="md" radius="md" className="space-y-3">
      <div>
        <Text as="p" size="body" weight="medium">
          商家端交互配置
        </Text>
        <Text as="p" size="label" tone="muted">
          决定该数字员工在商家端团队页的入口形态与点击后的引导方式。
        </Text>
      </div>

      {isProtectedOrchestrator ? (
        <div className="space-y-1">
          <Text as="p" size="label" weight="medium">
            总管家主入口（系统锁定）
          </Text>
          <Text as="p" size="label" tone="muted">
            AI 经营总管家为商家端唯一日常对话工作台主入口，交互模式不可修改。
          </Text>
        </div>
      ) : (
        <>
          <FormField label="商家端交互模式">
            {(control) => (
              <SelectInput
                id={control.id}
                value={interactionMode === 'dedicated_workspace' ? 'dedicated_workspace' : 'orchestrator_delegated'}
                options={INTERACTION_MODE_OPTIONS}
                onValueChange={(v) => onInteractionModeChange(v as AgentInteractionMode)}
              />
            )}
          </FormField>

          {interactionMode === 'dedicated_workspace' ? (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <FormField
                label="专属空间路由 *"
                description="须为站内相对路径（以 / 开头，不能以 // 开头）"
              >
                {(control) => (
                  <TextInput
                    {...control}
                    name="workspaceRoutePath"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={200}
                    value={workspaceRoutePath}
                    placeholder="例如：/agents/copy-studio…"
                    onChange={(e) => onWorkspaceRoutePathChange(e.target.value)}
                  />
                )}
              </FormField>
              <FormField label="入口按钮文案 *" description="1~32 字，展示在商家端团队卡片底部">
                {(control) => (
                  <TextInput
                    {...control}
                    name="workspaceActionLabel"
                    autoComplete="off"
                    maxLength={32}
                    value={workspaceActionLabel}
                    placeholder="例如：打开工作室…"
                    onChange={(e) => onWorkspaceActionLabelChange(e.target.value)}
                  />
                )}
              </FormField>
            </div>
          ) : (
            <FormField
              label={`默认引导语（${delegationPrompt.length}/500，选填）`}
              description={`留空时将自动生成：帮我安排${displayName}处理这项任务：`}
            >
              {(control) => (
                <Textarea
                  {...control}
                  name="delegationPrompt"
                  autoComplete="off"
                  rows={2}
                  maxLength={500}
                  value={delegationPrompt}
                  placeholder={`例如：帮我安排${displayName}处理这项任务：`}
                  onChange={(e) => onDelegationPromptChange(e.target.value)}
                />
              )}
            </FormField>
          )}
        </>
      )}
    </Surface>
  );
}
