import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('native', {
  isElectron: true,
  platform: process.platform,
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke('pick-folder'),
  openExternal: (url: string) => ipcRenderer.invoke('open-external', url),
  reveal: (p: string) => ipcRenderer.invoke('reveal', p),
  openPath: (p: string) => ipcRenderer.invoke('open-path', p),
  onMenu: (cb: (action: string) => void) => {
    const fn = (_e: unknown, action: string) => cb(action);
    ipcRenderer.on('menu', fn);
    return () => ipcRenderer.removeListener('menu', fn);
  },
});
