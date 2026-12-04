import { useRef } from 'react';
import { ShieldAlert } from 'lucide-react';
import { Button, Drawer, Icon, Surface, Text } from '@lingshu/ui';
import { useMerchantSession } from '../session/merchant-session';
import { KYB_COPY } from '../pages/kyb/kyb-copy';
import { KybWizard } from '../pages/kyb/KybWizard';
import type { AutoDraft } from '../pages/kyb/KybAutoFlow';

/** 门禁抽屉与设置页共用同一个认证向导，关闭后草稿只留在本次会话内存。 */
export function KybGateDrawer() {
  const { user, kybPromptOpen, kybPrompt, closeKybPrompt } = useMerchantSession();
  const draftRef = useRef<AutoDraft | null>(null);
  const isOwner = user?.role === 'tenant_owner';
  const title = kybPrompt?.capabilityName ? `开通${kybPrompt.capabilityName}需完成企业认证` : '完成企业认证';
  const description = kybPrompt?.returnLabel ? `认证通过后将回到「${kybPrompt.returnLabel}」继续开通。` : undefined;

  return (
    <Drawer
      open={kybPromptOpen}
      onOpenChange={(open) => {
        if (!open) closeKybPrompt();
      }}
      title={title}
      description={description}
      footer={
        isOwner ? undefined : (
          <div className="flex justify-end">
            <Button type="button" variant="primary" onClick={closeKybPrompt}>我知道了</Button>
          </div>
        )
      }
    >
      {isOwner ? (
        <KybWizard
          surface="gate"
          returnLabel={kybPrompt?.returnLabel}
          initialDraft={draftRef.current}
          onDraft={(draft) => {
            draftRef.current = draft;
          }}
          onDone={closeKybPrompt}
          onNavigateAway={closeKybPrompt}
          onDismiss={closeKybPrompt}
        />
      ) : (
        <Surface tone="subtle" radius="md" padding="md" className="space-y-3">
          <div className="flex items-center gap-2">
            <Icon tone="brand"><ShieldAlert className="size-4" /></Icon>
            <Text size="body" weight="semibold">需要企业主理人协助办理</Text>
          </div>
          <Text as="p" size="body">{KYB_COPY.notOwner}</Text>
          <Text as="p" size="label" tone="muted">
            企业实名认证需要上传营业执照并由法定代表人本人完成人脸核身，因此仅主理人账号可发起。你可以联系企业主理人前往「设置 → 企业认证」完成办理（约 2 分钟），认证通过后当前门店即可立即开通该能力。
          </Text>
        </Surface>
      )}
    </Drawer>
  );
}
