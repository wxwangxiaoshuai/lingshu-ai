import { KB_BIZ_SCOPE_CATEGORY_LABELS, type KbBizScopeCategory, type SkillPreparation } from '@lingshu/shared';

// 只声明岗位所需的业务资料类型，不预设商家已绑定资料或已完成授权。
const guides: Record<string, [string, KbBizScopeCategory, string]> = {
  orch_goal_breakdown: ['目标与周期', 'store_operations', '仅制定计划'],
  orch_cross_role_dispatch: ['活动目标与截止时间', 'marketing_campaign', '对外操作按审批策略执行'],
  orch_daily_briefing: ['简报日期', 'store_operations', '仅汇总经营情况'],
  acq_campaign_plan: ['活动主题与预算', 'marketing_campaign', '不自行投放'],
  acq_promo_copy: ['主推产品与目标客群', 'brand_product', '仅生成文案草稿'],
  acq_invite_script: ['邀请对象与活动时间', 'marketing_campaign', '不自动发送'],
  geo_ai_diagnosis: ['门店名称、主营业务与城市', 'brand_product', '不消耗付费积分执行首诊'],
  geo_anchor_page_architect: ['门店地址、营业时间与核心服务', 'brand_product', '正式上线须经合规与 L2 审批'],
  geo_syndicate_content_writer: ['目标失分词与真实服务案例', 'service_faq', '强制过 980 合规检查且不未经确认群发'],
  geo_intent_keyword_strategy: ['主营业务、客单价与竞品名称', 'brand_product', '不擅自删除历史词条仅归档'],
  geo_poi_consistency_audit: ['门店标准名称、地址与联系电话', 'brand_product', '仅输出修改文案包不自动改外部后台'],
  live_script_flow: ['直播主题与时长', 'marketing_campaign', '仅编排直播流程'],
  live_realtime_qa: ['观众问题', 'service_faq', '不承诺额外优惠'],
  live_conversion_prompt: ['商品与活动规则', 'marketing_campaign', '不调整价格'],
  trial_lead_diagnosis: ['目标客群与获客现状', 'store_operations', '仅提供诊断'],
  trial_viral_breakdown: ['待分析内容', 'marketing_campaign', '不直接转载'],
  trial_growth_preview: ['经营目标与门店情况', 'store_operations', '只预览方案'],
  wecom_consult_reply: ['客户问题', 'service_faq', '不承诺折扣'],
  wecom_issue_triage: ['客户反馈', 'service_faq', '不自行决定赔付'],
  wecom_followup_summary: ['跟进记录', 'sales_script', '仅整理摘要'],
  radar_intent_detect: ['待分析评论', 'brand_product', '不自动私信'],
  radar_reply_suggest: ['评论原文', 'service_faq', '仅生成回复建议'],
  radar_demand_summary: ['评论样本与统计周期', 'store_operations', '仅分析已提供的样本'],
  voice_callback_plan: ['回访目的与客户范围', 'sales_script', '不自动拨号'],
  voice_call_outline: ['通话目的', 'sales_script', '仅生成通话提纲'],
  voice_result_digest: ['通话记录', 'sales_script', '不主动联系客户'],
  sales_script_extract: ['成交对话样本', 'sales_script', '仅提炼话术'],
  sales_objection_playbook: ['客户异议', 'sales_script', '不擅自修改报价'],
  sales_deal_review: ['成交经过与结果', 'sales_script', '只提供复盘建议'],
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
