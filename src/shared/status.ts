/** 侧边栏里一篇文档眼下最要紧的事。need 要你动手，bad 出了问题，run 在做，wait 排队，idle 搁着。 */
export interface DocStatus { kind: 'need' | 'bad' | 'run' | 'wait' | 'idle'; text: string; /** 同时还有的别的事 */ more?: string[] }
/** 刚做完的那件事；bad 是没做成 */
export interface Finished { text: string; bad?: boolean }
/** finished：没在看这一篇时留个记号 */
export interface StatusEvent { id: string; status: DocStatus | null; finished?: Finished }
