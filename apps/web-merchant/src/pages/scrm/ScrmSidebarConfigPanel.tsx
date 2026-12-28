import { useEffect, useState } from 'react';
import type { ScrmSidebarAnalyticsDto } from '@lingshu/shared';
import {
  Button,
  FormField,
  Heading,
  Modal,
  StatusBadge,
  Surface,
  Switch,
  Text,
  Textarea,
  TextInput,
  toast,
} from '@lingshu/ui';
import { scrmGroupsApi, type ScrmSidebarConfigDto } from './scrm-groups.api';
import type { ScrmOverviewDto } from './scrm.api';

export interface ScrmSidebarConfigPanelProps {
  readonly isTenantOwner: boolean;
  readonly overview?: ScrmOverviewDto | null;
  readonly onOpenPreview: () => void;
}

/** 企微配置 → 聊天侧边栏：1-2-3 步大白话向导 + 工具栏链接一键复制 + 近 30 天助攻数据与额度 + 340px 预览 */
export function ScrmSidebarConfigPanel({ isTenantOwner, overview, onOpenPreview }: ScrmSidebarConfigPanelProps) {
  const [config, setConfig] = useState<ScrmSidebarConfigDto | null>(null);
  const [analytics, setAnalytics] = useState<ScrmSidebarAnalyticsDto | null>(null);
  const [domainDraft, setDomainDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [togglingAll, setTogglingAll] = useState(false);
  const [probing, setProbing] = useState(false);
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [verifyFileName, setVerifyFileName] = useState('');
  const [verifyFileContent, setVerifyFileContent] = useState('');
  const [uploadingVerify, setUploadingVerify] = useState(false);

  const loadConfig = async () => {
    try {
      const [res, ana] = await Promise.all([
        scrmGroupsApi.getSidebarConfig(),
        scrmGroupsApi.getSidebarAnalytics(30).catch(() => null),
      ]);
      setConfig(res);
      setAnalytics(ana);
      setDomainDraft(res?.sidebarDomain ?? '');
    } catch {
      // 未绑定企微时忽略
    }
  };

  useEffect(() => {
    void loadConfig();
  }, []);

  const handleSaveDomain = async () => {
    setSaving(true);
    try {
      await scrmGroupsApi.updateSidebarConfig({ sidebarDomain: domainDraft.trim() || null });
      toast.success('专属访问域名已保存');
      await loadConfig();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleAllActiveMembers = async (checked: boolean) => {
    setTogglingAll(true);
    try {
      await scrmGroupsApi.updateSidebarConfig({ sidebarAllowAllActiveMembers: checked });
      toast.success(
        checked
          ? '已开启全员即开即用，在职企微员工免绑定账号即可使用侧边栏'
          : '已关闭全员即开即用，未绑定员工将无法打开侧边栏',
      );
      await loadConfig();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新开关失败');
    } finally {
      setTogglingAll(false);
    }
  };

  const handleProbe = async () => {
    setProbing(true);
    try {
      const res = await scrmGroupsApi.probeSidebarDomain();
      if (res.ok) toast.success(res.message || '域名与校验文件验证通过');
      else toast.error(res.message || '验证未通过，请确认域名解析与校验文件已生效');
      await loadConfig();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '在线验证失败');
    } finally {
      setProbing(false);
    }
  };

  const handleUploadVerify = async () => {
    if (!verifyFileName.trim() || !verifyFileContent.trim()) {
      toast.error('请填写校验文件名（WW_verify_*.txt）与校验内容');
      return;
    }
    setUploadingVerify(true);
    try {
      await scrmGroupsApi.uploadVerifyFile({
        fileName: verifyFileName.trim(),
        fileContent: verifyFileContent.trim(),
      });
      toast.success('归属校验文件已生效，可点击「验证域名」');
      setVerifyOpen(false);
      setVerifyFileName('');
      setVerifyFileContent('');
      await loadConfig();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '上传校验文件失败');
    } finally {
      setUploadingVerify(false);
    }
  };

  const isVerified = Boolean(config?.sidebarDomainVerifiedAt);
  const aiUsage = overview?.sidebarAiMonthlyUsage;

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <Surface tone="plain" border="hairline" radius="lg" padding="md">
          <Text size="label" tone="muted">近 30 天侧边栏 AI 助攻</Text>
          <Heading level={3} size="section" className="mt-1">
            <Text mono>{analytics?.totalAssistCount ?? 0} 次</Text>
          </Heading>
        </Surface>
        <Surface tone="plain" border="hairline" radius="lg" padding="md">
          <Text size="label" tone="muted">侧边栏一键推进商机</Text>
          <Heading level={3} size="section" className="mt-1">
            <Text mono>{analytics?.crmProgressCount ?? 0} 单</Text>
          </Heading>
        </Surface>
        <Surface tone="plain" border="hairline" radius="lg" padding="md">
          <Text size="label" tone="muted">本月侧边栏 AI 额度</Text>
          <Heading level={3} size="section" className="mt-1">
            <Text mono>
              {aiUsage
                ? aiUsage.limit === null
                  ? `已用 ${aiUsage.used} 次（不限量）`
                  : `${aiUsage.used} / ${aiUsage.limit} 次`
                : '—'}
            </Text>
          </Heading>
        </Surface>
      </div>

      <Surface tone="plain" border="hairline" radius="lg" padding="md">
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Heading level={3} size="section">3 步配通企微聊天侧边栏</Heading>
              <StatusBadge tone={isVerified ? 'green' : 'orange'}>
                {isVerified ? '已验证可用' : '待完成配置'}
              </StatusBadge>
            </div>
            <Button variant="secondary" size="sm" onClick={onOpenPreview}>
              340px 实时预览
            </Button>
          </div>

          <Surface tone="subtle" border="hairline" radius="md" padding="sm">
            <div className="flex flex-col gap-2">
              <Text size="body" weight="semibold">① 填写专属访问域名</Text>
              <Text size="label" tone="muted">
                先在域名服务商处将二级域名指向 <Text mono>{config?.cnameTarget ?? 'localhost'}</Text>，再填入下方保存。
              </Text>
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-[220px] flex-1">
                  <TextInput
                    name="sidebarDomain"
                    autoComplete="off"
                    spellCheck={false}
                    value={domainDraft}
                    onChange={(e) => setDomainDraft(e.target.value)}
                    disabled={!isTenantOwner}
                    placeholder="例如：scrm.yourbrand.com…"
                    aria-label="侧边栏专属访问域名"
                  />
                </div>
                {isTenantOwner && (
                  <Button variant="primary" size="sm" loading={saving} onClick={() => void handleSaveDomain()}>
                    保存域名
                  </Button>
                )}
              </div>
            </div>
          </Surface>

          <Surface tone="subtle" border="hairline" radius="md" padding="sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-col gap-0.5">
                <Text size="body" weight="semibold">② 上传企微归属校验文件并验证</Text>
                <Text size="label" tone="muted">
                  {config?.verifyFileName ? `已托管校验文件：${config.verifyFileName}` : '从企微后台下载校验文件后粘贴内容上传。'}
                </Text>
              </div>
              {isTenantOwner && (
                <div className="flex items-center gap-2">
                  <Button variant="secondary" size="sm" onClick={() => setVerifyOpen(true)}>上传校验文件</Button>
                  <Button variant="primary" size="sm" loading={probing} onClick={() => void handleProbe()}>验证域名</Button>
                </div>
              )}
            </div>
          </Surface>

          <Surface tone="subtle" border="hairline" radius="md" padding="sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <Text size="body" weight="semibold">③ 复制工具栏链接配置到企微后台</Text>
                <Text as="p" size="label" tone="muted" mono truncate>
                  {config?.authorizeUrl ?? '保存并验证专属域名后自动生成聊天工具栏链接'}
                </Text>
              </div>
              <Button
                variant="secondary"
                size="sm"
                disabled={!config?.authorizeUrl}
                onClick={() => {
                  if (!config?.authorizeUrl) return;
                  void navigator.clipboard?.writeText(config.authorizeUrl).catch(() => undefined);
                  toast.success('已复制企微聊天工具栏链接');
                }}
              >
                复制工具栏链接
              </Button>
            </div>
          </Surface>

          <Surface tone="plain" border="hairline" radius="md" padding="sm">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-col gap-0.5">
                <Text size="body" weight="semibold">允许全部在职企微员工免绑定直接使用</Text>
                <Text size="label" tone="muted">
                  开启后，未绑定畅营家账号的一线顾问也可直接在企微聊天右侧使用 AI 副驾；关闭后立即失效。
                </Text>
              </div>
              <Switch
                name="sidebarAllowAllActiveMembers"
                aria-label="允许全部在职企微员工免绑定直接使用"
                checked={Boolean(config?.sidebarAllowAllActiveMembers)}
                disabled={!isTenantOwner || togglingAll}
                onCheckedChange={(checked) => void handleToggleAllActiveMembers(checked)}
              />
            </div>
          </Surface>
        </div>
      </Surface>

      <Modal
        open={verifyOpen}
        onOpenChange={setVerifyOpen}
        title="上传企微域名归属校验文件"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setVerifyOpen(false)}>取消</Button>
            <Button variant="primary" loading={uploadingVerify} onClick={() => void handleUploadVerify()}>
              保存并生效
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-3">
          <FormField label="校验文件名">
            {(field) => (
              <TextInput
                {...field}
                name="verifyFileName"
                autoComplete="off"
                spellCheck={false}
                value={verifyFileName}
                onChange={(e) => setVerifyFileName(e.target.value)}
                placeholder="例如：WW_verify_AbCdEfGh1234.txt…"
              />
            )}
          </FormField>
          <FormField label="校验文件内容">
            {(field) => (
              <Textarea
                {...field}
                name="verifyFileContent"
                autoComplete="off"
                spellCheck={false}
                value={verifyFileContent}
                onChange={(e) => setVerifyFileContent(e.target.value)}
                rows={3}
                placeholder="粘贴校验文件内的字符内容…"
              />
            )}
          </FormField>
        </div>
      </Modal>
    </div>
  );
}
