import { AuthHero, BrandLogo, ConnectorAuthCard, LiquidActionProvider, StatCard, Surface, Text } from '@lingshu/ui';
import { Building2, Users } from 'lucide-react';
import { Section, Specimen } from '../Section';

const FUTURE_EXPIRES = '2099-12-31T00:00:00.000Z';
const PAST_EXPIRES = '2020-01-01T00:00:00.000Z';

const DEMO_ADAPTER = {
  directApiHandlers: {
    'connector.oauth_start': async () => ({ status: 'PENDING', popupBlocked: false, state: 'demo' }),
    'connector.complete_key': async () => ({ status: 'AUTHORIZED' }),
    'connector.auth_cancel': async () => ({ status: 'DENIED' }),
  },
};

/** 三屏样张：登录、管理端概览与 ConnectorAuthCard 7 态矩阵（示意数据，展示完整形态） */
export function ScreensSection() {
  return (
    <Section id="screens" title="三屏样张" hint="示意数据；真实页面见各端路由。">
      <Specimen label="登录屏" className="grid overflow-hidden p-0 lg:grid-cols-2">
        <Surface padding="lg" className="flex min-h-72 items-center justify-center"><BrandLogo size="lg" /></Surface>
        <div className="h-72 min-w-0"><AuthHero /></div>
      </Specimen>
      <Specimen label="管理端概览" className="grid gap-3 sm:grid-cols-3">
        <StatCard label="租户总数" value="128" icon={<Building2 className="size-4" />} delta="+6" />
        <StatCard label="活跃成员" value="1,046" icon={<Users className="size-4" />} hue="turquoise" delta="+3%" />
        <Surface tone="subtle" radius="lg" border="outline" padding="md"><Text tone="muted">数据接入中</Text></Surface>
      </Specimen>
      <Specimen label="连接器原位授权卡（ConnectorAuthCard 状态矩阵）" className="grid gap-3 lg:grid-cols-2">
        <LiquidActionProvider adapter={DEMO_ADAPTER} surfaceId="sfc_gallery_auth" catalogId="lingshu.business">
          <ConnectorAuthCard
            authRequestId="cauth_demo_oauth"
            connectorId="conn_demo_1"
            connectorName="协作文档系统"
            authMode="OAUTH_2_1"
            authScope="USER_PERSONAL"
            canConfigureInPlace={false}
            requestedScopes={['读取日程列表', '查询项目文档', '发送群通知', '读取组织通讯录']}
            status="PENDING"
            expiresAt={FUTURE_EXPIRES}
            summary="需要授权你的个人账号以读取近期会议日程。"
          />
          <ConnectorAuthCard
            authRequestId="cauth_demo_key"
            connectorId="conn_demo_2"
            connectorName="自建门店 ERP"
            authMode="API_KEY_REQUIRED"
            authScope="TENANT_SHARED"
            canConfigureInPlace
            requestedScopes={[]}
            status="PENDING"
            expiresAt={FUTURE_EXPIRES}
            summary="请填写门店 ERP 接口密钥以同步今日库存。"
          />
          <ConnectorAuthCard
            authRequestId="cauth_demo_nokey"
            connectorId="conn_demo_3"
            connectorName="自建门店 ERP"
            authMode="API_KEY_REQUIRED"
            authScope="TENANT_SHARED"
            canConfigureInPlace={false}
            requestedScopes={[]}
            status="PENDING"
            expiresAt={FUTURE_EXPIRES}
            summary="缺少团队共享接口密钥。"
          />
          <ConnectorAuthCard
            authRequestId="cauth_demo_402"
            connectorId="conn_demo_4"
            connectorName="工商企查"
            authMode="OAUTH_2_1"
            canConfigureInPlace={false}
            requestedScopes={[]}
            status="PENDING"
            expiresAt={FUTURE_EXPIRES}
            summary="需要查询工商信息。"
            creditInsufficient
            availablePoints={10}
            requiredPoints={30}
          />
          <ConnectorAuthCard
            authRequestId="cauth_demo_ok"
            connectorId="conn_demo_5"
            connectorName="协作文档系统"
            authMode="OAUTH_2_1"
            canConfigureInPlace={false}
            requestedScopes={[]}
            status="AUTHORIZED"
            expiresAt={FUTURE_EXPIRES}
            summary="已完成授权。"
          />
          <ConnectorAuthCard
            authRequestId="cauth_demo_denied"
            connectorId="conn_demo_6"
            connectorName="协作文档系统"
            authMode="OAUTH_2_1"
            canConfigureInPlace={false}
            requestedScopes={[]}
            status="DENIED"
            expiresAt={FUTURE_EXPIRES}
            summary="已取消授权。"
          />
          <ConnectorAuthCard
            authRequestId="cauth_demo_expired"
            connectorId="conn_demo_7"
            connectorName="协作文档系统"
            authMode="OAUTH_2_1"
            canConfigureInPlace={false}
            requestedScopes={[]}
            status="PENDING"
            expiresAt={PAST_EXPIRES}
            summary="已过期。"
          />
        </LiquidActionProvider>
      </Specimen>
    </Section>
  );
}
