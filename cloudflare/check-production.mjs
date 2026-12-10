import {pathToFileURL} from 'node:url';

const WORKER = 'recipe-deck-backups';
const D1_ID = 'e348501e-8915-4c74-ab86-bff538abc1c5';
const FLAGS = ['global_fetch_strictly_public'];

function requireSafe(condition, message) {
  if (!condition) throw new Error(message);
}

// Never log API response bodies, binding values or credentials.
export function verifySettings(settings) {
  requireSafe(settings && Array.isArray(settings.bindings), 'Cannot verify existing Worker bindings.');
  const bindings = settings.bindings;
  const db = bindings.filter(b => b.name === 'DB' && b.type === 'd1');
  requireSafe(db.length === 1 && (db[0].id ?? db[0].database_id) === D1_ID, 'Production D1 binding does not match the reviewed configuration.');
  requireSafe(bindings.some(b => b.name === 'BACKUP_TOKEN_SHA256' && b.type === 'secret_text'), 'Required production secret is missing or cannot be verified.');
  requireSafe(bindings.length === 2, 'Unexpected binding(s); review production configuration before deploying.');
  requireSafe(settings.compatibility_date === '2026-10-03', 'Production compatibility date differs; review before deploying.');
  requireSafe(Array.isArray(settings.compatibility_flags) &&
    JSON.stringify([...settings.compatibility_flags].sort()) === JSON.stringify(FLAGS),
    'Production compatibility flags differ; review before deploying.');
}

export function verifyDeployments(result) {
  const current = result?.deployments?.[0];
  requireSafe(Array.isArray(current?.versions) && current.versions.length === 1 &&
    current.versions[0].percentage === 100 &&
    /^[a-f0-9-]{36}$/i.test(current.versions[0].version_id),
    'Cannot verify a single active production version; review deployment before continuing.');
  return current.versions[0].version_id;
}

async function main() {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  requireSafe(token && /^[a-f0-9]{32}$/i.test(account ?? ''), 'Set the scoped Cloudflare token and account ID in the production environment.');
  const base = 'https://api.cloudflare.com/client/v4/accounts/' + account + '/workers/scripts/' + WORKER;
  async function read(path) {
    const res = await fetch(base + path, {headers:{Authorization:'Bearer ' + token}, signal:AbortSignal.timeout(30000)});
    requireSafe(res.ok, 'Production read-only check failed: HTTP ' + res.status);
    const body = await res.json();
    requireSafe(body.success === true, 'Production read-only check failed.');
    return body.result;
  }
  verifySettings(await read('/settings'));
  const version = verifyDeployments(await read('/deployments'));
  console.log('Verified existing Worker, D1 binding, secret name and runtime flags.');
  console.log('Previous active version ID: ' + version);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error('Deployment blocked: ' + error.message);
    process.exitCode = 1;
  });
}
