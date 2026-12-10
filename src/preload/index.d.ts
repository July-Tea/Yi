import type { YiApi } from '@shared/types'

declare global {
  interface Window {
    yi: YiApi
  }
}
