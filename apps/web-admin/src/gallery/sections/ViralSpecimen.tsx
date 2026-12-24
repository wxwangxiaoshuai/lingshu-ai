import { useState } from 'react';
import {
  ViralButton,
  ViralKpiStrip,
  ViralQuotaPill,
  ViralReviewNote,
  ViralSelect,
  ViralTabs,
} from '@lingshu/ui';
import { Section, Specimen } from '../Section';

/** 追爆中心控件样张：配额、页签、KPI 字阶与统计口径 */
export function ViralSpecimen() {
  const [tab, setTab] = useState('roi');
  const [store, setStore] = useState('');
  return (
    <Section id="viral" title="追爆中心" hint="对齐 931 原型的按钮、页签、KPI 与统计口径字阶。">
      <Specimen label="ViralQuotaPill / ViralButton / ViralSelect / ViralTabs">
        <ViralQuotaPill usedKeywords={4} maxKeywords={5} usedAccounts={3} maxAccounts={5} />
        <ViralSelect
          aria-label="选择门店"
          value={store}
          onValueChange={setStore}
          options={[
            { value: '', label: '全部门店（连锁总览）' },
            { value: 'str_1', label: '静安寺旗舰店' },
          ]}
        />
        <ViralButton variant="secondary">监控配置</ViralButton>
        <ViralButton size="cta" variant="primary">发起追爆</ViralButton>
        <ViralTabs
          ariaLabel="追爆模块切换"
          value={tab}
          onChange={setTab}
          items={[
            { value: 'radar', label: '爆款雷达' },
            { value: 'tasks', label: '追爆任务' },
            { value: 'genes', label: '爆款基因库' },
            { value: 'roi', label: '效果与 ROI' },
          ]}
        />
      </Specimen>
      <Specimen label="ViralReviewNote / ViralKpiStrip" className="flex flex-col gap-4">
        <ViralReviewNote title="统计口径">
          每条作品取最新累计值。综合互动率按赞、藏、评总和除以视频播放与图文曝光总和计算。
        </ViralReviewNote>
        <ViralKpiStrip
          items={[
            { label: '近 30 天追爆发布', value: '0', subText: '桌面端错峰发布后计入' },
            { label: '累计曝光 / 播放', value: '0', subText: '桌面端 24h / 72h / 7d 自动回采' },
            { label: '累计互动（赞藏评）', value: '0', subText: '综合互动率 —' },
            { label: '归因线索 / 成交', value: '0 / 0', subText: '高意向（A 级） 0 · 成交额 ¥0.00' },
          ]}
        />
      </Specimen>
    </Section>
  );
}
