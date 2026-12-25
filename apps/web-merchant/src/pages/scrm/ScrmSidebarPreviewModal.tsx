import { Button, Modal, SidebarPreviewDeviceFrame, Text } from '@lingshu/ui';
import { WecomSidebarPage } from '../wecom-sidebar/WecomSidebarPage';

export interface ScrmSidebarPreviewModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
}

/** 商家端 PC /scrm 340px 企微聊天侧边栏实时演练弹窗（供体验版沙箱与已接入配置页共用） */
export function ScrmSidebarPreviewModal({ open, onClose }: ScrmSidebarPreviewModalProps) {
  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="企微聊天侧边栏 340px 实时预览"
      footer={
        <div className="flex items-center justify-between gap-2">
          <Text size="label" tone="muted">
            演示模式不外发真实企微消息，不消耗积分
          </Text>
          <Button variant="primary" onClick={onClose}>
            关闭预览
          </Button>
        </div>
      }
    >
      <div className="py-2">
        <SidebarPreviewDeviceFrame title="企微聊天工具栏预览（340px）" badgeLabel="单聊 / 客户群">
          <WecomSidebarPage forceMockMode />
        </SidebarPreviewDeviceFrame>
      </div>
    </Modal>
  );
}
