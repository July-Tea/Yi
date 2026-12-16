import { useEffect, useState } from 'react'
import type { DocRecord, FolderRecord } from '@shared/types'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'

export interface NameRequest { title: string; initial: string; submit: string; onSubmit(name: string): void | Promise<void> }

/** 通用命名对话框：重命名文档、新建/重命名文件夹共用。 */
export function NameDialog({ request, onClose }: { request: NameRequest | null; onClose(): void }) {
  const [name, setName] = useState('')
  useEffect(() => setName(request?.initial ?? ''), [request])
  return (
    <Dialog open={!!request} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <form onSubmit={(e) => { e.preventDefault(); if (request && name.trim()) void request.onSubmit(name.trim()) }} className="grid gap-4">
          <DialogHeader><DialogTitle>{request?.title}</DialogTitle></DialogHeader>
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
          <DialogFooter><Button type="submit" disabled={!name.trim()}>{request?.submit ?? '确定'}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function DeleteFolderDialog({ folder, docs, subfolders, onClose, onConfirm }: { folder: FolderRecord | null; docs: number; subfolders: number; onClose(): void; onConfirm(id: string): void }) {
  return (
    <AlertDialog open={!!folder} onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>删除文件夹「{folder?.name}」？</AlertDialogTitle>
          <AlertDialogDescription>{docs + subfolders ? `其中的 ${[docs && `${docs} 篇文档`, subfolders && `${subfolders} 个子文件夹`].filter(Boolean).join('、')}会移到上一级，不会被删除。` : '这是一个空文件夹。'}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction onClick={() => folder && onConfirm(folder.id)}>删除文件夹</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function DeleteDialog({ docs, onClose, onConfirm }: { docs: DocRecord[]; onClose(): void; onConfirm(ids: string[]): void }) {
  return (
    <AlertDialog open={!!docs.length} onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{docs.length > 1 ? `将 ${docs.length} 篇文档移到废纸篓？` : '移到废纸篓？'}</AlertDialogTitle>
          <AlertDialogDescription>{docs.length > 1 ? '这些文档' : `「${docs[0]?.title}」`}的整个文件夹（PDF、图片与所有 Markdown）将移到废纸篓，可从废纸篓恢复。</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction onClick={() => onConfirm(docs.map((d) => d.id))}>移到废纸篓</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
