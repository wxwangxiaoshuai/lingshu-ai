import { useLocation, useNavigate } from 'react-router';
import { FeishuButton, Modal } from '@lingshu/ui';
import { useMerchantSession } from '../session/merchant-session';

/**
 * 直播与 AI 外呼按需实名认证引导弹窗（UI-04 / COPY-15 / COPY-16）
 * 仅在 UNVERIFIED 租户触发强监管能力或后端返回 403 TENANT_UNVERIFIED (COMPLETE_KYB) 时原位弹出
 */
export function KybGateModal() {
  const { user, kybPromptOpen, closeKybPrompt } = useMerchantSession();
  const navigate = useNavigate();
  const location = useLocation();
  const isOwner = user?.role === 'tenant_owner';

  const title = isOwner ? '开通直播与 AI 外呼需完成企业认证' : '开通此功能需要企业完成认证';
  const description = isOwner
    ? '依据电信与直播合规要求，启用 AI 外呼或直播助播前需完成 9.9 元企业实名认证（通过即立返 50 元算力积分）。'
    : 'AI 外呼与直播助播需企业完成实名认证后方可使用，请联系企业主理人前往「设置 - 企业认证」完成认证。';

  const handleGoKyb = () => {
    closeKybPrompt();
    const from = encodeURIComponent(`${location.pathname}${location.search}`);
    void navigate(`/settings/kyb?from=${from}`);
  };

  return (
    <Modal
      open={kybPromptOpen}
      onOpenChange={(open) => {
        if (!open) closeKybPrompt();
      }}
      title={title}
      description={description}
      footer={
        isOwner ? (
          <div className="flex items-center justify-end gap-2">
            <FeishuButton type="button" variant="secondary" onClick={closeKybPrompt}>
              暂不开通
            </FeishuButton>
            <FeishuButton type="button" variant="primary" onClick={handleGoKyb}>
              去完成企业认证
            </FeishuButton>
          </div>
        ) : (
          <div className="flex items-center justify-end">
            <FeishuButton type="button" variant="primary" onClick={closeKybPrompt}>
              我知道了
            </FeishuButton>
          </div>
        )
      }
    >
      <div className="rounded-xl border border-brand/15 bg-surface-selected/60 px-3.5 py-2.5 text-label text-content">
        企业认证专享福利：9.9 元认证通过即立返 50 元算力积分，并即时解锁直播助播与 AI 外呼能力。
      </div>
    </Modal>
  );
}
