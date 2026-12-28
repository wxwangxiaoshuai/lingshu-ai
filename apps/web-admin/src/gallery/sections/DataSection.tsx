import { useState } from 'react';
import {
  Accordion, BillingHero, BillingMoneyStrip, Breadcrumb, Button, ChartDistributionBar, ChartTrend, ComplianceGuide, CreditBucketMixRing, CreditBucketRatioBar, DataTable, DesktopDeviceList, DesktopFirstConnectWalk, DesktopFleetHero, DesktopPairCode, DirectoryBlank, DirectoryCell, DirectoryCount, DirectoryIdentity, DirectoryNotice, DirectoryRow, DirectorySheet, DirectoryToolbar, FaceStage, KeyValueList, MasterDetailLayout, OpsEntityCell, OpsKvRow, OpsStateDot, OpsStatsStrip, OrderBillHeader, OrderIdentityMark, OrderKvRow, OrderListTopline, OrderRecordList, OrderStatusDot, Pagination, QaImportPreview, ReachTimeTrack, RecordLines, ScrollArea, SettingsPageTitle, SplitCompareLayout, StatCard, StatusMark, Tabs, Tag, TextLineDiff, Topbar, Text, VerifyEnds, VerifyHero, VerifyRail, VerifyRecord, VerifyTip, VersionDiffTable,
  type DataTableColumn, type SortState,
} from '@lingshu/ui';
import { ShieldCheck, Store, Users, Wallet } from 'lucide-react';
import { Section, Specimen } from '../Section';

interface Row { readonly id: string; readonly name: string; readonly plan: string; readonly credit: number }
const ROWS: readonly Row[] = [
  { id: '1', name: '晨曦咖啡', plan: '专业版', credit: 12800 },
  { id: '2', name: '森林烘焙', plan: '基础版', credit: 3200 },
  { id: '3', name: '云上花艺', plan: '旗舰版', credit: 56000 },
];
const COLUMNS: readonly DataTableColumn<Row>[] = [
  { key: 'name', header: '商家', sortable: true, cell: (r) => r.name },
  { key: 'plan', header: '套餐', cell: (r) => <Tag tone="blue">{r.plan}</Tag> },
  { key: 'credit', header: '积分', numeric: true, align: 'right', sortable: true, cell: (r) => r.credit.toLocaleString() },
];

/** 数据与导航类组件：表格四态、分页、面包屑、标签页、顶栏 */
export function DataSection() {
  const [sort, setSort] = useState<SortState>({ key: 'credit', direction: 'desc' });
  const [page, setPage] = useState(2);
  const [tab, setTab] = useState<'a' | 'b'>('a');
  return (
    <Section id="data" title="数据与导航" hint="DataTable 覆盖正常 / 加载 / 空 / 错误四态。">
      <Specimen label="StatCard" className="grid gap-3 sm:grid-cols-3">
        <StatCard label="租户总数" value="128" icon={<Users className="size-4" />} delta="+6" />
        <StatCard label="本月积分消耗" value="48.2 万" icon={<Wallet className="size-4" />} hue="orange" />
        <StatCard label="待处理" value="—" />
      </Specimen>
      <Specimen label="DataTable：正常 / 加载 / 空 / 错误" className="grid gap-4">
        <DataTable label="租户" columns={COLUMNS} rows={ROWS} getRowKey={(r) => r.id} sort={sort} onSortChange={setSort} />
        <DataTable label="租户加载中" columns={COLUMNS} rows={[]} getRowKey={(r) => r.id} loading />
        <DataTable label="租户为空" columns={COLUMNS} rows={[]} getRowKey={(r) => r.id} emptyText="暂无租户" />
        <DataTable label="租户错误" columns={COLUMNS} rows={[]} getRowKey={(r) => r.id} error="加载失败" onRetry={() => undefined} />
      </Specimen>
      <Specimen label="Pagination / Breadcrumb / Tabs">
        <Pagination aria-label="示例分页" page={page} pageSize={10} total={86} onPageChange={setPage} />
        <Breadcrumb aria-label="示例面包屑" items={[{ label: '设置' }, { label: '团队成员' }]} />
        <Tabs ariaLabel="示例标签页" value={tab} onChange={setTab} items={[{ value: 'a', label: '概览' }, { value: 'b', label: '明细' }]} />
      </Specimen>
      <Specimen label="Accordion 折叠面板" className="grid gap-3">
        <Accordion
          type="multiple"
          defaultValue={['items']}
          items={[
            { value: 'items', title: '商品明细快照', meta: '2 项', content: <Text tone="muted">专业版季付套餐 × 1</Text> },
            { value: 'tx', title: '支付尝试流水', meta: '1 条', content: <Text tone="muted">微信扫码支付 · 已成交</Text> },
          ]}
        />
      </Specimen>
      <Specimen label="Topbar" className="grid gap-3">
        <Topbar leading={<Text weight="semibold">页面标题</Text>} searchPlaceholder="搜索页面或操作" />
      </Specimen>
      <Specimen label="ChartTrend / ChartDistributionBar / ScrollArea（L2）" className="grid gap-4">
        <ChartTrend
          ariaLabel="近 7 天算力趋势样张"
          data={[
            { date: '2026-11-28', consumed: 1120, granted: 0 },
            { date: '2026-12-01', consumed: 1640, granted: 5000 },
            { date: '2026-12-04', consumed: 1450, granted: 200 },
          ]}
          xKey="date"
          series={[
            { key: 'consumed', label: '每日消耗', colorIndex: 1 },
            { key: 'granted', label: '每日入账', colorIndex: 2, dashed: true },
          ]}
        />
        <ChartDistributionBar
          ariaLabel="积分桶构成样张"
          unit=" 点"
          segments={[
            { key: 'gift', label: '赠送积分', value: 1200, colorIndex: 2 },
            { key: 'sub', label: '套餐月赠', value: 8250, colorIndex: 1 },
            { key: 'topup', label: '加油包', value: 9600, colorIndex: 4 },
          ]}
        />
        <ScrollArea ariaLabel="滚动容器样张" maxHeight={96}>
          <div className="space-y-1 p-2">
            <Text as="div" tone="muted">第 1 行滚动内容示例</Text>
            <Text as="div" tone="muted">第 2 行滚动内容示例</Text>
            <Text as="div" tone="muted">第 3 行滚动内容示例</Text>
            <Text as="div" tone="muted">第 4 行滚动内容示例</Text>
          </div>
        </ScrollArea>
      </Specimen>
      <Specimen label="问答导入预览（QaImportPreview）">
        <QaImportPreview
          items={[
            {
              question: '门店几点营业？',
              similarQuestions: ['你们几点开门'],
              answer: '每日 09:30 至 21:30 营业。',
              effectiveFrom: '2026-06-01T00:00:00+08:00',
              expiresAt: null,
            },
          ]}
        />
      </Specimen>
      <Specimen label="结构化版本对照（VersionDiffTable）" className="grid gap-4">
        <VersionDiffTable
          fromVersionLabel="v12（线上生效）"
          toVersionLabel="v13（待发布）"
          rows={[
            { key: 'price', label: '专业版月付价', before: '¥499.00', after: '¥549.00', changed: true, mono: true },
            { key: 'quota', label: '月度算力配额', before: '50,000 积分', after: '55,000 积分', changed: true, mono: true },
            { key: 'overage', label: '超额倍率', before: '1.0x', after: '1.0x', changed: false, mono: true },
          ]}
        />
      </Specimen>
      <Specimen label="提示词行级文本差异（TextLineDiff）" className="grid gap-4">
        <TextLineDiff
          beforeLabel="v1（线上正式版）"
          afterLabel="v2（草稿）"
          beforeText={'你是畅营家数字员工。\n回答需遵守广告法。'}
          afterText={'你是畅营家数字员工。\n回答需遵守广告法与平台规则。\n不确定时先检索知识库。'}
        />
      </Specimen>
      <Specimen label="管理端运营表实体与状态点（OpsEntityCell / OpsStateDot）" className="grid gap-3">
        <div className="admin-ops space-y-3">
          <OpsEntityCell markName="云栖装饰" name="云栖装饰" sub="T-1086" />
          <div className="flex flex-wrap gap-4">
            <OpsStateDot>使用中</OpsStateDot>
            <OpsStateDot tone="wait">试用中</OpsStateDot>
            <OpsStateDot tone="bad">已冻结</OpsStateDot>
            <OpsStateDot tone="dim">已到期</OpsStateDot>
          </div>
        </div>
      </Specimen>
      <Specimen label="管理端运营详情 KPI / 键值行（OpsStatsStrip / OpsKvRow）" className="grid gap-3">
        <div className="admin-ops">
          <OpsStatsStrip
            items={[
              { key: 'net', label: '净可用积分', value: '11,600' },
              { key: 'held', label: '在途冻结', value: '120' },
              { key: 'debt', label: '透支负债', value: '0' },
              { key: 'exp', label: '7日临期', value: '800' },
            ]}
          />
          <OpsKvRow label="结转桶 · 2026-12-31 到期" value="1,600 积分" mono />
          <OpsKvRow label="月赠桶 · 2026-12-31 到期" value="6,500 积分" mono />
        </div>
      </Specimen>
      <Specimen label="算力积分多桶占比条（CreditBucketRatioBar：正常 / 零积分）" className="grid gap-4 lg:grid-cols-2">
        <CreditBucketRatioBar
          totalPoints={19050}
          segments={[
            { key: 'sub', label: '套餐月赠', points: 8250, hue: 'blue' },
            { key: 'topup', label: '加油包', points: 9600, hue: 'wathet' },
            { key: 'gift', label: '赠送积分', points: 1200, hue: 'turquoise' },
          ]}
        />
        <CreditBucketRatioBar
          totalPoints={0}
          segments={[
            { key: 'sub', label: '套餐月赠', points: 0, hue: 'blue' },
            { key: 'topup', label: '加油包', points: 0, hue: 'wathet' },
          ]}
        />
      </Specimen>
      <Specimen label="订阅账本舞台（BillingHero / MoneyStrip / MixRing）" className="space-y-4">
        <BillingHero
          title="轻量获客组"
          subtitle="本周期至 2026 年 12 月 31 日 · 下次发放 01 月 01 日"
          benefits={[
            { label: '每月赠送', value: '15,000 点' },
            { label: '免费空间', value: '20 GB' },
            { label: '云端并发', value: '3 路' },
            { label: '加油包', value: '标准价' },
          ]}
        />
        <BillingMoneyStrip netAvailable={11280} totalRemaining={11600} heldPoints={320} overdraftPoints={0} />
        <CreditBucketMixRing
          totalPoints={11600}
          segments={[
            { key: 'sub', label: '套餐月赠', points: 7200, hue: 'blue' },
            { key: 'topup', label: '加油包', points: 3000, hue: 'turquoise' },
            { key: 'gift', label: '活动赠送', points: 1400, hue: 'wathet' },
          ]}
        />
      </Specimen>
      <Specimen label="合规引导与触达时段轨 / 订单身份标" className="space-y-4">
        <ComplianceGuide title="什么时候需要加白？">持有对应证明时才需要登记。</ComplianceGuide>
        <ReachTimeTrack
          startMinute={9 * 60}
          endMinute={19 * 60}
          legalStartMinute={8 * 60}
          legalEndMinute={21 * 60}
          onChange={() => undefined}
        />
        <div className="flex gap-3">
          <OrderIdentityMark />
          <OrderIdentityMark energy />
        </div>
        <OrderListTopline action={<Button type="button" variant="link" size="sm">刷新</Button>} />
        <OrderRecordList
          rows={[
            {
              id: 'LS202612140831',
              subject: '轻量获客组',
              bizLabel: '续费 · 月付',
              amountLabel: '¥199.00',
              paymentLabel: '待支付',
              paymentTone: 'orange',
              fulfillmentLabel: '待履约',
              fulfillmentTone: 'dim',
              dateLabel: '2026-12-14',
              timeLabel: '14:32:08',
            },
            {
              id: 'LS202612130832',
              subject: '积分加油包',
              bizLabel: '单次购买',
              energy: true,
              amountLabel: '¥500.00',
              paymentLabel: '已支付',
              paymentTone: 'green',
              fulfillmentLabel: '履约处理中',
              fulfillmentTone: 'orange',
              dateLabel: '2026-12-13',
              timeLabel: '14:32:08',
            },
          ]}
          renderActions={() => (
            <Button type="button" variant="link" size="sm">查看详情</Button>
          )}
        />
        <OrderBillHeader
          title="轻量获客组 · 续费 · 月付"
          payment={<OrderStatusDot label="待支付" tone="orange" />}
          fulfillment={<OrderStatusDot label="待履约" tone="dim" />}
        />
        <OrderKvRow label="订单号" value="LS202612140831" />
      </Specimen>
      <Specimen label="桌面执行端舞台（Fleet / DeviceList / PairCode / Walk）" className="space-y-4">
        <DesktopFleetHero
          boundCount={3}
          maxQuota={4}
          onlineCount={2}
          idleSlots={5}
          actions={<Button type="button" variant="primary" size="sm">＋ 连接电脑</Button>}
        />
        <DesktopDeviceList
          devices={[
            {
              id: 'g1',
              name: '前台工作站',
              storeName: '云栖总店',
              online: true,
              lastSeen: '刚刚',
              busySlots: 2,
              totalSlots: 4,
            },
            {
              id: 'g2',
              name: '设计部电脑',
              storeName: '云栖总店',
              online: false,
              lastSeen: '昨天 18:42',
              busySlots: 0,
              totalSlots: 3,
            },
          ]}
          onInspect={() => undefined}
        />
        <DesktopPairCode code="482 619" />
        <DesktopFirstConnectWalk
          steps={[
            { where: '在目标电脑', title: '打开桌面执行端', copy: '登录后选择「连接企业」。', art: 'app' },
            { where: '网页 → 电脑', title: '获取并输入配对码', copy: '在电脑端输入配对码。', art: 'pin' },
            { where: '回到本页', title: '核对电脑名称', copy: '确认是自己的电脑。', art: 'verify' },
          ]}
        />
      </Specimen>
      <Specimen label="SplitCompareLayout & KeyValueList（对照工作区与结构化摘要）" className="space-y-4">
        <SplitCompareLayout
          left={{
            title: '原件 / 输入',
            subtitle: '左侧承载输入、原文或证照原件',
            content: <Text size="body" tone="muted">示例内容：全网最低价，到店即赠手冲体验券。</Text>,
          }}
          right={{
            title: '改写建议 / 核对结果',
            subtitle: '右侧展示结构化结果与处理意见',
            badge: <Tag tone="green">建议通过</Tag>,
            content: (
              <KeyValueList
                items={[
                  { key: 'status', label: '审核建议', value: '替换为「店内特惠价」' },
                  { key: 'score', label: '风险分值', value: '12 / 100', mono: true },
                ]}
              />
            ),
          }}
        />
        <MasterDetailLayout
          masterWidth="sm"
          master={<Text size="label" tone="muted">左侧主列表导航区（词库目录 / 书架）</Text>}
          detail={<Text size="body">右侧详情区，宽屏并排展示，窄屏自动上下堆叠。</Text>}
        />
      </Specimen>
      <Specimen label="SettingsPageTitle / Directory / Verify" className="grid gap-4">
        <SettingsPageTitle title="门店管理" description="管理门店信息、负责人和营业状态" />
        <DirectoryToolbar
          leading={<DirectoryCount label="营业中门店" value={3} unit="家" />}
          actions={<Text size="label" tone="muted">新建门店</Text>}
        />
        <DirectoryNotice>企业账户已冻结，当前仅可查看。</DirectoryNotice>
        <DirectorySheet label="门店目录样张" variant="stores" columns={['门店名称 / 地址', '营业状态', '关联成员', '操作']}>
          <DirectoryRow>
            <DirectoryCell>
              <DirectoryIdentity mark={<Store className="size-4" />} title="云栖装饰" meta="杭州 · 西湖区" badge="总店" />
            </DirectoryCell>
            <DirectoryCell><StatusMark tone="live">营业中</StatusMark></DirectoryCell>
            <DirectoryCell>5 人</DirectoryCell>
            <DirectoryCell ops>编辑</DirectoryCell>
          </DirectoryRow>
        </DirectorySheet>
        <DirectoryBlank title="暂无门店" />
        <VerifyTip tone="warn">营业执照右下角被遮挡，请重新提供完整清晰的执照。</VerifyTip>
        <VerifyHero icon={<ShieldCheck />} title="企业认证已生效" description="直播助播、AI 外呼等能力可按套餐开通。" />
        <VerifyRail
          label="企业认证进度样张"
          steps={[
            { id: 'info', label: '企业与法人信息', status: 'done' },
            { id: 'face', label: '法人刷脸', status: 'active' },
            { id: 'result', label: '核验结果', status: 'pending' },
          ]}
        />
        <RecordLines items={[{ label: '企业名称', value: '杭州云栖装饰有限公司' }]} />
        <VerifyRecord icon={<Store className="size-4" />} title="自动核验" meta="12 月 12 日" status={<StatusMark tone="live">通过</StatusMark>} />
        <FaceStage title="请法定代表人本人扫码核身" qr={<Text size="label" tone="muted">二维码</Text>} caption="核身完成后自动继续" />
        <VerifyEnds hint="还可免费核验 2 次"><Text size="label">下一步</Text></VerifyEnds>
      </Specimen>
    </Section>
  );
}
