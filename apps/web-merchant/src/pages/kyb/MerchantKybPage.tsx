import { KybWizard } from './KybWizard';

/** 设置里的企业认证页。内容直接落在设置画布上，步骤与证照按认证舞台排布。 */
export function MerchantKybPage() {
  return (
    <div className="verify-stage">
      <KybWizard surface="page" />
    </div>
  );
}
