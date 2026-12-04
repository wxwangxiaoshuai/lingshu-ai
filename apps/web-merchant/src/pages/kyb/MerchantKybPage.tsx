import { Card } from '@lingshu/ui';
import { KybWizard } from './KybWizard';

/** 设置里的企业认证页。宽屏卡片 + 双栏排布 + 认证信息/认证流水双 Tab，减少下拉滚动。 */
export function MerchantKybPage() {
  return (
    <div className="w-full max-w-[1040px] py-2">
      <Card padding="lg">
        <KybWizard surface="page" />
      </Card>
    </div>
  );
}
