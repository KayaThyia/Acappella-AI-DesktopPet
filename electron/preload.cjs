'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, listener) {
  if (typeof listener !== 'function') throw TypeError('需要事件回调');
  const wrapped = (_event, payload) => listener(payload);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
}

contextBridge.exposeInMainWorld('petDesktop', Object.freeze({
  listCharacters: () => ipcRenderer.invoke('pet:characters'),
  listMotions: () => ipcRenderer.invoke('pet:motions'),
  readMotion: file => ipcRenderer.invoke('pet:read-motion', file),
  importMotions: () => ipcRenderer.invoke('pet:import-motions'),
  loadSettings: () => ipcRenderer.invoke('pet:load-settings'),
  saveSettings: settings => ipcRenderer.invoke('pet:save-settings', settings),
  captureScreen: () => ipcRenderer.invoke('pet:capture-screen'),
  providerRequest: request => ipcRenderer.invoke('pet:provider', request),
  sendBridgeCommand: command => ipcRenderer.invoke('pet:bridge-command', command),
  setCompanionWatcher: cfg => ipcRenderer.send('pet:companion-watcher', cfg),
  replyStoryboard: (id, dataUrl) => ipcRenderer.send('pet:storyboard-reply', { id, dataUrl }),
  reportStatus: status => ipcRenderer.send('pet:status', status),
  setIgnoreMouseEvents: ignore => ipcRenderer.send('pet:ignore', ignore),
  dragStart: () => ipcRenderer.send('pet:drag-start'),
  dragMove: () => ipcRenderer.send('pet:drag-move'),
  dragEnd: () => ipcRenderer.send('pet:drag-end'),
  getBounds: () => ipcRenderer.invoke('pet:get-bounds'),
  moveWindow: (x, y) => ipcRenderer.send('pet:move-window', x, y),
  scaleWindow: delta => ipcRenderer.invoke('pet:scale-window', delta),
  openMenu: () => ipcRenderer.send('pet:menu'),
  onAction: listener => subscribe('pet:action', listener),
  onEvent: listener => subscribe('pet:event', listener),
  onCursor: listener => subscribe('pet:cursor', listener),
  onComposeStoryboard: listener => subscribe('pet:compose-storyboard', listener),
}));
