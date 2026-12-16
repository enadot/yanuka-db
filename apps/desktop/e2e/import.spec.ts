import { expect, test } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';

/**
 * The CSV import flow end-to-end: pick a file, see the auto-detected mapping,
 * import, read the summary, find the imported person by search.
 *
 * The file is Hebrew with a quoted comma inside a name and one row with no
 * name — that row is kept under a placeholder name, not dropped.
 */

const CSV = [
  'שם,טלפון נייד,עיר,מקצוע,הערות',
  'שמעון ברגר,054-7770001,אנטוורפן,חלפן כספים,"הומלץ ע""י אדלר, לפגוש ביום שלישי"',
  ',054-7770002,לונדון,,שורה בלי שם',
  'אליהו ורטהיימר,054-7770003,ציריך,שוחט,',
].join('\n');

test('imports a Hebrew CSV, keeps the nameless row under a placeholder name', async ({ page }) => {
  await page.goto('/#/import');

  await page.getByTestId('import-file-input').setInputFiles({
    name: 'מחברת-ישנה.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(CSV, 'utf-8'),
  });

  // Auto-detection announced the file and its data rows.
  await expect(page.getByText('מחברת-ישנה.csv')).toBeVisible();
  await expect(page.getByText('3 שורות נתונים')).toBeVisible();

  // The nameless row is announced before anything is written.
  await expect(page.getByText(/1 בלי שם ייובאו בשם זמני/)).toBeVisible();

  await page.getByTestId('run-import').click();

  const summary = page.getByTestId('import-summary');
  await expect(summary).toBeVisible();
  await expect(summary.locator('strong').first()).toHaveText('3');

  // The imported people are searchable like any hand-entered contact. Navigate
  // inside the SPA — a full reload would reseed the in-memory repository.
  await page.getByRole('navigation').getByRole('link', { name: 'חיפוש' }).click();
  await page.getByRole('textbox', { name: 'חיפוש אנשי קשר' }).fill('חלפן אנטוורפן');
  await expect(page.getByRole('link', { name: /שמעון ברגר/ })).toBeVisible();
  await page.getByRole('textbox', { name: 'חיפוש אנשי קשר' }).fill('054-7770002');
  await expect(page.getByRole('link', { name: /ללא שם/ })).toBeVisible();
});

/** A two-sheet workbook shaped like the archive kept before the application. */
function workbook(): Buffer {
  const cell = (ref: string, text: string) =>
    `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`;
  const sheet = (rows: string[][]) =>
    '<worksheet><sheetData>' +
    rows
      .map(
        (row, r) =>
          `<row r="${r + 1}">` +
          row.map((text, c) => (text ? cell(`${'ABCDEFG'[c]}${r + 1}`, text) : '')).join('') +
          '</row>',
      )
      .join('') +
    '</sheetData></worksheet>';
  return Buffer.from(
    zipSync({
      'xl/workbook.xml': strToU8(
        '<workbook xmlns:r="r"><sheets>' +
          '<sheet name="ערכים נתמכים" sheetId="1" r:id="rId1"/>' +
          '<sheet name="תומכים, חו&quot;ל" sheetId="2" r:id="rId2"/>' +
          '</sheets></workbook>',
      ),
      'xl/_rels/workbook.xml.rels': strToU8(
        '<Relationships>' +
          '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/>' +
          '<Relationship Id="rId2" Target="worksheets/sheet2.xml"/>' +
          '</Relationships>',
      ),
      'xl/worksheets/sheet1.xml': strToU8(
        sheet([
          ['תפקידים', 'ארצות'],
          ['רב', 'ישראל'],
        ]),
      ),
      'xl/worksheets/sheet2.xml': strToU8(
        sheet([
          ['שם', 'תפקיד', 'ארץ מגורים', 'טלפון #1', 'הערות'],
          ['טוביה גרינשפן', 'תורם', 'ניו יורק', '+17185550199', 'עוזר לאברכים'],
          ['', 'מפיץ', 'צרפת', '0548880177', ''],
        ]),
      ),
    }),
  );
}

test('imports an Excel workbook sheet by sheet, tagging each contact with its sheet', async ({
  page,
}) => {
  await page.goto('/#/import');
  await page.getByTestId('import-file-input').setInputFiles({
    name: 'ארכיון.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: workbook(),
  });

  // Both sheets are shown; the lookup sheet is left out by default.
  await expect(page.getByText('2 גיליונות')).toBeVisible();
  await expect(
    page.getByRole('checkbox', { name: 'לייבא את הגיליון ערכים נתמכים' }),
  ).not.toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'לייבא את הגיליון תומכים, חו"ל' })).toBeChecked();

  await page.getByTestId('run-import').click();
  const summary = page.getByTestId('import-summary');
  await expect(summary.locator('strong').first()).toHaveText('2');

  await page.getByRole('navigation').getByRole('link', { name: 'חיפוש' }).click();
  await page.getByRole('textbox', { name: 'חיפוש אנשי קשר' }).fill('גרינשפן');
  await page.getByRole('link', { name: /טוביה גרינשפן/ }).click();
  await expect(page.getByText('תומכים, חו"ל').first()).toBeVisible();
  await expect(page.getByText('ניו יורק').first()).toBeVisible();
});

test('the import screen is reachable from settings', async ({ page }) => {
  await page.goto('/#/settings');
  await page.getByRole('link', { name: 'ייבוא מקובץ' }).click();
  await expect(page.getByRole('heading', { name: 'ייבוא אנשי קשר מקובץ' })).toBeVisible();
});
