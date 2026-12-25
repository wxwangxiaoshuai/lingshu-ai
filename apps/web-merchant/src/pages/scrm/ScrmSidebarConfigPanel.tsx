import { useEffect, useState } from 'react';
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

export interface ScrmSidebarConfigPanelProps {
  readonly isTenantOwner: boolean;
  readonly onOpenPreview: () => void;
}

/** 商家端 /scrm 设置页：企微聊天侧边栏可信域名、全员即开即用开关、校验文件托管与在线探活配置面板 */
export function ScrmSidebarConfigPanel({ isTenantOwner, onOpenPreview }: ScrmSidebarConfigPanelProps) {
  const [config, setConfig] = useState<ScrmSidebarConfigDto | null>(null);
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
      const res = await scrmGroupsApi.getSidebarConfig();
      setConfig(res);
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
      await scrmGroupsApi.updateSidebarConfig({
        sidebarDomain: domainDraft.trim() || null,
      });
      toast.success('侧边栏可信域名配置已保存');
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
      await scrmGroupsApi.updateSidebarConfig({
        sidebarAllowAllActiveMembers: checked,
      });
      toast.success(
        checked
          ? '已开启全员即开即用，在职企微成员免绑定账号即可使用侧边栏'
          : '已关闭全员即开即用，未绑定协作者会话已实时失效',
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
      if (res.ok) {
        toast.success(res.message || '域名与校验文件在线探活通过');
      } else {
        toast.error(res.message || '探活失败，请检查 CNAME 解析与校验文件');
      }
      await loadConfig();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '域名探活失败');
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
      toast.success('域名归属校验文件已托管生效');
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

  return (
    <Surface tone="plain" border="hairline" radius="lg" padding="md">
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Heading level={3} size="section">
              企微聊天侧边栏配置
            </Heading>
            <StatusBadge tone={isVerified ? 'green' : 'orange'}>
              {isVerified ? '域名已验证' : '待验证域名'}
            </StatusBadge>
          </div>
          <Button variant="secondary" size="sm" onClick={onOpenPreview}>
            340px 实时预览
          </Button>
        </div>

        <Text size="label" tone="muted">
          将自有二级域名 CNAME 解析至 <Text mono>{config?.cnameTarget ?? 'localhost'}</Text>，上传企微校验文件后即可在企微聊天工具栏免登录使用灵枢 AI 副驾。
        </Text>

        <Surface tone="plain" border="hairline" radius="md" padding="sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-col gap-0.5">
              <Text size="body" weight="semibold">
                允许全部在职企微成员即开即用
              </Text>
              <Text size="label" tone="muted">
                开启后，未绑定正式灵枢账号的一线员工也能通过受限协作者会话直接使用侧边栏；关闭后立即失效。
              </Text>
            </div>
            <Switch
              name="sidebarAllowAllActiveMembers"
              aria-label="允许全部在职企微成员即开即用"
              checked={Boolean(config?.sidebarAllowAllActiveMembers)}
              disabled={!isTenantOwner || togglingAll}
              onCheckedChange={(checked) => void handleToggleAllActiveMembers(checked)}
            />
          </div>
        </Surface>

        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-[240px] flex-1">
            <TextInput
              name="sidebarDomain"
              autoComplete="off"
              spellCheck={false}
              value={domainDraft}
              onChange={(e) => setDomainDraft(e.target.value)}
              disabled={!isTenantOwner}
              placeholder="例如：scrm.yourbrand.com…"
              aria-label="侧边栏可信域名"
            />
          </div>
          {isTenantOwner && (
            <>
              <Button variant="primary" size="sm" loading={saving} onClick={() => void handleSaveDomain()}>
                保存域名
              </Button>
              <Button variant="secondary" size="sm" onClick={() => setVerifyOpen(true)}>
                托管校验文件
              </Button>
              <Button variant="secondary" size="sm" loading={probing} onClick={() => void handleProbe()}>
                一键探活
              </Button>
            </>
          )}
        </div>
      </div>

      <Modal
        open={verifyOpen}
        onOpenChange={setVerifyOpen}
        title="托管企微域名校验文件"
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
                placeholder="粘贴校验文件内的 16 位字符内容…"
              />
            )}
          </FormField>
        </div>
      </Modal>
    </Surface>
  );
}
