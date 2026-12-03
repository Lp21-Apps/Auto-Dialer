import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { Api, UpdateStatus } from '../shared/api';

const call =
  (channel: string) =>
  (...args: unknown[]) =>
    ipcRenderer.invoke(channel, ...args);

const api: Api = {
  boot: call('boot'),
  loadList: call('loadList'),
  setActiveList: call('setActiveList'),
  saveList: call('saveList'),
  deleteList: call('deleteList'),
  clearList: call('clearList'),
  saveLeads: call('saveLeads'),
  deleteLeads: call('deleteLeads'),
  addRecord: call('addRecord'),
  deleteRecords: call('deleteRecords'),
  deleteRecordsForList: call('deleteRecordsForList'),
  saveSettings: call('saveSettings'),
  dial: call('dial'),
  setCallInProgress: (inProgress) => ipcRenderer.send('callInProgress', !!inProgress),
  openDefaultApps: call('openDefaultApps'),
  openLink: call('openLink'),
  sheetsGetConfig: call('sheetsGetConfig'),
  sheetsSaveConfig: call('sheetsSaveConfig'),
  sheetsRead: call('sheetsRead'),
  sheetsWrite: call('sheetsWrite'),
  claudeGetConfig: call('claudeGetConfig'),
  claudeSaveConfig: call('claudeSaveConfig'),
  claudeTailor: call('claudeTailor'),
  getTailored: call('getTailored'),
  saveTailored: call('saveTailored'),
  deleteTailored: call('deleteTailored'),
  readClipboard: call('readClipboard'),
  dncList: call('dncList'),
  dncAdd: call('dncAdd'),
  dncRemove: call('dncRemove'),
  findElsewhere: call('findElsewhere'),
  pickupStats: call('pickupStats'),
  addRecords: call('addRecords'),
  getEmailTemplates: call('getEmailTemplates'),
  saveEmailTemplates: call('saveEmailTemplates'),
  openEmail: call('openEmail'),
  recordsSince: call('recordsSince'),
  agenda: call('agenda'),
  searchLeads: call('searchLeads'),
  getObjections: call('getObjections'),
  saveObjections: call('saveObjections'),
  openCalendar: call('openCalendar'),
  autoBackups: call('autoBackups'),
  restoreAuto: call('restoreAuto'),
  getPitch: call('getPitch'),
  savePitch: call('savePitch'),
  importPitchFile: call('importPitchFile'),
  notify: (title, body) => ipcRenderer.send('notify', String(title), String(body)),
  hangup: call('hangup'),
  exportFile: call('exportFile'),
  importFile: call('importFile'),
  backup: call('backup'),
  restore: call('restore'),
  openDataFolder: call('openDataFolder'),
  changeDataFolder: call('changeDataFolder'),
  claudeTidy: call('claudeTidy'),
  claudeEmail: call('claudeEmail'),
  dictate: call('dictate'),
  resultRows: call('resultRows'),
  archiveLeads: call('archiveLeads'),
  unarchiveLeads: call('unarchiveLeads'),
  getLists: call('getLists'),
  openDownloads: call('openDownloads'),
  logError: (message) => ipcRenderer.send('logError', String(message).slice(0, 2000)),
  saveReport: call('saveReport'),
  checkForUpdates: call('checkForUpdates'),
  installUpdate: call('installUpdate'),
  onUpdateStatus: (cb) => {
    const listener = (_e: IpcRendererEvent, status: UpdateStatus) => cb(status);
    ipcRenderer.on('updateStatus', listener);
    return () => ipcRenderer.removeListener('updateStatus', listener);
  },
};

contextBridge.exposeInMainWorld('api', api);
