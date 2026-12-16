import {
  AGENT_CONNECTOR_POLICY_MODE_LABELS,
  AGENT_KB_POLICY_MODE_LABELS,
  type AgentPresetDto,
  AgentPresetVersionDto,
  ChatRoutingProfileSummaryDto,
} from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  Checkbox,
  FormField,
  InlineCallout,
  Modal,
  Text,
  Textarea,
  TextInput,
  toast,
} from '@lingshu/ui';
import { useEffect, useState } from 'react';
import { adminCapabilityApi } from '../../../api/capability-api';
import { isVersionTestedSinceLastUpdate } from './agent-category';

export interface CanaryConfigModalProps {
  readonly open: boolean;
  readonly preset: AgentPresetDto;
  readonly targetVersion: AgentPresetVersionDto | null;
  readonly chatProfiles: readonly ChatRoutingProfileSummaryDto[];
  readonly hasExistingDraft: boolean;
  readonly onClose: () => void;
  readonly onUpdated: (clonedDraftVersion?: AgentPresetVersionDto) => void;
}

/** 灰度配置与关闭灰度弹窗（支持 0~100% 流量、白名单租户、关闭归档并可选克隆为新草稿） */
export function CanaryConfigModal({
  open,
  preset,
  targetVersion,
  chatProfiles,
  hasExistingDraft,
  onClose,
  onUpdated,
}: CanaryConfigModalProps) {
  const isAlreadyCanary = targetVersion !== null && preset.canaryVersion === targetVersion.version;
  const [percent, setPercent] = useState('10');
  const [tenantIdsText, setTenantIdsText] = useState('');
  const [cloneToDraft, setCloneToDraft] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPercent(String(isAlreadyCanary ? (preset.canaryPercent ?? 10) : 10));
    setTenantIdsText((preset.canaryTenantIds ?? []).join('\n'));
    setCloneToDraft(false);
  }, [open, isAlreadyCanary, preset]);

  if (!targetVersion) return null;

  const canaryProfile = chatProfiles.find((p) => p.profileKey === targetVersion.modelProfileKey);
  const canaryRoutingBlocked = canaryProfile !== undefined && canaryProfile.status !== 'ACTIVE';
  const canaryRoutingUnbound =
    canaryProfile !== undefined && canaryProfile.status === 'ACTIVE' && canaryProfile.hasBoundModels === false;

  const parseTenantIds = () =>
    tenantIdsText
      .split(/[\n,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);

  const handleEnableOrUpdate = async () => {
    const pct = Math.trunc(Number(percent));
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      toast.error('灰度流量比例须为 0~100 的整数');
      return;
    }
    setSubmitting(true);
    try {
      await adminCapabilityApi.configurePresetCanary(preset.agentCode, targetVersion.version, {
        canaryPercent: pct,
        canaryTenantIds: parseTenantIds(),
        expectedRevision: targetVersion.configRevision,
      });
      toast.success(`已为 v${targetVersion.version} 设置灰度流量 ${pct}%`);
      onUpdated();
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '设置灰度失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDisableCanary = async () => {
    setSubmitting(true);
    try {
      const res = await adminCapabilityApi.configurePresetCanary(preset.agentCode, targetVersion.version, {
        canaryPercent: 0,
        disable: true,
        cloneToDraft: !hasExistingDraft && cloneToDraft,
      });
      toast.success(
        res.clonedDraftVersion
          ? `已关闭灰度并克隆为新草稿 v${res.clonedDraftVersion.version}`
          : `已关闭 v${targetVersion.version} 灰度并归档`,
      );
      onUpdated(res.clonedDraftVersion);
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '关闭灰度失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={isAlreadyCanary ? `管理灰度版本 v${targetVersion.version}` : `开启灰度验证 v${targetVersion.version}`}
      description="灰度期间该版本将被锁定不可修改；关闭灰度后原灰度版本将自动归档。"
      size="md"
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
            取消
          </Button>
          {isAlreadyCanary ? (
            <Button
              type="button"
              variant="danger"
              disabled={submitting}
              onClick={() => void handleDisableCanary()}
            >
              关闭灰度并归档
            </Button>
          ) : null}
          <Button
            type="button"
            variant="primary"
            disabled={submitting || canaryRoutingBlocked}
            onClick={() => void handleEnableOrUpdate()}
          >
            {submitting ? '提交中…' : isAlreadyCanary ? '保存灰度配置' : '开启灰度'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {canaryRoutingBlocked ? (
          <InlineCallout tone="error">
            模型路由「{canaryProfile.displayName}」已停用，禁止开启灰度。请先切换为启用中的对话路由。
          </InlineCallout>
        ) : canaryRoutingUnbound ? (
          <InlineCallout tone="warn">
            强警告：模型路由「{canaryProfile.displayName}」尚未绑定可用模型，开启灰度后命中灰度的对话将失败，建议先前往模型网关绑定模型。
          </InlineCallout>
        ) : null}

        <FormField label="灰度流量比例（0~100%）" description="设为 0% 时仅命中下方白名单租户">
          {(control) => (
            <TextInput
              {...control}
              type="number"
              min={0}
              max={100}
              value={percent}
              onChange={(e) => setPercent(e.target.value)}
            />
          )}
        </FormField>

        <FormField label="灰度白名单租户 ID（每行一个，可选）">
          {(control) => (
            <Textarea
              {...control}
              rows={3}
              value={tenantIdsText}
              placeholder="例如：tn_xxxx…"
              onChange={(e) => setTenantIdsText(e.target.value)}
            />
          )}
        </FormField>

        {isAlreadyCanary && !hasExistingDraft ? (
          <Checkbox
            checked={cloneToDraft}
            label="关闭灰度时自动克隆为新草稿以便继续迭代"
            onCheckedChange={(c) => setCloneToDraft(Boolean(c))}
          />
        ) : null}
      </div>
    </Modal>
  );
}

export interface PublishConfirmDialogProps {
  readonly open: boolean;
  readonly preset: AgentPresetDto;
  readonly targetVersion: AgentPresetVersionDto | null;
  readonly publishedVersionObj: AgentPresetVersionDto | null;
  readonly chatProfiles: readonly ChatRoutingProfileSummaryDto[];
  readonly onClose: () => void;
  readonly onPublished: () => void;
}

function buildPublishChangeSummary(
  published: AgentPresetVersionDto | null,
  target: AgentPresetVersionDto,
): readonly string[] {
  if (!published) return ['首次上线正式版'];
  const items: string[] = [];
  if (published.modelProfileKey !== target.modelProfileKey) items.push('对话模型路由已变更');
  if (published.systemPrompt !== target.systemPrompt) items.push('工作指令（System Prompt）已修改');
  const prevTools = new Set(published.allowedTools);
  const nextTools = new Set(target.allowedTools);
  const addedTools = [...nextTools].filter((t) => !prevTools.has(t)).length;
  const removedTools = [...prevTools].filter((t) => !nextTools.has(t)).length;
  if (addedTools > 0 || removedTools > 0) {
    items.push(`工具调整（+${addedTools} / -${removedTools}）`);
  }
  if (JSON.stringify(published.connectorPolicy) !== JSON.stringify(target.connectorPolicy)) {
    items.push(`连接器策略已调整为「${AGENT_CONNECTOR_POLICY_MODE_LABELS[target.connectorPolicy.mode]}」`);
  }
  if (JSON.stringify(published.kbPolicy) !== JSON.stringify(target.kbPolicy)) {
    items.push(`知识库策略已调整为「${AGENT_KB_POLICY_MODE_LABELS[target.kbPolicy.mode]}」`);
  }
  if (JSON.stringify(published.harnessPolicy ?? {}) !== JSON.stringify(target.harnessPolicy ?? {})) {
    items.push('运行护栏参数已调整');
  }
  if (JSON.stringify(published.hitlActionOverrides ?? {}) !== JSON.stringify(target.hitlActionOverrides ?? {})) {
    items.push('分级审批覆写规则已调整');
  }
  return items.length > 0 ? items : ['与当前正式版配置一致'];
}

/** 正式发布 / 回滚确认弹窗（内嵌路由就绪拦截、未绑模型强警告、试跑时效提醒、变更摘要与保留中灰度说明） */
export function PublishConfirmDialog({
  open,
  preset,
  targetVersion,
  publishedVersionObj,
  chatProfiles,
  onClose,
  onPublished,
}: PublishConfirmDialogProps) {
  const [submitting, setSubmitting] = useState(false);

  if (!targetVersion) return null;

  const profile = chatProfiles.find((p) => p.profileKey === targetVersion.modelProfileKey);
  const routingBlocked = profile !== undefined && profile.status !== 'ACTIVE';
  const routingUnbound =
    profile !== undefined && profile.status === 'ACTIVE' && profile.hasBoundModels === false;
  const tested = isVersionTestedSinceLastUpdate(targetVersion);
  const isRollback = targetVersion.status === 'ARCHIVED';
  const keepsOtherCanary =
    preset.canaryVersion !== null &&
    preset.canaryVersion !== undefined &&
    preset.canaryVersion !== targetVersion.version;
  const changeSummaryItems = buildPublishChangeSummary(publishedVersionObj, targetVersion);

  const handleConfirm = async () => {
    if (routingBlocked) return;
    setSubmitting(true);
    try {
      await adminCapabilityApi.publishPresetVersion(preset.agentCode, targetVersion.version, {
        expectedRevision: targetVersion.configRevision,
        expectedPublishedVersion: preset.publishedVersion,
      });
      toast.success(`已将 v${targetVersion.version} 设为正式版`);
      onPublished();
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '发布失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={isRollback ? `确认回滚到历史版本 v${targetVersion.version}？` : `确认将 v${targetVersion.version} 发布为正式版？`}
      description={
        preset.publishedVersion
          ? `原正式版 v${preset.publishedVersion} 将自动归档，新建商业会话将立即生效 v${targetVersion.version}。`
          : `v${targetVersion.version} 将成为该数字员工的首个线上正式版。`
      }
      confirmLabel={submitting ? '发布中…' : isRollback ? '确认回滚发布' : '确认正式发布'}
      cancelLabel="取消"
      loading={submitting || routingBlocked}
      onConfirm={() => void handleConfirm()}
    >
      <div className="space-y-2.5 pt-2">
        {routingBlocked ? (
          <InlineCallout tone="error">
            模型路由「{profile.displayName}」已停用，禁止发布。请先切换为启用中的对话路由后再发布。
          </InlineCallout>
        ) : routingUnbound ? (
          <InlineCallout tone="warn">
            强警告：模型路由「{profile.displayName}」尚未绑定可用模型，发布后实际对话将失败，建议先前往模型网关绑定模型。
          </InlineCallout>
        ) : null}

        {!tested ? (
          <InlineCallout tone="warn">
            该版本修改后尚未完成试跑验证，建议先前往「对话试跑」验证核心指令、工具与审批规则后再正式发布。
          </InlineCallout>
        ) : null}

        {keepsOtherCanary ? (
          <InlineCallout tone="info">
            当前灰度版 v{preset.canaryVersion} 将继续保留；如需全量切流请手动关闭灰度。
          </InlineCallout>
        ) : null}

        <Text as="p" size="label" tone="muted">
          变更摘要（相对{publishedVersionObj ? `当前正式版 v${publishedVersionObj.version}` : '首次发布'}）：
          {changeSummaryItems.join(' · ')}
        </Text>
        <Text as="p" size="label" tone="muted">
          绑定路由：{profile ? `${profile.displayName}（${profile.profileKey}）` : targetVersion.modelProfileKey} ·
          已启用工具 {targetVersion.allowedTools.length} 项 · 审批覆写 {Object.keys(targetVersion.hitlActionOverrides ?? {}).length} 条
        </Text>
      </div>
    </AlertDialog>
  );
}
