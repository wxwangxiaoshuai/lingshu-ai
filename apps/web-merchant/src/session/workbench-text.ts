import { createContext } from 'react';

// 站内前往充值、连接电脑后返回时保留未发送文字。生命周期止于应用卸载或账号切换。
export const WorkbenchTextContext = createContext<Map<string, string> | null>(null);
