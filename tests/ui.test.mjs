import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {JSDOM} from 'jsdom';
import 'fake-indexeddb/auto';
import {CLOUD_ORIGIN} from '../cloud-api.mjs';
import {cloudCapture, trashRecipes, purgeExpiredTrash} from '../db.mjs';
const tick = ms => new Promise(r=>setTimeout(r,ms));
test('実際の編集画面は本文変更後だけ送信し、閲覧・検索・同じ評価では送らない',async()=>{
  const dom=new JSDOM(await readFile('index.html','utf8'),{url:CLOUD_ORIGIN+'/'});
  for(const name of ['window','document','location','Option']) globalThis[name]=dom.window[name];
  Object.defineProperty(globalThis,'navigator',{value:dom.window.navigator,configurable:true});
  globalThis.scrollTo=()=>{};globalThis.confirm=()=>true;
  const sent=[], bodies=new Map();let statusChecks=0;
  globalThis.fetch=async(url,options)=>{
    if(url.endsWith('/v1/session')){statusChecks++;return Response.json({connected:true,deviceName:'テスト端末',sessionId:'test'})}
    if(options.method==='PUT'){const b=JSON.parse(options.body);sent.push(b);bodies.set(b.backup_id,b);return Response.json({backup_id:b.backup_id,sha256:b.sha256})}
    return Response.json(bodies.get(url.split('/').at(-1)));
  };
  await import('../app.mjs');
  while(!statusChecks)await tick(10);await tick(30);
  assert.equal(sent.length,0);
  document.getElementById('addRecipe').click();
  const text=document.getElementById('recipeText');text.value='鶏の照り焼き\n鶏肉を焼く';text.dispatchEvent(new dom.window.Event('input'));
  await tick(600);document.getElementById('backHome').click();
  await tick(3100);assert.equal(sent.length,1);assert.equal((await cloudCapture()).meta.acknowledgedRevision,1);
  assert.match(document.getElementById('cloudPrevious').textContent,/前回のクラウド保存：/);assert.doesNotMatch(document.getElementById('cloudPrevious').textContent,/まだありません/);
  document.querySelector('.recipe-card').click();document.getElementById('clearRating').click();
  await tick(600);document.getElementById('backHome').click();
  const keyword=document.getElementById('keyword');keyword.value='鶏';keyword.dispatchEvent(new dom.window.Event('input'));
  document.getElementById('settingsShortcut').click();await tick(50);
  assert.equal((await cloudCapture()).meta.revision,1);assert.equal(sent.length,1);
  assert.equal(document.getElementById('cloudLoginForm').hidden,true);assert.equal(document.getElementById('cloudConnected').hidden,false);
  // One-character note stays pending until leaving the editor.
  document.querySelector('[data-page="home"]').click();document.querySelector('.recipe-card').click();
  const reflection=document.getElementById('reflection');reflection.textContent='塩';reflection.dispatchEvent(new dom.window.Event('input'));
  await tick(600);assert.equal(sent.length,1);assert.match(document.getElementById('cloudState').textContent,/1\/10文字/);
  document.getElementById('brandHome').click();
  for(let i=0;i<100 && sent.length<2;i++)await tick(10);
  assert.equal(sent.length,2);
  for(let i=0;i<100 && (await cloudCapture()).meta.acknowledgedRevision<2;i++)await tick(10);
  assert.equal((await cloudCapture()).meta.acknowledgedRevision,2);
  assert.equal(document.getElementById('recipeSearch').open,false);
  document.querySelector('.recipe-card').click();
  const genre=document.getElementById('editorGenre'); genre.value='パスタ'; genre.dispatchEvent(new dom.window.Event('change'));
  await tick(600); document.getElementById('backHome').click();
  for(let i=0;i<100 && sent.length<3;i++)await tick(10);
  assert.equal(sent.length,3);assert.equal(JSON.parse(sent[2].backup_json).data.recipes[0].genre,'パスタ');
  assert.equal(document.querySelector('.genre-badge').textContent,'パスタ');
  document.getElementById('recipeSearch').open=true;
  const filterGenre=document.getElementById('filterGenre');filterGenre.value='genre:パスタ';filterGenre.dispatchEvent(new dom.window.Event('change'));
  assert.equal(document.getElementById('resultCount').textContent,'1 件');assert.match(document.getElementById('searchSummary').textContent,/パスタ.*絞り込み中/);
  document.getElementById('recipeSearch').open=false;
  assert.match(document.getElementById('searchSummary').textContent,/パスタ/);
  filterGenre.value='genre:鍋';filterGenre.dispatchEvent(new dom.window.Event('change'));
  assert.equal(document.getElementById('resultCount').textContent,'0 件');
  document.getElementById('clearSearch').click();
  assert.equal(document.getElementById('resultCount').textContent,'1 件');assert.equal(document.getElementById('keyword').value,'');
  assert.equal(sent.length,3);
  document.querySelector('.recipe-card').click();globalThis.prompt=()=> '丼物'; document.getElementById('createGenreHere').click();
  await tick(650);document.getElementById('backHome').click();
  assert.equal((await cloudCapture()).recipes[0].genre,'丼物');
  assert.ok((await cloudCapture()).settings[0].genreNames.includes('丼物'));
  document.querySelector('[data-page="export"]').click();
  assert.ok([...document.getElementById('exportGenre').options].some(option=>option.value==='genre:丼物'));
  document.getElementById('brandHome').click(); await tick(10);
  assert.ok(document.getElementById('home').classList.contains('active'));
  document.getElementById('settingsShortcut').click(); await tick(10);
  document.getElementById('brandHome').click(); await tick(10);
  assert.ok(document.getElementById('home').classList.contains('active'));
  for(let i=0;i<100;i++) {
    const captured=await cloudCapture();if(captured.meta.acknowledgedRevision===captured.meta.revision)break;
    await tick(20);
  }
  const captured=await cloudCapture();assert.equal(captured.meta.acknowledgedRevision,captured.meta.revision);
  for (const title of ['削除候補A', '削除候補B']) {
    document.getElementById('addRecipe').click();
    text.value=title+'\n作り方'; text.dispatchEvent(new dom.window.Event('input'));
    await tick(600); document.getElementById('backHome').click(); await tick(30);
  }
  const byId=id=>document.getElementById(id);
  assert.ok(byId('recipeList').compareDocumentPosition(byId('trashToggle')) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING,'trash is below the recipe list');
  assert.ok(byId('bulkToggle').compareDocumentPosition(byId('recipeList')) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING,'bulk selection stays above the list');
  assert.ok(byId('trashToggle').compareDocumentPosition(byId('trashPanel')) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING,'trash panel follows its toggle');
  assert.equal(byId('bulkToolbar').hidden,true);
  byId('bulkToggle').click();
  assert.equal(byId('bulkToolbar').hidden,false);
  assert.equal(byId('bulkDelete').disabled,true);
  byId('bulkAll').click();
  assert.equal(byId('bulkCount').textContent,'3 件選択');
  keyword.value='削除候補'; keyword.dispatchEvent(new dom.window.Event('input'));
  assert.equal(byId('bulkCount').textContent,'2 件選択');
  globalThis.confirm=()=>false; byId('bulkDelete').click();
  assert.equal((await cloudCapture()).recipes.length,3);
  const beforeDelete=(await cloudCapture()).meta.revision;
  globalThis.confirm=()=>true; byId('bulkDelete').click();
  for(let i=0;i<100 && (await cloudCapture()).recipes.filter(r=>r.deletedAt).length!==2;i++)await tick(10);
  const afterDelete=await cloudCapture();
  assert.equal(afterDelete.recipes.length,3);
  assert.equal(afterDelete.recipes.filter(r=>r.deletedAt).length,2);
  assert.equal(afterDelete.recipes.find(r=>!r.deletedAt).title,'鶏の照り焼き');
  assert.equal(afterDelete.meta.revision,beforeDelete+1);
  assert.equal(afterDelete.meta.immediateRevision,afterDelete.meta.revision);
  await tick(30);
  assert.equal(byId('bulkToolbar').hidden,true);
  byId('clearSearch').click();
  assert.equal(document.querySelectorAll('.recipe-card').length,1);
  for(let i=0;i<400;i++) {
    const c=await cloudCapture(); if(c.meta.acknowledgedRevision===c.meta.revision)break;
    await tick(20);
  }
  const finalCapture=await cloudCapture();
  assert.equal(finalCapture.meta.acknowledgedRevision,finalCapture.meta.revision);
  assert.equal(JSON.parse(sent.at(-1).backup_json).data.recipes.filter(r=>r.deletedAt).length,2);
  byId('trashToggle').click();
  assert.equal(byId('trashList').querySelectorAll('button').length,2);
  byId('trashList').querySelector('button').click();
  for(let i=0;i<100 && (await cloudCapture()).recipes.filter(r=>r.deletedAt).length!==1;i++)await tick(10);
  await tick(30);
  assert.equal(byId('trashList').querySelectorAll('button').length,1);
  const restored=(await cloudCapture()).recipes.find(r=>r.title.startsWith('削除候補')&&!r.deletedAt);
  const oldDate=new Date(Date.now()-31*86400000).toISOString();
  await trashRecipes([restored.id],oldDate);
  await purgeExpiredTrash([restored.id, ...(await cloudCapture()).recipes.filter(r=>r.deletedAt).map(r=>r.id)]);
  assert.equal((await cloudCapture()).recipes.length,2);
  assert.equal((await cloudCapture()).recipes.filter(r=>r.deletedAt).length,1);
  // Allow the scheduled backup of restore and expiry to finish before closing the DOM.
  for(let i=0;i<500;i++) {
    const c=await cloudCapture(); if(c.meta.acknowledgedRevision===c.meta.revision)break;
    await tick(20);
  }
  const cleanupCapture=await cloudCapture();
  assert.equal(cleanupCapture.meta.acknowledgedRevision,cleanupCapture.meta.revision);
  assert.equal(JSON.parse(sent.at(-1).backup_json).data.recipes.length,2);
  await tick(100);
  dom.window.close();
});
test('サービスワーカーは認証やバックアップのGETをキャッシュに渡さない',async()=>{
  const listeners={};const self={location:{href:CLOUD_ORIGIN+'/service-worker.js',origin:CLOUD_ORIGIN},addEventListener:(name,fn)=>listeners[name]=fn};
  runInNewContext(await readFile('service-worker.js','utf8'),{self,URL});
  for(const path of ['/v1/session','/v1/backups','/v1/backups/id']){
    let intercepted=false;listeners.fetch({request:{method:'GET',url:CLOUD_ORIGIN+path},respondWith:()=>intercepted=true});assert.equal(intercepted,false);
  }
});

test('10件ごとの手動バックアップ通知を廃止し、任意のJSON退避とクラウド保存のUIを残す', async () => {
  const html = await readFile('index.html', 'utf8');
  const app = await readFile('app.mjs', 'utf8');
  const dom = new JSDOM(html);
  assert.equal(dom.window.document.getElementById('backupAlert'), null);
  assert.equal(dom.window.document.getElementById('alertBackup'), null);
  assert.equal(dom.window.document.getElementById('backupConfirmation'), null);
  assert.equal(dom.window.document.getElementById('confirmBackup'), null);
  assert.ok(dom.window.document.getElementById('downloadBackup'));
  assert.ok(dom.window.document.getElementById('importFile'));
  assert.ok(dom.window.document.getElementById('cloudSummary'));
  assert.doesNotMatch(app, /settings\.createdSinceBackup\s*\+|backupAlert|backupConfirmation|alertBackup/);
  assert.doesNotMatch(app, /次回推奨まで/);
  dom.window.close();
});
