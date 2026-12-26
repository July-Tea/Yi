/** 侧边栏、论文、笔记、右侧面板同时开着时怎么分宽度：都留着，放不下就一起变窄。 */
export interface Columns { side: number; chat: number; note: number }
/** 各栏最窄能到多少；窗口最窄 900，四栏全开加上三条分隔线正好放得下 */
export const FLOOR = { side: 240, doc: 221, note: 218, chat: 218 }
/** 论文读着舒服的宽度：先从别的栏让出来，都到底了论文才跟着变窄 */
const DOC_EASY = 400

export function share(total: number, want: Columns): Columns {
  const out = { ...want }
  const spare = (['side', 'chat', 'note'] as const).filter((c) => want[c] > 0)
  const give = (lack: number, floor: (c: keyof Columns) => number) => {
    const room = spare.map((c) => Math.max(0, out[c] - floor(c)))
    const all = room.reduce((a, b) => a + b, 0)
    if (lack <= 0 || !all) return
    spare.forEach((c, i) => { out[c] = Math.floor(out[c] - Math.min(1, lack / all) * room[i]) })
  }
  const lack = () => DOC_EASY - (total - out.side - out.chat - out.note)
  // 笔记和面板先让，侧边栏最后让
  give(lack(), (c) => (c === 'side' ? want.side : FLOOR[c]))
  give(lack(), (c) => FLOOR[c])
  return out
}
