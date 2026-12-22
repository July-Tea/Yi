import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { ChatEvent, ConvertEvent, MarkerEvent, TranslateEvent, YiApi } from '@shared/types'

const invoke = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args)

const api: YiApi = {
  locationOcr: {
    status: (options) => invoke('locationOcr:status', options),
    cached: (id, language) => invoke('locationOcr:cached', id, language),
    save: (id, language, stamp, pages) => invoke('locationOcr:save', id, language, stamp, pages),
    recognize: (id, options, pages) => invoke('locationOcr:recognize', id, options, pages),
    cancel: (id) => invoke('locationOcr:cancel', id)
  },
  app: {
    info: () => invoke('app:info'),
    reveal: (what) => invoke('app:reveal', what),
    onSmartZoom: (listener) => {
      const handler = () => listener()
      ipcRenderer.on('gesture:smartzoom', handler)
      return () => ipcRenderer.removeListener('gesture:smartzoom', handler)
    }
  },
  chat: {
    active: (id) => invoke('chat:active', id),
    send: (id, request) => invoke('chat:send', id, request),
    recovered: (id) => invoke('chat:recovered', id),
    acknowledge: (id) => invoke('chat:acknowledge', id),
    cancel: (id) => invoke('chat:cancel', id),
    reset: (id) => invoke('chat:reset', id),
    questions: (id) => invoke('chat:questions', id),
    history: (id) => invoke('chat:history', id),
    save: (id, messages) => invoke('chat:save', id, messages),
    adopt: (id, before, after) => invoke('chat:adopt', id, before, after),
    changes: (id, text) => invoke('chat:changes', id, text),
    learn: (id, text) => invoke('chat:learn', id, text),
    dismissQuestion: (id, index) => invoke('chat:dismissQuestion', id, index),
    onEvent: (listener) => {
      const handler = (_: unknown, event: ChatEvent) => listener(event)
      ipcRenderer.on('chat:event', handler)
      return () => ipcRenderer.removeListener('chat:event', handler)
    }
  },
  images: {
    edit: (id, file, op) => invoke('images:edit', id, file, op),
    restore: (id, backup) => invoke('images:restore', id, backup),
    copyAt: (x, y) => invoke('images:copyAt', x, y),
    reveal: (id, file) => invoke('images:reveal', id, file)
  },
  memory: {
    list: () => invoke('memory:list'),
    add: (text) => invoke('memory:add', text),
    update: (id, patch) => invoke('memory:update', id, patch),
    remove: (id) => invoke('memory:remove', id)
  },
  settings: {
    get: () => invoke('settings:get'),
    set: (v) => invoke('settings:set', v),
    pickLibraryDir: () => invoke('settings:pickLibraryDir')
  },
  export: {
    text: (id, file, kind) => invoke('export:text', id, file, kind),
    save: (docs, kind) => invoke('export:save', docs, kind),
    reveal: () => invoke('export:reveal')
  },
  search: {
    library: (docs, query) => invoke('search:library', docs, query)
  },
  library: {
    list: () => invoke('library:list'),
    read: (id, file) => invoke('library:read', id, file),
    readPdf: (id) => invoke('library:readPdf', id),
    write: (id, file, content) => invoke('library:write', id, file, content),
    createFolder: (name, parent) => invoke('library:createFolder', name, parent),
    moveFolder: (id, parent, order) => invoke('library:moveFolder', id, parent, order),
    renameFolder: (id, name) => invoke('library:renameFolder', id, name),
    removeFolder: (id) => invoke('library:removeFolder', id),
    moveDoc: (id, folder, order) => invoke('library:moveDoc', id, folder, order),
    rename: (id, title) => invoke('library:rename', id, title),
    remove: (id) => invoke('library:remove', id),
    reveal: (id) => invoke('library:reveal', id),
    importMarkdown: () => invoke('library:importMarkdown')
  },
  convert: {
    pickPdfs: () => invoke('convert:pickPdfs'),
    start: (p) => invoke('convert:start', p),
    startMany: (paths) => invoke('convert:startMany', paths),
    cancelAll: () => invoke('convert:cancelAll'),
    retry: (id) => invoke('convert:retry', id),
    review: (id) => invoke('convert:review', id),
    dismissReview: (id) => invoke('convert:dismissReview', id),
    cancel: (id) => invoke('convert:cancel', id),
    progress: () => invoke('convert:progress'),
    onEvent: (listener) => {
      const handler = (_: unknown, event: ConvertEvent) => listener(event)
      ipcRenderer.on('convert:event', handler)
      return () => ipcRenderer.removeListener('convert:event', handler)
    }
  },
  translate: {
    load: (id, file) => invoke('translate:load', id, file),
    start: (id, file, indices) => invoke('translate:start', id, file, indices),
    startMany: (items) => invoke('translate:startMany', items),
    cancel: (id, file) => invoke('translate:cancel', id, file),
    cancelMany: (items) => invoke('translate:cancelMany', items),
    saveRow: (id, file, i, text) => invoke('translate:saveRow', id, file, i, text),
    onEvent: (listener) => {
      const handler = (_: unknown, event: TranslateEvent) => listener(event)
      ipcRenderer.on('translate:event', handler)
      return () => ipcRenderer.removeListener('translate:event', handler)
    }
  },
  marker: {
    status: (options) => invoke('marker:status', options),
    install: () => invoke('marker:install'),
    cancelInstall: () => invoke('marker:cancelInstall'),
    uninstall: () => invoke('marker:uninstall'),
    onEvent: (listener) => {
      const handler = (_: unknown, event: MarkerEvent) => listener(event)
      ipcRenderer.on('marker:event', handler)
      return () => ipcRenderer.removeListener('marker:event', handler)
    }
  },
  pathForFile: (file) => webUtils.getPathForFile(file)
}

contextBridge.exposeInMainWorld('yi', api)
