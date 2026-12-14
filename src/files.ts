import { crc32, inflateRawSync } from 'node:zlib';

// File formats written and read without any library (Phase 4, decision 22): CSV, a minimal XLSX (stored zip + sheet XML) and a plain text-table PDF.
// Cells are text (string) or money (integer paise, a number). Text cells starting with = + - @ tab or CR get a leading apostrophe so a spreadsheet never runs them.

export type Cell = string | number;
export class FileError extends Error {}

/** Spreadsheet formula guard for text cells, plus removal of control characters. */
export const guard = (s: string): string => {
  const t = s.replace(/[\u0000-\u001f\u007f]+/g, ' ');
  return /^[=+\-@\t\r]/.test(s) || /^[=+\-@]/.test(t) ? `'${t}` : t;
};
/** Integer paise to "1234.50" (sign first, never a float). */
export const dec = (p: number): string => `${p < 0 ? '-' : ''}${Math.floor(Math.abs(p) / 100)}.${String(Math.abs(p) % 100).padStart(2, '0')}`;
/** Integer paise to "INR 1,23,456.50" for the PDF (the built-in font has no rupee sign). */
export const inr = (p: number): string => {
  const [i, f] = dec(Math.abs(p)).split('.') as [string, string];
  const g = i.length > 3 ? `${i.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${i.slice(-3)}` : i;
  return `${p < 0 ? '-' : ''}${g}.${f}`;
};

// ---------- CSV ----------
export const csvWrite = (rows: Cell[][]): string =>
  '﻿' + rows.map((r) => r.map((c) => (typeof c === 'number' ? dec(c) : `"${guard(c).replace(/"/g, '""')}"`)).join(',')).join('\r\n') + '\r\n';

export const MAX_ROWS = 5000, MAX_CELL = 500;
/** Strict RFC 4180 reader. Comma, semicolon or tab separated (taken from the first line). Quotes may hold separators and line breaks. */
export function csvParse(text: string): string[][] {
  if (text.includes('\u0000')) throw new FileError('This does not look like a CSV text file.');
  const s = text.replace(/^﻿/, ''), first = s.split(/\r?\n/, 1)[0] ?? '';
  const sep = first.includes(',') ? ',' : first.includes('\t') ? '\t' : first.includes(';') ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [], cell = '', q = false, i = 0, started = false;
  const end = () => { row.push(cell); cell = ''; started = false; };
  const endRow = () => { end(); if (row.length > 1 || row[0]!.trim() !== '') rows.push(row); row = []; if (rows.length > MAX_ROWS + 1) throw new FileError(`This file has more than ${MAX_ROWS} rows. Split it and import in parts.`); };
  for (; i < s.length; i++) {
    const ch = s[i]!;
    if (q) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch;
    } else if (ch === '"' && !started) { q = true; started = true; }
    else if (ch === sep) end();
    else if (ch === '\r') { if (s[i + 1] === '\n') i++; endRow(); }
    else if (ch === '\n') endRow();
    else { if (ch === '"') throw new FileError('A quote in the middle of a value makes this CSV unreadable. Check the file.'); cell += ch; started = true; }
    if (cell.length > MAX_CELL) throw new FileError('A value in this file is far too long to be a bank statement.');
  }
  if (q) throw new FileError('The file ends inside a quoted value, so it is damaged. Export it again from the bank.');
  if (started || cell !== '' || row.length) endRow();
  return rows;
}

// ---------- XLSX: writer ----------
const colName = (n: number): string => String.fromCharCode(65 + n); // 26 columns are plenty here
const xml = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function zip(files: [string, Buffer][]): Buffer {
  const parts: Buffer[] = [], central: Buffer[] = [];
  let off = 0;
  for (const [name, data] of files) {
    const n = Buffer.from(name), crc = crc32(data), h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0, 6); h.writeUInt16LE(0, 8); h.writeUInt16LE(0, 10); h.writeUInt16LE(0x21, 12); // 1980-01-01
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26); h.writeUInt16LE(0, 28);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0, 8); c.writeUInt16LE(0, 10); c.writeUInt16LE(0, 12); c.writeUInt16LE(0x21, 14);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
    parts.push(h, n, data); central.push(c, n); off += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, e]);
}

export function xlsxWrite(rows: Cell[][], sheet = 'Statement'): Buffer {
  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${
    rows.map((r, y) => `<row r="${y + 1}">${r.map((c, x) => typeof c === 'number' ? `<c r="${colName(x)}${y + 1}"><v>${dec(c)}</v></c>`
      : `<c r="${colName(x)}${y + 1}" t="inlineStr"><is><t xml:space="preserve">${xml(guard(c))}</t></is></c>`).join('')}</row>`).join('')}</sheetData></worksheet>`;
  const f = (n: string, s: string): [string, Buffer] => [n, Buffer.from(s)];
  return zip([
    f('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'),
    f('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    f('xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xml(sheet.slice(0, 31))}" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    f('xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
    f('xl/worksheets/sheet1.xml', sheetXml),
  ]);
}

// ---------- XLSX: strict reader ----------
export const MAX_XLSX_PART = 20 * 1024 * 1024, MAX_RATIO = 100;

/** Reads named parts out of a zip held in memory. Never extracts to disk. Refuses zip64, encryption, odd compression, bombs and lying sizes. */
function zipRead(buf: Buffer, want: (name: string) => boolean): Map<string, Buffer> {
  if (buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) throw new FileError('This is not an .xlsx workbook.');
  let e = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new FileError('This workbook is damaged (no directory).');
  const count = buf.readUInt16LE(e + 10);
  let p = buf.readUInt32LE(e + 16);
  if (count > 200 || count === 0xffff || buf.readUInt32LE(e + 16) === 0xffffffff) throw new FileError('This workbook is not a plain spreadsheet file.');
  const out = new Map<string, Buffer>();
  let total = 0;
  for (let k = 0; k < count; k++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new FileError('This workbook is damaged.');
    const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), lo = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nl).toString('utf8');
    p += 46 + nl + xl + cl;
    if (usize === 0xffffffff || csize === 0xffffffff) throw new FileError('This workbook is not a plain spreadsheet file.');
    total += usize;
    if (usize > MAX_XLSX_PART || total > 3 * MAX_XLSX_PART || (csize > 0 && usize / csize > MAX_RATIO && usize > 1_000_000)) throw new FileError('This workbook expands to an unreasonable size and was refused.');
    if (!want(name)) continue;
    if (flags & 1) throw new FileError('Encrypted workbooks cannot be read.');
    if (lo + 30 > buf.length || buf.readUInt32LE(lo) !== 0x04034b50) throw new FileError('This workbook is damaged.');
    const start = lo + 30 + buf.readUInt16LE(lo + 26) + buf.readUInt16LE(lo + 28), raw = buf.subarray(start, start + csize);
    if (raw.length !== csize) throw new FileError('This workbook is damaged.');
    let data: Buffer;
    if (method === 0) data = raw;
    else if (method === 8) { try { data = inflateRawSync(raw, { maxOutputLength: Math.min(usize, MAX_XLSX_PART) + 1 }); } catch { throw new FileError('This workbook is damaged or expands to an unreasonable size.'); } }
    else throw new FileError('This workbook uses an unsupported compression.');
    if (data.length !== usize) throw new FileError('This workbook is damaged (sizes do not match).');
    out.set(name, data);
  }
  return out;
}

// The sheet and shared-strings XML are read by a linear tokenizer: indexOf only moves forward, so each character is looked at a bounded number of times
// and no input can make the scan slow (security fix VTT-11, H1). Each parsed part is also capped at MAX_XLSX_XML.
export const MAX_XLSX_XML = 1024 * 1024, MAX_XLSX_COLS = 100;
const DAMAGED = 'This workbook is damaged (XML does not close properly).';
const TOO_WIDE = `This sheet uses more than ${MAX_XLSX_COLS} columns, so it is not a bank statement.`;

type Tok = { k: 'open' | 'close' | 'empty'; name: string; attrs: string } | { k: 'text'; text: string };
/** Splits XML into tags and raw text (entities left as written). Comments and <?...?> are skipped. A '<' without its '>' is refused. */
function* xmlTokens(s: string): Generator<Tok> {
  const until = (end: string, from: number) => { const e = s.indexOf(end, from); if (e < 0) throw new FileError(DAMAGED); return e; };
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt < 0) { yield { k: 'text', text: s.slice(i) }; return; }
    if (lt > i) yield { k: 'text', text: s.slice(i, lt) };
    if (s.startsWith('<?', lt)) { i = until('?>', lt + 2) + 2; continue; }
    if (s.startsWith('<!--', lt)) { i = until('-->', lt + 4) + 3; continue; }
    if (s.startsWith('<![CDATA[', lt)) { const e = until(']]>', lt + 9); yield { k: 'text', text: s.slice(lt + 9, e).replace(/&/g, '&amp;').replace(/</g, '&lt;') }; i = e + 3; continue; }
    const gt = until('>', lt + 1);
    let inner = s.slice(lt + 1, gt);
    i = gt + 1;
    if (inner.includes('<')) throw new FileError(DAMAGED);
    const close = inner.startsWith('/'), empty = !close && inner.endsWith('/');
    if (close) inner = inner.slice(1); else if (empty) inner = inner.slice(0, -1);
    const name = /^[A-Za-z_][\w:.-]*/.exec(inner)?.[0];
    if (!name) throw new FileError(DAMAGED);
    yield { k: close ? 'close' : empty ? 'empty' : 'open', name, attrs: inner.slice(name.length) };
  }
}
/** The attributes of one tag, read left to right in a single pass. */
function xmlAttrs(a: string): Map<string, string> {
  const out = new Map<string, string>();
  let i = 0;
  const ws = () => { while (i < a.length && ' \t\r\n'.includes(a[i]!)) i++; };
  for (ws(); i < a.length; ws()) {
    const eq = a.indexOf('=', i), name = eq < 0 ? '' : a.slice(i, eq).trim();
    if (!name) throw new FileError(DAMAGED);
    i = eq + 1; ws();
    const q = a[i], end = q === '"' || q === "'" ? a.indexOf(q, i + 1) : -1;
    if (end < 0) throw new FileError(DAMAGED);
    out.set(name, a.slice(i + 1, end)); i = end + 1;
  }
  return out;
}

/** Cheap well-formedness check: tags balance, no DOCTYPE or entity declarations (so nothing can expand). */
function checkXml(s: string): void {
  if (/<!DOCTYPE|<!ENTITY/i.test(s)) throw new FileError('This workbook contains unsafe XML and was refused.');
  const stack: string[] = [];
  for (const t of xmlTokens(s)) {
    if (t.k === 'open') stack.push(t.name);
    else if (t.k === 'close' && stack.pop() !== t.name) throw new FileError(DAMAGED);
  }
  if (stack.length) throw new FileError(DAMAGED);
}
const unxml = (s: string) => s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
/** Zero-based column of a reference such as "B7". More than 3 letters gives Infinity, so the index is never computed from a long run of letters (H2). */
const colIndex = (ref: string): number => {
  const letters = /^[A-Z]+/.exec(ref)![0];
  return letters.length > 3 ? Infinity : [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
};

/** First worksheet of an .xlsx as rows of text. Formula cells are read as their stored value only. */
export function xlsxRead(buf: Buffer): string[][] {
  const parts = zipRead(buf, (n) => n === 'xl/sharedStrings.xml' || /^xl\/worksheets\/[\w-]+\.xml$/.test(n));
  const sheetName = [...parts.keys()].filter((n) => n.startsWith('xl/worksheets/')).sort()[0];
  if (!sheetName) throw new FileError('This workbook has no sheet to read.');
  const sheetBuf = parts.get(sheetName)!, ssBuf = parts.get('xl/sharedStrings.xml');
  if (sheetBuf.length > MAX_XLSX_XML || (ssBuf?.length ?? 0) > MAX_XLSX_XML)
    throw new FileError(`This workbook holds more than ${MAX_XLSX_XML / 1024 / 1024} MB of sheet data. Split it and import in parts.`);
  const sheet = sheetBuf.toString('utf8'), ss = ssBuf?.toString('utf8') ?? '';
  checkXml(sheet); if (ss) checkXml(ss);

  // Shared strings: each <si> is the text of all its <t> elements (plain text or rich-text runs).
  const strings: string[] = [];
  let si: string | null = null, inT = false;
  for (const t of xmlTokens(ss)) {
    if (t.k === 'text') { if (si !== null && inT) si += t.text; }
    else if (t.name === 'si') { if (t.k === 'open') si = ''; else { strings.push(unxml(si ?? '')); si = null; } }
    else if (t.name === 't' && si !== null) inT = t.k === 'open';
  }

  // Sheet: <row> holds <c> cells; a cell's value is its first <v>, or the text of its <t> elements for inline strings.
  const rows: string[][] = [];
  let row: string[] | null = null, cell: Map<string, string> | null = null, v: string | undefined, inl = '', inV = false;
  const endCell = () => {
    const r = cell!.get('r') ?? '', t = cell!.get('t') ?? 'n';
    const val = t === 's' ? strings[Number(v)] ?? '' : t === 'inlineStr' ? unxml(inl) : v === undefined ? '' : unxml(v);
    const at = /^[A-Z]+\d+$/.test(r) ? colIndex(r) : row!.length;
    if (at >= MAX_XLSX_COLS) throw new FileError(TOO_WIDE);
    row![at] = val.slice(0, MAX_CELL + 1);
    cell = null;
  };
  for (const t of xmlTokens(sheet)) {
    if (t.k === 'text') { if (cell && inV) v += t.text; else if (cell && inT) inl += t.text; }
    else if (t.name === 'row') {
      if (t.k === 'open') row = [];
      else if (row) {
        const r = row; row = null;
        for (let i = 0; i < r.length; i++) r[i] ??= '';
        if (r.some((c) => c.trim() !== '')) rows.push(r);
        if (rows.length > MAX_ROWS + 1) throw new FileError(`This file has more than ${MAX_ROWS} rows. Split it and import in parts.`);
      }
    } else if (t.name === 'c' && row) {
      if (t.k === 'close') { if (cell) endCell(); }
      else { cell = xmlAttrs(t.attrs); v = undefined; inl = ''; inV = inT = false; if (t.k === 'empty') endCell(); }
    } else if (cell && t.name === 'v' && t.attrs === '') {
      if (t.k === 'close') inV = false; else if (t.k === 'open' && v === undefined) { v = ''; inV = true; }
    } else if (cell && t.name === 't') inT = t.k === 'open';
  }
  if (rows.some((r) => r.some((c) => c.length > MAX_CELL))) throw new FileError('A value in this file is far too long to be a bank statement.');
  return rows;
}

// ---------- PDF: a plain table in the built-in Helvetica font ----------
const pdfStr = (s: string) => '(' + s.replace(/[^\x20-\x7e]/g, '?').replace(/[\\()]/g, '\\$&') + ')';
const glyph = (s: string, size: number) => [...s].reduce((w, ch) => w + (/\d/.test(ch) ? 0.556 : /[.,: ]/.test(ch) ? 0.278 : ch === '-' ? 0.333 : /[A-Z]/.test(ch) ? 0.68 : 0.5), 0) * size;

export type PdfTable = { title: string; lines: string[]; head: string[]; widths: number[]; right: boolean[]; rows: string[][]; bold?: Set<number> };
/** A4 landscape. Text is cut to fit its column; numbers are right aligned. Money is printed as "INR" because the font has no rupee sign. */
export function pdfWrite(t: PdfTable): Buffer {
  const W = 842, H = 595, M = 30, size = 8, lh = 12, perPage = Math.floor((H - 2 * M - 30) / lh) - 4;
  const xs = t.widths.reduce<number[]>((a, w, i) => (a.push(i ? a[i - 1]! + t.widths[i - 1]! : M), a), []);
  const cut = (s: string, w: number) => { let o = s; while (o.length > 1 && glyph(o, size) > w - 6) o = o.slice(0, -1); return o === s ? s : `${o.slice(0, -1)}~`; };
  const put = (s: string, i: number, y: number, bold = false) => {
    const x = t.right[i] ? xs[i]! + t.widths[i]! - 4 - glyph(s, size) : xs[i]! + 2;
    return `BT /${bold ? 'F2' : 'F1'} ${size} Tf 1 0 0 1 ${x.toFixed(1)} ${y} Tm ${pdfStr(s)} Tj ET\n`;
  };
  const pages = Math.max(1, Math.ceil(t.rows.length / perPage)), objs: string[] = [];
  const first = 5; // objects: 1 catalog, 2 pages, 3 and 4 fonts, then (page, content) pairs
  for (let p = 0; p < pages; p++) {
    let c = `BT /F2 12 Tf 1 0 0 1 ${M} ${H - M} Tm ${pdfStr(t.title)} Tj ET\n`, y = H - M - 16;
    if (p === 0) for (const l of t.lines) { c += `BT /F1 ${size} Tf 1 0 0 1 ${M} ${y} Tm ${pdfStr(cut(l, W - 2 * M))} Tj ET\n`; y -= lh - 1; }
    y -= 4; c += `0.5 w ${M} ${y + 10} m ${W - M} ${y + 10} l S\n`;
    t.head.forEach((h, i) => { c += put(h, i, y, true); }); y -= lh; c += `0.3 w ${M} ${y + 9} m ${W - M} ${y + 9} l S\n`;
    t.rows.slice(p * perPage, (p + 1) * perPage).forEach((r, k) => { const b = t.bold?.has(p * perPage + k) ?? false; r.forEach((v, i) => { c += put(cut(v, t.widths[i]!), i, y, b); }); y -= lh; });
    c += `BT /F1 7 Tf 1 0 0 1 ${W / 2 - 20} 18 Tm ${pdfStr(`Page ${p + 1} of ${pages}`)} Tj ET\n`;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${first + 2 * p + 1} 0 R >>`, `<< /Length ${Buffer.byteLength(c, 'latin1')} >>\nstream\n${c}endstream`);
  }
  const all = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, p) => `${first + 2 * p} 0 R`).join(' ')}] /Count ${pages} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>', ...objs];
  let out = '%PDF-1.4\n';
  const offs = all.map((o, i) => { const at = Buffer.byteLength(out, 'latin1'); out += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${all.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${all.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
