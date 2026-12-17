/**
 * 统一复用 @lingshu/core-domains/org 的门店仓储实现（D6：消除双份副本，确保网页与 AI 对话共享同事务联动钩子）
 */
export { createPgStoreDataStore } from '@lingshu/core-domains/org';
