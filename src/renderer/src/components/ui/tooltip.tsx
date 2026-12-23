import * as React from "react"
import { Slot } from "radix-ui"

/**
 * 鼠标移上去弹出的说明在整个应用里是关掉的。写法照旧，但不挂浮层那一套：
 * 长文档里每段都有几个按钮，几千份用不上的浮层很占时间。
 */
const TooltipProvider = ({ children }: { children?: React.ReactNode; delayDuration?: number }) => <>{children}</>
const Tooltip = TooltipProvider

function TooltipTrigger({ asChild, ...props }: React.ComponentProps<"button"> & { asChild?: boolean }) {
  return asChild ? <Slot.Root data-slot="tooltip-trigger" {...props} /> : <button type="button" data-slot="tooltip-trigger" {...props} />
}

// 说明文字留在各处的代码里，不渲染
const TooltipContent = (_props: { children?: React.ReactNode; className?: string; side?: string; align?: string; sideOffset?: number; hidden?: boolean }) => null

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider }
