import type { LibraryLayout } from '@lingshu/ui';
import { useState } from 'react';

function readLayout(key: string | null): LibraryLayout {
  try {
    return key && localStorage.getItem(key) === 'rows' ? 'rows' : 'cards';
  } catch {
    return 'cards';
  }
}

/** 只保存视图偏好。切换企业或账号时不沿用上一身份的本地选择。 */
export function useLibraryLayout(scope: string | null, tab: 'skills' | 'connectors') {
  const key = scope ? `ls:layout:${scope}:${tab}` : null;
  const [state, setState] = useState(() => ({ key, value: readLayout(key) }));
  if (state.key !== key) setState({ key, value: readLayout(key) });
  function change(value: LibraryLayout) {
    setState({ key, value });
    if (!key) return;
    try {
      localStorage.setItem(key, value);
    } catch {
      // 用户禁用浏览器存储时仍可在当前页面切换。
      return;
    }
  }
  return [state.value, change] as const;
}
