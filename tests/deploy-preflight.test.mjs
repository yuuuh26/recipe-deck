import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readCandidateId, verifyCandidate, verifyDeployments, verifySettings, verifyStagingBaseline} from '../cloudflare/check-production.mjs';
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

test('候補版の作成は照合済みの稼働版とURL設定に限定する', () => {
  const live = '14373a14-f30b-4acb-92a4-30c9d7eb3ca1';
  const subdomain = {enabled:true,previews_enabled:false};
  assert.doesNotThrow(() => verifyStagingBaseline(live, subdomain));
  assert.throws(() => verifyStagingBaseline('another-version', subdomain), /no longer serving/);
  assert.throws(() => verifyStagingBaseline(live, {...subdomain,previews_enabled:true}), /URL/);
});

test('候補版のID・Worker名・バインディング・実行設定を検証する', () => {
  const id = '12345678-1234-1234-1234-123456789abc';
  const upload = {type:'version-upload',worker_name:'recipe-deck-backups',version_id:id};
  const {bindings, ...runtime} = good();
  const candidate = {
    id,
    metadata:{source:'wrangler'},
    resources:{bindings,script_runtime:{...runtime,usage_model:'standard'}}
  };
  assert.equal(readCandidateId(JSON.stringify({type:'wrangler-session'}) + '\n' + JSON.stringify(upload)), id);
  assert.throws(() => readCandidateId(JSON.stringify({...upload,worker_name:'another-worker'})), /reviewed Worker/);
  assert.throws(() => readCandidateId(JSON.stringify(upload) + '\n' + JSON.stringify(upload)), /reviewed Worker/);
  assert.doesNotThrow(() => verifyCandidate(candidate, id));
  assert.throws(() => verifyCandidate(candidate, 'another-version'), /staged Wrangler/);
  assert.throws(() => verifyCandidate({...candidate,resources:{...candidate.resources,bindings:bindings.slice(0,1)}}, id), /secret/);
});
