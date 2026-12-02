import { z } from 'zod';
import { AppError, type ErrorAction, type ErrorCode } from './errors.js';

/** 前后端统一成功响应结构 */
export interface ApiSuccessResult<T> {
  readonly ok: true;
  readonly data: T;
  readonly traceId: string;
  readonly serverTime: string;
}

/** 前后端统一失败响应结构 */
export interface ApiErrorResult {
  readonly ok: false;
  readonly error: {
    readonly code: ErrorCode;
    readonly message: string;
    readonly retryable: boolean;
    readonly action?: ErrorAction;
    readonly fieldErrors?: Record<string, string[]>;
    readonly meta?: Record<string, unknown>;
  };
  readonly traceId: string;
}

export type ApiResult<T> = ApiSuccessResult<T> | ApiErrorResult;

/**
 * ApiResult 同名静态工厂：业务路由统一调用 ApiResult.ok() / ApiResult.fail()
 * 严禁手写裸对象拼装响应协议
 */
export const ApiResult = {
  ok<T>(data: T, traceId: string): ApiSuccessResult<T> {
    return {
      ok: true,
      data,
      traceId,
      serverTime: new Date().toISOString(),
    };
  },

  fail(err: AppError, traceId: string): ApiErrorResult {
    return {
      ok: false,
      error: {
        code: err.code,
        message: err.message,
        retryable: err.retryable,
        ...(err.action ? { action: err.action } : {}),
        ...(err.fieldErrors ? { fieldErrors: err.fieldErrors } : {}),
        ...(err.meta ? { meta: err.meta } : {}),
      },
      traceId,
    };
  },
} as const;

/** Offset 分页查询通用 Zod Schema（管理端轻表格/低频列表） */
export const PageQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  sortBy: z.string().trim().min(1).max(64).optional(),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
});
export type PageQuery = z.infer<typeof PageQuerySchema>;

export interface PagedResult<T> {
  readonly items: readonly T[];
  readonly pagination: {
    readonly page: number;
    readonly pageSize: number;
    readonly total: number;
    readonly totalPages: number;
    readonly hasMore: boolean;
  };
}

export const PagedResult = {
  of<T>(items: readonly T[], meta: { page: number; pageSize: number; total: number }): PagedResult<T> {
    const totalPages = meta.total === 0 ? 0 : Math.ceil(meta.total / meta.pageSize);
    return {
      items,
      pagination: {
        page: meta.page,
        pageSize: meta.pageSize,
        total: meta.total,
        totalPages,
        hasMore: meta.page < totalPages,
      },
    };
  },

  empty<T>(page = 1, pageSize = 20): PagedResult<T> {
    return PagedResult.of<T>([], { page, pageSize, total: 0 });
  },
} as const;

/** Cursor 游标分页查询通用 Zod Schema（对话流 / SessionEvent / 线索流） */
export const CursorQuerySchema = z.object({
  cursor: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type CursorQuery = z.infer<typeof CursorQuerySchema>;

export interface CursorResult<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
}

export const CursorResult = {
  of<T>(items: readonly T[], nextCursor: string | null): CursorResult<T> {
    return {
      items,
      nextCursor,
      hasMore: nextCursor !== null,
    };
  },

  empty<T>(): CursorResult<T> {
    return { items: [], nextCursor: null, hasMore: false };
  },
} as const;
