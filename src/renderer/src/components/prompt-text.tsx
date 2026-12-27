/** 带空的文字：空显示成色块，不露出写法。编辑时字由垫在下面的一层来画，上面是透明的输入框。 */
import { useRef, type ComponentProps, type Ref } from 'react'
import { splitBlanks } from '@shared/prompts'
import { cn } from '@/lib/utils'

export const Blanks = ({ text }: { text: string }) => splitBlanks(text).map((p, i) => (p.blank ? <span key={i} className="yi-blank"><i>{'{{'}</i>{p.text}<i>{'}}'}</i></span> : <span key={i}>{p.text}</span>))

/** className 管字的样子，两层都用它，才对得齐 */
export function FillArea({ value, fill, className, ref, onScroll, ...field }: { value: string; /** 里面的空要不要画成色块 */ fill: boolean; ref?: Ref<HTMLTextAreaElement> } & Omit<ComponentProps<'textarea'>, 'value' | 'ref'>) {
  const back = useRef<HTMLDivElement>(null)
  return (
    <div className="relative min-w-0 flex-1">
      {fill && <div ref={back} aria-hidden data-fill="" className={cn(className, 'pointer-events-none absolute inset-0 overflow-hidden break-words whitespace-pre-wrap')}><Blanks text={value} />{'\u200b'}</div>}
      <textarea ref={ref} value={value} className={cn(className, 'relative block w-full resize-none bg-transparent outline-none', fill && 'yi-fill')} onScroll={(e) => { if (back.current) back.current.scrollTop = e.currentTarget.scrollTop; onScroll?.(e) }} {...field} />
    </div>
  )
}
