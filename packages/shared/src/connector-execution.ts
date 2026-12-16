// 结构化标记只在连接器桥与工具执行层之间传递，正文不参与判定。
export const connectorFailure = Object.freeze({ kind: 'failed', reason: 'CONNECTOR_TOOL_FAILED' } as const);

export function isConnectorFailure(value: unknown): value is typeof connectorFailure {
  return typeof value === 'object' && value !== null &&
    'kind' in value && value.kind === connectorFailure.kind &&
    'reason' in value && value.reason === connectorFailure.reason;
}
