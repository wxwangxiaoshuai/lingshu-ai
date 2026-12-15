import type { z } from 'zod';
import {
  AppError,
  type ComplianceChannel,
  type HitlLevel,
  type PermissionCode,
} from '@lingshu/shared';

/** 行内可编辑字段元数据声明（驱动 HITL 审批卡渲染与编辑） */
export interface ToolEditableFieldDef {
  readonly key: string;
  readonly label: string;
  readonly multiline?: boolean;
  readonly maxLength?: number;
}

/**
 * 零执行/Worker 依赖的共享声明式工具治理契约：
 * - apps/api（行内改稿 Zod 校验、按渠道 DFA 合规文本提取、渐进授权 L3 禁降级判定）共用；
 * - apps/agent-worker（ToolPlane 治理参数与 HITL 卡片构建）共用同一真源。
 */
export interface AgentToolGovernanceSpec<TParams extends z.ZodTypeAny = z.ZodTypeAny> {
  readonly name: string;
  readonly description: string;
  readonly parameters: TParams;
  readonly requiredPermission?: PermissionCode;
  readonly hitlLevel?: HitlLevel;
  readonly actionType?: string;
  readonly delegatable?: boolean;
  readonly complianceChannel?: ComplianceChannel;
  readonly extractComplianceText?: (args: z.infer<TParams>) => string;
  readonly editableFieldDefs?: readonly ToolEditableFieldDef[];
  readonly isWriteExternal?: boolean;
  /** 标记系统硬红线门禁（BR-06）：禁止通过 hitlActionOverrides 降级 */
  readonly isHardRedline?: boolean;
  /** 可选关联 985 pricing_meters 计量键（不硬编码积分价格，运行时由定价读端口查询展示） */
  readonly meterKey?: string;
}

/** 共享声明式工具治理注册表（支持跨进程共用同一套工具治理真源） */
export class AgentToolGovernanceRegistry {
  private readonly specs = new Map<string, AgentToolGovernanceSpec>();
  private readonly byActionType = new Map<string, AgentToolGovernanceSpec>();

  register<TParams extends z.ZodTypeAny>(spec: AgentToolGovernanceSpec<TParams>): void {
    const normalized = spec as unknown as AgentToolGovernanceSpec;
    this.specs.set(spec.name, normalized);
    if (spec.actionType) {
      this.byActionType.set(spec.actionType, normalized);
    }
  }

  getSpec(toolName: string): AgentToolGovernanceSpec | undefined {
    return this.specs.get(toolName);
  }

  getSpecByActionType(actionType: string): AgentToolGovernanceSpec | undefined {
    return this.byActionType.get(actionType);
  }

  requireSpec(toolName: string): AgentToolGovernanceSpec {
    const spec = this.specs.get(toolName);
    if (!spec) {
      throw AppError.of({
        code: 'AGENT_TOOL_NOT_REGISTERED',
        httpStatus: 422,
        message: `未注册工具治理契约：${toolName}`,
      });
    }
    return spec;
  }

  listSpecs(): readonly AgentToolGovernanceSpec[] {
    return [...this.specs.values()];
  }
}
