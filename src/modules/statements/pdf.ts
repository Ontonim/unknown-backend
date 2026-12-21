/**
 * Chhoto TAGGED PDF writer, shudhu statement-er jonno (doc 09, section 7): asol text, heading, header row-wala table,
 * structure tree, title ar bhasha. Bairer library nai.
 *
 * Simabaddhota: PDF-er built-in Helvetica font (embed hoy na), tai puro PDF/UA na; ar shudhu Latin (WinAnsi) okkhor,
 * baki "?" hoye jay. PDF/UA ba Bangla lagle embedded font-wala library lagbe.
 */
import { promisify } from 'node:util';
import { deflate } from 'node:zlib';

export type Align = 'left' | 'right';
export type Block =
  | { type: 'h1' | 'h2' | 'p'; text: string }
  | { type: 'table'; header: string[]; widths: number[]; align: Align[]; rows: string[][] };

const PAGE = { width: 595, height: 842, margin: 50, bottom: 60 };
const SIZES = { h1: 16, h2: 12, p: 10, cell: 9 };

/* ---------------------------------- text ----------------------------------- */

// WinAnsi-te Latin-1-er baire je okkhor gulo ache
const WIN_ANSI: Record<string, number> = { '€': 0x80, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '™': 0x99 };

/** PDF literal string (latin1 byte hishebe lekha hobe) */
function literal(text: string): string {
  let out = '';
  for (const ch of text.replaceAll('−', '-').replace(/\s/g, ' ')) {
    const code = ch.codePointAt(0)!;
    const byte = (code >= 32 && code <= 126) || (code >= 160 && code <= 255) ? code : (WIN_ANSI[ch] ?? 63);
    const c = String.fromCharCode(byte);
    out += c === '(' || c === ')' || c === '\\' ? `\\${c}` : c;
  }
  return `(${out})`;
}

// Helvetica-r width (1000 unit-e). Dan dike sajano hoy shudhu taka (digit, "$" = 556) ar column header (bold)
const WIDTHS: Record<string, number> = { ' ': 278, ',': 278, '.': 278, '-': 333 };
const BOLD_WIDTHS: Record<string, number> = {
  ...WIDTHS,
  A: 722, C: 722, O: 778, e: 556, g: 611, i: 278, l: 278, m: 889, n: 611, o: 611, p: 611, s: 556, t: 333, u: 611,
};
const textWidth = (text: string, size: number, bold: boolean) =>
  [...text].reduce((n, c) => n + ((bold ? BOLD_WIDTHS : WIDTHS)[c] ?? 556), 0) * (size / 1000);

/** Column-e na dhorle porer line-e (shobdo dhore; khub lomba shobdo kete) */
function wrap(text: string, width: number, size: number): string[] {
  const max = Math.max(1, Math.floor(width / (size * 0.53)));
  const lines: string[] = [];
  let line = '';
  for (let word of text.split(/\s+/).filter(Boolean)) {
    while (word.length > max) {
      if (line) lines.push(line);
      line = '';
      lines.push(word.slice(0, max));
      word = word.slice(max);
    }
    if (line && line.length + 1 + word.length > max) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

/* --------------------------------- layout ---------------------------------- */

type Node = { tag: string; kids: Node[]; page?: number; mcid?: number };
type Page = { ops: string[]; tagged: Node[] };

function layout(blocks: Block[]) {
  const pages: Page[] = [];
  const root: Node = { tag: 'Document', kids: [] };
  let page!: Page;
  let y = 0;
  const newPage = () => {
    page = { ops: [], tagged: [] };
    pages.push(page);
    y = PAGE.height - PAGE.margin;
  };
  newPage();

  const draw = (x: number, atY: number, text: string, size: number, bold: boolean) =>
    `BT /${bold ? 'F2' : 'F1'} ${size} Tf ${x.toFixed(2)} ${atY.toFixed(2)} Td ${literal(text)} Tj ET`;

  /** Screen reader-er jonno: ei lekha-gulo `node`-er */
  const tagged = (node: Node, ops: string[]) => {
    node.page = pages.length - 1;
    node.mcid = page.tagged.length;
    page.tagged.push(node);
    page.ops.push(`/${node.tag} <</MCID ${node.mcid}>> BDC`, ...ops, 'EMC');
  };
  const artifact = (ops: string[]) => page.ops.push('/Artifact BMC', ...ops, 'EMC');

  const full = PAGE.width - 2 * PAGE.margin;
  for (const block of blocks) {
    if (block.type !== 'table') {
      const size = SIZES[block.type];
      const lines = wrap(block.text, full, size);
      const gap = block.type === 'p' ? 4 : 10;
      // Heading page-er tolay eka thake na
      if (y - lines.length * size * 1.4 - (block.type === 'p' ? 0 : 40) < PAGE.bottom) newPage();
      const node: Node = { tag: block.type.toUpperCase(), kids: [] };
      root.kids.push(node);
      tagged(node, lines.map((line, i) => draw(PAGE.margin, y - size - i * size * 1.4, line, size, block.type !== 'p')));
      y -= lines.length * size * 1.4 + gap;
      continue;
    }

    const size = SIZES.cell;
    const table: Node = { tag: 'Table', kids: [] };
    root.kids.push(table);
    const row = (cells: string[], bold: boolean) => {
      const wrapped = cells.map((text, c) => wrap(text, block.widths[c]! - 8, size));
      const height = Math.max(...wrapped.map((l) => l.length)) * size * 1.35 + 6;
      return {
        height,
        cellOps: (c: number) => {
          const left = PAGE.margin + block.widths.slice(0, c).reduce((a, b) => a + b, 0);
          return wrapped[c]!.map((line, i) => {
            const x = block.align[c] === 'right' ? left + block.widths[c]! - 4 - textWidth(line, size, bold) : left + 4;
            return draw(x, y - size - 2 - i * size * 1.35, line, size, bold);
          });
        },
      };
    };
    const rule = () => artifact([`0.5 w ${PAGE.margin} ${(y + 1).toFixed(2)} m ${PAGE.width - PAGE.margin} ${(y + 1).toFixed(2)} l S`]);
    const put = (cells: string[], header: boolean, repeated = false) => {
      const r = row(cells, header);
      if (repeated) {
        // Porer page-er header chokhe dekhar jonno; screen reader ekbar-i pore
        artifact(cells.flatMap((_, c) => r.cellOps(c)));
      } else {
        const tr: Node = { tag: 'TR', kids: [] };
        table.kids.push(tr);
        cells.forEach((_, c) => {
          const cell: Node = { tag: header ? 'TH' : 'TD', kids: [] };
          tr.kids.push(cell);
          tagged(cell, r.cellOps(c));
        });
      }
      y -= r.height;
      rule();
    };

    if (y - 3 * (size * 1.35 + 6) < PAGE.bottom) newPage();
    put(block.header, true);
    for (const cells of block.rows) {
      if (y - row(cells, false).height < PAGE.bottom) {
        newPage();
        put(block.header, true, true);
      }
      put(cells, false);
    }
    y -= 14;
  }

  pages.forEach((p, i) => {
    p.ops.push('/Artifact BMC', draw(PAGE.margin, 30, `Page ${i + 1} of ${pages.length}`, 8, false), 'EMC');
  });
  return { pages, root };
}

/* --------------------------------- writing --------------------------------- */

const xml = (text: string) => text.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'));

const deflateAsync = promisify(deflate);

/** Page-er content compress libuv thread pool-e, parallel (`deflateSync` main thread atkato, onno request opekkha korto) */
export async function renderPdf(title: string, blocks: Block[]): Promise<Buffer> {
  const { pages, root } = layout(blocks);
  const compressed = await Promise.all(pages.map((p) => deflateAsync(Buffer.from(p.ops.join('\n'), 'latin1'))));
  const objects: Buffer[] = [];
  const reserve = () => objects.push(Buffer.alloc(0)); // object number = index (1 theke)
  const set = (n: number, body: string) => (objects[n - 1] = Buffer.from(body, 'latin1'));
  const stream = (n: number, dict: string, data: Buffer) =>
    (objects[n - 1] = Buffer.concat([Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`, 'latin1'), data, Buffer.from('\nendstream', 'latin1')]));

  const [catalog, pageTree, regular, bold, info, metadata, structRoot, parentTree] = Array.from({ length: 8 }, reserve) as number[];
  const pageIds = pages.map(() => reserve());
  const contentIds = pages.map(() => reserve());
  const nodeIds = new Map<Node, number>();
  const number = (node: Node) => {
    nodeIds.set(node, reserve());
    node.kids.forEach(number);
  };
  number(root);

  const writeNode = (node: Node, parent: number) => {
    const id = nodeIds.get(node)!;
    const kids = node.mcid !== undefined ? `/Pg ${pageIds[node.page!]} 0 R /K ${node.mcid}` : `/K [${node.kids.map((k) => `${nodeIds.get(k)} 0 R`).join(' ')}]`;
    const scope = node.tag === 'TH' ? ' /A << /O /Table /Scope /Column >>' : '';
    set(id, `<< /Type /StructElem /S /${node.tag} /P ${parent} 0 R ${kids}${scope} >>`);
    node.kids.forEach((k) => writeNode(k, id));
  };
  writeNode(root, structRoot!);

  set(catalog!, `<< /Type /Catalog /Pages ${pageTree} 0 R /Lang (en) /MarkInfo << /Marked true >> /StructTreeRoot ${structRoot} 0 R /ViewerPreferences << /DisplayDocTitle true >> /Metadata ${metadata} 0 R >>`);
  set(pageTree!, `<< /Type /Pages /Kids [${pageIds.map((p) => `${p} 0 R`).join(' ')}] /Count ${pages.length} >>`);
  for (const [n, name] of [[regular!, 'Helvetica'], [bold!, 'Helvetica-Bold']] as const) {
    set(n, `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`);
  }
  set(info!, `<< /Title ${literal(title)} /Producer (Vestora) >>`);
  stream(
    metadata!,
    '/Type /Metadata /Subtype /XML',
    Buffer.from(
      `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">${xml(title)}</rdf:li></rdf:Alt></dc:title><dc:language><rdf:Bag><rdf:li>en</rdf:li></rdf:Bag></dc:language></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`,
      'utf8',
    ),
  );
  set(structRoot!, `<< /Type /StructTreeRoot /K [${nodeIds.get(root)} 0 R] /ParentTree ${parentTree} 0 R /ParentTreeNextKey ${pages.length} >>`);
  set(parentTree!, `<< /Nums [${pages.map((p, i) => `${i} [${p.tagged.map((node) => `${nodeIds.get(node)} 0 R`).join(' ')}]`).join(' ')}] >>`);
  pages.forEach((_page, i) => {
    set(
      pageIds[i]!,
      `<< /Type /Page /Parent ${pageTree} 0 R /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] /Resources << /Font << /F1 ${regular} 0 R /F2 ${bold} 0 R >> >> /Contents ${contentIds[i]} 0 R /StructParents ${i} /Tabs /S >>`,
    );
    stream(contentIds[i]!, '/Filter /FlateDecode', compressed[i]!);
  });

  const chunks: Buffer[] = [Buffer.from('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
  let offset = chunks[0]!.length;
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    const chunk = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, 'latin1'), body, Buffer.from('\nendobj\n', 'latin1')]);
    offsets.push(offset);
    offset += chunk.length;
    chunks.push(chunk);
  });
  const xref = offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  chunks.push(
    Buffer.from(
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${xref}trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${offset}\n%%EOF\n`,
      'latin1',
    ),
  );
  return Buffer.concat(chunks);
}
