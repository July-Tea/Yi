import { createContext } from 'react'

/** 在笔记里（表格、并排这些排好的块）才把出处显示成小页码，值是文档 id；别处还是普通链接 */
export const CiteHome = createContext<string | null>(null)
