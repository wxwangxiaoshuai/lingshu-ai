import { Link, useNavigate } from 'react-router';
import { AuthLayout, FeishuButton, InlineCallout, toast } from '@lingshu/ui';

export function MerchantAuthPage(props: { mode: 'login' | 'register' }) {
  const navigate = useNavigate();
  const isRegister = props.mode === 'register';

  return (
    <AuthLayout
      title={isRegister ? '注册灵枢 AI 商家账号' : '登录灵枢 AI 商家工作台'}
      subtitle={
        isRegister
          ? '创建企业账号后即可免费体验 AI 经营总管家与多门店协作'
          : '使用手机号或企业账号进入商家经营工作台'
      }
      headerRight={
        <button
          type="button"
          onClick={() => toast.info('帮助中心文档即将上线')}
          className="text-label font-medium text-content-muted transition-colors hover:text-brand-action"
        >
          帮助中心
        </button>
      }
    >
      <div className="space-y-5">
        <InlineCallout tone="info">
          认证登录流程将在下一阶段（Feature 997）接入。
        </InlineCallout>
        <div className="space-y-2.5">
          <FeishuButton
            type="button"
            variant="primary"
            size="lg"
            className="w-full"
            onClick={() => void navigate('/workbench')}
          >
            进入工作台预览
          </FeishuButton>
          <div className="text-center text-label text-content-muted">
            {isRegister ? (
              <>
                已有账号？
                <Link to="/login" className="ml-1 font-medium text-brand-action hover:underline">
                  前往登录
                </Link>
              </>
            ) : (
              <>
                还没有商家账号？
                <Link to="/register" className="ml-1 font-medium text-brand-action hover:underline">
                  免费注册
                </Link>
              </>
            )}
          </div>
        </div>
      </div>
    </AuthLayout>
  );
}
