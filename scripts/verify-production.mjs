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
  await page.route('**/api/invitations', route => route.fulfill({ json: { email: 'invitee@tempo.test', company: 'Test Company', role: 'member' } }));
  const requirement = 'Choose a password with 12 to 128 characters.';
  for (const { path, endpoint, submit, fields } of [
    { path: '/invite/fixture#proof=fixture', endpoint: '/api/auth/sign-up/email', submit: 'Create account and join', fields: { 'Your name': 'Test Invitee' } },
    { path: '/setup?oobCode=fixture', endpoint: '/api/setup', submit: 'Create company', fields: { 'Email address': 'admin@tempo.test', 'Your name': 'Test Admin', 'Company name': 'Test Company' } },
    { path: '/reset-password?token=fixture', endpoint: '/api/auth/reset-password', submit: 'Save password', fields: {} },
  ]) {
    const submitted = [];
    await page.route(origin + endpoint, async route => {
      const body = route.request().postDataJSON();
      const password = body.password ?? body.account?.password ?? body.newPassword;
      submitted.push(password);
      await route.fulfill({ status: 400, json: { error: `Received test password of length ${password.length}.` } });
    });
    await page.goto(origin + path, { waitUntil: 'networkidle' });
    const alert = page.locator('form[data-auth-form]').getByRole('alert');
    for (const [label, value] of Object.entries(fields)) await page.getByLabel(label, { exact: true }).fill(value);
    const passwords = page.locator('input[autocomplete="new-password"]');
    const first = passwords.first();
    const button = page.getByRole('button', { name: submit, exact: true });
    await expect(first).toHaveAccessibleDescription('At least 12 characters.');
    for (const refused of ['x'.repeat(11), 'x'.repeat(129)]) {
      for (const input of await passwords.all()) await input.fill(refused);
      await button.click();
      await expect(alert).toHaveText(requirement);
      await expect(first).toHaveValue(refused);
    }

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
  assert.equal(await page.title(),'Sign in · Neander Time Tracking');await page.getByRole('heading',{name:'Neander Time Tracking'}).waitFor();
  const assets=await page.locator('script[src]').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('src')));
  assert.ok(assets.some(s=>s.startsWith('/_next/static/')));
  for(const asset of assets){const r=await fetch(new URL(asset,origin));assert.equal(r.status,200);}
  mkdirSync('test-results',{recursive:true});await page.screenshot({path:'test-results/desktop.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.screenshot({path:'test-results/mobile.png',fullPage:true});assert.deepEqual(errors,[]);
  // Every screen's title names Tempo, and none overflows sideways at phone width even before sign-in.
  // Signed out, every page leads to the sign-in form and remembers where the person wanted to go.
  for(const [path,title] of [['/login','Sign in · Neander Time Tracking'],['/approvals','Sign in · Neander Time Tracking'],['/reports','Sign in · Neander Time Tracking'],['/projects','Sign in · Neander Time Tracking'],['/settings','Sign in · Neander Time Tracking'],['/invite/abc','Invitation · Neander Time Tracking'],['/missing-page','Page not found · Neander Time Tracking']]){await page.goto(origin+path,{waitUntil:'networkidle'});await page.waitForFunction(expected=>document.title===expected,title);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),path);}
  await page.setViewportSize({width:1280,height:800});await page.goto(origin,{waitUntil:'networkidle'});assert.deepEqual(errors,[]);
  const passwordPage = await browser.newPage();
  try { await verifyPasswordForms(passwordPage); }
  finally { await passwordPage.close(); }
  execFileSync('docker',['restart',name],{stdio:'pipe'});await waitReady(origin);await page.reload();await page.getByRole('heading',{name:'Neander Time Tracking'}).waitFor();
  console.log('PASS: missing-secret startup refusal, built-container health/404, Tempo UI and page titles, password form boundaries, static JS, restart and mobile-width smoke.');
} finally {
  await browser?.close();spawnSync('docker',['rm','--force',refusedName],{stdio:'pipe'});const result=spawnSync('docker',['rm','--force',name],{stdio:'pipe'});
  if(result.status!==0)throw new Error('Container cleanup failed: '+name);
}
