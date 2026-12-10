import { describe, expect, it } from 'vitest';
import { describeKbIngestFailure, resolveIngestDownloadUrl } from './kb-ingest.pipeline.js';
import { AppError } from '@lingshu/shared';

describe('知识库文档下载地址', () => {
  it('把站内相对地址补成任务进程可访问的绝对地址', () => {
    expect(resolveIngestDownloadUrl('/api/v1/public/storage/mock-download/a', 'http://127.0.0.1:3000')).toBe(
      'http://127.0.0.1:3000/api/v1/public/storage/mock-download/a',
    );
  });

  it('绝对地址保持不变', () => {
    expect(resolveIngestDownloadUrl('https://cdn.example.com/a.pdf', 'http://127.0.0.1:3000')).toBe(
      'https://cdn.example.com/a.pdf',
    );
  });

  it('缺少源站时给出相对地址无法下载的业务提示', () => {
    expect(() => resolveIngestDownloadUrl('/api/v1/public/storage/mock-download/a', undefined)).toThrow(AppError);
    expect(() => resolveIngestDownloadUrl('/api/v1/public/storage/mock-download/a', undefined)).toThrow('请配置 API 内部地址');
  });

  it('未知异常使用面向用户的提示', () => {
    expect(describeKbIngestFailure(new Error('下载服务内部错误'))).toEqual({
      errorCode: 'SYS_INTERNAL_ERROR',
      errorMessage: '文档解析入库发生系统异常，请重试',
    });
  });
});
