import type { RedisHandle } from '@lingshu/redis';

type Redis = RedisHandle['client'];
const WRITE_COMMANDS = new Set(['set', 'eval', 'hset', 'incr', 'sadd', 'zadd', 'lpush', 'rpush', 'xadd', 'expire']);

function keysOfWrite(command: string, args: unknown[]): string[] {
  if (command === 'eval') {
    const count = Number(args[1] ?? 0);
    return args.slice(2, 2 + count).filter((key): key is string => typeof key === 'string');
  }
  return typeof args[0] === 'string' ? [args[0]] : [];
}

/** 先登记业务键再执行写命令。簿记写入走原始客户端，避免登记自己。 */
export function createTrackingRedis(raw: Redis, track: (key: string) => Promise<void>): Redis {
  return new Proxy(raw, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof prop !== 'string' || typeof value !== 'function' || !WRITE_COMMANDS.has(prop)) {
        return typeof value === 'function' ? value.bind(target) : value;
      }
      return (...args: unknown[]) => {
        const keys = keysOfWrite(prop, args);
        const exec = () => (value as (...items: unknown[]) => unknown).apply(target, args);
        if (keys.length === 0) return exec();
        return Promise.all(keys.map((key) => track(key))).then(exec);
      };
    },
  }) as Redis;
}

