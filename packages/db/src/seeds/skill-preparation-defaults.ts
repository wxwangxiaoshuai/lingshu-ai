import { KB_BIZ_SCOPE_CATEGORY_LABELS, type KbBizScopeCategory, type SkillPreparation } from '@lingshu/shared';

// 只声明岗位所需的业务资料类型，不预设商家已绑定资料或已完成授权。
const guides: Record<string, [string, KbBizScopeCategory, string]> = {
  orch_goal_breakdown: ['目标与周期', 'store_operations', '仅制定计划，对外动作走审批确认'],
  orch_cross_role_dispatch: ['活动目标与截止时间', 'marketing_campaign', '对外发布与群发按审批策略执行'],
  orch_daily_briefing: ['简报日期或关注维度', 'store_operations', '仅汇总真实经营数据与待办'],
  acq_viral_clone: ['同城行业词或对标爆款方向', 'marketing_campaign', '成稿经合规检查，发布前需确认'],
  acq_campaign_plan: ['活动主题、客单与期望时段', 'marketing_campaign', '不自行投放，发布前需确认'],
  acq_promo_copy: ['主推产品、卖点与目标平台', 'brand_product', '结合本店实拍素材起草，发布前需确认'],
  acq_invite_script: ['邀请对象与活动时间', 'marketing_campaign', '仅输出可直接复制话术，不自动发送'],
  geo_ai_diagnosis: ['门店名称、主营业务与城市', 'brand_product', '首诊不编造事实，上线名片页前需确认'],
  geo_anchor_page_architect: ['门店地址、营业时间与核心服务', 'brand_product', '正式上线须经合规检查与确认'],
  geo_syndicate_content_writer: ['目标失分词与真实服务案例', 'service_faq', '必过合规检查，未经确认不对外发布'],
  geo_intent_keyword_strategy: ['主营业务、客单价与竞品名称', 'brand_product', '不擅自删除历史词条，仅做优化建议'],
  geo_poi_consistency_audit: ['门店标准名称、地址与联系电话', 'brand_product', '仅输出整改文案包，不自动改外部后台'],
  live_script_flow: ['直播主题与时长', 'marketing_campaign', '仅编排直播流程'],
  live_realtime_qa: ['观众问题', 'service_faq', '不承诺额外优惠'],
  live_conversion_prompt: ['商品与活动规则', 'marketing_campaign', '不调整价格'],
  trial_lead_diagnosis: ['目标客群与获客现状', 'store_operations', '仅提供诊断'],
  trial_viral_breakdown: ['待分析内容', 'marketing_campaign', '不直接转载'],
  trial_growth_preview: ['经营目标与门店情况', 'store_operations', '只预览方案'],
  wecom_consult_reply: ['客户咨询问题或接待场景', 'service_faq', '不编造价格折扣，改规则前需确认'],
  wecom_channel_code_setup: ['投放渠道、承接员工与欢迎礼', 'marketing_campaign', '生成活码与欢迎语须经确认后生效'],
  wecom_silence_wakeup: ['沉默天数与唤醒权益', 'sales_script', '仅起草低打扰分群话术，确认后才触达'],
  wecom_moments_nurture: ['本周主题与实拍素材方向', 'brand_product', '选本店实拍起草，派发员工前须确认'],
  wecom_issue_triage: ['客户反馈', 'service_faq', '不自行决定赔付'],
  wecom_followup_summary: ['跟进记录', 'sales_script', '仅整理摘要'],
  radar_comment_mining: ['目标行业词或同城视频方向', 'brand_product', '仅识别意向与起草合规回复，不自动发评'],
  radar_map_prospecting: ['目标城市、商圈与客户行业', 'brand_product', '批量入线索池前须经确认防撞单'],
  radar_competitor_scout: ['门店位置与周边核心竞品', 'brand_product', '仅做公开口碑洞察与差异化建议'],
  radar_intent_detect: ['待分析评论', 'brand_product', '不自动私信'],
  radar_reply_suggest: ['评论原文', 'service_faq', '仅生成回复建议'],
  radar_demand_summary: ['评论样本与统计周期', 'store_operations', '仅分析已提供的样本'],
  voice_callback_plan: ['回访目的与客户范围', 'sales_script', '不自动拨号'],
  voice_call_outline: ['通话目的', 'sales_script', '仅生成通话提纲'],
  voice_result_digest: ['通话记录', 'sales_script', '不主动联系客户'],
  sales_script_extract: ['优秀成交聊天记录或录音文本', 'sales_script', '写入企业技能或知识库前须经老板/店长确认'],
  sales_objection_playbook: ['常见客户抗拒点或私域沟通场景', 'sales_script', '不擅自改报价，沉淀入库前须确认'],
  sales_chat_rescue: ['正在卡壳的聊天截图或文本', 'sales_script', '即时给出回复建议，不代发消息'],
  sales_newbie_roleplay: ['目标产品与想练的客户类型', 'sales_script', '工作台多轮模拟演练，说结束对练即收官总评'],
  sales_deal_review: ['成交经过与结果', 'sales_script', '只提供复盘建议'],
  bi_business_health_check: ['复盘时间范围（近 7/30 天）', 'store_operations', '纯只读经营体检，绝不编造数据'],
  bi_trend_anomaly_alert: ['关注指标与异常时间段', 'store_operations', '仅分析真实趋势，设定时预警须确认'],
  bi_periodic_review: ['周度或月度复盘周期', 'store_operations', '纯只读复盘，绝不修改业务数据'],
  bi_store_benchmark: ['对比门店与周期', 'store_operations', '不修改经营数据'],
  bi_trend_analysis: ['指标与分析周期', 'store_operations', '不修改订单'],
  bi_weekly_review: ['复盘周期', 'store_operations', '仅分析，不改订单'],
  legal_copy_audit: ['待发布的推广文案', 'compliance_legal', '不自动发布'],
  legal_contract_review: ['待审核合同', 'compliance_legal', '仅提供初审意见，不代为签署'],
  legal_safe_rewrite: ['待改写的文案', 'compliance_legal', '不自动发布'],
};

export function defaultSkillPreparation(code: string): SkillPreparation | null {
  if (!Object.hasOwn(guides, code)) return null;
  const [label, ref, boundary] = guides[code]!;
  return {
    userProvides: code === 'legal_contract_review' ? label + '、关注条款（可选）' : label,
    dataScopeSummary: KB_BIZ_SCOPE_CATEGORY_LABELS[ref],
    boundarySummary: boundary,
  };
}
