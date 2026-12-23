import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { ChatEvent, ConvertEvent, MarkEvent, MarkerEvent, TranslateEvent, YiApi } from '@shared/types'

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
    attach: (id, mode) => invoke('chat:attach', id, mode),
    send: (id, request, mode) => invoke('chat:send', id, request, mode),
    recovered: (id, mode) => invoke('chat:recovered', id, mode),
    acknowledge: (id, mode) => invoke('chat:acknowledge', id, mode),
    again: (id, request, mode) => invoke('chat:again', id, request, mode),
    cancel: (id, mode) => invoke('chat:cancel', id, mode),
    work: (id) => invoke('chat:work', id),
    resume: (id, request, keep) => invoke('chat:resume', id, request, keep),
    endWork: (id) => invoke('chat:endWork', id),
    reset: (id, mode) => invoke('chat:reset', id, mode),
    questions: (id) => invoke('chat:questions', id),
    history: (id, mode) => invoke('chat:history', id, mode),
    save: (id, messages, mode) => invoke('chat:save', id, messages, mode),
    dropCaptures: (id, files) => invoke('chat:dropCaptures', id, files),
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
  marks: {
    list: (id) => invoke('marks:list', id),
    change: (id, op) => invoke('marks:change', id, op),
    ask: (id, mark, text, translated) => invoke('marks:ask', id, mark, text, translated),
    stop: (id, mark) => invoke('marks:stop', id, mark),
    onEvent: (listener) => {
      const handler = (_: unknown, event: MarkEvent) => listener(event)
      ipcRenderer.on('marks:event', handler)
      return () => ipcRenderer.removeListener('marks:event', handler)
    }
  },
  notes: {
    read: (id) => invoke('notes:read', id),
    write: (id, text, fresh) => invoke('notes:write', id, text, fresh),
    versions: (id) => invoke('notes:versions', id)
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
    pickLibraryDir: () => invoke('settings:pickLibraryDir'),
    test: (run, v, check) => invoke('settings:test', run, v, check),
    stopTest: (run) => invoke('settings:stopTest', run)
  },
  export: {
    text: (id, file, kind) => invoke('export:text', id, file, kind),
    save: (docs, kind) => invoke('export:save', docs, kind),
    reveal: () => invoke('export:reveal')
  },
  figures: { restore: (id, text) => invoke('figures:restore', id, text) },
  search: {
    warm: (docs) => invoke('search:warm', docs),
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
    path: (id) => invoke('library:path', id),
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
