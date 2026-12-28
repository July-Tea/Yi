/** 侧边栏、论文、右侧栏同时开着时怎么分宽度：都留着，放不下就一起变窄。 */
export interface Columns { side: number; dock: number }
/** 各栏最窄能到多少；右侧栏左右分屏时是两个 dock。窗口最窄 900，全开正好放得下 */
export const FLOOR = { side: 240, doc: 221, dock: 218 }
/** 论文读着舒服的宽度：先从别的栏让出来，都到底了论文才跟着变窄 */
const DOC_EASY = 400

export function share(total: number, want: Columns, dock = FLOOR.dock): Columns {
  const out = { ...want }
  const spare = (['side', 'dock'] as const).filter((c) => want[c] > 0)
  const give = (lack: number, floor: (c: keyof Columns) => number) => {
    const room = spare.map((c) => Math.max(0, out[c] - floor(c)))
    const all = room.reduce((a, b) => a + b, 0)
    if (lack <= 0 || !all) return
    spare.forEach((c, i) => { out[c] = Math.floor(out[c] - Math.min(1, lack / all) * room[i]) })
  }
  const least = { side: FLOOR.side, dock }
  const lack = () => DOC_EASY - (total - out.side - out.dock)
  // 右侧栏先让，侧边栏最后让
  give(lack(), (c) => (c === 'side' ? want.side : least[c]))
  give(lack(), (c) => least[c])
  return out
}
