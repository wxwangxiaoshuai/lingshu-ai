import { AppError, type HitlLevel, type ToolInferenceSource } from '@lingshu/shared';

const READ_PREFIX_RE = /^(get|list|search|query|find|fetch|read|lookup|check|describe|count)[_-]/i;
const READ_PATH_RE = /\/(search|query|list|lookup|get)(\/|$)/i;
const WRITE_KEYWORD_RE =
  /(create|update|delete|remove|cancel|submit|send|pay|refund|modify|edit|drop|write|publish)/i;

export interface InferredGovernance {
  readonly isWriteExternal: boolean;
  readonly hitlLevel: HitlLevel;
  readonly inferenceSource: ToolInferenceSource;
}

export interface InferToolGovernanceInput {
  readonly rawToolName: string;
  readonly httpMethod?: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly httpPath?: string;
  readonly mcpAnnotations?: {
    readonly readOnlyHint?: boolean;
    readonly destructiveHint?: boolean;
  };
  readonly baseHitlLevel?: HitlLevel;
  readonly overrideLevel?: 'L1_AUTO' | 'L2_INLINE_CONFIRM';
}

/**
 * 三层自动读/写与审批级别推断（BR-06）：
 * 1. 协议原生信号（MCP ToolAnnotations / HTTP Method）
 * 2. 语义关键词推断（仅无注解 MCP 或 HTTP POST）
 * 3. 保守安全兜底（L2_INLINE_CONFIRM）
 * 红线：L3_STRONG_APPROVAL 严禁通过用户覆写降级。
 */
export function inferToolGovernance(input: InferToolGovernanceInput): InferredGovernance {
  if (input.baseHitlLevel === 'L3_STRONG_APPROVAL') {
    return {
      isWriteExternal: true,
      hitlLevel: 'L3_STRONG_APPROVAL',
      inferenceSource: 'PROTOCOL_ANNOTATION',
    };
  }
  if (input.overrideLevel) {
    return {
      isWriteExternal: input.overrideLevel !== 'L1_AUTO',
      hitlLevel: input.overrideLevel,
      inferenceSource: 'USER_OVERRIDE',
    };
  }
  // 1. 协议原生信号
  if (input.mcpAnnotations?.destructiveHint === true || input.mcpAnnotations?.readOnlyHint === false) {
    return {
      isWriteExternal: true,
      hitlLevel: 'L2_INLINE_CONFIRM',
      inferenceSource: 'PROTOCOL_ANNOTATION',
    };
  }
  if (input.mcpAnnotations?.readOnlyHint === true) {
    return {
      isWriteExternal: false,
      hitlLevel: 'L1_AUTO',
      inferenceSource: 'PROTOCOL_ANNOTATION',
    };
  }
  if (input.httpMethod === 'GET' || input.httpMethod === 'HEAD') {
    return {
      isWriteExternal: false,
      hitlLevel: 'L1_AUTO',
      inferenceSource: 'PROTOCOL_ANNOTATION',
    };
  }
  if (input.httpMethod && ['PUT', 'PATCH', 'DELETE'].includes(input.httpMethod)) {
    return {
      isWriteExternal: true,
      hitlLevel: 'L2_INLINE_CONFIRM',
      inferenceSource: 'PROTOCOL_ANNOTATION',
    };
  }
  // 2. 语义关键词推断（仅无注解 MCP 或 HTTP POST）
  const looksRead =
    READ_PREFIX_RE.test(input.rawToolName) ||
    (input.httpPath ? READ_PATH_RE.test(input.httpPath) : false);
  const hasWriteWord =
    WRITE_KEYWORD_RE.test(input.rawToolName) ||
    (input.httpPath ? WRITE_KEYWORD_RE.test(input.httpPath) : false);
  if (looksRead && !hasWriteWord) {
    return {
      isWriteExternal: false,
      hitlLevel: 'L1_AUTO',
      inferenceSource: 'SEMANTIC_HEURISTIC',
    };
  }
  // 3. 安全保守兜底
  return {
    isWriteExternal: true,
    hitlLevel: 'L2_INLINE_CONFIRM',
    inferenceSource: 'CONSERVATIVE_DEFAULT',
  };
}

/** 校验覆写操作合法性：严禁对 L3_STRONG_APPROVAL 工具写入任何级别覆写 */
export function assertToolOverrideAllowed(
  baseHitlLevel: HitlLevel,
  requestedLevel?: 'L1_AUTO' | 'L2_INLINE_CONFIRM',
): void {
  if (baseHitlLevel === 'L3_STRONG_APPROVAL' && requestedLevel !== undefined) {
    throw AppError.of({
      code: 'CONNECTOR_L3_OVERRIDE_FORBIDDEN',
      httpStatus: 403,
      message: '高危 L3 强审批工具不允许降级或覆写为自动执行',
    });
  }
}
