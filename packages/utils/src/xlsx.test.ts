import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { readXlsx } from './xlsx.js';

function workbook(): Uint8Array {
  return zipSync({
    'xl/workbook.xml': strToU8(
      '<workbook xmlns:r="r"><sheets>' +
        '<sheet name="תומכים, חו&quot;ל" sheetId="1" r:id="rId1"/>' +
        '<sheet name="ריק" sheetId="2" r:id="rId2"/>' +
        '</sheets></workbook>',
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      '<Relationships>' +
        '<Relationship Id="rId1" Type="ws" Target="worksheets/sheet1.xml"/>' +
        '<Relationship Id="rId2" Type="ws" Target="/xl/worksheets/sheet2.xml"/>' +
        '</Relationships>',
    ),
    'xl/sharedStrings.xml': strToU8(
      "<sst><si><t>שם</t></si><si><t>טלפון #1</t></si><si><r><t>הר' </t></r><r><t>אוריאל &amp; בנו</t></r></si>" +
        '<si><t>0548439356</t></si></sst>',
    ),
    'xl/worksheets/sheet1.xml': strToU8(
      '<worksheet><sheetData>' +
        '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' +
        '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c></row>' +
        '<row r="3"><c r="A3"/><c r="B3"/></row>' +
        '<row r="4"><c r="B4"><v>5491131141838</v></c></row>' +
        '<row r="5"><c r="A5" t="inlineStr"><is><t>דוד</t></is></c></row>' +
        '</sheetData></worksheet>',
    ),
    'xl/worksheets/sheet2.xml': strToU8('<worksheet><sheetData/></worksheet>'),
  });
}

describe('readXlsx', () => {
  it('reads every sheet with shared, rich, inline and numeric cells', () => {
    const [sheet, empty] = readXlsx(workbook());
    expect(sheet?.name).toBe('תומכים, חו"ל');
    expect(sheet?.headers).toEqual(['שם', 'טלפון #1']);
    expect(sheet?.rows).toEqual([
      ["הר' אוריאל & בנו", '0548439356'],
      ['', '5491131141838'],
      ['דוד', ''],
    ]);
    expect(empty).toEqual({ name: 'ריק', headers: [], rows: [] });
  });

  it('refuses a file that is not a workbook', () => {
    expect(() => readXlsx(zipSync({ 'a.txt': strToU8('x') }))).toThrow();
  });
});
