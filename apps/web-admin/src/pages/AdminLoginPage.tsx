import { useNavigate } from 'react-router';
import { AuthLayout, FeishuButton, InlineCallout } from '@lingshu/ui';

/** 管理端独立登录页（BR-01：仅提供平台管理员登录，严禁出现商家自助注册入口） */
export function AdminLoginPage() {
  const navigate = useNavigate();

  return (
    <AuthLayout
      title="登录灵枢 AI 管理控制台"
      subtitle="仅限平台运营与风控管理员访问（Control Plane）"
      highlights={['多租户治理与 KYB 审核', '算力双账本与热更新计价', 'SessionEvent 全链路回放', '合规闸门与审计溯源']}
    >
      <div className="space-y-5">
        <InlineCallout tone="info">
          认证登录流程将在下一阶段（Feature 997）接入。
        </InlineCallout>
        <FeishuButton
          type="button"
          variant="primary"
          size="lg"
          className="w-full"
          onClick={() => void navigate('/overview')}
        >
          进入工作台预览
        </FeishuButton>
      </div>
    </AuthLayout>
  );
}
