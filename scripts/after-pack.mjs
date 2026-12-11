// electron-builder 打包后、签名前执行：删掉用不到的 SwiftShader（无 GPU 时的软件渲染器），安装包小约 5MB。
import { rm } from 'node:fs/promises'
import { join } from 'node:path'

export default async function afterPack({ appOutDir, packager, electronPlatformName }) {
  if (electronPlatformName !== 'darwin') return
  const libs = join(appOutDir, `${packager.appInfo.productFilename}.app`, 'Contents/Frameworks/Electron Framework.framework/Versions/A/Libraries')
  for (const file of ['libvk_swiftshader.dylib', 'vk_swiftshader_icd.json']) await rm(join(libs, file), { force: true })
}
