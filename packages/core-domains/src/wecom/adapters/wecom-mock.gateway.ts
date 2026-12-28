import { AppError, type WecomProbeResult } from '@lingshu/shared';
import type {
  WecomCorpTagGroupDto,
  WecomGatewayPort,
  WecomKfCustomerInfo,
  WecomKfSyncedMessage,
} from '../ports.js';

export interface WecomMockFaultConfig {
  probeMutexConflict?: boolean;
  probeFailExternalContact?: boolean;
  transReturnsClosedState4?: boolean;
  failTransOnce?: boolean;
  failSendKfOnce?: boolean;
  failMarkTag?: boolean;
  rateLimitSyncOnPage?: number;
  failAllAddMsgTemplate?: boolean;
  failAddMsgTemplateForUser?: string;
  failAddMomentTask?: boolean;
  coldLookupDelayMs?: number;
  rejectMonthlyLimitExternalUserIds?: string[];
}

export interface WecomMockGatewayHandle {
  readonly gateway: WecomGatewayPort;
  readonly faults: WecomMockFaultConfig;
  readonly sentKfMessages: Array<{
    readonly openKfId: string;
    readonly toExternalUserId: string;
    readonly msgType: 'text' | 'image';
    readonly content?: string;
    readonly mediaId?: string;
  }>;
  readonly sentWelcomeMsgs: Array<{ readonly welcomeCode: string; readonly text: string }>;
  readonly sentAppMessages: Array<{ readonly toWecomUserId: string; readonly content: string }>;
  readonly transCalls: Array<{
    readonly openKfId: string;
    readonly externalUserId: string;
    readonly targetState: 1 | 2 | 3;
    readonly servicerUserId?: string;
  }>;
  readonly markTagCalls: Array<{
    readonly wecomUserId: string;
    readonly externalUserId: string;
    readonly addTagIds: readonly string[];
  }>;
  readonly syncQueue: WecomKfSyncedMessage[];
  readonly customers: Map<string, WecomKfCustomerInfo>;
  readonly followUsersByExternalId: Map<string, Array<{ wecomUserId: string; tagIds: string[] }>>;
  readonly corpTagGroups: WecomCorpTagGroupDto[];
  readonly mediaStore: Map<string, { buffer: Buffer; contentType: string }>;
  readonly syncedContactsPool: Array<{
    readonly externalUserId: string;
    readonly unionid: string | null;
    readonly nickname: string;
    readonly avatarUrl: string | null;
    readonly followWecomUserId: string;
    readonly corpTagIds: readonly string[];
  }>;
  readonly sentGroupMsgs: Array<{
    readonly msgId: string;
    readonly senderWecomUserId: string;
    readonly externalUserIds: readonly string[];
    readonly text: string;
    readonly attachmentCount: number;
  }>;
  readonly sentMoments: Array<{
    readonly jobId: string;
    readonly momentId: string;
    readonly text: string;
    readonly senderUserIds: readonly string[];
    readonly attachmentCount: number;
  }>;
  reset(): void;
}

/** 可编程故障注入的企微 Mock 网关（用于本地开发与真机 PG+Redis 集成测试） */
export function createWecomMockGateway(): WecomMockGatewayHandle {
  const faults: WecomMockFaultConfig = {};
  const sentKfMessages: WecomMockGatewayHandle['sentKfMessages'] = [];
  const sentWelcomeMsgs: WecomMockGatewayHandle['sentWelcomeMsgs'] = [];
  const sentAppMessages: WecomMockGatewayHandle['sentAppMessages'] = [];
  const transCalls: WecomMockGatewayHandle['transCalls'] = [];
  const markTagCalls: WecomMockGatewayHandle['markTagCalls'] = [];
  const syncQueue: WecomKfSyncedMessage[] = [];
  const customers = new Map<string, WecomKfCustomerInfo>();
  const followUsersByExternalId = new Map<string, Array<{ wecomUserId: string; tagIds: string[] }>>();
  const mediaStore = new Map<string, { buffer: Buffer; contentType: string }>();
  const syncedContactsPool: WecomMockGatewayHandle['syncedContactsPool'] = [];
  const sentGroupMsgs: WecomMockGatewayHandle['sentGroupMsgs'] = [];
  const sentMoments: WecomMockGatewayHandle['sentMoments'] = [];
  let syncPageHitCount = 0;
  const corpTagGroups: WecomCorpTagGroupDto[] = [
    {
      groupId: 'grp_intent',
      groupName: '客户意向等级',
      tags: [
        { id: 'tag_intent_a', name: 'A级高意向' },
        { id: 'tag_intent_b', name: 'B级意向' },
        { id: 'tag_intent_c', name: 'C级咨询' },
      ],
    },
    {
      groupId: 'grp_service',
      groupName: '服务进度',
      tags: [
        { id: 'tag_handoff', name: '已转人工' },
        { id: 'tag_vip', name: '重点跟进' },
      ],
    },
  ];
  let seq = 1;

  const gateway: WecomGatewayPort = {
    async probePermissions(): Promise<WecomProbeResult> {
      const items: WecomProbeResult['items'] = [
        { key: 'contacts', label: '通讯录可见范围', status: 'PASS', message: '通讯录可见范围正常' },
        {
          key: 'external_contact',
          label: '客户联系与活码权限',
          status: faults.probeFailExternalContact ? 'FAIL' : 'PASS',
          message: faults.probeFailExternalContact ? '客户联系接口未授权 (48002)' : '客户联系接口可用',
          guide: faults.probeFailExternalContact ? '请在企微后台授权客户联系权限' : undefined,
        },
        { key: 'kf_api', label: '微信客服 API 权限', status: 'PASS', message: '已检测到 1 个微信客服账号' },
        {
          key: 'kf_mutex',
          label: 'API 管理微信客服互斥检查',
          status: faults.probeMutexConflict ? 'FAIL' : 'PASS',
          message: faults.probeMutexConflict
            ? '检测到其他 SCRM 应用正占用「API 管理微信客服」(95017)'
            : '未发现第三方应用互斥占用',
          guide: faults.probeMutexConflict ? '请先在企微后台关闭旧 SCRM 的 API 接管后再重试' : undefined,
        },
      ];
      return {
        ok: items.every((i) => i.status === 'PASS'),
        probedAt: new Date().toISOString(),
        items,
      };
    },

    async invalidateAccessToken(): Promise<void> {
      // mock 模式无远程 Token
    },

    async listKfAccounts() {
      return [{ openKfId: 'wk_mock_default', name: '畅营家门店客服', avatar: 'https://work.weixin.qq.com/mock-kf.png' }];
    },

    async listMembers() {
      return [
        { wecomUserId: 'emp_zhang', name: '张顾问', departmentIds: [1] },
        { wecomUserId: 'emp_li', name: '李店长', departmentIds: [1] },
      ];
    },

    async listCorpTags() {
      return corpTagGroups;
    },

    async syncKfMessages(_t, _c, _creds, input) {
      const batch = syncQueue.splice(0, input.limit ?? 100);
      return {
        nextCursor: `cur_${Date.now()}_${seq++}`,
        hasMore: syncQueue.length > 0 ? 1 : 0,
        msgList: batch,
      };
    },

    async sendKfMessage(_t, _c, _creds, input) {
      if (faults.failSendKfOnce) {
        faults.failSendKfOnce = false;
        throw AppError.of({ code: 'WECOM_GATEWAY_FAILED', httpStatus: 504, message: 'mock kf/send_msg 超时' });
      }
      sentKfMessages.push({
        openKfId: input.openKfId,
        toExternalUserId: input.toExternalUserId,
        msgType: input.msgType,
        content: input.content,
        mediaId: input.mediaId,
      });
      return { msgId: `mock_kf_msg_${seq++}` };
    },

    async transKfServiceState(_t, _c, _creds, input) {
      if (faults.failTransOnce) {
        faults.failTransOnce = false;
        throw AppError.of({ code: 'WECOM_GATEWAY_FAILED', httpStatus: 502, message: 'mock service_state/trans 失败' });
      }
      transCalls.push({
        openKfId: input.openKfId,
        externalUserId: input.externalUserId,
        targetState: input.targetState,
        servicerUserId: input.servicerUserId,
      });
      if (faults.transReturnsClosedState4 && input.targetState === 1) {
        return { officialState: 4 };
      }
      return { officialState: input.targetState };
    },

    async batchGetKfCustomers(_t, _c, _creds, ids) {
      return ids.map(
        (id) =>
          customers.get(id) ?? {
            externalUserId: id,
            nickname: `微信客户_${id.slice(-4)}`,
          },
      );
    },

    async createContactWay(_t, _c, _creds, input) {
      const id = seq++;
      return {
        configId: `mock_cfg_${id}`,
        qrCodeUrl: `https://work.weixin.qq.com/mock-qr/${encodeURIComponent(input.state)}.png`,
      };
    },

    async createKfContactWay(_t, _c, _creds, input) {
      return {
        url: `https://work.weixin.qq.com/kfid/${encodeURIComponent(input.openKfId)}?enc_scene=${encodeURIComponent(input.scene)}`,
      };
    },

    async sendWelcomeMsg(_t, _c, _creds, input) {
      sentWelcomeMsgs.push({ welcomeCode: input.welcomeCode, text: input.text });
    },

    async getExternalContactDetail(_t, _c, _creds, externalUserId, opts) {
      if (faults.coldLookupDelayMs && faults.coldLookupDelayMs > 0) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, faults.coldLookupDelayMs);
          opts?.signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      }
      const info = customers.get(externalUserId);
      return {
        externalUserId,
        nickname: info?.nickname ?? `微信好友_${externalUserId.slice(-4)}`,
        avatar: info?.avatar,
        unionid: info?.unionid,
        followUsers: followUsersByExternalId.get(externalUserId) ?? [
          { wecomUserId: 'emp_zhang', tagIds: [] },
        ],
      };
    },

    async markExternalContactTag(_t, _c, _creds, input) {
      if (faults.failMarkTag) {
        throw AppError.of({ code: 'WECOM_GATEWAY_FAILED', httpStatus: 502, message: 'mock mark_tag 失败' });
      }
      markTagCalls.push({
        wecomUserId: input.wecomUserId,
        externalUserId: input.externalUserId,
        addTagIds: [...input.addTagIds],
      });
    },

    async sendAppMessage(_t, _c, _creds, input) {
      sentAppMessages.push({ toWecomUserId: input.toWecomUserId, content: input.content });
    },

    async downloadMedia(_t, _c, _creds, input) {
      const item = mediaStore.get(input.mediaId);
      if (!item) {
        return { buffer: Buffer.from('mock-media'), contentType: 'image/jpeg' };
      }
      if (item.buffer.byteLength > input.maxBytes) {
        throw AppError.of({ code: 'WECOM_GATEWAY_FAILED', httpStatus: 413, message: '媒体文件超限' });
      }
      return item;
    },

    async uploadTempMedia() {
      return { mediaId: `mock_media_${seq++}` };
    },

    async batchGetExternalContactsByUser(_t, _c, _creds, input) {
      syncPageHitCount += 1;
      if (faults.rateLimitSyncOnPage && syncPageHitCount === faults.rateLimitSyncOnPage) {
        faults.rateLimitSyncOnPage = undefined;
        throw AppError.of({
          code: 'WECOM_GATEWAY_FAILED',
          httpStatus: 429,
          message: '企微接口频控 (45009)',
          retryable: true,
          detail: { errcode: 45009 },
        });
      }
      const userSet = new Set(input.userIds);
      const matched = syncedContactsPool.filter((c) => userSet.has(c.followWecomUserId));
      const offset = input.cursor ? Number(input.cursor) || 0 : 0;
      const limit = Math.min(100, Math.max(1, input.limit ?? 100));
      const slice = matched.slice(offset, offset + limit);
      const nextCursor = offset + slice.length < matched.length ? String(offset + slice.length) : undefined;
      return { items: slice, nextCursor };
    },

    async addMsgTemplate(_t, _c, _creds, input) {
      if (faults.failAllAddMsgTemplate || faults.failAddMsgTemplateForUser === input.senderWecomUserId) {
        throw AppError.of({ code: 'WECOM_GATEWAY_FAILED', httpStatus: 502, message: 'mock add_msg_template 失败' });
      }
      const msgId = `mock_gmsg_${seq++}`;
      sentGroupMsgs.push({
        msgId,
        senderWecomUserId: input.senderWecomUserId,
        externalUserIds: [...input.externalUserIds],
        text: input.text,
        attachmentCount: input.attachments?.length ?? 0,
      });
      return { msgId, failList: [] };
    },

    async getGroupmsgTask(_t, _c, _creds, input) {
      const found = sentGroupMsgs.find((m) => m.msgId === input.msgid);
      if (!found) return { taskList: [] };
      return {
        taskList: [{ wecomUserId: found.senderWecomUserId, status: 2, sendTime: Math.floor(Date.now() / 1000) }],
      };
    },

    async getGroupmsgSendResult(_t, _c, _creds, input) {
      const found = sentGroupMsgs.find((m) => m.msgId === input.msgid);
      if (!found) return { sendList: [] };
      const rejectSet = new Set(faults.rejectMonthlyLimitExternalUserIds ?? []);
      return {
        sendList: found.externalUserIds.map((extId) => ({
          externalUserId: extId,
          status: rejectSet.has(extId) ? (3 as const) : (1 as const),
          sendTime: Math.floor(Date.now() / 1000),
        })),
      };
    },

    async addMomentTask(_t, _c, _creds, input) {
      if (faults.failAddMomentTask) {
        throw AppError.of({ code: 'WECOM_GATEWAY_FAILED', httpStatus: 502, message: 'mock add_moment_task 失败' });
      }
      const jobId = `mock_mjob_${seq++}`;
      const momentId = `mock_mom_${seq++}`;
      sentMoments.push({
        jobId,
        momentId,
        text: input.text,
        senderUserIds: [...input.visibleRange.senderUserIds],
        attachmentCount: input.attachments?.length ?? 0,
      });
      return { jobId };
    },

    async getMomentTaskResult(_t, _c, _creds, input) {
      const found = sentMoments.find((m) => m.jobId === input.jobId);
      return found ? { status: 3, momentId: found.momentId } : { status: 2 };
    },

    async getMomentSendResult(_t, _c, _creds, input) {
      const found = sentMoments.find((m) => m.momentId === input.momentId);
      if (!found) return { sendList: [] };
      return {
        sendList: found.senderUserIds.map((uid) => ({
          wecomUserId: uid,
          publishStatus: 1 as const,
          visibleCustomerCount: 25,
        })),
      };
    },

    async getOAuthUserInfo(_t, _c, _creds, code) {
      // mock 模式下 code 形如 "mock_code:<wecomUserId>" 直接解析，否则默认 emp_zhang
      const wecomUserId = code.startsWith('mock_code:') ? code.slice('mock_code:'.length) : 'emp_zhang';
      return { wecomUserId };
    },

    async getJsApiTickets() {
      return { corpTicket: 'mock_corp_jsapi_ticket', agentTicket: 'mock_agent_jsapi_ticket' };
    },

    async listDepartments() {
      return [
        { id: 1, name: '总部', parentId: 0 },
        { id: 2, name: '朝阳门店', parentId: 1 },
        { id: 3, name: '海淀门店', parentId: 1 },
      ];
    },

    async sendAppTemplateCard(_t, _c, _creds, input) {
      sentAppMessages.push({
        toWecomUserId: input.toWecomUserId,
        content: `[卡片] ${input.mainTitle}${input.subTitle ? ` · ${input.subTitle}` : ''} -> ${input.cardActionUrl}`,
      });
    },

    async createGroupJoinWay(_t, _c, _creds, input) {
      const id = seq++;
      return {
        configId: `mock_gcfg_${id}`,
        qrCodeUrl: `https://work.weixin.qq.com/mock-group-qr/${encodeURIComponent(input.state ?? String(id))}.png`,
      };
    },

    async updateGroupJoinWay() {
      return;
    },

    async listGroupChats() {
      return {
        items: [
          { chatId: 'wr_mock_group_1', status: 0 },
          { chatId: 'wr_mock_group_2', status: 0 },
        ],
      };
    },

    async getGroupChatDetail(_t, _c, _creds, chatId) {
      return {
        chatId,
        name: `企微客户群_${chatId.slice(-4)}`,
        owner: 'emp_zhang',
        status: 0,
        members: [
          { userId: 'emp_zhang', type: 1, name: '张顾问', joinTime: Math.floor(Date.now() / 1000) - 86400 },
          {
            userId: `wm_ext_${chatId.slice(-4)}`,
            type: 2,
            unionid: `uni_${chatId.slice(-4)}`,
            name: '意向客户小王',
            joinTime: Math.floor(Date.now() / 1000) - 3600,
            joinScene: 3,
          },
        ],
      };
    },

    async upsertGroupWelcomeTemplate(_t, _c, _creds, input) {
      return { templateId: input.templateId || `mock_gw_tpl_${seq++}` };
    },

    async addGroupMsgTemplate(_t, _c, _creds, input) {
      if (faults.failAllAddMsgTemplate || faults.failAddMsgTemplateForUser === input.sender) {
        throw AppError.of({ code: 'WECOM_GATEWAY_FAILED', httpStatus: 502, message: 'mock group add_msg_template 失败' });
      }
      const msgId = `mock_grpmsg_${seq++}`;
      sentGroupMsgs.push({
        msgId,
        senderWecomUserId: input.sender,
        externalUserIds: [...input.chatIdList],
        text: input.text,
        attachmentCount: input.imageMediaIds?.length ?? 0,
      });
      return { msgId, failList: [] };
    },

    async getGroupChatStatistic(_t, _c, _creds, input) {
      const d = new Date(input.dayBeginTime * 1000);
      const statDateKey = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
      return input.ownerUserIds.map((uid) => ({
        ownerWecomUserId: uid,
        statDateKey,
        chatTotal: 2,
        chatHasMsg: 1,
        newChatCnt: 0,
        newMemberCnt: 3,
        memberTotal: 45,
        memberHasMsg: 8,
        msgTotal: 24,
      }));
    },
  };

  return {
    gateway,
    faults,
    sentKfMessages,
    sentWelcomeMsgs,
    sentAppMessages,
    transCalls,
    markTagCalls,
    syncQueue,
    customers,
    followUsersByExternalId,
    corpTagGroups,
    mediaStore,
    syncedContactsPool,
    sentGroupMsgs,
    sentMoments,
    reset() {
      Object.keys(faults).forEach((k) => delete faults[k as keyof WecomMockFaultConfig]);
      sentKfMessages.length = 0;
      sentWelcomeMsgs.length = 0;
      sentAppMessages.length = 0;
      transCalls.length = 0;
      markTagCalls.length = 0;
      syncQueue.length = 0;
      customers.clear();
      followUsersByExternalId.clear();
      mediaStore.clear();
      syncedContactsPool.length = 0;
      sentGroupMsgs.length = 0;
      sentMoments.length = 0;
      syncPageHitCount = 0;
    },
  };
}
