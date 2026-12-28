import { useEffect, useState } from 'react';
import { Modal, Text, TextInput, ViralButton, ViralSelect, toast } from '@lingshu/ui';
import { viralApi } from '../../api/viral';

export interface ViralPromoteGeneModalProps {
  readonly target: { readonly taskId: string; readonly defaultName: string } | null;
  readonly isOwner: boolean;
  readonly readOnly: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onPromoted: () => Promise<void>;
}

/** 将已跑通的高表现任务沉淀为可复用的爆款模板 */
export function ViralPromoteGeneModal(props: ViralPromoteGeneModalProps) {
  const [name, setName] = useState('');
  const [scope, setScope] = useState<'STORE_ONLY' | 'BRAND_SHARED'>('STORE_ONLY');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!props.target) return;
    setName(props.target.defaultName.slice(0, 60));
    setScope(props.isOwner ? 'BRAND_SHARED' : 'STORE_ONLY');
  }, [props.target, props.isOwner]);

  const submit = async () => {
    if (!props.target) return;
    const trimmed = name.trim();
    if (!trimmed) {
      toast.info('请输入模板名称');
      return;
    }
    setBusy(true);
    try {
      await viralApi.promoteTaskToGene(props.target.taskId, {
        name: trimmed,
        scope: props.isOwner ? scope : 'STORE_ONLY',
      });
      toast.success('已沉淀到爆款模板库，下次可直接套用');
      props.onOpenChange(false);
      await props.onPromoted();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '沉淀爆款模板失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={Boolean(props.target)}
      onOpenChange={props.onOpenChange}
      title="沉淀为爆款模板"
      size="md"
      footer={
        <div className="flex justify-end gap-2">
          <ViralButton variant="secondary" disabled={busy} onClick={() => props.onOpenChange(false)}>
            取消
          </ViralButton>
          <ViralButton variant="primary" loading={busy} disabled={props.readOnly} onClick={() => void submit()}>
            保存到模板库
          </ViralButton>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        <Text size="label" tone="muted">
          沉淀后会提炼这条内容的开场钩子与三段叙事节奏，后续全店或本店都可一键套用创作。
        </Text>
        <div className="flex flex-col gap-1.5">
          <Text size="label" weight="medium">
            模板名称
          </Text>
          <TextInput
            aria-label="模板名称"
            name="viralGeneName"
            autoComplete="off"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如：老客对比反转探店模板"
          />
        </div>
        {props.isOwner ? (
          <div className="flex flex-col gap-1.5">
            <Text size="label" weight="medium">
              适用范围
            </Text>
            <ViralSelect
              compact={false}
              aria-label="适用范围"
              value={scope}
              onValueChange={(v) => setScope(v as 'STORE_ONLY' | 'BRAND_SHARED')}
              options={[
                { value: 'BRAND_SHARED', label: '全品牌所有门店共享' },
                { value: 'STORE_ONLY', label: '仅当前门店使用' },
              ]}
            />
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
