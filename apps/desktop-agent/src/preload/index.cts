import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopStateSnapshot } from './types.js';

contextBridge.exposeInMainWorld('lingshuDesktop', {
  getState: (): Promise<DesktopStateSnapshot> => ipcRenderer.invoke('desktop:get-state'),
  pairClaim: (input: { code: string; deviceName?: string }) => ipcRenderer.invoke('desktop:pair-claim', input),
  pairPoll: (claimTicket: string) => ipcRenderer.invoke('desktop:pair-poll', claimTicket),
  setPaused: (paused: boolean) => ipcRenderer.invoke('desktop:set-paused', paused),
  createSlot: (input: { platform: string; accountLabel: string; purpose?: string; storeId?: string | null }) =>
    ipcRenderer.invoke('desktop:create-slot', input),
  deleteSlot: (slotId: string) => ipcRenderer.invoke('desktop:delete-slot', slotId),
  openSlot: (slotId: string) => ipcRenderer.invoke('desktop:open-slot', slotId),
  resolveTakeover: (input: { executionId: string; decision: 'RESUMED' | 'ABORTED' }) =>
    ipcRenderer.invoke('desktop:takeover-decision', input),
  onStateChanged: (listener: (state: DesktopStateSnapshot) => void) => {
    const wrapped = (_ev: unknown, state: DesktopStateSnapshot) => listener(state);
    ipcRenderer.on('desktop:state', wrapped);
    return () => ipcRenderer.removeListener('desktop:state', wrapped);
  },
});
