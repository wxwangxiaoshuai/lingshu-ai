import type { DistributedLockPort } from '@lingshu/redis';
import {
  AppError,
  RedisKeys,
  type Logger,
  type TenantId,
  type WecomConnectionId,
  type WecomProbeItem,
  type WecomProbeResult,
} from '@lingshu/shared';
import type {
  WecomCorpTagGroupDto,
  WecomDecryptedCredentials,
  WecomGatewayPort,
  WecomKfCustomerInfo,
  WecomKfSyncedMessage,
  WecomSyncKfMessagesResult,
} from '../ports.js';

interface WecomApiEnvelope {
  readonly errcode?: number;
  readonly errmsg?: string;
  readonly [key: string]: unknown;
}

export interface WecomTokenRedisPort {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown>;
  del(...keys: string[]): Promise<unknown>;
}

export interface WecomProdGatewayDeps {
  readonly redis: WecomTokenRedisPort;
  readonly lock: DistributedLockPort;
  readonly logger: Logger;
  readonly apiBaseUrl?: string;
  readonly fetchFn?: typeof fetch;
}

/**
 * 企微官方 OpenAPI 生产适配器（D-06 / P1-5 / P1-7）：
 * - access_token 按 (tenantId, connectionId, scope) 缓存在 Redis，配合 withLock 单飞刷新；
 * - 遇到 40014 / 42001 过期错误自动清理缓存重试一次；
 * - 解绑或换配置调用 invalidateAccessToken 立即清除全部关联 Token 缓存；
 * - 媒体下载严格执行 maxBytes（图片 5MB / 语音 2MB）流式截断保护。
 */
export function createWecomProdGateway(deps: WecomProdGatewayDeps): WecomGatewayPort {
  const baseUrl = (deps.apiBaseUrl ?? 'https://qyapi.weixin.qq.com').replace(/\/+$/, '');
  const fetchFn = deps.fetchFn ?? fetch;

  function tokenRedisKey(tenantId: TenantId, connectionId: WecomConnectionId, scope: 'app' | 'kf'): string {
    return RedisKeys.tenant(tenantId, 'wecom', `token:${connectionId}:${scope}`);
  }

  async function fetchFreshToken(corpId: string, secret: string): Promise<{ token: string; expiresIn: number }> {
    const url = `${baseUrl}/cgi-bin/gettoken?corpid=${encodeURIComponent(corpId)}&corpsecret=${encodeURIComponent(secret)}`;
    const res = await fetchFn(url, { signal: AbortSignal.timeout(8_000) });
    const data = (await res.json()) as WecomApiEnvelope & { access_token?: string; expires_in?: number };
    if (data.errcode && data.errcode !== 0) {
      throw AppError.of({
        code: 'WECOM_GATEWAY_FAILED',
        httpStatus: 502,
        message: `企微获取 access_token 失败 (${data.errcode}): ${data.errmsg ?? '未知错误'}`,
      });
    }
    return { token: String(data.access_token ?? ''), expiresIn: Number(data.expires_in ?? 7200) };
  }

  async function getAccessToken(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    scope: 'app' | 'kf',
  ): Promise<string> {
    const key = tokenRedisKey(tenantId, connectionId, scope);
    const cached = await deps.redis.get(key);
    if (cached) return cached;

    const secret = scope === 'kf' && creds.kfSecret ? creds.kfSecret : creds.corpSecret;
    const lease = await deps.lock.acquire({
      target: { scope: 'tenant', tenantId, resource: `wecom:token:${connectionId}:${scope}` },
      ttlMs: 10_000,
    });
    if (!lease) {
      // P1-6：抢锁失败短暂退避重读 Redis，避免并发穿透回源
      for (let retry = 0; retry < 3; retry++) {
        await new Promise((r) => setTimeout(r, 120));
        const retryCached = await deps.redis.get(key);
        if (retryCached) return retryCached;
      }
      const fresh = await fetchFreshToken(creds.corpId, secret);
      return fresh.token;
    }

    try {
      const doubleCheck = await deps.redis.get(key);
      if (doubleCheck) return doubleCheck;
      const fresh = await fetchFreshToken(creds.corpId, secret);
      const ttl = Math.max(60, fresh.expiresIn - 300);
      await deps.redis.set(key, fresh.token, 'EX', ttl);
      return fresh.token;
    } finally {
      await lease.release();
    }
  }

  async function callApi<T extends WecomApiEnvelope>(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    scope: 'app' | 'kf',
    path: string,
    method: 'GET' | 'POST',
    body?: Record<string, unknown>,
    timeoutMs = 8_000,
    signal?: AbortSignal,
  ): Promise<T> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await getAccessToken(tenantId, connectionId, creds, scope);
      const sep = path.includes('?') ? '&' : '?';
      const url = `${baseUrl}${path}${sep}access_token=${encodeURIComponent(token)}`;
      const res = await fetchFn(url, {
        method,
        headers: method === 'POST' ? { 'content-type': 'application/json' } : undefined,
        body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
        signal: signal ?? AbortSignal.timeout(timeoutMs),
      });
      const json = (await res.json()) as T;
      if ((json.errcode === 40014 || json.errcode === 42001) && attempt === 0) {
        await deps.redis.del(tokenRedisKey(tenantId, connectionId, scope));
        continue;
      }
      return json;
    }
    throw AppError.of({
      code: 'WECOM_GATEWAY_FAILED',
      httpStatus: 502,
      message: '企微 OpenAPI 请求重试耗尽',
    });
  }

  function assertOk(res: WecomApiEnvelope, action: string): void {
    if (res.errcode && res.errcode !== 0) {
      throw AppError.of({
        code: res.errcode === 95017 || res.errcode === 95018 ? 'WECOM_KF_API_MUTEX_CONFLICT' : 'WECOM_GATEWAY_FAILED',
        httpStatus: 502,
        message: `企微 ${action} 失败 (${res.errcode}): ${res.errmsg ?? '未知错误'}`,
      });
    }
  }

  return {
    async probePermissions(creds): Promise<WecomProbeResult> {
      const items: WecomProbeItem[] = [];
      let appToken = '';
      try {
        appToken = (await fetchFreshToken(creds.corpId, creds.corpSecret)).token;
      } catch (err) {
        items.push({
          key: 'contacts',
          label: '应用凭证与通讯录可见范围',
          status: 'FAIL',
          message: err instanceof Error ? err.message : '获取应用凭证失败',
          guide: '请检查企微管理后台 CorpID 与自建应用 Secret 是否填写正确。',
        });
        return { ok: false, probedAt: new Date().toISOString(), items };
      }

      const checkEndpoint = async (path: string, method: 'GET' | 'POST', body?: Record<string, unknown>) => {
        const res = await fetchFn(`${baseUrl}${path}?access_token=${encodeURIComponent(appToken)}`, {
          method,
          headers: method === 'POST' ? { 'content-type': 'application/json' } : undefined,
          body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
          signal: AbortSignal.timeout(8_000),
        });
        return (await res.json()) as WecomApiEnvelope;
      };

      const contacts = await checkEndpoint('/cgi-bin/user/list_id', 'POST', { limit: 10 });
      items.push({
        key: 'contacts',
        label: '通讯录可见范围',
        status: contacts.errcode ? 'FAIL' : 'PASS',
        message: contacts.errcode ? `权限不足 (${contacts.errcode})` : '通讯录可见范围正常',
        guide: contacts.errcode ? '请在企微管理后台将该自建应用的可见范围配置到门店接待员工。' : undefined,
      });

      const ext = await checkEndpoint('/cgi-bin/externalcontact/get_follow_user_list', 'GET');
      items.push({
        key: 'external_contact',
        label: '客户联系与活码权限',
        status: ext.errcode ? 'FAIL' : 'PASS',
        message: ext.errcode ? `未开通或无权限 (${ext.errcode})` : '客户联系接口可用',
        guide: ext.errcode ? '请在企微「客户联系 → 权限配置」中将该自建应用加入可调用应用列表。' : undefined,
      });

      const kfList = await checkEndpoint('/cgi-bin/kf/account/list', 'POST', { offset: 0, limit: 10 });
      const kfAccountList = (kfList.account_list as Array<{ open_kfid: string }> | undefined) ?? [];
      items.push({
        key: 'kf_api',
        label: '微信客服 API 权限',
        status: kfList.errcode ? 'FAIL' : 'PASS',
        message: kfList.errcode ? `无权限 (${kfList.errcode})` : `已检测到 ${kfAccountList.length} 个微信客服账号`,
        guide: kfList.errcode ? '请在企微「微信客服 → 通过 API 管理微信客服」中授权该自建应用。' : undefined,
      });

      if (!kfList.errcode && kfAccountList[0]) {
        const syncProbe = await checkEndpoint('/cgi-bin/kf/sync_msg', 'POST', {
          open_kfid: kfAccountList[0].open_kfid,
          limit: 1,
        });
        const isMutex = syncProbe.errcode === 95017 || syncProbe.errcode === 95018;
        items.push({
          key: 'kf_mutex',
          label: 'API 管理微信客服互斥检查',
          status: isMutex ? 'FAIL' : syncProbe.errcode ? 'WARN' : 'PASS',
          message: isMutex
            ? `检测到其他 SCRM 应用正占用「API 管理微信客服」(${syncProbe.errcode})`
            : syncProbe.errcode
              ? `探测返回 ${syncProbe.errcode}`
              : '未发现第三方应用互斥占用',
          guide: isMutex
            ? '企微官方仅允许同一时间由 1 个应用通过 API 接管微信客服，请在企微后台停用旧 SCRM 应用后再重试。'
            : undefined,
        });
      } else {
        items.push({
          key: 'kf_mutex',
          label: 'API 管理微信客服互斥检查',
          status: 'SKIPPED',
          message: '暂无可探测的微信客服账号',
        });
      }

      const ok = items.every((i) => i.status === 'PASS' || i.status === 'SKIPPED');
      return { ok, probedAt: new Date().toISOString(), items };
    },

    async invalidateAccessToken(tenantId, connectionId): Promise<void> {
      await deps.redis.del(
        tokenRedisKey(tenantId, connectionId, 'app'),
        tokenRedisKey(tenantId, connectionId, 'kf'),
      );
    },

    async listKfAccounts(tenantId, connectionId, creds) {
      const res = await callApi<
        WecomApiEnvelope & { account_list?: Array<{ open_kfid: string; name: string; avatar?: string }> }
      >(tenantId, connectionId, creds, 'kf', '/cgi-bin/kf/account/list', 'POST', { offset: 0, limit: 100 });
      assertOk(res, 'kf/account/list');
      return (res.account_list ?? []).map((a) => ({
        openKfId: a.open_kfid,
        name: a.name,
        avatar: a.avatar,
      }));
    },

    async listMembers(tenantId, connectionId, creds) {
      const res = await callApi<
        WecomApiEnvelope & { userlist?: Array<{ userid: string; name: string; department?: number[] }> }
      >(tenantId, connectionId, creds, 'app', '/cgi-bin/user/simplelist?department_id=1&fetch_child=1', 'GET');
      assertOk(res, 'user/simplelist');
      return (res.userlist ?? []).map((u) => ({
        wecomUserId: u.userid,
        name: u.name,
        departmentIds: u.department ?? [],
      }));
    },

    async listCorpTags(tenantId, connectionId, creds): Promise<readonly WecomCorpTagGroupDto[]> {
      const res = await callApi<
        WecomApiEnvelope & {
          tag_group?: Array<{
            group_id: string;
            group_name: string;
            tag?: Array<{ id: string; name: string; deleted?: boolean }>;
          }>;
        }
      >(tenantId, connectionId, creds, 'app', '/cgi-bin/externalcontact/get_corp_tag_list', 'POST', {});
      assertOk(res, 'externalcontact/get_corp_tag_list');
      return (res.tag_group ?? []).map((g) => ({
        groupId: g.group_id,
        groupName: g.group_name,
        tags: (g.tag ?? []).map((t) => ({ id: t.id, name: t.name, deleted: t.deleted })),
      }));
    },

    async syncKfMessages(tenantId, connectionId, creds, input): Promise<WecomSyncKfMessagesResult> {
      const res = await callApi<
        WecomApiEnvelope & {
          next_cursor?: string;
          has_more?: 0 | 1;
          msg_list?: Array<Record<string, unknown>>;
        }
      >(tenantId, connectionId, creds, 'kf', '/cgi-bin/kf/sync_msg', 'POST', {
        open_kfid: input.openKfId,
        ...(input.cursor ? { cursor: input.cursor } : {}),
        ...(input.token ? { token: input.token } : {}),
        limit: input.limit ?? 100,
      });
      assertOk(res, 'kf/sync_msg');
      const msgList: WecomKfSyncedMessage[] = (res.msg_list ?? []).map((raw) => {
        const textObj = raw.text as { content?: string } | undefined;
        const imgObj = raw.image as { media_id?: string } | undefined;
        const voiceObj = raw.voice as { media_id?: string } | undefined;
        const evtObj = raw.event as
          | { event_type?: string; scene?: string; scene_param?: string; welcome_code?: string }
          | undefined;
        return {
          msgId: String(raw.msgid ?? ''),
          openKfId: String(raw.open_kfid ?? input.openKfId),
          externalUserId: String(raw.external_userid ?? ''),
          sendTime: Number(raw.send_time ?? Math.floor(Date.now() / 1000)),
          origin: (Number(raw.origin ?? 3) as 3 | 4 | 5),
          servicerUserId: raw.servicer_userid ? String(raw.servicer_userid) : undefined,
          msgType: String(raw.msgtype ?? 'text'),
          textContent: textObj?.content,
          mediaId: imgObj?.media_id ?? voiceObj?.media_id,
          eventType: evtObj?.event_type,
          scene: evtObj?.scene,
          sceneParam: evtObj?.scene_param,
          welcomeCode: evtObj?.welcome_code,
        };
      });
      return {
        nextCursor: String(res.next_cursor ?? input.cursor ?? ''),
        hasMore: res.has_more === 1 ? 1 : 0,
        msgList,
      };
    },

    async sendKfMessage(tenantId, connectionId, creds, input) {
      const payload: Record<string, unknown> = {
        touser: input.toExternalUserId,
        open_kfid: input.openKfId,
        msgtype: input.msgType,
        ...(input.msgId ? { msgid: input.msgId } : {}),
      };
      if (input.msgType === 'text') payload.text = { content: input.content ?? '' };
      if (input.msgType === 'image') payload.image = { media_id: input.mediaId ?? '' };
      const res = await callApi<WecomApiEnvelope & { msgid?: string }>(
        tenantId,
        connectionId,
        creds,
        'kf',
        '/cgi-bin/kf/send_msg',
        'POST',
        payload,
      );
      assertOk(res, 'kf/send_msg');
      return { msgId: String(res.msgid ?? '') };
    },

    async transKfServiceState(tenantId, connectionId, creds, input) {
      const res = await callApi<WecomApiEnvelope>(
        tenantId,
        connectionId,
        creds,
        'kf',
        '/cgi-bin/kf/service_state/trans',
        'POST',
        {
          open_kfid: input.openKfId,
          external_userid: input.externalUserId,
          service_state: input.targetState,
          ...(input.servicerUserId ? { servicer_userid: input.servicerUserId } : {}),
        },
        input.timeoutMs ?? 5_000,
      );
      if (res.errcode === 95011 || res.errcode === 95026) {
        return { officialState: 4 };
      }
      assertOk(res, 'kf/service_state/trans');
      return { officialState: input.targetState };
    },

    async batchGetKfCustomers(tenantId, connectionId, creds, externalUserIds): Promise<readonly WecomKfCustomerInfo[]> {
      if (externalUserIds.length === 0) return [];
      const res = await callApi<
        WecomApiEnvelope & {
          customer_list?: Array<{ external_userid: string; nickname?: string; avatar?: string; unionid?: string }>;
        }
      >(tenantId, connectionId, creds, 'kf', '/cgi-bin/kf/customer/batchget', 'POST', {
        external_userid_list: [...externalUserIds],
        need_enter_session_context: 0,
      });
      assertOk(res, 'kf/customer/batchget');
      return (res.customer_list ?? []).map((c) => ({
        externalUserId: c.external_userid,
        nickname: c.nickname ?? '微信客户',
        avatar: c.avatar,
        unionid: c.unionid,
      }));
    },

    async createContactWay(tenantId, connectionId, creds, input) {
      const res = await callApi<WecomApiEnvelope & { config_id?: string; qr_code?: string }>(
        tenantId,
        connectionId,
        creds,
        'app',
        '/cgi-bin/externalcontact/add_contact_way',
        'POST',
        {
          type: 2,
          scene: 2,
          state: input.state,
          user: [...input.userIds],
          ...(input.remark ? { remark: input.remark } : {}),
        },
      );
      assertOk(res, 'externalcontact/add_contact_way');
      return { configId: String(res.config_id ?? ''), qrCodeUrl: String(res.qr_code ?? '') };
    },

    async createKfContactWay(tenantId, connectionId, creds, input) {
      const res = await callApi<WecomApiEnvelope & { url?: string }>(
        tenantId,
        connectionId,
        creds,
        'kf',
        '/cgi-bin/kf/add_contact_way',
        'POST',
        { open_kfid: input.openKfId, scene: input.scene },
      );
      assertOk(res, 'kf/add_contact_way');
      return { url: String(res.url ?? '') };
    },

    async sendWelcomeMsg(tenantId, connectionId, creds, input) {
      const res = await callApi<WecomApiEnvelope>(
        tenantId,
        connectionId,
        creds,
        'app',
        '/cgi-bin/externalcontact/send_welcome_msg',
        'POST',
        { welcome_code: input.welcomeCode, text: { content: input.text } },
      );
      assertOk(res, 'externalcontact/send_welcome_msg');
    },

    async getExternalContactDetail(tenantId, connectionId, creds, externalUserId, opts) {
      const res = await callApi<
        WecomApiEnvelope & {
          external_contact?: { external_userid: string; name?: string; avatar?: string; unionid?: string };
          follow_user?: Array<{ userid: string; tags?: Array<{ tag_id?: string }> }>;
        }
      >(
        tenantId,
        connectionId,
        creds,
        'app',
        `/cgi-bin/externalcontact/get?external_userid=${encodeURIComponent(externalUserId)}`,
        'GET',
        undefined,
        8_000,
        opts?.signal,
      );
      assertOk(res, 'externalcontact/get');
      return {
        externalUserId: res.external_contact?.external_userid ?? externalUserId,
        nickname: res.external_contact?.name ?? '微信好友',
        avatar: res.external_contact?.avatar,
        unionid: res.external_contact?.unionid,
        followUsers: (res.follow_user ?? []).map((f) => ({
          wecomUserId: f.userid,
          tagIds: (f.tags ?? []).map((t) => t.tag_id).filter((id): id is string => Boolean(id)),
        })),
      };
    },

    async markExternalContactTag(tenantId, connectionId, creds, input) {
      const res = await callApi<WecomApiEnvelope>(
        tenantId,
        connectionId,
        creds,
        'app',
        '/cgi-bin/externalcontact/mark_tag',
        'POST',
        {
          userid: input.wecomUserId,
          external_userid: input.externalUserId,
          add_tag: [...input.addTagIds],
        },
      );
      assertOk(res, 'externalcontact/mark_tag');
    },

    async sendAppMessage(tenantId, connectionId, creds, input) {
      const res = await callApi<WecomApiEnvelope>(
        tenantId,
        connectionId,
        creds,
        'app',
        '/cgi-bin/message/send',
        'POST',
        {
          touser: input.toWecomUserId,
          msgtype: 'text',
          agentid: creds.agentId,
          text: { content: input.content },
        },
      );
      assertOk(res, 'message/send');
    },

    async downloadMedia(tenantId, connectionId, creds, input) {
      // P1-6：流式限额读取防内存打爆，且遇 40014/42001 Token 过期失效缓存并重试一次
      for (let attempt = 0; attempt < 2; attempt++) {
        const token = await getAccessToken(tenantId, connectionId, creds, 'kf');
        const url = `${baseUrl}/cgi-bin/media/get?access_token=${encodeURIComponent(token)}&media_id=${encodeURIComponent(input.mediaId)}`;
        const res = await fetchFn(url, { signal: AbortSignal.timeout(10_000) });
        const contentType = res.headers.get('content-type') ?? 'application/octet-stream';
        const contentLength = Number(res.headers.get('content-length') ?? '0');
        if (contentLength > input.maxBytes) {
          throw AppError.of({ code: 'WECOM_GATEWAY_FAILED', httpStatus: 413, message: '媒体文件超过大小限制' });
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;
        if (res.body) {
          const reader = res.body.getReader();
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (!value) continue;
              totalBytes += value.byteLength;
              if (totalBytes > input.maxBytes) {
                await reader.cancel().catch(() => undefined);
                throw AppError.of({ code: 'WECOM_GATEWAY_FAILED', httpStatus: 413, message: '媒体文件超过大小限制' });
              }
              chunks.push(Buffer.from(value));
            }
          } finally {
            reader.releaseLock();
          }
        } else {
          const arrBuf = await res.arrayBuffer();
          if (arrBuf.byteLength > input.maxBytes) {
            throw AppError.of({ code: 'WECOM_GATEWAY_FAILED', httpStatus: 413, message: '媒体文件超过大小限制' });
          }
          chunks.push(Buffer.from(arrBuf));
        }

        const buffer = Buffer.concat(chunks);
        if (contentType.includes('application/json') || contentType.includes('text/plain')) {
          try {
            const errJson = JSON.parse(buffer.toString('utf8')) as WecomApiEnvelope;
            if ((errJson.errcode === 40014 || errJson.errcode === 42001) && attempt === 0) {
              await deps.redis.del(tokenRedisKey(tenantId, connectionId, 'kf'));
              continue;
            }
            if (errJson.errcode && errJson.errcode !== 0) {
              assertOk(errJson, 'media/get');
            }
          } catch (err) {
            if (err instanceof AppError) throw err;
          }
        }

        return { buffer, contentType };
      }
      throw AppError.of({ code: 'WECOM_GATEWAY_FAILED', httpStatus: 502, message: '企微媒体下载失败' });
    },

    async uploadTempMedia(tenantId, connectionId, creds, input) {
      const token = await getAccessToken(tenantId, connectionId, creds, input.tokenScope ?? 'kf');
      const url = `${baseUrl}/cgi-bin/media/upload?access_token=${encodeURIComponent(token)}&type=${input.type}`;
      const form = new FormData();
      form.append('media', new Blob([new Uint8Array(input.buffer)]), input.filename);
      const res = await fetchFn(url, { method: 'POST', body: form, signal: AbortSignal.timeout(10_000) });
      const json = (await res.json()) as WecomApiEnvelope & { media_id?: string };
      assertOk(json, 'media/upload');
      return { mediaId: String(json.media_id ?? '') };
    },

    async batchGetExternalContactsByUser(tenantId, connectionId, creds, input) {
      const res = await callApi<
        WecomApiEnvelope & {
          next_cursor?: string;
          external_contact_list?: Array<{
            external_contact?: { external_userid: string; name?: string; avatar?: string; unionid?: string };
            follow_info?: { userid: string; tag_id?: string[]; createtime?: number };
          }>;
        }
      >(tenantId, connectionId, creds, 'app', '/cgi-bin/externalcontact/batch/get_by_user', 'POST', {
        userid_list: [...input.userIds],
        ...(input.cursor ? { cursor: input.cursor } : {}),
        limit: input.limit ?? 100,
      });
      assertOk(res, 'externalcontact/batch/get_by_user');
      return {
        items: (res.external_contact_list ?? [])
          .filter((item) => Boolean(item.external_contact?.external_userid && item.follow_info?.userid))
          .map((item) => ({
            externalUserId: item.external_contact!.external_userid,
            unionid: item.external_contact?.unionid ?? null,
            nickname: item.external_contact?.name ?? '微信客户',
            avatarUrl: item.external_contact?.avatar ?? null,
            followWecomUserId: item.follow_info!.userid,
            corpTagIds: item.follow_info?.tag_id ?? [],
            createTimeSec: item.follow_info?.createtime,
          })),
        nextCursor: res.next_cursor || undefined,
      };
    },

    async addMsgTemplate(tenantId, connectionId, creds, input) {
      const res = await callApi<WecomApiEnvelope & { msgid?: string; fail_list?: string[] }>(
        tenantId,
        connectionId,
        creds,
        'app',
        '/cgi-bin/externalcontact/add_msg_template',
        'POST',
        {
          chat_type: 'single',
          external_userid: [...input.externalUserIds],
          sender: input.senderWecomUserId,
          text: { content: input.text },
          ...(input.attachments && input.attachments.length > 0 ? { attachments: [...input.attachments] } : {}),
        },
      );
      assertOk(res, 'externalcontact/add_msg_template');
      return { msgId: String(res.msgid ?? ''), failList: res.fail_list ?? [] };
    },

    async getGroupmsgTask(tenantId, connectionId, creds, input) {
      const res = await callApi<
        WecomApiEnvelope & {
          next_cursor?: string;
          task_list?: Array<{ userid: string; status: 0 | 2; send_time?: number }>;
        }
      >(tenantId, connectionId, creds, 'app', '/cgi-bin/externalcontact/get_groupmsg_task', 'POST', {
        msgid: input.msgid,
        ...(input.cursor ? { cursor: input.cursor } : {}),
        limit: input.limit ?? 100,
      });
      assertOk(res, 'externalcontact/get_groupmsg_task');
      return {
        taskList: (res.task_list ?? []).map((t) => ({
          wecomUserId: t.userid,
          status: t.status,
          sendTime: t.send_time,
        })),
        nextCursor: res.next_cursor || undefined,
      };
    },

    async getGroupmsgSendResult(tenantId, connectionId, creds, input) {
      const res = await callApi<
        WecomApiEnvelope & {
          next_cursor?: string;
          send_list?: Array<{ external_userid?: string; chat_id?: string; status: 0 | 1 | 2 | 3; send_time?: number }>;
        }
      >(tenantId, connectionId, creds, 'app', '/cgi-bin/externalcontact/get_groupmsg_send_result', 'POST', {
        msgid: input.msgid,
        userid: input.userId,
        ...(input.cursor ? { cursor: input.cursor } : {}),
        limit: input.limit ?? 100,
      });
      assertOk(res, 'externalcontact/get_groupmsg_send_result');
      return {
        // 企微客户群群发（chat_type='group'）返回 chat_id，单聊返回 external_userid，需同时兼容
        sendList: (res.send_list ?? []).map((s) => ({
          externalUserId: s.external_userid ?? s.chat_id ?? '',
          status: s.status,
          sendTime: s.send_time,
        })),
        nextCursor: res.next_cursor || undefined,
      };
    },

    async addMomentTask(tenantId, connectionId, creds, input) {
      const res = await callApi<WecomApiEnvelope & { jobid?: string }>(
        tenantId,
        connectionId,
        creds,
        'app',
        '/cgi-bin/externalcontact/add_moment_task',
        'POST',
        {
          text: { content: input.text },
          ...(input.attachments && input.attachments.length > 0 ? { attachments: [...input.attachments] } : {}),
          visible_range: {
            sender_list: { user_list: [...input.visibleRange.senderUserIds] },
            ...(input.visibleRange.externalTagIds && input.visibleRange.externalTagIds.length > 0
              ? { external_contact_list: { tag_list: [...input.visibleRange.externalTagIds] } }
              : {}),
          },
        },
      );
      assertOk(res, 'externalcontact/add_moment_task');
      return { jobId: String(res.jobid ?? '') };
    },

    async getMomentTaskResult(tenantId, connectionId, creds, input) {
      const res = await callApi<
        WecomApiEnvelope & { status?: 1 | 2 | 3; result?: { errcode?: number; moment_id?: string } }
      >(
        tenantId,
        connectionId,
        creds,
        'app',
        `/cgi-bin/externalcontact/get_moment_task_result?jobid=${encodeURIComponent(input.jobId)}`,
        'GET',
      );
      assertOk(res, 'externalcontact/get_moment_task_result');
      return { status: res.status ?? 2, momentId: res.result?.moment_id };
    },

    async getMomentSendResult(tenantId, connectionId, creds, input) {
      const res = await callApi<
        WecomApiEnvelope & {
          next_cursor?: string;
          task_list?: Array<{ userid: string; publish_status: 0 | 1 }>;
        }
      >(tenantId, connectionId, creds, 'app', '/cgi-bin/externalcontact/get_moment_task', 'POST', {
        moment_id: input.momentId,
        ...(input.cursor ? { cursor: input.cursor } : {}),
        limit: input.limit ?? 100,
      });
      assertOk(res, 'externalcontact/get_moment_task');
      return {
        sendList: (res.task_list ?? []).map((t) => ({
          wecomUserId: t.userid,
          publishStatus: t.publish_status,
        })),
        nextCursor: res.next_cursor || undefined,
      };
    },

    async getOAuthUserInfo(tenantId, connectionId, creds, code) {
      const res = await callApi<WecomApiEnvelope & { userid?: string; UserId?: string }>(
        tenantId,
        connectionId,
        creds,
        'app',
        `/cgi-bin/auth/getuserinfo?code=${encodeURIComponent(code)}`,
        'GET',
      );
      assertOk(res, 'auth/getuserinfo');
      const wecomUserId = String(res.userid ?? res.UserId ?? '').trim();
      if (!wecomUserId) {
        throw AppError.of({ code: 'WECOM_SIDEBAR_ACCESS_DENIED', httpStatus: 403, message: '仅限企业内部成员使用企微侧边栏' });
      }
      return { wecomUserId };
    },

    async getJsApiTickets(tenantId, connectionId, creds, forceRefresh) {
      const corpKey = RedisKeys.wecomJsApiTicket(tenantId, connectionId, 'corp');
      const agentKey = RedisKeys.wecomJsApiTicket(tenantId, connectionId, 'agent');
      if (!forceRefresh) {
        const [c, a] = await Promise.all([deps.redis.get(corpKey), deps.redis.get(agentKey)]);
        if (c && a) return { corpTicket: c, agentTicket: a };
      }
      const [corpRes, agentRes] = await Promise.all([
        callApi<WecomApiEnvelope & { ticket?: string }>(tenantId, connectionId, creds, 'app', '/cgi-bin/get_jsapi_ticket', 'GET'),
        callApi<WecomApiEnvelope & { ticket?: string }>(tenantId, connectionId, creds, 'app', '/cgi-bin/ticket/get?type=agent_config', 'GET'),
      ]);
      assertOk(corpRes, 'get_jsapi_ticket');
      assertOk(agentRes, 'ticket/get?type=agent_config');
      const corpTicket = String(corpRes.ticket ?? '');
      const agentTicket = String(agentRes.ticket ?? '');
      await Promise.all([
        deps.redis.set(corpKey, corpTicket, 'EX', 7000),
        deps.redis.set(agentKey, agentTicket, 'EX', 7000),
      ]);
      return { corpTicket, agentTicket };
    },

    async listDepartments(tenantId, connectionId, creds) {
      const res = await callApi<
        WecomApiEnvelope & { department?: Array<{ id: number; name?: string; parentid?: number }> }
      >(tenantId, connectionId, creds, 'app', '/cgi-bin/department/list', 'GET');
      assertOk(res, 'department/list');
      return (res.department ?? []).map((d) => ({
        id: d.id,
        name: d.name ?? `部门 ${d.id}`,
        parentId: d.parentid ?? 0,
      }));
    },

    async sendAppTemplateCard(tenantId, connectionId, creds, input) {
      const res = await callApi<WecomApiEnvelope>(tenantId, connectionId, creds, 'app', '/cgi-bin/message/send', 'POST', {
        touser: input.toWecomUserId,
        msgtype: 'template_card',
        agentid: creds.agentId,
        template_card: {
          card_type: 'text_notice',
          main_title: { title: input.mainTitle, ...(input.subTitle ? { desc: input.subTitle } : {}) },
          ...(input.desc ? { sub_title_text: input.desc } : {}),
          card_action: { type: 1, url: input.cardActionUrl },
        },
      });
      assertOk(res, 'message/send(template_card)');
    },

    async createGroupJoinWay(tenantId, connectionId, creds, input) {
      const res = await callApi<WecomApiEnvelope & { config_id?: string }>(
        tenantId,
        connectionId,
        creds,
        'app',
        '/cgi-bin/externalcontact/groupchat/add_join_way',
        'POST',
        {
          scene: 2,
          chat_id_list: [...input.chatIdList],
          auto_create_room: input.autoCreateRoom ? 1 : 0,
          ...(input.roomBaseName ? { room_base_name: input.roomBaseName } : {}),
          ...(input.roomBaseId ? { room_base_id: input.roomBaseId } : {}),
          ...(input.state ? { state: input.state } : {}),
          ...(input.remark ? { remark: input.remark } : {}),
        },
      );
      assertOk(res, 'groupchat/add_join_way');
      const configId = String(res.config_id ?? '');
      const detail = await callApi<WecomApiEnvelope & { join_way?: { qr_code?: string } }>(
        tenantId,
        connectionId,
        creds,
        'app',
        '/cgi-bin/externalcontact/groupchat/get_join_way',
        'POST',
        { config_id: configId },
      );
      assertOk(detail, 'groupchat/get_join_way');
      return { configId, qrCodeUrl: String(detail.join_way?.qr_code ?? '') };
    },

    async updateGroupJoinWay(tenantId, connectionId, creds, input) {
      const res = await callApi<WecomApiEnvelope>(
        tenantId,
        connectionId,
        creds,
        'app',
        '/cgi-bin/externalcontact/groupchat/update_join_way',
        'POST',
        {
          config_id: input.configId,
          scene: 2,
          chat_id_list: [...input.chatIdList],
          auto_create_room: input.autoCreateRoom ? 1 : 0,
          ...(input.roomBaseName ? { room_base_name: input.roomBaseName } : {}),
          ...(input.roomBaseId ? { room_base_id: input.roomBaseId } : {}),
          ...(input.state ? { state: input.state } : {}),
        },
      );
      assertOk(res, 'groupchat/update_join_way');
    },

    async listGroupChats(tenantId, connectionId, creds, input) {
      const res = await callApi<
        WecomApiEnvelope & { group_chat_list?: Array<{ chat_id: string; status: number }>; next_cursor?: string }
      >(tenantId, connectionId, creds, 'app', '/cgi-bin/externalcontact/groupchat/list', 'POST', {
        ...(input?.cursor ? { cursor: input.cursor } : {}),
        limit: Math.min(Math.max(input?.limit ?? 100, 1), 1000),
      });
      assertOk(res, 'groupchat/list');
      return {
        items: (res.group_chat_list ?? []).map((g) => ({ chatId: g.chat_id, status: g.status })),
        nextCursor: res.next_cursor || undefined,
      };
    },

    async getGroupChatDetail(tenantId, connectionId, creds, chatId) {
      const res = await callApi<
        WecomApiEnvelope & {
          group_chat?: {
            chat_id: string;
            name?: string;
            owner: string;
            status?: number;
            member_list?: Array<{
              userid: string;
              type: 1 | 2;
              unionid?: string;
              name?: string;
              join_time: number;
              join_scene?: number;
              state?: string;
            }>;
          };
        }
      >(tenantId, connectionId, creds, 'app', '/cgi-bin/externalcontact/groupchat/get', 'POST', {
        chat_id: chatId,
        need_name: 1,
      });
      assertOk(res, 'groupchat/get');
      const g = res.group_chat;
      return {
        chatId: g?.chat_id ?? chatId,
        name: g?.name || '未命名客户群',
        owner: g?.owner ?? '',
        status: g?.status ?? 0,
        members: (g?.member_list ?? []).map((m) => ({
          userId: m.userid,
          type: m.type,
          unionid: m.unionid,
          name: m.name,
          joinTime: m.join_time,
          joinScene: m.join_scene,
          state: m.state,
        })),
      };
    },

    async upsertGroupWelcomeTemplate(tenantId, connectionId, creds, input) {
      const path = input.templateId
        ? '/cgi-bin/externalcontact/group_welcome_template/edit'
        : '/cgi-bin/externalcontact/group_welcome_template/add';
      const payload: Record<string, unknown> = {
        ...(input.templateId ? { template_id: input.templateId } : {}),
        text: { content: input.text },
        notify: input.notify,
      };
      if (input.imageMediaId) payload.image = { media_id: input.imageMediaId };
      if (input.link) payload.link = input.link;
      const res = await callApi<WecomApiEnvelope & { template_id?: string }>(
        tenantId,
        connectionId,
        creds,
        'app',
        path,
        'POST',
        payload,
      );
      assertOk(res, path);
      return { templateId: String(res.template_id ?? input.templateId ?? '') };
    },

    async addGroupMsgTemplate(tenantId, connectionId, creds, input) {
      const attachments = (input.imageMediaIds ?? []).map((mediaId) => ({
        msgtype: 'image',
        image: { media_id: mediaId },
      }));
      const res = await callApi<WecomApiEnvelope & { msgid?: string; fail_list?: string[] }>(
        tenantId,
        connectionId,
        creds,
        'app',
        '/cgi-bin/externalcontact/add_msg_template',
        'POST',
        {
          chat_type: 'group',
          sender: input.sender,
          chat_id_list: [...input.chatIdList],
          text: { content: input.text },
          ...(attachments.length > 0 ? { attachments } : {}),
        },
      );
      assertOk(res, 'externalcontact/add_msg_template(group)');
      return { msgId: String(res.msgid ?? ''), failList: res.fail_list ?? [] };
    },

    async getGroupChatStatistic(tenantId, connectionId, creds, input) {
      const res = await callApi<
        WecomApiEnvelope & {
          items?: Array<{
            owner: string;
            data: {
              new_chat_cnt?: number;
              chat_total?: number;
              chat_has_msg?: number;
              new_member_cnt?: number;
              member_total?: number;
              member_has_msg?: number;
              msg_total?: number;
            };
          }>;
        }
      >(tenantId, connectionId, creds, 'app', '/cgi-bin/externalcontact/groupchat/statistic', 'POST', {
        day_begin_time: input.dayBeginTime,
        day_end_time: input.dayEndTime,
        owner_filter: { userid_list: [...input.ownerUserIds] },
      });
      assertOk(res, 'groupchat/statistic');
      const d = new Date(input.dayBeginTime * 1000);
      const statDateKey = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
      return (res.items ?? []).map((it) => ({
        ownerWecomUserId: it.owner,
        statDateKey,
        chatTotal: it.data.chat_total ?? 0,
        chatHasMsg: it.data.chat_has_msg ?? 0,
        newChatCnt: it.data.new_chat_cnt ?? 0,
        newMemberCnt: it.data.new_member_cnt ?? 0,
        memberTotal: it.data.member_total ?? 0,
        memberHasMsg: it.data.member_has_msg ?? 0,
        msgTotal: it.data.msg_total ?? 0,
      }));
    },
  };
}
