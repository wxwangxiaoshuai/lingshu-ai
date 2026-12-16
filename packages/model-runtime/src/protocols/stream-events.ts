// 保留最后一个不带换行的事件，跨网络分片解码多字节字符。
export async function* readStreamEvents(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '';
  let data: string[] = [];
  let done = false;
  try {
    while (!done) {
      const next = await reader.read();
      done = next.done;
      buffer += done ? decoder.decode() + '\n\n' : decoder.decode(next.value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line === 'event: error' || line === 'event:error') throw new Error('模型返回错误事件');
        if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
        if (!line && data.length) {
          yield data.join('\n');
          data = [];
        }
      }
    }
  } finally {
    if (!done) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
