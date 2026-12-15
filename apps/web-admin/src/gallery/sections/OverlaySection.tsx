import { useState } from 'react';
import { AboutDialog, AlertDialog, Button, CommandPalette, ModalFormFooter, Modal, Popover, Tooltip, toast } from '@lingshu/ui';
import { Section, Specimen } from '../Section';

/** 浮层类：Modal / AlertDialog / CommandPalette / AboutDialog / Toast */
export function OverlaySection() {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [formModalOpen, setFormModalOpen] = useState(false);
  return (
    <Section id="overlays" title="浮层与反馈" hint="全部基于 Radix，焦点陷阱 / Esc 关闭 / 焦点回位可直接验证。">
      <Specimen label="触发器">
        <Modal title="确认操作" description="示例居中弹窗" trigger={<Button>Modal</Button>}><Button>知道了</Button></Modal>
        <Button type="button" onClick={() => setFormModalOpen(true)}>ModalFormFooter</Button>
        <Modal
          open={formModalOpen}
          onOpenChange={setFormModalOpen}
          title="表单弹窗页脚"
          size="md"
          footer={
            <ModalFormFooter
              onCancel={() => setFormModalOpen(false)}
              onSubmit={() => {
                toast.success('已保存示例');
                setFormModalOpen(false);
              }}
              submitLabel="保存配置"
            />
          }
        >
          <p>统一取消 + 主操作页脚</p>
        </Modal>
        <AlertDialog title="删除该成员？" description="删除后不可恢复。" tone="danger" confirmLabel="删除" onConfirm={() => toast.success('已删除')} trigger={<Button variant="danger-outline">AlertDialog</Button>} />
        <Button onClick={() => setPaletteOpen(true)}>CommandPalette</Button>
        <AboutDialog version="0.1.0" trigger={<Button variant="text">关于灵枢</Button>} />
        <Button onClick={() => toast.success('已保存示例')}>Toast</Button>
        <Tooltip content="示例提示"><Button variant="text">Tooltip</Button></Tooltip>
        <Popover trigger={<Button variant="text">Popover</Button>}><p>示例气泡</p></Popover>
      </Specimen>
      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        groups={[{ heading: '页面', items: [{ id: 'overview', label: '系统概览' }, { id: 'tenants', label: '租户管理' }] }]}
        onSelect={() => setPaletteOpen(false)}
      />
    </Section>
  );
}
