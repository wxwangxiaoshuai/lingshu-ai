import { AssetIconPicker } from '@lingshu/ui';
import type { ConnectorDto } from '@lingshu/shared';
import {
  Button,
  Checkbox,
  ModalFormFooter,
  Modal,
  FormField,
  InlineCallout,
  StatusBadge,
  Text,
  Textarea,
  TextInput,
  toast,
} from '@lingshu/ui';
import { useEffect, useState } from 'react';
import { merchantAgentApi, type AgentSkillItemDto } from '../../api/agent-api';
import { canUserConnectConnector, isConnectorReady } from './connector-permissions';

interface TenantSkillModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly editingSkill: AgentSkillItemDto | null;
  readonly connectors: readonly ConnectorDto[];
  readonly canManageConnectors?: boolean;
  readonly onSaved: () => void;
  readonly onJumpConnector?: (connectorId: string) => void;
}

/** 租户自建 Skill 2.0 极简 4 项表单弹窗（Modal lg，不暴露底层 skillCode） */
export function TenantSkillModal({
  open,
  onOpenChange,
  editingSkill,
  connectors,
  canManageConnectors = false,
  onSaved,
  onJumpConnector,
}: TenantSkillModalProps) {
  const [title, setTitle] = useState('');
  const [icon, setIcon] = useState('document');
  const [iconBusy, setIconBusy] = useState(false);
  const [summary, setSummary] = useState('');
  const [content, setContent] = useState('');
  const [selectedSlugs, setSelectedSlugs] = useState<readonly string[]>([]);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setIcon(editingSkill?.icon ?? 'document');
    setIconBusy(false);
    setErrorMsg(null);
    if (editingSkill) {
      setTitle(editingSkill.title);
      setSummary(editingSkill.summary);
      setContent(editingSkill.content ?? '');
      setSelectedSlugs(editingSkill.requiredConnectors ?? []);
    } else {
      setTitle('');
      setSummary('');
      setContent('');
      setSelectedSlugs([]);
    }
  }, [open, editingSkill]);

  const toggleConnector = (connector: ConnectorDto) => {
    setSelectedSlugs((prev) => {
      const isSelected = prev.includes(connector.slug) || prev.includes(connector.id);
      return isSelected
        ? prev.filter((item) => item !== connector.slug && item !== connector.id)
        : [...prev, connector.slug];
    });
  };

  const handleSubmit = async () => {
    if (!title.trim() || !summary.trim() || !content.trim()) {
      setErrorMsg('请完整填写技能名称、触发场景与操作指令。');
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      if (editingSkill) {
        await merchantAgentApi.updateSkill(editingSkill.id, {
          title: title.trim(),
          icon,
          summary: summary.trim(),
          content: content.trim(),
          requiredConnectors: selectedSlugs,
        });
        toast.success('技能已更新');
      } else {
        const autoSkillCode = `skill_${Date.now().toString(36)}`;
        await merchantAgentApi.createSkill({
          skillCode: autoSkillCode,
          title: title.trim(),
          icon,
          summary: summary.trim(),
          content: content.trim(),
          requiredConnectors: selectedSlugs,
          enabled: true,
        });
        toast.success('门店自建技能已创建');
      }
      onOpenChange(false);
      onSaved();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存技能失败，请稍后重试');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={editingSkill ? '编辑门店技能' : '新建门店技能'}
      description="用自然语言沉淀门店专属工作流，数字员工会在匹配场景下自动调用。"
      footer={
        <ModalFormFooter
          onCancel={() => onOpenChange(false)}
          onSubmit={() => void handleSubmit()}
          submitLabel="保存技能"
          loading={saving || iconBusy}
        />
      }
    >
      <div className="space-y-4">
        {errorMsg ? <InlineCallout tone="error">{errorMsg}</InlineCallout> : null}

        <AssetIconPicker value={icon} fallback="document" onChange={setIcon} onBusy={setIconBusy} />
        <FormField id="tenant-skill-title" label="技能名称">
          {(control) => (
            <TextInput
              {...control}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：周末促销活动复盘"
            />
          )}
        </FormField>

        <FormField id="tenant-skill-summary" label="触发场景">
          {(control) => (
            <TextInput
              {...control}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="例如：当老板询问活动转化效果或核销数据时使用"
            />
          )}
        </FormField>

        <FormField id="tenant-skill-content" label="自然语言操作指令">
          {(control) => (
            <Textarea
              {...control}
              rows={6}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="写清楚步骤、口径、输出格式与注意事项…"
            />
          )}
        </FormField>

        <FormField label="需联动的连接器（可选）" description="勾选该技能执行时需要访问的外部系统。">
          {() =>
            connectors.length === 0 ? (
              <Text as="p" size="label" tone="muted">
                当前暂无可用连接器。
              </Text>
            ) : (
              <div className="space-y-2">
                {connectors.map((c) => {
                  const checked = selectedSlugs.includes(c.slug) || selectedSlugs.includes(c.id);
                  const ready = isConnectorReady(c);
                  const canConnect = canUserConnectConnector(c, canManageConnectors);
                  const statusLabel =
                    c.status === 'SUSPENDED_BY_PLATFORM'
                      ? '平台维护中'
                      : c.status === 'DISABLED' || !c.installedEnabled
                        ? '已停用'
                        : c.authScope === 'PLATFORM_SHARED'
                          ? '平台配置中'
                          : '未连接';
                  return (
                    <div key={c.id} className="flex items-center justify-between gap-2">
                      <Checkbox
                        checked={checked}
                        onCheckedChange={() => toggleConnector(c)}
                        label={c.name}
                      />
                      <div className="flex items-center gap-2">
                        {ready ? (
                          <StatusBadge tone="green">已连接</StatusBadge>
                        ) : (
                          <>
                            <StatusBadge tone="orange">{statusLabel}</StatusBadge>
                            {canConnect && onJumpConnector ? (
                              <Button
                                type="button"
                                variant="text"
                                size="sm"
                                onClick={() => {
                                  onOpenChange(false);
                                  onJumpConnector(c.id);
                                }}
                              >
                                去连接
                              </Button>
                            ) : null}
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          }
        </FormField>
      </div>
    </Modal>
  );
}
