import { test, expect } from '@playwright/test';
import { password, setupToken, signIn } from './helpers';

// Measure a second user's HTTP send through to the receiving browser's visible row.
// No local echo, injected events or server clock comparisons.
test('delivery from another member to the open channel', async ({ page, request }) => {
  const owner = await request.post('/api/setup', { data: { username: 'owner', password, device_name: 'sender', setup_token: setupToken } });
  expect(owner.ok()).toBe(true);
  const session = await owner.json();
  const headers = { Authorization: `Bearer ${session.token}`, 'X-Device-Key': session.device_key };
  const invite = await request.post('/api/invites', { headers, data: { expires_in_seconds: 3600 } });
  const join = await request.post('/api/invites/accept', { data: { token: (await invite.json()).token, username: 'reader', password, device_name: 'fixture' } });
  expect(join.ok()).toBe(true);
  const { channels } = await (await request.get('/api/channels', { headers })).json();
  const channel = channels.find((c: { name: string }) => c.name === 'general');
  await page.goto('/');
  await signIn(page, 'reader');
  await expect(page.getByRole('heading', { name: 'general', exact: true })).toBeVisible();
  const times: number[] = [];
  for (const [index, offset] of [70, 410, 130, 700, 240, 530, 170, 810, 320, 600, 100, 470].entries()) {
    // Vary the phase relative to both clients' poll cadence, not an assertion wait.
    await new Promise(resolve => setTimeout(resolve, offset));
    const body = `Delivery sample ${index}.`;
    const start = performance.now();
    const sent = await request.post(`/api/channels/${channel.id}/messages`, { headers, data: { body } });
    expect(sent.ok()).toBe(true);
    const row = page.getByTestId('screen-conversation').getByText(body, { exact: true });
    await row.waitFor({ state: 'visible', timeout: 5000 });
    times.push(Math.round(performance.now() - start));
    await expect(row).toHaveCount(1);
  }
  console.log('delivery_ms', JSON.stringify(times));
  await page.keyboard.press('Control+k');
  const search = page.getByLabel('Search messages', { exact: true });
  await expect(search).toBeFocused();
  await search.fill('sample 11');
  await search.press('Enter');
  await expect(page.getByTestId('screen-search')).toContainText('Delivery sample 11.');
  await page.getByTestId('screen-composer').getByLabel('Message', { exact: true }).click();
  await page.keyboard.press('Control+k');
  await expect(search).toBeFocused();
  await page.keyboard.type('missing phrase');
  await expect(search).toHaveValue('missing phrase');
  await expect(page.getByTestId('screen-search')).not.toContainText('Delivery sample 11.');
});
