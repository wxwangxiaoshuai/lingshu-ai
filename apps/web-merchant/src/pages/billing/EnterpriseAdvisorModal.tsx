import { Check, Copy, Headphones, PhoneCall, QrCode, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { Button, Divider, Icon, Modal, Surface, Tag, Text, toast } from '@lingshu/ui';
import { useMerchantSession } from '../../session/merchant-session';

export interface EnterpriseAdvisorModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/** 大客户专属顾问联系弹窗（FR-02 / FR-C04：二维码、热线与一键复制企业信息） */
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
      title="联系企业定制专属顾问"
      description="支持对公签约、专属配额定制、多店协同部署与能量点阶梯折扣配置"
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
            我知道了
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <Surface tone="subtle" radius="lg" padding="md" className="flex flex-col items-center gap-3 text-center">
          <Surface
            tone="plain"
            border="outline"
            radius="lg"
            padding="md"
            className="flex h-36 w-36 flex-col items-center justify-center gap-2"
          >
            <Icon tone="brand">
              <QrCode className="h-10 w-10" strokeWidth={1.5} aria-hidden="true" />
            </Icon>
            <Text size="label" tone="muted">企业微信扫码添加</Text>
          </Surface>
          <div className="space-y-1">
            <div className="flex items-center justify-center gap-2">
              <Text weight="semibold">灵枢企业定制顾问团队</Text>
              <Tag tone="turquoise">1 对 1 专属服务</Tag>
            </div>
            <Text size="label" tone="muted">
              工作日 09:00–21:00 · 15 分钟内响应对公报价与方案定制
            </Text>
          </div>
        </Surface>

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
