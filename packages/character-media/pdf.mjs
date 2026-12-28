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
// A model that copies such text goes wrong, and no search finds it. NFKC leaves out most of the block U+2E80 to U+2EF3,
// such as U+2ED3 for 长; these are its signs in order, from Unicode's EquivalentUnifiedIdeograph.txt.
const RADICALS = [...'⺀厂乛乚乙亻冂𠘨刀刂卜㔾小小兀尣尢𡯂巳幺彑彐忄心扌攵⺚旡日月歺母民氵氺灬爫爫丬牛犭王𤴔目示礻𥫗糹纟罓罒㓁冗𦉫羊𦍌𦍋耂肀聿肉𦥑艹艹艹虎衤覀西见角𧢲讠贝𧾷车辶辶辶邑钅長镸长门𨸏阝雨青韦页风飞食𩙿飠饣𩠐马骨鬼鱼鸟卤麦黄黾斉齐歯齿竜龙龜亀龟'];
export const plain = text => text.replace(/[\u2E80-\u2FDF\uF900-\uFAFF\uFB00-\uFB06]/g, sign => RADICALS[sign.charCodeAt(0) - 0x2E80] ?? sign.normalize('NFKC'));

/** @returns {Promise<{total: number, pages: {page: number, text?: string, cut?: boolean, failed?: boolean}[]}>} pages from `first` on, as many as fit in `limit` characters */
export async function readPdf(file, {run, python, first = 1, last = 1e6, limit, signal}) {
  if (!python) throw Error('这台电脑上没有可用的 PDF 读取组件');
  const {error, ...result} = JSON.parse((await run([python, '-I', '-B', '-c', SCRIPT, file, String(first), String(last), String(limit)], {signal, timeoutMs: 120000, maxBytes: 32 << 20})).toString('utf8'));
  if (error) throw Error(error === 'locked' ? '这个 PDF 有密码，打不开' : '这个 PDF 打不开，文件损坏或不完整');
  return {...result, pages: result.pages.map(p => p.text ? {...p, text: plain(p.text)} : p)};
}
