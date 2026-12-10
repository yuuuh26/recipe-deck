import {test} from 'node:test';
import assert from 'node:assert/strict';
import {verifySettings, verifyDeployments} from '../cloudflare/check-production.mjs';
const good = () => ({
  bindings:[
    {name:'DB',type:'d1',id:'e348501e-8915-4c74-ab86-bff538abc1c5'},
    {name:'BACKUP_TOKEN_SHA256',type:'secret_text'}
  ],
  compatibility_date:'2026-10-03',
  compatibility_flags:['global_fetch_strictly_public']
});
test('本番設定の読み取り検査はD1・Secret名・互換性設定が一致するときだけ通す', () => {
  assert.doesNotThrow(() => verifySettings(good()));
  const wrong = good(); wrong.bindings[0].id = 'other';
  assert.throws(() => verifySettings(wrong), /D1/);
  const missing = good(); missing.bindings.pop();
  assert.throws(() => verifySettings(missing), /secret/);
  const extra = good(); extra.bindings.push({name:'OTHER',type:'kv_namespace'});
  assert.throws(() => verifySettings(extra), /Unexpected/);
  assert.throws(() => verifySettings({...good(),compatibility_flags:[]}), /flags/);
  assert.throws(() => verifySettings({...good(),compatibility_date:'2026-10-04'}), /date/);
  assert.throws(() => verifySettings(null), /Cannot verify/);
});
test('単独の100%稼働版だけを確認し、不明・分割デプロイは停止する', () => {
  const id='12345678-1234-1234-1234-123456789abc';
  assert.equal(verifyDeployments({deployments:[{versions:[{version_id:id,percentage:100}]}]}),id);
  assert.throws(() => verifyDeployments({deployments:[{versions:[{version_id:id,percentage:50},{version_id:id,percentage:50}]}]}), /Cannot verify/);
  assert.throws(() => verifyDeployments({}), /Cannot verify/);
});
