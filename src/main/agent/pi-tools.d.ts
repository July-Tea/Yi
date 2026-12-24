// Pi 的 read / edit / write / bash 工具直接从其实现文件引用（整包引用会带进终端界面等几 MB 无关代码），别名见 electron.vite.config.ts。
declare module 'pi-tools/read.js' {
  export function createReadTool(cwd: string, options?: { autoResizeImages?: boolean; operations?: { readFile(path: string): Promise<Buffer>; access(path: string): Promise<void>; detectImageMimeType?(path: string): Promise<string | null> } }): import('@earendil-works/pi-agent-core').AgentTool
}
declare module 'pi-tools/edit.js' {
  export function createEditTool(cwd: string, options?: { operations?: { readFile(path: string): Promise<Buffer>; access(path: string): Promise<void>; writeFile(path: string, content: string): Promise<void> } }): import('@earendil-works/pi-agent-core').AgentTool
}
declare module 'pi-tools/file-mutation-queue.js' {
  export function withFileMutationQueue<T>(filePath: string, fn: () => Promise<T>): Promise<T>
}
declare module 'pi-tools/write.js' {
  export function createWriteTool(cwd: string, options?: { operations?: { writeFile(path: string, content: string): Promise<void>; mkdir(dir: string): Promise<void> } }): import('@earendil-works/pi-agent-core').AgentTool
}
declare module 'pi-tools/bash.js' {
  export interface BashOperations { exec(command: string, cwd: string, options: { onData(data: Buffer): void; signal?: AbortSignal; timeout?: number; env?: NodeJS.ProcessEnv }): Promise<{ exitCode: number | null }> }
  export function createLocalBashOperations(options?: { shellPath?: string }): BashOperations
  export function createBashTool(cwd: string, options?: { operations?: BashOperations; exposeSessionEnvironment?: boolean }): import('@earendil-works/pi-agent-core').AgentTool
}
