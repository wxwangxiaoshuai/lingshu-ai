import type { SidebarComplaintSafeScript, WecomComplaintScene } from '@lingshu/shared';

export interface LocalComplaintFallback {
  readonly forbiddenPhrases: readonly string[];
  readonly safeScripts: readonly SidebarComplaintSafeScript[];
  readonly evidenceTips: readonly string[];
}

/**
 * Feature 903：企微侧边栏（340px）客诉急救 4 大场景本地确定性防线（零 I/O）
 * 用于模型超时（>8s）、故障降级或 980 合规复检未通过时的安全话术兜底，保证一线 100% 永不白屏。
 */
export const COMPLAINT_FALLBACK_MATRIX: Readonly<Record<WecomComplaintScene, LocalComplaintFallback>> = {
  REFUND_DEMAND: {
    forbiddenPhrases: [
      '严禁在文字里说“概不退换”“特价商品一律不退”等无效霸王条款',
      '严禁书面承认“我们服务确实没做好/承诺没兑现”',
      '严禁情绪化顶撞或直接拉黑顾客',
    ],
    safeScripts: [
      {
        styleLabel: '稳妥降温版',
        text: '您好，非常理解您的心情，请您先别着急。我马上帮您核对一下这笔消费记录和门店退费核算细则，核实清楚后第一时间给您一个明确答复。',
        compliancePassed: true,
      },
      {
        styleLabel: '转线下核实版',
        text: '为了能更快妥善帮您处理，方便的话麻烦发一下您的订单截图或预留手机号，我们的店长会在今天内专门与您电话沟通解决方案。',
        compliancePassed: true,
      },
    ],
    evidenceTips: [
      '截图留存顾客消费核销记录、签字确认单及卡项余额明细',
      '引导顾客发送完整支付凭证，避免仅凭口头描述做退费承诺',
    ],
  },
  THREAT_12315: {
    forbiddenPhrases: [
      '千万别在聊天里写“这批货确实有问题/我们错了/赔您钱求别投诉”等书面自认',
      '千万别威胁顾客或说“你去告吧/随便投诉”刺激升级',
      '千万别私下承诺超出门店权限的现金赔偿',
    ],
    safeScripts: [
      {
        styleLabel: '稳妥降温版',
        text: '您好，您的反馈我们非常重视，门店一直严格按合规流程经营。您反映的情况我已登记，麻烦先发一下具体订单信息，我们立刻安排负责人核实并积极协商。',
        compliancePassed: true,
      },
      {
        styleLabel: '转线下核实版',
        text: '咱们把具体情况核对清楚最关键，请问您现在方便接听电话或到店沟通吗？我们的门店负责人马上跟您对接，争取尽快为您妥善解决。',
        compliancePassed: true,
      },
    ],
    evidenceTips: [
      '立刻保存完整聊天上下文与顾客提及的商品/服务凭证，切勿撤回或删改记录',
      '同步留存对应批次进货单据、质检报告或服务签收记录以备核查',
    ],
  },
  QUALITY_DOUBT: {
    forbiddenPhrases: [
      '严禁书面承认“产品过期/以次充好/操作失误/有质量缺陷”',
      '严禁做任何医疗诊断或承诺“百分百有效/包治”等违规表述',
      '严禁未经核实直接否认顾客感受引发对立',
    ],
    safeScripts: [
      {
        styleLabel: '稳妥降温版',
        text: '您好，非常重视您的体验反馈。目前仅凭文字我们还无法判断具体原因，麻烦您拍一下清晰照片和购买凭证，我们马上交由门店质检/负责人为您仔细核查。',
        compliancePassed: true,
      },
      {
        styleLabel: '转线下核实版',
        text: '为了确保核查准确，诚邀您方便时携带实物与消费凭证到店，由店长当面为您核验并协商贴心的关怀方案。',
        compliancePassed: true,
      },
    ],
    evidenceTips: [
      '请顾客提供清晰实物照片、外包装批号及消费小票截图',
      '核对门店当日留样、台账或服务技师操作记录并拍照固定',
    ],
  },
  SUSPECTED_FRAUD: {
    forbiddenPhrases: [
      '千万别在文字里主动提“私了/十倍赔偿/给您转钱封口”',
      '千万别直接指责对方“职业打假/敲诈勒索”激化矛盾',
      '千万别承认标签瑕疵或虚假宣传',
    ],
    safeScripts: [
      {
        styleLabel: '稳妥降温版',
        text: '您好，感谢您的监督反馈。门店所有商品与服务均依法合规采购与公示，您提出的问题我们已记录，将按国家法规与正规售后流程核实处理。',
        compliancePassed: true,
      },
      {
        styleLabel: '转线下核实版',
        text: '请您提供完整的购买小票、订单编号及具体诉求说明，我将统一转交公司法务与门店负责人按正规渠道与您对接。',
        compliancePassed: true,
      },
    ],
    evidenceTips: [
      '留存对方索赔金额、频繁下单或异常话术的完整截图（注意固定时间戳）',
      '立即点击下方「一键上报老板并留档」，避免单人私下转账了事',
    ],
  },
};

export function getLocalComplaintFallback(scene: WecomComplaintScene): LocalComplaintFallback {
  return COMPLAINT_FALLBACK_MATRIX[scene] ?? COMPLAINT_FALLBACK_MATRIX.THREAT_12315;
}
