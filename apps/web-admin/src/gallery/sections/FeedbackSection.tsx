import { useState } from 'react';
import {
  A2UISurface, AppLoadingView, Button, Card, CashierBenefitStrip, CashierCheckoutLayout, CashierReceiptSummary, CashierSuccessView, ComingSoonState, DismissibleNoticeBar,
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, EmptyState,
  FeedbackArt, FormField, InlineCallout, LightTable, MetricCapsule, Notification, PageContainer, PageSkeleton,
  PasswordInput, PhoneInput, SelectInput, SmsCodeInput, StatusBadge, StepRail, Textarea, TopBanner, Text, toast,
} from '@lingshu/ui';
import { Inbox, Star } from 'lucide-react';
import { Section, Specimen } from '../Section';

/** 提示、状态视图、表单扩展控件与旧版 L1/L2 容器 */
export function FeedbackSection() {
  const [notice, setNotice] = useState(true);
  return (
    <Section id="feedback" title="提示、状态与表单扩展" hint="四类 InlineCallout、横幅、空 / 加载 / 即将上线状态，以及登录表单用的专用输入。">
      <Specimen label="InlineCallout / StatusBadge" className="grid gap-2">
        <InlineCallout tone="info">信息提示</InlineCallout>
        <InlineCallout tone="success">操作成功</InlineCallout>
        <InlineCallout tone="warn">需要注意</InlineCallout>
        <InlineCallout tone="error">出现错误</InlineCallout>
        <div className="flex gap-2"><StatusBadge tone="green">正常</StatusBadge><StatusBadge tone="red">已冻结</StatusBadge><StatusBadge tone="orange">待核验</StatusBadge></div>
      </Specimen>
      <Specimen label="TopBanner / DismissibleNoticeBar / Notification" className="grid gap-2">
        <TopBanner tone="info" message="面试体验期还剩 3 天，升级正式方案即可无缝延续业务" action={<Button size="sm">升级正式方案</Button>} onDismiss={() => toast.info('已关闭提示')} />
        <TopBanner tone="warn" message="桌面执行端离线" action={<Button size="sm">恢复连接</Button>} />
        {notice ? <DismissibleNoticeBar badge="新功能" message="画布支持固定为工作区" actionLabel="查看" onAction={() => undefined} onDismiss={() => setNotice(false)} /> : null}
        <div><Button onClick={() => Notification({ title: '内容已生成', description: '3 条草稿等待确认', action: { label: '去查看', onClick: () => undefined } })}>弹出 Notification</Button></div>
      </Specimen>
      <Specimen label="CashierCheckoutLayout 双栏回执+扫码" className="grid gap-3">
        <CashierCheckoutLayout
          receipt={
            <CashierReceiptSummary
              planName="轻量获客组"
              planBadge="续费 · 月付"
              amountWhole="199"
              amountFrac=".00"
              lines={[
                { label: '原价', value: '¥199.00' },
                { label: '优惠抵扣', value: '¥0.00' },
                { label: '应付金额', value: '¥199.00' },
              ]}
            />
          }
          scan={<Text size="label" tone="muted">扫码区示意</Text>}
        />
      </Specimen>
      <Specimen label="CashierBenefitStrip / CashierSuccessView（收银台精装扩展）" className="grid gap-3">
        <CashierBenefitStrip summary="轻量获客组（首月特惠）· 支付后立得 15,000 能量点" savingsText="已省 ¥100.00" />
        <CashierSuccessView
          title="全能增长小队已就位！"
          subtitle="在编 AI 员工与对应权益已秒级生效"
          receiptItems={[
            { label: '实付金额', value: '¥499.00' },
            { label: '已到账能量点', value: '+55,000 点' },
          ]}
          primaryAction={<Button size="sm">立即对话 AI 经营总管家</Button>}
          secondaryAction={<Button size="sm" variant="secondary">留在订阅中心</Button>}
        />
      </Specimen>
      <Specimen label="AppLoadingView / FeedbackArt / EmptyState / ComingSoonState / PageSkeleton" className="grid gap-3 lg:grid-cols-2">
        <AppLoadingView fullscreen={false} message="正在准备 AI 经营工作台…" />
        <div className="flex items-center justify-center gap-6 py-4">
          <FeedbackArt icon={<Inbox className="h-5 w-5" strokeWidth={1.6} />} />
          <FeedbackArt tone="ok" icon={<Star className="h-5 w-5" strokeWidth={1.6} />} />
        </div>
        <EmptyState title="暂无数据" description="创建后会在这里出现" actionLabel="立即创建" onAction={() => undefined} />
        <PageSkeleton variant="table" label="列表加载中" />
        <ComingSoonState
          moduleName="经营驾驶舱"
          description="查看 AI 经营简报、核心增长指标与单点执行建议。"
          capabilities={['AI 每日经营简报', '多渠道转化漏斗', '异常指标预警', '单点优化建议']}
          homeLabel="AI 经营总管家"
          onBackHome={() => undefined}
        />
        <ComingSoonState variant="admin" moduleName="运营大盘" description="全平台核心数据指标接入中" homeLabel="系统概览" onBackHome={() => undefined} />
      </Specimen>
      <Specimen label="表单扩展：Phone / SmsCode / Password / Select / Textarea" className="grid gap-4 sm:grid-cols-2">
        <FormField label="手机号">{(c) => <PhoneInput {...c} />}</FormField>
        <FormField label="验证码">{(c) => <SmsCodeInput {...c} cooldownSeconds={0} onSendCode={() => toast.info('已发送')} />}</FormField>
        <FormField label="密码">{(c) => <PasswordInput {...c} />}</FormField>
        <FormField label="套餐">{(c) => <SelectInput id={c.id} aria-label="套餐" options={[{ value: 'a', label: '基础版' }, { value: 'b', label: '专业版' }]} />}</FormField>
        <FormField label="备注">{(c) => <Textarea {...c} rows={2} />}</FormField>
      </Specimen>
      <Specimen label="Card / MetricCapsule / DropdownMenu / StepRail / A2UISurface / LightTable / PageContainer" className="grid gap-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Card><Text>基础卡片</Text></Card>
          <MetricCapsule label="本月积分" value="12,800" subText="剩余 3,200" highlight />
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button>DropdownMenu</Button></DropdownMenuTrigger>
          <DropdownMenuContent><DropdownMenuItem>编辑</DropdownMenuItem><DropdownMenuSeparator /><DropdownMenuItem>删除</DropdownMenuItem></DropdownMenuContent>
        </DropdownMenu>
        <StepRail label="示例步骤" steps={[{ id: '1', label: '提交资料', status: 'complete' }, { id: '2', label: '审核中', status: 'current', detail: '预计 1 个工作日' }, { id: '3', label: '开通权益', status: 'pending' }]} />
        <A2UISurface><Text>A2UI 对话流卡片容器</Text></A2UISurface>
        <LightTable label="示例轻表格"><thead><tr><th>名称</th><th>状态</th></tr></thead><tbody><tr><td>示例</td><td>正常</td></tr></tbody></LightTable>
        <PageContainer title="PageContainer" description="页面标题与说明容器"><Text tone="muted">页面内容</Text></PageContainer>
      </Specimen>
    </Section>
  );
}
