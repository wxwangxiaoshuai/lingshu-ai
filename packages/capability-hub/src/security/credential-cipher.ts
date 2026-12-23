/**
 * 向后兼容 re-export：凭证加密工具已下沉至 @lingshu/shared/credential-cipher（P0-2 / R2-P1-3），
 * 避免 @lingshu/core-domains 反向依赖 @lingshu/capability-hub 引发循环依赖。
 */
export {
  decryptCredentialPayload,
  encryptCredentialPayload,
  maskSecretValue,
  resolveCredentialKeyRing,
  type CredentialKeyRing,
} from '@lingshu/shared/credential-cipher';
