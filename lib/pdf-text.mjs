// Text layer of a PDF buffer, pages joined by newlines. Pure JS (unpdf bundles a serverless build of pdf.js), so it
// runs the same on macOS and Windows with no native build. Returns '' for an image-only PDF; throws on a corrupt one.
import { getDocumentProxy, extractText } from 'unpdf';

export async function extractPdfText(buffer) {
  const pdf = await getDocumentProxy(new Uint8Array(buffer));
  const { text } = await extractText(pdf, { mergePages: false });
  return text.join('\n');
}

// Text item positions per page, for measuring how much of a page the resume fills. y is the baseline from the page
// bottom (pdf.js transform[5]); h is the item height. Empty strings are skipped.
export async function extractPdfLayout(buffer) {
  const pdf = await getDocumentProxy(new Uint8Array(buffer));
  const pages = [];
  for (let n = 1; n <= pdf.numPages; n += 1) {
    const page = await pdf.getPage(n);
    const [, , width, height] = page.view;
    const { items } = await page.getTextContent();
    pages.push({
      width,
      height,
      items: items.filter((it) => typeof it.str === 'string' && it.str.trim()).map((it) => ({ str: it.str, x: it.transform[4], y: it.transform[5], h: it.height })),
    });
  }
  return { pages };
}
