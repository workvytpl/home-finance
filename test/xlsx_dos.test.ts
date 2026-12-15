// Security fix VTT-11 (CISO findings H1 and H2): the .xlsx reader must stay fast and small on hostile workbooks. No database needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { FileError, MAX_XLSX_COLS, MAX_XLSX_XML, xlsxRead, xlsxWrite, zip } from '../src/files.ts';

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>';
const TAIL = '</sheetData></worksheet>';
const book = (sheet: string, ss?: string) => zip([['xl/worksheets/sheet1.xml', Buffer.from(sheet)], ...(ss === undefined ? [] : [['xl/sharedStrings.xml', Buffer.from(ss)] as [string, Buffer]])]);
/** `unit` repeated to fill exactly `bytes` characters after `prefix` (the last copy is cut). */
const fill = (prefix: string, unit: string, bytes: number) => (prefix + unit.repeat(Math.ceil((bytes - prefix.length) / unit.length))).slice(0, bytes);
const timed = (f: () => unknown) => { const t = performance.now(); let err: unknown; try { f(); } catch (e) { err = e; } return { ms: performance.now() - t, err }; };

test('H1 an unclosed-tag sheet at the size cap is refused in under 1 s', () => {
  for (const [label, unit] of [['<c r="A1" with no >', '<c r="A1"'], ['<row with no >', '<row r="1"'], ['bare <', '<'], ['<v> never closed', '<c r="A1"><v>1']] as const) {
    const sheet = fill(HEAD + '<row r="1">', unit, MAX_XLSX_XML);
    assert.equal(sheet.length, MAX_XLSX_XML);
    const { ms, err } = timed(() => xlsxRead(book(sheet)));
    assert.ok(err instanceof FileError, `${label}: refused with FileError`);
    assert.ok(ms < 1000, `${label}: took ${ms.toFixed(0)} ms`);
  }
});

test('H1 an unclosed <si> or <t> in sharedStrings at the size cap is refused in under 1 s', () => {
  for (const unit of ['<si><t>x', '<si', '<t>abc<t']) {
    const ss = fill('<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">', unit, MAX_XLSX_XML);
    const { ms, err } = timed(() => xlsxRead(book(HEAD + '<row r="1"><c r="A1" t="s"><v>0</v></c></row>' + TAIL, ss)));
    assert.ok(err instanceof FileError, unit);
    assert.ok(ms < 1000, `${unit}: took ${ms.toFixed(0)} ms`);
  }
});

test('H1 a valid sheet just under the cap is read in under 1 s', () => {
  const row = (y: number) => `<row r="${y}"><c r="A${y}" t="inlineStr"><is><t>07/05/2026</t></is></c><c r="B${y}" t="inlineStr"><is><t>Milk &amp; bread</t></is></c><c r="C${y}"><v>40.50</v></c></row>`;
  let body = '', y = 1;
  while ((HEAD + body + row(y) + TAIL).length < MAX_XLSX_XML && y <= 5000) body += row(y++);
  const { ms, err } = timed(() => xlsxRead(book(HEAD + body + TAIL)));
  assert.equal(err, undefined);
  assert.ok(ms < 1000, `took ${ms.toFixed(0)} ms`);
  assert.deepEqual(xlsxRead(book(HEAD + body + TAIL))[0], ['07/05/2026', 'Milk & bread', '40.50']);
});

test('H1 sheet or sharedStrings XML over the cap is refused with a clear message, also when deflated', () => {
  const big = HEAD + ' '.repeat(MAX_XLSX_XML) + TAIL;
  assert.throws(() => xlsxRead(book(big)), (e: Error) => e instanceof FileError && /more than 1 MB of sheet data/.test(e.message));
  assert.throws(() => xlsxRead(book(HEAD + TAIL, `<sst>${'<si><t>x</t></si>'.repeat(MAX_XLSX_XML / 16)}</sst>`)), /more than 1 MB of sheet data/);
  // The same sheet deflated (method 8) is still refused: the existing zip-bomb ratio check and the new size cap both apply.
  const raw = Buffer.from(big), def = deflateRawSync(raw), z = book(big);
  const name = Buffer.from('xl/worksheets/sheet1.xml'), crc = z.readUInt32LE(14), h = Buffer.alloc(30), c = Buffer.alloc(46), e = Buffer.alloc(22);
  h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8); h.writeUInt32LE(crc, 14); h.writeUInt32LE(def.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(name.length, 26);
  c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(crc, 16); c.writeUInt32LE(def.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(name.length, 28);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(1, 8); e.writeUInt16LE(1, 10); e.writeUInt32LE(46 + name.length, 12); e.writeUInt32LE(30 + name.length + def.length, 16);
  assert.throws(() => xlsxRead(Buffer.concat([h, name, def, c, name, e])), FileError);
});

test('H2 a cell reference beyond the column limit is refused before any large array is made', () => {
  for (const ref of ['ZZZZZZ1', 'AAAA1', 'ZZZ1', 'CW1']) {
    const { ms, err } = timed(() => xlsxRead(book(`${HEAD}<row r="1"><c r="${ref}"><v>1</v></c></row>${TAIL}`)));
    assert.ok(err instanceof FileError && /more than 100 columns/.test(err.message), ref);
    assert.ok(ms < 1000, ref);
  }
  assert.equal(MAX_XLSX_COLS, 100);
  // CV is column 100, the last one allowed.
  const r = xlsxRead(book(`${HEAD}<row r="1"><c r="A1"><v>1</v></c><c r="CV1"><v>2</v></c></row>${TAIL}`))[0]!;
  assert.equal(r.length, 100); assert.equal(r[0], '1'); assert.equal(r[99], '2'); assert.equal(r[50], '');
  // Cells without a reference count up from the left; the 101st is refused too.
  assert.equal(xlsxRead(book(`${HEAD}<row>${'<c><v>1</v></c>'.repeat(100)}</row>${TAIL}`))[0]!.length, 100);
  assert.throws(() => xlsxRead(book(`${HEAD}<row>${'<c><v>1</v></c>'.repeat(101)}</row>${TAIL}`)), /more than 100 columns/);
});

test('XLSX reader still reads valid workbooks the same way', () => {
  // Round trip through our own writer (inline strings, numbers, formula guard).
  assert.deepEqual(xlsxRead(xlsxWrite([['Date', 'Description', 'Debit'], ['07/05/2026', 'Tea <&> "x"', 4050], ['08/05/2026', '=SUM(A1)', 1]])),
    [['Date', 'Description', 'Debit'], ['07/05/2026', 'Tea <&> "x"', '40.50'], ['08/05/2026', "'=SUM(A1)", '0.01']]);
  // Excel style: shared strings with rich-text runs and phonetic text, styles, formulas, gaps, empty cells, entities, comments and CDATA.
  const ss = `<?xml version="1.0"?><sst xmlns="x" count="3"><si><t>Date</t></si><si><r><rPr><b/></rPr><t xml:space="preserve">Narr</t></r><r><t>ation</t></r></si><si><t/></si><si><t>A&amp;B &#8377;</t></si></sst>`;
  const sheet = `${HEAD}<!-- a comment --><row r="1" spans="1:4"><c r="A1" s="1" t="s"><v>0</v></c><c r="B1" t='s'><v>1</v></c><c r="D1" t="s"><v>3</v></c></row>
<row r="2"><c r="A2"><f>1+1</f><v>2</v></c><c r="B2" s="3"/><c r="C2" t="str"><v><![CDATA[a<b&c]]></v></c><c r="D2" t="s"><v>2</v></c></row><row r="3"/><row r="4"><c r="A4" t="inlineStr"><is><r><t>in</t></r><r><t>line</t></r></is></c></row>${TAIL}`;
  assert.deepEqual(xlsxRead(book(sheet, ss)), [['Date', 'Narration', '', 'A&B ₹'], ['2', '', 'a<b&c', ''], ['inline']]);
});

test('XLSX reader refuses malformed XML: a < without >, a < inside a tag, and mismatched tags', () => {
  for (const sheet of [`${HEAD}<row r="1"><c r="A1"><v>1</v></c></row>${TAIL}<`, `${HEAD}<row r="1"<c r="A1"/></row>${TAIL}`, `${HEAD}<row><c></row></c>${TAIL}`, `${HEAD}<row><c r="A1></c></row>${TAIL}`, `${HEAD}< row/>${TAIL}`])
    assert.throws(() => xlsxRead(book(sheet)), FileError, sheet);
  assert.throws(() => xlsxRead(book(`<!DOCTYPE x [<!ENTITY a "b">]>${HEAD}${TAIL}`)), /unsafe XML/);
});
