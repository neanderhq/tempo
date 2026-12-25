import assert from 'node:assert/strict';
import { execFileSync,spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { randomBytes,randomUUID } from 'node:crypto';
import { chromium, expect } from '@playwright/test';
import { freePort,waitReady } from './test-server.mjs';
const image=process.env.NEANDER_TEMPLATE_IMAGE||'neander-app-starter:ci';
const name='starter-check-'+randomUUID(),refusedName=name+'-no-secret',port=await freePort(),origin=`http://127.0.0.1:${port}`;
// A throwaway secret for this check only; it is passed through the environment, not the command line.
const secretEnv={...process.env,BETTER_AUTH_SECRET:randomBytes(32).toString('hex')};
let browser;

async function verifyPasswordForms(page) {
  await page.route('**/api/setup/status', route => route.fulfill({ json: { setupOpen: true } }));
  await page.route('**/api/auth/get-session', route => route.fulfill({ contentType: 'application/json', body: 'null' }));
  const requirement = 'Choose a password with 12 to 128 characters.';
  for (const { path, endpoint, submit, fields } of [
    { path: '/invite/fixture#proof=fixture', endpoint: '/api/auth/sign-up/email', submit: 'Create account and join', fields: { 'Your name': 'Test Invitee', Email: 'invitee@tempo.test' } },
    { path: '/setup?oobCode=fixture', endpoint: '/api/setup', submit: 'Create company', fields: { Email: 'admin@tempo.test', 'Full name': 'Test Admin', 'Company name': 'Test Company' } },
    { path: '/reset-password?token=fixture', endpoint: '/api/auth/reset-password', submit: 'Save new password', fields: {} },
  ]) {
    const submitted = [];
    await page.route(origin + endpoint, async route => {
      const body = route.request().postDataJSON();
      const password = body.password ?? body.account?.password ?? body.newPassword;
      submitted.push(password);
      await route.fulfill({ status: 400, json: { error: `Received test password of length ${password.length}.` } });
    });
    await page.goto(origin + path, { waitUntil: 'networkidle' });
    const alert = page.locator('.auth-card').getByRole('alert');
    for (const [label, value] of Object.entries(fields)) await page.getByLabel(label, { exact: true }).fill(value);
    const passwords = page.locator('input[autocomplete="new-password"]');
    const first = passwords.first();
    const button = page.getByRole('button', { name: submit, exact: true });
    await expect(first).toHaveAccessibleDescription(requirement);
    await first.pressSequentially('x'.repeat(11));
    assert.equal(await first.evaluate(input => input.validity.tooShort), true, path);
    await button.click();

    for (const input of await passwords.all()) await input.fill('x'.repeat(129));
    await button.click();
    await expect(alert).toHaveText(requirement);
    await expect(first).toHaveValue('x'.repeat(129));

    const accepted = ['x'.repeat(12), 'x'.repeat(128)];
    for (const password of accepted) {
      for (const input of await passwords.all()) await input.fill(password);
      await button.click();
      await expect(alert).toContainText(`Received test password of length ${password.length}.`);
    }
    assert.deepEqual(submitted, accepted, path);
  }
}

try {
  // Without BETTER_AUTH_SECRET the production server must exit instead of serving.
  const refused=spawnSync('docker',['run','--name',refusedName,image],{encoding:'utf8',timeout:60_000});
  assert.equal(refused.status,1,'container without BETTER_AUTH_SECRET must exit with status 1');
  assert.match(refused.stdout+refused.stderr,/BETTER_AUTH_SECRET is required in production/);
  execFileSync('docker',['run','--detach','--name',name,'--env','BETTER_AUTH_SECRET','--publish',`127.0.0.1:${port}:8080`,image],{stdio:'pipe',env:secretEnv});
  await waitReady(origin);
  const response=await fetch(origin+'/api/health');assert.deepEqual(await response.json(),{status:'ok'});
  assert.equal((await fetch(origin+'/api/missing')).status,404);
  browser=await chromium.launch({headless:true});const page=await browser.newPage();const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin,{waitUntil:'networkidle'});
  assert.equal(await page.title(),'Timesheet · Neander Time Tracking');await page.getByRole('heading',{name:'Sign in to Neander Time Tracking'}).waitFor();
  const assets=await page.locator('script[src]').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('src')));
  assert.ok(assets.some(s=>s.startsWith('/_next/static/')));
  for(const asset of assets){const r=await fetch(new URL(asset,origin));assert.equal(r.status,200);}
  mkdirSync('test-results',{recursive:true});await page.screenshot({path:'test-results/desktop.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.screenshot({path:'test-results/mobile.png',fullPage:true});assert.deepEqual(errors,[]);
  // Every screen's title names Tempo, and none overflows sideways at phone width even before sign-in.
  for(const [path,title] of [['/login','Sign in · Neander Time Tracking'],['/review','Review queues · Neander Time Tracking'],['/reports','Reports · Neander Time Tracking'],['/settings','Settings · Neander Time Tracking'],['/invitations','Invitations · Neander Time Tracking'],['/jobs','Email & jobs · Neander Time Tracking'],['/audit','Audit log · Neander Time Tracking'],['/invite/abc','Accept invitation · Neander Time Tracking'],['/missing-page','Page not found · Neander Time Tracking']]){await page.goto(origin+path,{waitUntil:'networkidle'});assert.equal(await page.title(),title,path);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),path);}
  await page.setViewportSize({width:1280,height:800});await page.goto(origin,{waitUntil:'networkidle'});assert.deepEqual(errors,[]);
  const passwordPage = await browser.newPage();
  try { await verifyPasswordForms(passwordPage); }
  finally { await passwordPage.close(); }
  execFileSync('docker',['restart',name],{stdio:'pipe'});await waitReady(origin);await page.reload();await page.getByRole('heading',{name:'Sign in to Neander Time Tracking'}).waitFor();
  console.log('PASS: missing-secret startup refusal, built-container health/404, Tempo UI and page titles, password form boundaries, static JS, restart and mobile-width smoke.');
} finally {
  await browser?.close();spawnSync('docker',['rm','--force',refusedName],{stdio:'pipe'});const result=spawnSync('docker',['rm','--force',name],{stdio:'pipe'});
  if(result.status!==0)throw new Error('Container cleanup failed: '+name);
}
