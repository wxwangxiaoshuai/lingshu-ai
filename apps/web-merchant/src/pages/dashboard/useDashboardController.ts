import {
  DASHBOARD_RANGES,
  type DashboardAskResultDto,
  type DashboardPinId,
  type DashboardRange,
  type DashboardSnapshotDto,
  type StoreId,
} from '@lingshu/shared';
import { toast } from '@lingshu/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { handleMerchantApiError, MerchantApiError } from '../../api-client';
import { merchantDashboardApi } from './dashboard-api';

export interface DashboardAskNotice {
  readonly tone: 'warn' | 'error';
  readonly title: string;
  readonly description: string;
  readonly actionLabel?: string;
  readonly actionPath?: string;
}

export function useDashboardController() {
  const [searchParams, setSearchParams] = useSearchParams();
  const rawRange = searchParams.get('range');
  const range: DashboardRange = DASHBOARD_RANGES.includes(rawRange as DashboardRange)
    ? (rawRange as DashboardRange)
    : '7D';
  const rawStoreId = searchParams.get('storeId');
  const selectedStoreParam: StoreId | 'ALL' =
    rawStoreId && rawStoreId !== 'ALL' ? (rawStoreId as StoreId) : 'ALL';

  const [snapshot, setSnapshot] = useState<DashboardSnapshotDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [askResult, setAskResult] = useState<DashboardAskResultDto | null>(null);
  const [askNotice, setAskNotice] = useState<DashboardAskNotice | null>(null);

  const [pinning, setPinning] = useState(false);
  const [refreshingPinId, setRefreshingPinId] = useState<DashboardPinId | null>(null);
  const [deletingPinId, setDeletingPinId] = useState<DashboardPinId | null>(null);
  const askSeqRef = useRef(0);
  const pinSeqRef = useRef(0);

  // 切换周期或门店时递增请求序号并清空上一视角问数结果与加载锁，防跨店/跨周期串写及 asking 永久锁死（D-10 / P1-1）
  useEffect(() => {
    askSeqRef.current += 1;
    pinSeqRef.current += 1;
    setAsking(false);
    setRefreshingPinId(null);
    setAskResult(null);
    setAskNotice(null);
  }, [range, selectedStoreParam]);

  const seqRef = useRef(0);
  const hasLoadedRef = useRef(false);

  const loadSnapshot = useCallback(
    async (opts?: { readonly forceRefresh?: boolean }) => {
      const seq = ++seqRef.current;
      if (!hasLoadedRef.current) setLoading(true);
      else setRefreshing(true);
      setErrorMessage(null);
      try {
        const data = await merchantDashboardApi.getSnapshot({
          range,
          storeId: selectedStoreParam,
          forceRefresh: opts?.forceRefresh,
        });
        if (seq !== seqRef.current) return;
        setSnapshot(data);
        hasLoadedRef.current = true;
      } catch (err) {
        if (seq !== seqRef.current) return;
        if (err instanceof MerchantApiError && (err.sessionEnded || err.opensForbidden)) return;
        setErrorMessage(err instanceof Error ? err.message : '加载经营驾驶舱失败');
      } finally {
        if (seq === seqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [range, selectedStoreParam],
  );

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  const setRange = (nextRange: DashboardRange) => {
    const next = new URLSearchParams(searchParams);
    next.set('range', nextRange);
    setSearchParams(next, { replace: true });
  };

  const setStoreId = (nextStoreId: string) => {
    const next = new URLSearchParams(searchParams);
    if (nextStoreId === 'ALL') next.delete('storeId');
    else next.set('storeId', nextStoreId);
    setSearchParams(next, { replace: true });
  };

  const submitQuestion = async (overrideQuestion?: string) => {
    const text = (overrideQuestion ?? question).trim();
    if (text.length < 2 || asking) return;
    if (overrideQuestion) setQuestion(overrideQuestion);
    const reqSeq = ++askSeqRef.current;
    setAsking(true);
    setAskNotice(null);
    try {
      const res = await merchantDashboardApi.askQuestion({
        question: text,
        range,
        storeId: snapshot?.scope.selectedStoreId ?? selectedStoreParam,
      });
      if (reqSeq !== askSeqRef.current) return;
      setAskResult(res);
    } catch (err) {
      if (reqSeq !== askSeqRef.current) return;
      handleMerchantApiError(err, {
        byCode: {
          BILLING_INSUFFICIENT_CREDITS: (apiErr) => {
            setAskNotice({
              tone: 'warn',
              title: '当前积分余额不足',
              description: apiErr.message || '请先补充积分后再发起新的智能问数分析（已固定视角仍可 0 积分刷新）。',
              actionLabel: '前往补充积分',
              actionPath: '/settings/billing',
            });
          },
          CREDIT_ACCOUNT_FROZEN: (apiErr) => {
            setAskNotice({
              tone: 'error',
              title: '积分账户已冻结',
              description: apiErr.message || '账户冻结期间暂不支持发起新的智能问数，现有固定视角仍可只读查看。',
              actionLabel: '查看订阅与积分',
              actionPath: '/settings/billing',
            });
          },
        },
        onFallback: (msg) => {
          toast.error(msg);
        },
      });
    } finally {
      if (reqSeq === askSeqRef.current) setAsking(false);
    }
  };

  const pinCurrentResult = async () => {
    if (!askResult?.querySpec || !askResult.title || pinning) return;
    setPinning(true);
    try {
      const created = await merchantDashboardApi.createPin({
        title: askResult.title,
        querySpec: askResult.querySpec,
      });
      setSnapshot((prev) => (prev ? { ...prev, pins: [...prev.pins, created] } : prev));
      toast.success(`已固定「${created.title}」到驾驶舱（后续刷新 0 积分）`);
    } catch (err) {
      handleMerchantApiError(err, {
        byCode: {
          DASHBOARD_PIN_LIMIT_REACHED: (apiErr) => {
            toast.warning(apiErr.message || '最多可固定 3 张常用视角，请先取消固定其中一张');
          },
        },
      });
    } finally {
      setPinning(false);
    }
  };

  const refreshPin = async (pinId: DashboardPinId, nextRange?: DashboardRange) => {
    const reqSeq = ++pinSeqRef.current;
    setRefreshingPinId(pinId);
    try {
      const updated = await merchantDashboardApi.getPinData(pinId, {
        range: nextRange,
        storeId: snapshot?.scope.selectedStoreId ?? selectedStoreParam,
      });
      if (reqSeq !== pinSeqRef.current) return;
      setSnapshot((prev) =>
        prev
          ? { ...prev, pins: prev.pins.map((item) => (item.id === pinId ? updated : item)) }
          : prev,
      );
    } catch (err) {
      if (reqSeq !== pinSeqRef.current) return;
      handleMerchantApiError(err);
    } finally {
      if (reqSeq === pinSeqRef.current) setRefreshingPinId(null);
    }
  };

  const deletePin = async (pinId: DashboardPinId) => {
    setDeletingPinId(pinId);
    try {
      await merchantDashboardApi.deletePin(pinId);
      setSnapshot((prev) =>
        prev ? { ...prev, pins: prev.pins.filter((item) => item.id !== pinId) } : prev,
      );
      toast.success('已取消固定该视角');
    } catch (err) {
      handleMerchantApiError(err);
    } finally {
      setDeletingPinId(null);
    }
  };

  return {
    range,
    snapshot,
    loading,
    refreshing,
    errorMessage,
    question,
    setQuestion,
    asking,
    askResult,
    setAskResult,
    askNotice,
    setAskNotice,
    pinning,
    refreshingPinId,
    deletingPinId,
    setRange,
    setStoreId,
    loadSnapshot,
    submitQuestion,
    pinCurrentResult,
    refreshPin,
    deletePin,
  };
}
