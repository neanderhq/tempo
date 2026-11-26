import assert from 'node:assert/strict';
import { execFileSync,spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { randomBytes,randomUUID } from 'node:crypto';
import { chromium } from '@playwright/test';
import { freePort,waitReady } from './test-server.mjs';
const image=process.env.NEANDER_TEMPLATE_IMAGE||'neander-app-starter:ci';
const name='starter-check-'+randomUUID(),refusedName=name+'-no-secret',port=await freePort(),origin=`http://127.0.0.1:${port}`;
// A throwaway secret for this check only; it is passed through the environment, not the command line.
const secretEnv={...process.env,BETTER_AUTH_SECRET:randomBytes(32).toString('hex')};
let browser;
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
  assert.equal(await page.title(),'Timesheet · Tempo');await page.getByRole('heading',{name:'Sign in to Tempo'}).waitFor();
  const assets=await page.locator('script[src]').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('src')));
  assert.ok(assets.some(s=>s.startsWith('/_next/static/')));
  for(const asset of assets){const r=await fetch(new URL(asset,origin));assert.equal(r.status,200);}
  mkdirSync('test-results',{recursive:true});await page.screenshot({path:'test-results/desktop.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.screenshot({path:'test-results/mobile.png',fullPage:true});assert.deepEqual(errors,[]);
  // Every screen's title names Tempo, and none overflows sideways at phone width even before sign-in.
  for(const [path,title] of [['/login','Sign in · Tempo'],['/review','Review queues · Tempo'],['/reports','Reports · Tempo'],['/settings','Settings · Tempo'],['/invitations','Invitations · Tempo'],['/jobs','Email & jobs · Tempo'],['/audit','Audit log · Tempo'],['/invite/abc','Accept invitation · Tempo'],['/missing-page','Page not found · Tempo']]){await page.goto(origin+path,{waitUntil:'networkidle'});assert.equal(await page.title(),title,path);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),path);}
  await page.setViewportSize({width:1280,height:800});await page.goto(origin,{waitUntil:'networkidle'});assert.deepEqual(errors,[]);
  execFileSync('docker',['restart',name],{stdio:'pipe'});await waitReady(origin);await page.reload();await page.getByRole('heading',{name:'Sign in to Tempo'}).waitFor();
  console.log('PASS: missing-secret startup refusal, built-container health/404, Tempo UI and page titles, static JS, restart and mobile-width smoke.');
} finally {
  await browser?.close();spawnSync('docker',['rm','--force',refusedName],{stdio:'pipe'});const result=spawnSync('docker',['rm','--force',name],{stdio:'pipe'});
  if(result.status!==0)throw new Error('Container cleanup failed: '+name);
}
