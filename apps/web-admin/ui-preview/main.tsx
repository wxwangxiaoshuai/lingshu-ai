import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { A2UISurface, AppToaster, Button, Modal, LightTable, Notification, StepRail, TopBanner, toast, Text, Heading, FormField, TextInput } from '@lingshu/ui';
import { FormPreview } from './form-preview';
import './index.css';

function ComponentPreview() {
  const [showBanner, setShowBanner] = useState(true);
  const [stepComplete, setStepComplete] = useState(false);
  return (
    <section aria-label="组件预览" className="space-y-4">
      <AppToaster />
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => {
          toast.success('已保存示例');
          Notification({
            title: '示例任务已完成',
            description: '可以查看当前步骤',
            action: { label: '完成步骤', onClick: () => setStepComplete(true) },
          });
        }}>显示两种通知</Button>
        <Modal title="确认操作" description="预览居中弹窗的键盘操作。" trigger={<Button>打开弹窗</Button>}>
          <Button onClick={() => setStepComplete(true)}>标记完成</Button>
        </Modal>
        <Modal title="任务详情" description="预览居中详情弹窗。" size="md" trigger={<Button>浏览详情</Button>}>
          <Text as="p" size="body">详情内容在弹窗内滚动查看。</Text>
        </Modal>
        <Modal title="编辑示例" description="输入内容只留在当前预览。" size="md" trigger={<Button>打开表单弹窗</Button>}>
          <FormField label="任务名称">
            {(control) => <TextInput {...control} defaultValue="准备资料" />}
          </FormField>
        </Modal>
      </div>
      {showBanner && <TopBanner tone="warn" message="示例设备离线" action={
        <Button size="sm" onClick={() => setShowBanner(false)}>恢复连接</Button>
      } />}
      <LightTable label="任务示例">
        <thead><tr><th scope="col">任务</th><th scope="col">状态</th></tr></thead>
        <tbody><tr><td>准备资料</td><td>{stepComplete ? '完成' : '处理中'}</td></tr></tbody>
      </LightTable>
      <A2UISurface>
        <Text as="h2" weight="semibold">任务进度</Text>
        <StepRail label="任务步骤" steps={[
          { id: 'prepare', label: '准备资料', status: stepComplete ? 'complete' : 'current' },
          { id: 'review', label: '核对资料', status: stepComplete ? 'current' : 'pending' },
        ]} />
        <Button onClick={() => setStepComplete(!stepComplete)}>{stepComplete ? '重置步骤' : '完成准备'}</Button>
      </A2UISurface>
    </section>
  );
}

createRoot(document.getElementById('root')!).render(
  <Text as="main" tone="default" className="mx-auto block max-w-xl space-y-6 p-5">
    <Heading level={1} size="heading">共享 UI 预览</Heading>
    <FormPreview />
    <ComponentPreview />
  </Text>,
);
