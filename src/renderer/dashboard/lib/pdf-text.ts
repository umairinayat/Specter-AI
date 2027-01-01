// PDF text extraction shared by the Interview and Playbooks pages

/** Join pdf.js text items, keeping the line breaks that separate CV entries. */
export function textItemsToText(items: ReadonlyArray<object>): string {
  return items
    .map((item) => {
      if (!('str' in item)) return ''
      const { str, hasEOL } = item as { str: string; hasEOL?: boolean }
      return hasEOL ? `${str}\n` : str
    })
    .join('')
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export async function extractPdfText(file: Blob): Promise<string> {
  const pdfjsLib = await import('pdfjs-dist')
  // Loading the worker module registers its handler on globalThis, so pdf.js parses
  // on this thread. An empty workerSrc does not do that — it makes pdf.js throw.
  await import('pdfjs-dist/build/pdf.worker.mjs')

  const pdf = await pdfjsLib.getDocument({
    data: await file.arrayBuffer(),
    useWorkerFetch: false,
    isEvalSupported: false,
    useSystemFonts: true
  }).promise

  const pages: string[] = []
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i)
    const text = textItemsToText((await page.getTextContent()).items)
    if (text) pages.push(text)
  }
  return pages.join('\n\n')
}
