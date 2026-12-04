export const KYB_COPY = {
  plan: '开通体验套餐或任意正式版本后，即可开启企业实名认证，解锁直播与 AI 外呼等高级能力。',
  paymentRequired: '开通体验套餐或正式版本后即可提交企业实名认证',
  frozenReadonly: '当前企业套餐已到期处于只读状态，续费恢复后即可继续办理企业实名认证。',
  frozen: '当前企业账号处于风控冻结状态，暂无法变更实名认证信息，请联系平台客服处理。',
  notOwner: '仅企业主理人可办理认证，请联系主理人。',
  revokeImpact: '解除企业实名认证后，直播与 AI 外呼等需实名认证的功能将立即停用，直至重新认证通过；原统一社会信用代码将被释放。请输入主理人手机短信验证码以确认解除。',
  busyTitle: '核验服务暂时无法响应',
  busyBody: '本次不会扣减免费次数，请稍后直接重试。',
  exhaustedTitle: '免费自动核验次数已用完',
  exhaustedBody: '可提交人工复审，由平台核对资料后给出结果，不再扣减次数。',
  faceHint: '请法人使用微信扫码完成刷脸',
  withdrawConfirm: '撤回后可修改资料重新提交，不扣减核验次数。',
  uploadedLicense: '已上传的营业执照',
} as const;

export function revokeRateLimitCopy(nextAllowedAt: string): string {
  return `30 天内仅支持自助解除认证 1 次，请于 ${nextAllowedAt} 后重试；如需紧急变更主体，请联系平台客服协助处理。`;
}
