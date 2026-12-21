import { useSyncExternalStore } from 'react'

/** 图片被改过（裁切、旋转……）之后，文件名没变，浏览器不会重新加载；给地址加一个按文档递增的版本号。 */
const versions = new Map<string, number>()
const listeners = new Set<() => void>()

export const bumpAssets = (docId: string) => {
  versions.set(docId, Date.now())
  listeners.forEach((l) => l())
}

export const assetVersion = (docId: string) => versions.get(docId) ?? 0
export const useAssetVersion = (docId: string) =>
  useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => assetVersion(docId))

export const assetUrl = (docId: string, path: string) => {
  const v = assetVersion(docId)
  return `yi-asset://doc/${encodeURIComponent(docId)}/${path.split('/').map(encodeURIComponent).join('/')}${v ? `?v=${v}` : ''}`
}
