// Text of a PDF, page by page, with the pypdf that DSH ships.
const SCRIPT = `
import json, logging, sys
logging.disable(logging.CRITICAL)
path, first, last, limit = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
def finish(**out):
    print(json.dumps(out)); sys.exit()
from pypdf import PdfReader
try:
    reader = PdfReader(path)
    if reader.is_encrypted and not reader.decrypt(''): finish(error='locked')
    total = len(reader.pages)
except Exception as e:
    finish(error='locked' if type(e).__name__ == 'DependencyError' else 'broken', detail=str(e)[:200])
pages, used = [], 0
for n in range(first, min(last, total) + 1):
    try: text = (reader.pages[n - 1].extract_text() or '').strip()
    except Exception as e: pages.append({'page': n, 'failed': True}); continue
    if used and used + len(text) > limit: break
    pages.append({'page': n, 'text': text[:limit], 'cut': len(text) > limit}); used += len(text)
finish(total=total, pages=pages)
`;

// Many PDFs store a sign that only looks like the ordinary one, such as U+2F64 for 用 or one sign for "fi".
// A model that copies such text goes wrong, and no search finds it.
export const plain = text => text.replace(/[\u2E80-\u2FDF\uF900-\uFAFF\uFB00-\uFB06]/g, sign => sign.normalize('NFKC'));

/** @returns {Promise<{total: number, pages: {page: number, text?: string, cut?: boolean, failed?: boolean}[]}>} pages from `first` on, as many as fit in `limit` characters */
export async function readPdf(file, {run, python, first = 1, last = 1e6, limit, signal}) {
  if (!python) throw Error('这台电脑上没有可用的 PDF 读取组件');
  const {error, ...result} = JSON.parse((await run([python, '-I', '-B', '-c', SCRIPT, file, String(first), String(last), String(limit)], {signal, timeoutMs: 120000, maxBytes: 32 << 20})).toString('utf8'));
  if (error) throw Error(error === 'locked' ? '这个 PDF 有密码，打不开' : '这个 PDF 打不开，文件损坏或不完整');
  return {...result, pages: result.pages.map(p => p.text ? {...p, text: plain(p.text)} : p)};
}
