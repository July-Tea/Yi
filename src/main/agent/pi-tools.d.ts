// Pi 的 read / edit 工具直接从其实现文件引用（整包引用会带进终端界面等几 MB 无关代码），别名见 electron.vite.config.ts。
declare module 'pi-tools/read.js' {
  export function createReadTool(cwd: string): import('@earendil-works/pi-agent-core').AgentTool
}
declare module 'pi-tools/edit.js' {
  export function createEditTool(cwd: string): import('@earendil-works/pi-agent-core').AgentTool
}
declare module 'pi-tools/file-mutation-queue.js' {
  export function withFileMutationQueue<T>(filePath: string, fn: () => Promise<T>): Promise<T>
}
