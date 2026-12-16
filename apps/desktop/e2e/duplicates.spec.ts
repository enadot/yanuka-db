import { expect, test } from '@playwright/test';

/**
 * The duplicate-resolution flow end-to-end, inside one SPA session (a reload
 * would reseed the in-memory repository): create the same person twice with
 * the same number in two formats, find the pair on the duplicates screen,
 * merge, and verify nothing was lost.
 */

test('finds a duplicate created twice and merges it without losing data', async ({ page }) => {
  await page.goto('/#/contacts/new');
  await page.getByLabel('שם מלא *').fill('זושא מרגלית');
  await page.getByRole('textbox', { name: 'מספר' }).fill('054-777-2001');
  await page.getByRole('button', { name: 'הוספת איש קשר' }).click();
  await expect(page.getByRole('heading', { name: /זושא מרגלית/ })).toBeVisible();

  await page.getByRole('navigation').getByRole('button', { name: 'איש קשר חדש' }).click();
  await page.getByLabel('שם מלא *').fill('ר׳ זושא מרגלית');
  await page.getByRole('textbox', { name: 'מספר' }).fill('+972547772001');
  await page.getByRole('button', { name: 'הוספת איש קשר' }).click();
  await expect(page.getByRole('heading', { name: /ר׳ זושא מרגלית/ })).toBeVisible();

  await page.getByRole('navigation').getByRole('link', { name: 'הגדרות' }).click();
  await page.getByRole('link', { name: 'איתור כפילויות' }).click();

  const pair = page.getByTestId('duplicate-pair').filter({ hasText: 'זושא מרגלית' }).first();
  await expect(pair).toBeVisible();
  await expect(pair.getByText('אותו מספר טלפון')).toBeVisible();

  // Keep the side titled with the honorific; merge the plain one into it.
  await pair.getByRole('button', { name: 'לשמור את ר׳ זושא מרגלית' }).click();
  await page.getByTestId('confirm-merge').click();

  await expect(page.getByText(/מוזג אל/)).toBeVisible();

  // The kept contact holds both phone formats; the merged one is gone.
  await page.getByRole('navigation').getByRole('link', { name: 'חיפוש' }).click();
  await page.getByRole('textbox', { name: 'חיפוש אנשי קשר' }).fill('זושא');
  const results = page.getByRole('link', { name: /זושא מרגלית/ });
  await expect(results).toHaveCount(1);
  await results.click();
  await expect(page.getByText('054-777-2001')).toBeVisible();
  await expect(page.getByText('+972547772001')).toBeVisible();
});

test('the one-click cleanup merges a person entered twice and leaves uncertain pairs', async ({
  page,
}) => {
  const create = async (name: string, phone: string) => {
    await page.getByRole('navigation').getByRole('button', { name: 'איש קשר חדש' }).click();
    await page.getByLabel('שם מלא *').fill(name);
    await page.getByRole('textbox', { name: 'מספר' }).fill(phone);
    await page.getByRole('button', { name: 'הוספת איש קשר' }).click();
    await expect(page.getByRole('heading', { name: new RegExp(name) })).toBeVisible();
  };

  await page.goto('/#/');
  // The same person twice: same name, same number in two formats.
  await create('נפתלי ברגמן', '054-777-3001');
  await create('נפתלי ברגמן', '+972547773001');
  // A shared home line between two different people: never merged automatically.
  await create('אליהו שטרן', '054-777-3002');
  await create('חנה שטרן', '054-777-3002');

  await page.getByRole('navigation').getByRole('link', { name: 'הגדרות' }).click();
  await page.getByRole('link', { name: 'איתור כפילויות' }).click();

  await page.getByRole('button', { name: /ניקוי אוטומטי/ }).click();
  await expect(page.getByTestId('cleanup-preview')).toContainText('נפתלי ברגמן');
  await expect(page.getByTestId('cleanup-preview')).not.toContainText('שטרן');
  await page.getByTestId('confirm-cleanup').click();
  await expect(page.getByText(/נוקו \d+ כפילויות/)).toBeVisible();

  // The uncertain pair is still waiting for a decision.
  await expect(page.getByTestId('duplicate-pair').filter({ hasText: 'שטרן' })).toBeVisible();
  await expect(page.getByTestId('duplicate-pair').filter({ hasText: 'נפתלי ברגמן' })).toHaveCount(
    0,
  );

  await page.getByRole('navigation').getByRole('link', { name: 'חיפוש' }).click();
  await page.getByRole('textbox', { name: 'חיפוש אנשי קשר' }).fill('ברגמן');
  const results = page.getByRole('link', { name: /נפתלי ברגמן/ });
  await expect(results).toHaveCount(1);
  await results.click();
  await expect(page.getByText('054-777-3001')).toBeVisible();
  await expect(page.getByText('+972547773001')).toBeVisible();
});
