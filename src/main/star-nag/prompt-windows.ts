import { BrowserWindow } from 'electron'
import { privateOrigins } from '../../shared/private-cloud/instance'
export function starPromptTarget() {
  return privateOrigins ? undefined : BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())
}
export function broadcastHide(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('star-nag:hide')
    }
  }
}
