import type { OfficialConnectorTemplateSpec } from '@lingshu/shared';
import { Button, InlineCallout, Modal, Text } from '@lingshu/ui';

export interface ConnectorUpgradeGuideModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly template: Pick<OfficialConnectorTemplateSpec, 'name' | 'description'> | null;
  readonly canViewBilling: boolean;
  readonly onGoBilling: () => void;
}

/** L3 行业标准业务桥接范本套餐升级温和引导居中弹窗（BR-02 / UI-01） */
export function ConnectorUpgradeGuideModal({
  open,
  onOpenChange,
  template,
  canViewBilling,
  onGoBilling,
}: ConnectorUpgradeGuideModalProps) {
  if (!template) return null;

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      size="md"
      title={`升级解锁「${template.name}」`}
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
            先看看其他模板
          </Button>
          {canViewBilling ? (
            <Button
              type="button"
              variant="primary"
              onClick={() => {
                onOpenChange(false);
                onGoBilling();
              }}
            >
              前往套餐升级
            </Button>
          ) : null}
        </div>
      }
    >
      <div className="space-y-3">
        <Text as="p" size="body">{template.description}</Text>
        <InlineCallout tone="info">
          {canViewBilling
            ? '系统桥接范本面向全能增长小队与企业定制版开放，升级后即可直接配置企业自建系统接口并授权给数字员工调用。'
            : '系统桥接范本面向全能增长小队与企业定制版开放，请联系企业管理员升级套餐后即可使用。'}
        </InlineCallout>
      </div>
    </Modal>
  );
}
