import { z } from 'zod';
import { KbBizScopeCategorySchema } from '@lingshu/shared';
import type {
  AgentToolGovernanceRegistry,
  AgentToolGovernanceSpec,
} from './tool-governance-registry.js';

/**
 * sys_kb L2 HITL 工具入参 Schema（跨 apps/api 与 apps/agent-worker 共享，零 I/O）
 */

export const SYS_KB_UPDATE_CHUNK_ARGS_SCHEMA = z.object({
  kbId: z.string().trim().min(1, '知识库 ID 不能为空'),
  chunkId: z.string().trim().min(1, '切片 ID 不能为空'),
  content: z.string().trim().min(1, '切片正文不能为空').max(8000, '切片正文不能超过 8000 字'),
  reason: z.string().trim().max(200).optional(),
});

export const SYS_KB_OVERRIDE_DOCUMENT_ARGS_SCHEMA = z.object({
  kbId: z.string().trim().min(1, '知识库 ID 不能为空'),
  docId: z.string().trim().min(1, '文档 ID 不能为空'),
  title: z.string().trim().min(1).max(200).optional(),
  storageFileId: z.string().trim().min(1).optional(),
  rawContent: z.string().trim().min(1).max(200_000).optional(),
});

export const SYS_KB_CREATE_KB_ARGS_SCHEMA = z.object({
  name: z.string().trim().min(1, '知识库名称不能为空').max(80),
  bizScope: KbBizScopeCategorySchema,
  description: z.string().trim().max(400).optional(),
  scope: z.enum(['TENANT_GLOBAL', 'STORE_SCOPED']).optional(),
  storeId: z.string().trim().min(1).optional(),
});

export const SYS_KB_UNMOUNT_PLATFORM_ARGS_SCHEMA = z.object({
  platformKbId: z.string().trim().min(1, '官方知识库 ID 不能为空'),
});

export const SYS_KB_DELETE_DOCUMENT_ARGS_SCHEMA = z.object({
  kbId: z.string().trim().min(1, '知识库 ID 不能为空'),
  docId: z.string().trim().min(1, '文档 ID 不能为空'),
});

/**
 * 跨进程共享的纯声明式系统能力包 L2 治理契约：
 * - apps/api 用于 POST /approvals/:id/decide 的 APPROVED_WITH_EDITS 行内改稿 Zod 校验与硬红线禁降级判定；
 * - apps/agent-worker 用于 ToolPlane 治理与 HITL 审批单创建。
 * 破坏性写操作（删文档、卸载官方库）强制标记 isHardRedline: true，禁止渐进降级为 L1。
 */
export const SYS_KB_GOVERNANCE_SPECS: readonly AgentToolGovernanceSpec[] = [
  {
    name: 'sys_kb_update_chunk',
    description: '更新知识库切片正文并重算向量',
    parameters: SYS_KB_UPDATE_CHUNK_ARGS_SCHEMA,
    requiredPermission: 'kb.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_kb.update_chunk',
    editableFieldDefs: [{ key: 'content', label: '切片正文', multiline: true, maxLength: 8000 }],
    isHardRedline: false,
    meterKey: 'kb.ingest',
  },
  {
    name: 'sys_kb_override_document',
    description: '覆盖已有知识库文档内容并重新解析入库',
    parameters: SYS_KB_OVERRIDE_DOCUMENT_ARGS_SCHEMA,
    requiredPermission: 'kb.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_kb.override_document',
    editableFieldDefs: [{ key: 'title', label: '文档标题', multiline: false, maxLength: 200 }],
    isHardRedline: false,
    meterKey: 'kb.ingest',
  },
  {
    name: 'sys_kb_create_kb',
    description: '新建商家知识库',
    parameters: SYS_KB_CREATE_KB_ARGS_SCHEMA,
    requiredPermission: 'kb.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_kb.create_kb',
    editableFieldDefs: [
      { key: 'name', label: '知识库名称', multiline: false, maxLength: 80 },
      { key: 'description', label: '知识库简介', multiline: true, maxLength: 400 },
    ],
    isHardRedline: false,
  },
  {
    name: 'sys_kb_unmount_platform',
    description: '卸载已挂载的官方行业知识库',
    parameters: SYS_KB_UNMOUNT_PLATFORM_ARGS_SCHEMA,
    requiredPermission: 'kb.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_kb.unmount_platform',
    isHardRedline: true,
  },
  {
    name: 'sys_kb_delete_document',
    description: '删除知识库中的单个文档及其向量切片',
    parameters: SYS_KB_DELETE_DOCUMENT_ARGS_SCHEMA,
    requiredPermission: 'kb.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_kb.delete_document',
    isHardRedline: true,
  },
];

/** 将全部系统能力包共享声明式治理契约注册到目标注册表（api 与 agent-worker 共同调用） */
export function registerSystemPackGovernanceSpecs(registry: AgentToolGovernanceRegistry): void {
  for (const spec of SYS_KB_GOVERNANCE_SPECS) {
    registry.register(spec);
  }
}
