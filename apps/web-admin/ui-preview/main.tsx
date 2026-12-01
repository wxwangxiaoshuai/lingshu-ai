import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { A2UISurface, AppToaster, Drawer, FeishuButton, Modal, LightTable, Notification, StepRail, TopBanner, toast } from '@lingshu/ui';
import { FormPreview } from './form-preview';
import './index.css';

function ComponentPreview() {
  const [showBanner, setShowBanner] = useState(true);
  const [stepComplete, setStepComplete] = useState(false);
  return (
    <section aria-label="组件预览" className="space-y-4">
      <AppToaster />
      <div className="flex flex-wrap gap-2">
        <FeishuButton onClick={() => {
          toast.success('已保存示例');
          Notification({
            title: '示例任务已完成',
            description: '可以查看当前步骤',
            action: { label: '完成步骤', onClick: () => setStepComplete(true) },
          });
        }}>显示两种通知</FeishuButton>
        <Modal title="确认操作" description="预览居中弹窗的键盘操作。" trigger={<FeishuButton>打开弹窗</FeishuButton>}>
          <FeishuButton onClick={() => setStepComplete(true)}>标记完成</FeishuButton>
        </Modal>
        <Drawer title="任务详情" trigger={<FeishuButton>浏览详情</FeishuButton>}>
          <p className="text-body">浏览详情时仍可操作背景页面。</p>
        </Drawer>
        <Drawer mode="form" title="编辑示例" description="输入内容只留在当前预览。" trigger={<FeishuButton>打开表单抽屉</FeishuButton>}>
          <label className="grid gap-2 text-body">任务名称
            <input className="h-control-lg rounded-lg border border-control-outline px-3" defaultValue="准备资料" />
          </label>
        </Drawer>
      </div>
      {showBanner && <TopBanner tone="warn" message="示例设备离线" action={
        <FeishuButton size="sm" onClick={() => setShowBanner(false)}>恢复连接</FeishuButton>
      } />}
      <LightTable label="任务示例">
        <thead className="bg-surface-subtle"><tr><th scope="col" className="px-3 py-2">任务</th><th scope="col" className="px-3 py-2">状态</th></tr></thead>
        <tbody><tr><td className="px-3 py-2">准备资料</td><td className="px-3 py-2">{stepComplete ? '完成' : '处理中'}</td></tr></tbody>
      </LightTable>
      <A2UISurface>
        <h2 className="font-semibold">任务进度</h2>
        <StepRail label="任务步骤" steps={[
          { id: 'prepare', label: '准备资料', status: stepComplete ? 'complete' : 'current' },
          { id: 'review', label: '核对资料', status: stepComplete ? 'current' : 'pending' },
        ]} />
        <FeishuButton onClick={() => setStepComplete(!stepComplete)}>{stepComplete ? '重置步骤' : '完成准备'}</FeishuButton>
      </A2UISurface>
    </section>
  );
}

createRoot(document.getElementById('root')!).render(
  <main className="mx-auto max-w-xl space-y-6 p-5 text-content">
    <h1 className="text-heading font-semibold">共享 UI 预览</h1>
    <FormPreview />
    <ComponentPreview />
  </main>,
);
