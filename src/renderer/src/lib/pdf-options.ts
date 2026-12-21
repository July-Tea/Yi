const assets = new URL('./pdfjs/', document.baseURI)

export const pdfOptions = {
  wasmUrl: new URL('wasm/', assets).href,
  cMapUrl: new URL('cmaps/', assets).href,
  cMapPacked: true,
  standardFontDataUrl: new URL('standard_fonts/', assets).href,
  iccUrl: new URL('iccs/', assets).href
}
