import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

const WORKER = 'recipe-deck-backups';
const D1_ID = 'e348501e-8915-4c74-ab86-bff538abc1c5';
const FLAGS = ['global_fetch_strictly_public'];
const INITIAL_ACTIVE_VERSION = '14373a14-f30b-4acb-92a4-30c9d7eb3ca1';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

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
    UUID.test(current.versions[0].version_id),
    'Cannot verify a single active production version; review deployment before continuing.');
  return current.versions[0].version_id;
}

export function verifyStagingBaseline(activeVersion, subdomain) {
  requireSafe(activeVersion === INITIAL_ACTIVE_VERSION, 'The reviewed initial version is no longer serving 100% of traffic.');
  requireSafe(subdomain?.enabled === true && subdomain.previews_enabled === false,
    'The reviewed production URL or preview URL setting has changed.');
}

export function readCandidateId(output) {
  let events;
  try {
    events = output.trim().split('\n').map(line => JSON.parse(line));
  } catch {
    throw new Error('Cannot read the structured Wrangler upload result.');
  }
  const uploads = events.filter(event => event?.type === 'version-upload');
  const upload = uploads[0];
  requireSafe(uploads.length === 1 && upload.worker_name === WORKER &&
    UUID.test(upload.version_id) && upload.version_id !== INITIAL_ACTIVE_VERSION,
    'Cannot identify a new version of the reviewed Worker in the Wrangler result.');
  return upload.version_id;
}

export function verifyCandidate(version, id) {
  requireSafe(version?.id === id && version.metadata?.source === 'wrangler',
    'Cannot verify the staged Wrangler version.');
  const runtime = version.resources?.script_runtime;
  verifySettings({...runtime, bindings: version.resources?.bindings});
  requireSafe(runtime.usage_model === undefined || runtime.usage_model === 'standard',
    'Candidate usage model differs from the reviewed setting.');
}

async function main() {
  const [mode, outputFile] = process.argv.slice(2);
  requireSafe(mode === undefined || mode === '--before-candidate' ||
    (mode === '--after-candidate' && outputFile), 'Unrecognized production check mode.');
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
  if (mode === undefined) return;

  verifyStagingBaseline(version, await read('/subdomain'));
  console.log('The reviewed production version is serving 100% and preview URLs are disabled.');
  if (mode === '--after-candidate') {
    const id = readCandidateId(await readFile(outputFile, 'utf8'));
    console.log('Staged candidate version ID: ' + id);
    verifyCandidate(await read('/versions/' + id), id);
    console.log('Verified candidate D1 binding, secret name and runtime configuration.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error('Deployment blocked: ' + error.message);
    process.exitCode = 1;
  });
}
