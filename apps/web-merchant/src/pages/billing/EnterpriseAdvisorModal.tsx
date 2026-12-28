import { Check, Copy, Headphones, PhoneCall, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { BillingHero, Button, Divider, Icon, Modal, Surface, Text, toast } from '@lingshu/ui';
import { useMerchantSession } from '../../session/merchant-session';

export interface EnterpriseAdvisorModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/** 大客户专属顾问联系弹窗（FR-02 / FR-C04：热线与一键复制企业信息） */
export function EnterpriseAdvisorModal(props: EnterpriseAdvisorModalProps) {
  const { tenant } = useMerchantSession();
  const [copied, setCopied] = useState(false);

  const enterpriseName = tenant?.name ?? '当前企业';
  const enterpriseId = tenant?.id ?? '—';

  async function handleCopyInfo() {
    const payload = `企业名称：${enterpriseName}\n企业编号：${enterpriseId}`;
    try {
      await navigator.clipboard.writeText(payload);
      setCopied(true);
      toast.success('已复制企业名称与企业编号，可直接发送给专属顾问');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('当前浏览器未授予剪贴板权限，请手动复制企业编号');
    }
  }

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="联系专属顾问"
      size="md"
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <Button type="button" variant="secondary" onClick={() => void handleCopyInfo()}>
            <Icon tone="inherit">
              {copied ? (
                <Check className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Copy className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              )}
            </Icon>
            {copied ? '已复制企业信息' : '一键复制企业信息'}
          </Button>
          <Button type="button" variant="primary" onClick={() => props.onOpenChange(false)}>
            完成
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <BillingHero title="畅营家企业定制顾问团队" subtitle="专属配额 · 多店部署 · 对公签约" crewRoles={['legal']} />
        <Surface tone="plain" border="outline" radius="md" padding="sm" className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Icon tone="brand">
                <PhoneCall className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              </Icon>
              <Text size="label" tone="muted">企业服务热线</Text>
            </div>
            <Text size="body" weight="semibold" mono>400-880-9527</Text>
          </div>
          <Divider />
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Icon tone="muted">
                <Headphones className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              </Icon>
              <Text size="label" tone="muted">当前企业</Text>
            </div>
            <Text size="label" weight="medium" truncate>{enterpriseName}</Text>
          </div>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Icon tone="muted">
                <ShieldCheck className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              </Icon>
              <Text size="label" tone="muted">企业编号</Text>
            </div>
            <Text size="label" mono tone="muted">{enterpriseId}</Text>
          </div>
        </Surface>
      </div>
    </Modal>
  );
}
