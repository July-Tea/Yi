import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { ScribeEvent } from '@shared/scribe'
import type { ChatEvent, ConvertEvent, MarkEvent, MarkerEvent, TranslateEvent, YiApi, ClaudeUsage } from '@shared/types'

const invoke = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args)

/** 上次关窗口时看着的那一页，由主进程在建窗口时带进来 */
const pageArg = process.argv.find((a) => a.startsWith('--yi-page='))
const lastPage = pageArg ? JSON.parse(decodeURIComponent(pageArg.slice('--yi-page='.length))) : null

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
    lastPage,
    keepPage: (page) => ipcRenderer.send('app:page', page),
    hold: (on) => ipcRenderer.send('app:hold', on),
    onAskLeave: (listener) => {
      const handler = () => listener()
      ipcRenderer.on('app:ask-leave', handler)
      return () => ipcRenderer.removeListener('app:ask-leave', handler)
    },
    leave: () => ipcRenderer.send('app:leave'),
    reveal: (what) => invoke('app:reveal', what),
    onSmartZoom: (listener) => {
      const handler = () => listener()
      ipcRenderer.on('gesture:smartzoom', handler)
      return () => ipcRenderer.removeListener('gesture:smartzoom', handler)
    }
  },
  chat: {
    attach: (id, mode) => invoke('chat:attach', id, mode),
    answer: (id, allow) => invoke('chat:answer', id, allow),
    send: (id, request, mode) => invoke('chat:send', id, request, mode),
    recovered: (id, mode) => invoke('chat:recovered', id, mode),
    acknowledge: (id, mode) => invoke('chat:acknowledge', id, mode),
    again: (id, request, mode) => invoke('chat:again', id, request, mode),
    cancel: (id, mode) => invoke('chat:cancel', id, mode),
    work: (id) => invoke('chat:work', id),
    resume: (id, request, keep) => invoke('chat:resume', id, request, keep),
    endWork: (id) => invoke('chat:endWork', id),
    reset: (id, mode) => invoke('chat:reset', id, mode),
    history: (id, mode) => invoke('chat:history', id, mode),
    save: (id, messages, mode) => invoke('chat:save', id, messages, mode),
    dropCaptures: (id, files) => invoke('chat:dropCaptures', id, files),
    adopt: (id, before, after) => invoke('chat:adopt', id, before, after),
    changes: (id, text) => invoke('chat:changes', id, text),
    ignoreChanges: (id, text) => invoke('chat:ignoreChanges', id, text),
    learn: (id, text) => invoke('chat:learn', id, text),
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
    quick: (id, req) => invoke('marks:quick', id, req),
    asks: (id) => invoke('marks:asks', id),
    saveAsks: (id, asks) => invoke('marks:saveAsks', id, asks),
    twin: (id, job) => invoke('marks:twin', id, job),
    onEvent: (listener) => {
      const handler = (_: unknown, event: MarkEvent) => listener(event)
      ipcRenderer.on('marks:event', handler)
      return () => ipcRenderer.removeListener('marks:event', handler)
    }
  },
  notes: {
    read: (id) => invoke('notes:read', id),
    write: (id, text, fresh) => invoke('notes:write', id, text, fresh),
    versions: (id) => invoke('notes:versions', id),
    pages: (id, texts) => invoke('notes:pages', id, texts),
    pageRow: (id, page, markdown) => invoke('notes:pageRow', id, page, markdown),
    addImage: (id, data) => invoke('notes:addImage', id, data),
    addWidget: (id, title, html) => invoke('notes:addWidget', id, title, html),
    openWidget: (id, path, how) => invoke('notes:openWidget', id, path, how),
    export: (id, text) => invoke('notes:export', id, text)
  },
  images: {
    edit: (id, file, op) => invoke('images:edit', id, file, op),
    restore: (id, backup) => invoke('images:restore', id, backup),
    copyAt: (x, y) => invoke('images:copyAt', x, y),
    reveal: (id, file) => invoke('images:reveal', id, file)
  },
  prompts: {
    list: () => invoke('prompts:list'),
    save: (list) => invoke('prompts:save', list)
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
    busy: () => invoke('settings:busy'),
    claude: (force) => invoke('settings:claude', force),
    codex: (force) => invoke('settings:codex', force),
    onClaudeUsage: (listener) => {
      const handler = (_: unknown, usage: ClaudeUsage) => listener(usage)
      ipcRenderer.on('claude:usage', handler)
      return () => ipcRenderer.removeListener('claude:usage', handler)
    },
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
    review: (id, fresh) => invoke('convert:review', id, fresh),
    dismissReview: (id) => invoke('convert:dismissReview', id),
    cancel: (id) => invoke('convert:cancel', id),
    draft: (id) => invoke('convert:draft', id),
    progress: () => invoke('convert:progress'),
    onEvent: (listener) => {
      const handler = (_: unknown, event: ConvertEvent) => listener(event)
      ipcRenderer.on('convert:event', handler)
      return () => ipcRenderer.removeListener('convert:event', handler)
    }
  },
  scribe: {
    create: (paths) => invoke('scribe:create', paths),
    again: (id) => invoke('scribe:again', id),
    keep: (id) => invoke('scribe:keep', id),
    get: (id) => invoke('scribe:get', id),
    edit: (id, goal, rules) => invoke('scribe:edit', id, goal, rules),
    start: (id, goal, rules) => invoke('scribe:start', id, goal, rules),
    resume: (id, note) => invoke('scribe:resume', id, note),
    tell: (id, text) => invoke('scribe:tell', id, text),
    stop: (id) => invoke('scribe:stop', id),
    reset: (id) => invoke('scribe:reset', id),
    answer: (id, allow) => invoke('scribe:answer', id, allow),
    draft: (id) => invoke('scribe:draft', id),
    defaults: () => invoke('scribe:defaults'),
    onEvent: (listener) => {
      const handler = (_: unknown, event: ScribeEvent) => listener(event)
      ipcRenderer.on('scribe:event', handler)
      return () => ipcRenderer.removeListener('scribe:event', handler)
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
