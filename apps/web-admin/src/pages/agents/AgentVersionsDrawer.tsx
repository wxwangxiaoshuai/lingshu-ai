import type { AgentPresetListItem, AgentPresetVersionDto } from '@lingshu/shared';
import {
  Accordion,
  AlertDialog,
  AgentAvatar,
  Button,
  Checkbox,
  Divider,
  Drawer,
  EmptyState,
  FormField,
  InlineCallout,
  Modal,
  PageSkeleton,
  SelectInput,
  StatusBadge,
  Surface,
  Tag,
  Text,
  Textarea,
  TextInput,
  toast,
} from '@lingshu/ui';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { adminCapabilityApi, type AdminSkillDto } from '../../api/capability-api';
import { BUILTIN_AGENT_TOOLS } from './AgentPresetFormDrawer';
import { AgentSkillBindingField, type SkillBindingMode } from './AgentSkillBindingField';

interface AgentVersionsDrawerProps {
  readonly preset: AgentPresetListItem | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly canManage: boolean;
  readonly skills: readonly AdminSkillDto[];
  readonly profileKeys: readonly string[];
  readonly boundPlanNames: readonly string[];
  readonly onChanged: () => void;
}

/** 管理端数字员工版本管理、能力编排、发布/回滚与灰度控制抽屉（720px） */
export function AgentVersionsDrawer({
  preset,
  open,
  onOpenChange,
  canManage,
  skills,
  profileKeys,
  boundPlanNames,
  onChanged,
}: AgentVersionsDrawerProps) {
  const navigate = useNavigate();
  const [versions, setVersions] = useState<readonly AgentPresetVersionDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const [creating, setCreating] = useState(false);
  const [systemPrompt, setSystemPrompt] = useState('');
  const [modelProfileKey, setModelProfileKey] = useState('chat.default');
  const [allowedTools, setAllowedTools] = useState<string[]>(['read_attachment', 'skill_load']);
  const [skillMode, setSkillMode] = useState<SkillBindingMode>('AUTO');
  const [boundSkillCodes, setBoundSkillCodes] = useState<string[]>([]);
  const [changeNote, setChangeNote] = useState('');
  const [savingVersion, setSavingVersion] = useState(false);

  const [publishTarget, setPublishTarget] = useState<AgentPresetVersionDto | null>(null);
  const [publishing, setPublishing] = useState(false);

  const [canaryTarget, setCanaryTarget] = useState<AgentPresetVersionDto | null>(null);
  const [canaryPercent, setCanaryPercent] = useState('10');
  const [canaryTenantsText, setCanaryTenantsText] = useState('');
  const [savingCanary, setSavingCanary] = useState(false);

  const loadVersions = useCallback(async () => {
    if (!preset) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await adminCapabilityApi.listPresetVersions(preset.agentCode);
      setVersions([...res.items].sort((a, b) => b.version - a.version));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '加载版本历史失败');
    } finally {
      setLoading(false);
    }
  }, [preset]);

  useEffect(() => {
    if (!open || !preset) return;
    setCreating(false);
    void loadVersions();
  }, [open, preset, loadVersions]);

  if (!preset) return null;

  const openNewVersionFrom = (base?: AgentPresetVersionDto) => {
    setSystemPrompt(base?.systemPrompt ?? '');
    setModelProfileKey(base?.modelProfileKey ?? profileKeys[0] ?? 'chat.default');
    setAllowedTools(base ? [...base.allowedTools] : ['read_attachment', 'skill_load']);
    setSkillMode(base?.boundSkillCodes !== null && base?.boundSkillCodes !== undefined ? 'WHITELIST' : 'AUTO');
    setBoundSkillCodes(base?.boundSkillCodes ? [...base.boundSkillCodes] : []);
    setChangeNote('');
    setCreating(true);
  };

  const toggleList = (list: string[], value: string, checked: boolean) =>
    checked ? (list.includes(value) ? list : [...list, value]) : list.filter((x) => x !== value);

  const handleSaveVersion = async (publishImmediately: boolean) => {
    if (!systemPrompt.trim()) {
      toast.error('请填写工作指令（System Prompt）');
      return;
    }
    setSavingVersion(true);
    try {
      const created = await adminCapabilityApi.createPresetVersion(preset.agentCode, {
        systemPrompt: systemPrompt.trim(),
        modelProfileKey: modelProfileKey.trim() || 'chat.default',
        allowedTools,
        boundSkillCodes: skillMode === 'AUTO' ? null : boundSkillCodes,
        changeNote: changeNote.trim(),
      });
      if (publishImmediately) {
        await adminCapabilityApi.publishPresetVersion(preset.agentCode, created.version);
        toast.success(`已创建并发布 v${created.version} 为正式版`);
      } else {
        toast.success(`已保存草稿版本 v${created.version}`);
      }
      setCreating(false);
      await loadVersions();
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存版本失败');
    } finally {
      setSavingVersion(false);
    }
  };

  const handleConfirmPublish = async () => {
    if (!publishTarget) return;
    setPublishing(true);
    try {
      await adminCapabilityApi.publishPresetVersion(preset.agentCode, publishTarget.version);
      toast.success(`已将「${preset.name}」正式版切换至 v${publishTarget.version}`);
      setPublishTarget(null);
      await loadVersions();
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '发布版本失败');
    } finally {
      setPublishing(false);
    }
  };

  const openCanaryModal = (ver: AgentPresetVersionDto) => {
    setCanaryTarget(ver);
    const isCurrentCanary = preset.canaryVersion === ver.version;
    setCanaryPercent(String(isCurrentCanary ? (preset.canaryPercent ?? 10) : 10));
    setCanaryTenantsText(isCurrentCanary ? (preset.canaryTenantIds ?? []).join('\n') : '');
  };

  const handleSaveCanary = async (disable: boolean) => {
    if (!canaryTarget) return;
    const pct = Math.max(0, Math.min(100, Math.round(Number(canaryPercent) || 0)));
    const tenantIds = canaryTenantsText
      .split(/[\s,，]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    setSavingCanary(true);
    try {
      await adminCapabilityApi.configurePresetCanary(preset.agentCode, canaryTarget.version, {
        canaryPercent: disable ? 0 : pct,
        canaryTenantIds: disable ? [] : tenantIds,
        disable,
      });
      toast.success(disable ? '已关闭灰度发布' : `已开启 v${canaryTarget.version} 灰度发布（${pct}%）`);
      setCanaryTarget(null);
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新灰度策略失败');
    } finally {
      setSavingCanary(false);
    }
  };

  const mergedProfiles = Array.from(new Set(['chat.default', ...profileKeys]));

  return (
    <>
      <Drawer
        open={open}
        onOpenChange={onOpenChange}
        size="lg"
        title={`版本与能力编排 · ${preset.name}`}
        description="管理工作指令、模型路由、绑定技能与内置工具，支持一键发布、回滚与灰度放量。"
      >
        <div className="space-y-4">
          <Surface tone="subtle" padding="sm" radius="md">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <AgentAvatar roleCode={preset.agentCode} icon={preset.icon} size="md" />
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Text as="span" size="body" weight="semibold">{preset.name}</Text>
                    <Text as="span" size="label" mono tone="muted">{preset.agentCode}</Text>
                    <StatusBadge tone={preset.publishedVersion ? 'green' : 'gray'}>
                      {preset.publishedVersion ? `正式版 v${preset.publishedVersion}` : '尚未发布'}
                    </StatusBadge>
                    {preset.canaryVersion ? (
                      <StatusBadge tone="blue">
                        灰度 v{preset.canaryVersion} · {preset.canaryPercent ?? 0}%
                      </StatusBadge>
                    ) : null}
                  </div>
                  <Text as="p" size="label" tone="muted">
                    {boundPlanNames.length > 0
                      ? `已关联套餐：${boundPlanNames.join('、')}`
                      : '当前未挂载到任何订阅套餐（发布后需在订阅计费目录挂载权益，商家端方可启用）'}
                  </Text>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {boundPlanNames.length === 0 ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      onOpenChange(false);
                      void navigate('/billing');
                    }}
                  >
                    前往配置套餐权益
                  </Button>
                ) : null}
                {canManage && !creating ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => openNewVersionFrom(versions[0])}
                  >
                    新建版本
                  </Button>
                ) : null}
              </div>
            </div>
          </Surface>

          {errorMsg ? <InlineCallout tone="error">{errorMsg}</InlineCallout> : null}

          {creating ? (
            <Surface tone="plain" padding="md" radius="md" border="hairline">
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <Text as="h3" size="body" weight="semibold">
                    新建版本（v{(versions[0]?.version ?? 0) + 1}）
                  </Text>
                  <Button type="button" variant="text" size="sm" onClick={() => setCreating(false)}>
                    取消返回列表
                  </Button>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <FormField label="模型路由策略">
                    {() => (
                      <SelectInput
                        value={modelProfileKey}
                        onValueChange={setModelProfileKey}
                        options={mergedProfiles.map((k) => ({ value: k, label: k }))}
                      />
                    )}
                  </FormField>
                  <FormField id="ver-change-note" label="版本变更说明">
                    {(field) => (
                      <TextInput
                        {...field}
                        value={changeNote}
                        onChange={(e) => setChangeNote(e.target.value)}
                        placeholder="例如：优化首轮追问话术，绑定合规审查技能"
                      />
                    )}
                  </FormField>
                </div>

                <FormField id="ver-system-prompt" label="工作指令（System Prompt）">
                  {(field) => (
                    <Textarea
                      {...field}
                      rows={6}
                      maxLength={20000}
                      value={systemPrompt}
                      onChange={(e) => setSystemPrompt(e.target.value)}
                    />
                  )}
                </FormField>

                <div className="space-y-2">
                  <Text as="p" size="label" weight="medium">内置工具权限</Text>
                  <div className="flex flex-wrap gap-4">
                    {BUILTIN_AGENT_TOOLS.map((tool) => (
                      <Checkbox
                        key={tool.code}
                        label={tool.label}
                        checked={allowedTools.includes(tool.code)}
                        onCheckedChange={(checked) =>
                          setAllowedTools((prev) => toggleList(prev, tool.code, Boolean(checked)))
                        }
                      />
                    ))}
                  </div>
                </div>

                <AgentSkillBindingField
                  mode={skillMode}
                  selectedCodes={boundSkillCodes}
                  skills={skills}
                  onModeChange={setSkillMode}
                  onSelectedCodesChange={setBoundSkillCodes}
                  onNavigateAway={() => onOpenChange(false)}
                />

                <Divider />
                <div className="flex flex-wrap justify-end gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    loading={savingVersion}
                    onClick={() => void handleSaveVersion(false)}
                  >
                    仅存草稿
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    loading={savingVersion}
                    onClick={() => void handleSaveVersion(true)}
                  >
                    保存并立即发布
                  </Button>
                </div>
              </div>
            </Surface>
          ) : loading ? (
            <PageSkeleton variant="table" label="正在加载版本历史…" />
          ) : versions.length === 0 ? (
            <EmptyState
              title="暂无版本记录"
              description="创建首个版本后，可配置工作指令、技能并发布上线。"
              action={
                canManage ? (
                  <Button type="button" variant="primary" size="sm" onClick={() => openNewVersionFrom()}>
                    新建 v1 版本
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <div className="space-y-3">
              {versions.map((ver) => {
                const isPublished = preset.publishedVersion === ver.version;
                const isCanary = preset.canaryVersion === ver.version;
                return (
                  <Surface key={ver.id} tone="plain" padding="md" radius="md" border="hairline">
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Text as="span" size="body" weight="semibold" mono>
                            v{ver.version}
                          </Text>
                          {isPublished ? (
                            <StatusBadge tone="green">当前正式版</StatusBadge>
                          ) : ver.status === 'DRAFT' ? (
                            <StatusBadge tone="gray">草稿</StatusBadge>
                          ) : (
                            <StatusBadge tone="gray">历史版本</StatusBadge>
                          )}
                          {isCanary ? (
                            <StatusBadge tone="blue">灰度 {preset.canaryPercent ?? 0}%</StatusBadge>
                          ) : null}
                          <Tag tone="gray">路由：{ver.modelProfileKey}</Tag>
                        </div>

                        {canManage ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Button
                              type="button"
                              variant="text"
                              size="sm"
                              onClick={() => openNewVersionFrom(ver)}
                            >
                              基于此版新建
                            </Button>
                            {!isPublished ? (
                              <>
                                <Button
                                  type="button"
                                  variant="text"
                                  size="sm"
                                  onClick={() => openCanaryModal(ver)}
                                >
                                  {isCanary ? '调整灰度' : '灰度发布'}
                                </Button>
                                <Button
                                  type="button"
                                  variant="primary"
                                  size="sm"
                                  onClick={() => setPublishTarget(ver)}
                                >
                                  {ver.status === 'ARCHIVED' ? '回滚至此版' : '发布正式版'}
                                </Button>
                              </>
                            ) : null}
                          </div>
                        ) : null}
                      </div>

                      {ver.changeNote ? (
                        <Text as="p" size="label" tone="muted">
                          变更说明：{ver.changeNote}
                        </Text>
                      ) : null}

                      <div className="flex flex-wrap items-center gap-1.5">
                        {ver.allowedTools.map((tool) => (
                          <Tag key={tool} tone="gray">工具：{tool}</Tag>
                        ))}
                        {ver.boundSkillCodes && ver.boundSkillCodes.length > 0 ? (
                          ver.boundSkillCodes.map((code) => (
                            <Tag key={code} tone="blue">技能：{code}</Tag>
                          ))
                        ) : (
                          <Tag tone="gray">技能：按需自动加载</Tag>
                        )}
                      </div>

                      <Accordion
                        type="single"
                        collapsible
                        items={[
                          {
                            value: 'prompt',
                            title: '查看工作指令（System Prompt）',
                            content: (
                              <Surface tone="subtle" padding="sm" radius="sm">
                                <Text as="pre" size="label" className="whitespace-pre-wrap break-words">
                                  {ver.systemPrompt}
                                </Text>
                              </Surface>
                            ),
                          },
                        ]}
                      />
                    </div>
                  </Surface>
                );
              })}
            </div>
          )}
        </div>
      </Drawer>

      <AlertDialog
        open={Boolean(publishTarget)}
        onOpenChange={(next) => {
          if (!next) setPublishTarget(null);
        }}
        title={`确认发布「${preset.name}」v${publishTarget?.version ?? ''}`}
        description="发布后，所有新发起的商家端会话将立即使用该版本的工作指令与能力配置，已有会话不受影响。"
        confirmLabel="确认发布"
        loading={publishing}
        onConfirm={() => void handleConfirmPublish()}
      />

      <Modal
        open={Boolean(canaryTarget)}
        onOpenChange={(next) => {
          if (!next) setCanaryTarget(null);
        }}
        title={`灰度发布配置 · v${canaryTarget?.version ?? ''}`}
        description="按比例或指定测试租户 ID 对新会话放量验证，确认无误后再全量发布。"
        footer={
          <div className="flex flex-wrap items-center justify-between gap-2">
            {preset.canaryVersion === canaryTarget?.version ? (
              <Button
                type="button"
                variant="danger-outline"
                size="sm"
                loading={savingCanary}
                onClick={() => void handleSaveCanary(true)}
              >
                关闭灰度
              </Button>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-2">
              <Button type="button" variant="secondary" size="sm" onClick={() => setCanaryTarget(null)}>
                取消
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                loading={savingCanary}
                onClick={() => void handleSaveCanary(false)}
              >
                保存灰度策略
              </Button>
            </div>
          </div>
        }
      >
        <div className="space-y-4">
          <FormField id="canary-percent" label="放量比例（0–100%）" description="按租户哈希确定性分流，0 表示仅白名单租户命中。">
            {(field) => (
              <TextInput
                {...field}
                type="number"
                min={0}
                max={100}
                value={canaryPercent}
                onChange={(e) => setCanaryPercent(e.target.value)}
              />
            )}
          </FormField>
          <FormField id="canary-tenants" label="灰度白名单租户 ID（可选）" description="多个租户 ID 用换行或逗号分隔，优先命中灰度版本。">
            {(field) => (
              <Textarea
                {...field}
                rows={3}
                value={canaryTenantsText}
                onChange={(e) => setCanaryTenantsText(e.target.value)}
                placeholder="例如：tnt_01..."
              />
            )}
          </FormField>
        </div>
      </Modal>
    </>
  );
}
