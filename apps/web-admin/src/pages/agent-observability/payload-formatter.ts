/**
 * 观测台语义格式化器：把底层工具名、A2UI 协议壳、脱敏 JSON 载荷
 * 提炼为人类可读的自然语言摘要与结构化键值行，彻底告别裸 JSON 糊脸。
 */

const TOOL_LABELS: Record<string, string> = {
  system_pack_load: '加载系统能力包',
  sys_team_create_invite: '生成团队邀请链接',
  sys_team_list_members: '查看团队成员',
  sys_team_list_invites: '查看邀请记录',
  sys_store_list: '查询门店列表',
  kb_search: '检索知识库',
  web_search: '联网搜索',
  geo_run_poi_audit: '门店口碑体检',
  geo_cold_start_diagnose: '冷启动诊断',
  delegate_to_agent: '委派协同数字员工',
};

const FIELD_LABELS: Record<string, string> = {
  ok: '执行结果',
  status: '状态',
  packCodes: '能力包',
  mountedPacks: '已挂载能力包',
  deniedPacks: '被拒绝能力包',
  mountedSystemTools: '已解锁工具',
  storeName: '所属门店',
  storeId: '门店编号',
  roleLabel: '角色',
  role: '角色',
  inviteId: '邀请编号',
  inviteUrl: '邀请链接',
  expiresAt: '过期时间',
  text: '输出正文',
  summary: '摘要',
  summaryText: '说明',
  message: '提示信息',
  error: '错误信息',
  errorCode: '错误码',
  reason: '原因',
  toolCalls: '触发工具调用',
  query: '检索词',
  city: '城市',
  count: '数量',
  total: '总数',
};

export interface StructuredKvItem {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly mono?: boolean;
}

export function formatToolLabel(toolName: string | null | undefined): string {
  if (!toolName) return '未命名工具';
  return TOOL_LABELS[toolName] ?? toolName;
}

export function safeParseJsonObject(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        return null;
      }
    }
  }
  return null;
}

function formatScalarValue(key: string, val: unknown): string {
  if (val === null || val === undefined) return '—';
  if (typeof val === 'boolean') {
    if (key === 'ok') return val ? '成功' : '失败';
    return val ? '是' : '否';
  }
  if (typeof val === 'number') return val.toLocaleString('zh-CN');
  if (typeof val === 'string') {
    if (key.endsWith('At') && /^\d{4}-\d{2}-\d{2}T/.test(val)) {
      const d = new Date(val);
      if (!Number.isNaN(d.getTime())) return d.toLocaleString('zh-CN');
    }
    return val.length > 180 ? `${val.slice(0, 180)}…` : val;
  }
  if (Array.isArray(val)) {
    if (val.length === 0) return '无';
    if (key === 'toolCalls') {
      const names = val
        .map((item) => {
          const obj = safeParseJsonObject(item);
          const n = typeof obj?.toolName === 'string' ? obj.toolName : typeof obj?.name === 'string' ? obj.name : '';
          return n ? formatToolLabel(n) : '工具调用';
        })
        .filter(Boolean);
      return names.join('、');
    }
    if (val.every((x) => typeof x === 'string' || typeof x === 'number')) {
      const preview = val.slice(0, 4).join('、');
      return val.length > 4 ? `${preview} 等 ${val.length} 项` : preview;
    }
    return `共 ${val.length} 项`;
  }
  return '结构化对象（展开原始载荷查看）';
}

/** 从 A2UI 卡片审批载荷中提取人类可读标题与摘要，避免把 {"a2uiCard":{...}} 裸打到界面 */
export function extractA2uiApprovalSummary(data: Record<string, unknown>): string | null {
  const card = safeParseJsonObject(data.a2uiCard);
  const update = card ? safeParseJsonObject(card.updateComponents) : null;
  const components = Array.isArray(update?.components) ? update.components : [];
  for (const comp of components) {
    const cObj = safeParseJsonObject(comp);
    const props = cObj ? safeParseJsonObject(cObj.props) : null;
    if (!props) continue;
    const title = typeof props.title === 'string' ? props.title.trim() : '';
    const summary =
      typeof props.summary === 'string'
        ? props.summary.trim()
        : typeof props.description === 'string'
          ? props.description.trim()
          : '';
    if (title && summary) return `${title}：${summary}`;
    if (title) return title;
    if (summary) return summary;
  }
  return null;
}

/** 为对话流事件条提炼 1 行人类可读短摘要 */
export function summarizeReadablePayload(raw: unknown): string {
  const obj = safeParseJsonObject(raw);
  if (!obj) {
    if (typeof raw === 'string' && raw.trim()) {
      const t = raw.trim();
      return t.length > 100 ? `${t.slice(0, 100)}…` : t;
    }
    return '';
  }

  const a2uiSummary = extractA2uiApprovalSummary(obj);
  if (a2uiSummary) return a2uiSummary;

  if (Array.isArray(obj.mountedPacks) && obj.mountedPacks.length > 0) {
    const toolCnt = Array.isArray(obj.mountedSystemTools) ? obj.mountedSystemTools.length : 0;
    const packs = obj.mountedPacks.join('、');
    return toolCnt > 0 ? `已挂载 ${packs}（解锁 ${toolCnt} 项工具）` : `已挂载 ${packs}`;
  }

  const errMsg = typeof obj.error === 'string' ? obj.error : typeof obj.message === 'string' ? obj.message : '';
  if (obj.ok === false && errMsg) return `失败：${errMsg.slice(0, 90)}`;

  const parts: string[] = [];
  const priorityKeys = ['storeName', 'roleLabel', 'title', 'summary', 'query', 'city', 'status', 'count', 'total'];
  for (const k of priorityKeys) {
    const v = obj[k];
    if (v !== undefined && v !== null && v !== '') {
      parts.push(`${FIELD_LABELS[k] ?? k}：${formatScalarValue(k, v)}`);
    }
    if (parts.length >= 3) break;
  }
  if (parts.length > 0) return parts.join(' · ');

  if (obj.ok === true) return '执行成功';
  const keys = Object.keys(obj).filter((k) => k !== 'a2uiCard' && obj[k] !== undefined && obj[k] !== '');
  if (keys.length === 0) return '';
  return keys
    .slice(0, 2)
    .map((k) => `${FIELD_LABELS[k] ?? k}：${formatScalarValue(k, obj[k])}`)
    .join(' · ');
}

/** 将步骤入参/返回摘要转为结构化中文键值行，用于步骤体检主面板 */
export function extractStructuredKvRows(raw: string | undefined): readonly StructuredKvItem[] {
  const obj = safeParseJsonObject(raw);
  if (!obj) return [];
  const rows: StructuredKvItem[] = [];
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'a2uiCard' || v === undefined || v === null || v === '') continue;
    if (Array.isArray(v) && v.length === 0) continue;
    rows.push({
      key: k,
      label: FIELD_LABELS[k] ?? k,
      value: formatScalarValue(k, v),
      mono: k.endsWith('Id') || k === 'errorCode',
    });
  }
  return rows;
}
