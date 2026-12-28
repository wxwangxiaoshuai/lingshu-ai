import { useState } from 'react';
import { AboutDialog, AlertDialog, Button, CommandPalette, ModalFormFooter, Modal, Popover, ScrollArea, Tabs, Tooltip, toast } from '@lingshu/ui';
import { Section, Specimen } from '../Section';

/** 浮层类：Modal / AlertDialog / CommandPalette / AboutDialog / Toast */
export function OverlaySection() {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [formModalOpen, setFormModalOpen] = useState(false);
  const [stableOpen, setStableOpen] = useState(false);
  const [stableTab, setStableTab] = useState('short');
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
        <Button type="button" onClick={() => setStableOpen(true)}>稳定高度</Button>
        <Modal
          open={stableOpen}
          onOpenChange={setStableOpen}
          title="详情示例"
          description="切换页签时外壳高度保持不变"
          size="md"
          viewport="stable"
          scroll="pane"
          footer={<Button type="button" variant="secondary" onClick={() => setStableOpen(false)}>关闭</Button>}
        >
          <div className="shrink-0">
            <Tabs
              ariaLabel="示例页签"
              value={stableTab}
              onChange={(value) => setStableTab(value)}
              items={[
                { value: 'short', label: '短内容' },
                { value: 'long', label: '长内容' },
              ]}
            />
          </div>
          <ScrollArea ariaLabel="示例页签内容" className="min-h-0 flex-1">
            {stableTab === 'short' ? (
              <p>这一页较短，外壳高度保持不变。</p>
            ) : (
              <div className="space-y-3">
                {Array.from({ length: 24 }, (_, index) => (
                  <p key={index}>第 {index + 1} 行长内容，用来确认切换页签时弹窗不再变高。</p>
                ))}
              </div>
            )}
          </ScrollArea>
        </Modal>
        <AlertDialog title="删除该成员？" description="删除后不可恢复。" tone="danger" confirmLabel="删除" onConfirm={() => toast.success('已删除')} trigger={<Button variant="danger-outline">AlertDialog</Button>} />
        <Button onClick={() => setPaletteOpen(true)}>CommandPalette</Button>
        <AboutDialog version="0.1.0" trigger={<Button variant="text">关于畅营家</Button>} />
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
