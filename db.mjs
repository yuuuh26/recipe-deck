import {reflectionText, isExpiredTrash} from './model.mjs';
import {changedCharacters} from './cloud-policy.mjs';
const NAME = 'recipe-deck';
const VERSION = 3;
const listeners = new Set();
const channel = typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('recipe-deck-changes') : null;
channel?.addEventListener('message', () => listeners.forEach(fn => fn()));
export const onDataChanged = fn => { listeners.add(fn); return () => listeners.delete(fn); };
const announce = () => { listeners.forEach(fn => fn()); channel?.postMessage('changed'); };
export const defaultCloudState = () => ({key: 'main', revision: 0, acknowledgedRevision: 0, deviceId: crypto.randomUUID(), attempt: null, lastSentAt: null, textChanges: 0, acknowledgedTextChanges: 0, immediateRevision: 0, lastEditAt: null});
let database;

export async function openDatabase() {
  if (database) return database;
  database = await new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('recipes')) db.createObjectStore('recipes', {keyPath: 'id'});
      if (!db.objectStoreNames.contains('tags')) db.createObjectStore('tags', {keyPath: 'id'});
      if (!db.objectStoreNames.contains('cloud')) db.createObjectStore('cloud', {keyPath: 'key'});
      if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings', {keyPath: 'key'});
      if (!db.objectStoreNames.contains('aiDrafts')) db.createObjectStore('aiDrafts', {keyPath: 'id'});
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('別のタブでアプリを閉じてから再試行してください'));
  });
  database.onversionchange = () => { database.close(); database = null; };
  return database;
}

export async function all(store) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const request = tx.objectStore(store).getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function write(stores, callback, {expectedRevision, recovery, recipe, expectedRecipe} = {}) {
  const db = await openDatabase();
  const changed = stores.includes('recipes') || stores.includes('tags');
  return new Promise((resolve, reject) => {
    const tx = db.transaction([...new Set([...stores, ...(changed ? ['cloud'] : [])])], 'readwrite');
    tx.oncomplete = () => { if (changed) announce(); resolve(); };
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('保存が中断されました。もう一度確認してください'));
    const apply = () => { try { callback(tx); } catch (error) { tx.abort(); reject(error); } };
    if (!changed) { apply(); return; }
    const cloud = tx.objectStore('cloud'), request = cloud.get('main');
    request.onsuccess = () => {
      const meta = request.result || defaultCloudState();
      if (expectedRevision !== undefined && meta.revision !== expectedRevision) { tx.abort(); return; }
      if (recovery) {
        cloud.put({key: 'recovery', data: recovery});
        meta.attempt = null;
      }
      const recordChange = previous => {
        if (recipe && previous?.deletedAt && !recipe.deletedAt) { tx.abort(); return; }
        if (expectedRecipe && JSON.stringify(previous) !== JSON.stringify(expectedRecipe)) { tx.abort(); return; }
        if (recipe && previous && !expectedRecipe && ((previous.version ?? 1) !== (recipe.version ?? 1) || JSON.stringify(previous.versions || []) !== JSON.stringify(recipe.versions || []))) { tx.abort(); return; }
        // Existing unsent data from v1.3.0 must retain its original eligibility.
        if (meta.textChanges === undefined && meta.revision > meta.acknowledgedRevision) meta.immediateRevision = meta.revision;
        meta.textChanges ??= 0; meta.acknowledgedTextChanges ??= 0;
        meta.revision++; meta.lastEditAt = Date.now();
        if (recipe) {
          for (const key of ['recipeText', 'improvementText', 'improvementSummary']) meta.textChanges += changedCharacters(previous?.[key], recipe[key]);
          const reflectionChanges = changedCharacters(reflectionText(previous || {}), reflectionText(recipe));
          meta.textChanges += reflectionChanges;
          if (!reflectionChanges && JSON.stringify(previous?.reflectionFormatting || []) !== JSON.stringify(recipe.reflectionFormatting || [])) meta.immediateRevision = meta.revision;
          if ((previous?.rating ?? null) !== recipe.rating || JSON.stringify(previous?.tagIds ?? []) !== JSON.stringify(recipe.tagIds) || (previous?.genre || '') !== (recipe.genre || '') || (previous?.version ?? 1) !== (recipe.version ?? 1)) meta.immediateRevision = meta.revision;
        } else meta.immediateRevision = meta.revision;
        cloud.put(meta); apply();
      };
      if (recipe) {
        const previous = tx.objectStore('recipes').get(recipe.id);
        previous.onsuccess = () => recordChange(previous.result);
      } else recordChange();
    };
  });
}

export const putRecipe = (recipe, settings) => write(settings ? ['recipes', 'settings'] : ['recipes'], tx => {
  tx.objectStore('recipes').put(recipe);
  if (settings) tx.objectStore('settings').put({key: 'main', ...settings});
}, {recipe});
// Archive the old version and publish its replacement in one transaction.
// A second tab must not silently replace a version made after this editor opened.
export const putRecipeVersion = (recipe, expectedRecipe) => write(['recipes'], tx => {
  tx.objectStore('recipes').put(recipe);
}, {recipe, expectedRecipe});
export const putSettings = settings => write(['settings'], tx => tx.objectStore('settings').put({key: 'main', ...settings}));
// Pending AI drafts survive failed imports without triggering a backup.
export const putAiDraft = draft => write(['aiDrafts'], tx => tx.objectStore('aiDrafts').put(draft));
export const removeAiDraft = id => write(['aiDrafts'], tx => tx.objectStore('aiDrafts').delete(id));
const receiptKey = id => 'ai-received:' + id;
export async function hasReceivedAiDraft(id) {
  const db=await openDatabase();
  return new Promise((resolve,reject)=>{
    const request=db.transaction('cloud','readonly').objectStore('cloud').get(receiptKey(id));
    request.onsuccess=()=>resolve(!!request.result);request.onerror=()=>reject(request.error);
  });
}
export const markAiDraftReceived = id => write(['cloud','aiDrafts'],tx=>{
  tx.objectStore('cloud').put({key:receiptKey(id)});tx.objectStore('aiDrafts').delete(id);
});
export const saveImportedRecipe = (recipe,draftId) => write(['recipes','aiDrafts'], tx => {
  const request=tx.objectStore('cloud').get(receiptKey(draftId));
  request.onsuccess=()=>{
    // The receipt and recipe share a transaction. Concurrent tabs cannot
    // import twice, or resurrect a deleted recipe after a failed server ack.
    if(request.result){tx.abort();return;}
    tx.objectStore('recipes').add(recipe);
    tx.objectStore('aiDrafts').delete(draftId);
    tx.objectStore('cloud').put({key:receiptKey(draftId)});
  };
}, {recipe});
// Genre management is content: capture settings and recipe changes atomically,
// and schedule a cloud backup even when no recipe text changed.
export const putGenreSettings = settings => write(['recipes', 'settings'], tx => tx.objectStore('settings').put({key: 'main', ...settings}));
export const removeGenreEverywhere = (genre, recipes, settings, updatedAt) => write(['recipes', 'settings'], tx => {
  tx.objectStore('settings').put({key: 'main', ...settings});
  for (const recipe of recipes) if (recipe.genre === genre) tx.objectStore('recipes').put({...recipe, genre: '', updatedAt});
});
export const removeRecipes = ids => {
  const unique = [...new Set(ids)];
  if (!unique.length) return Promise.resolve();
  return write(['recipes'], tx => {
    const store = tx.objectStore('recipes');
    for (const id of unique) store.delete(id);
  });
};
export const removeRecipe = id => removeRecipes([id]);
// The same recipe store keeps the entire record and its history in backups.
const changeTrash = (ids, transform) => {
  const unique = [...new Set(ids)];
  if (!unique.length) return Promise.resolve();
  return write(['recipes'], tx => {
    const store = tx.objectStore('recipes');
    for (const id of unique) {
      const request = store.get(id);
      request.onsuccess = () => {
        const recipe = request.result;
        if (!recipe) return;
        const next = transform(recipe);
        if (next === null) store.delete(id);
        else if (next !== recipe) store.put(next);
      };
    }
  });
};
export const trashRecipes = (ids, deletedAt = new Date().toISOString()) =>
  changeTrash(ids, recipe => recipe.deletedAt ? recipe : {...recipe, deletedAt});
export const restoreTrashedRecipes = ids => changeTrash(ids, recipe => {
  if (!recipe.deletedAt || isExpiredTrash(recipe)) return recipe;
  const {deletedAt, ...rest} = recipe;
  return rest;
});
export const purgeExpiredTrash = (ids, timestamp = Date.now()) =>
  changeTrash(ids, recipe => isExpiredTrash(recipe, timestamp) ? null : recipe);
export const putTag = tag => write(['tags'], tx => tx.objectStore('tags').put(tag));
export const removeTagEverywhere = (id, recipes, updatedAt) => write(['tags', 'recipes'], tx => {
  tx.objectStore('tags').delete(id);
  for (const recipe of recipes) if (recipe.tagIds.includes(id)) {
    tx.objectStore('recipes').put({...recipe, tagIds: recipe.tagIds.filter(item => item !== id), updatedAt});
  }
});
export const replaceAll = (data, options) => write(['recipes', 'tags', 'settings'], tx => {
  for (const name of ['recipes', 'tags', 'settings']) tx.objectStore(name).clear();
  for (const recipe of data.recipes) tx.objectStore('recipes').put(recipe);
  for (const tag of data.tags) tx.objectStore('tags').put(tag);
  tx.objectStore('settings').put({key: 'main', ...data.settings});
}, options);

// Capture content and its durable revision in ONE readonly transaction.
export async function cloudCapture() {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['recipes', 'tags', 'settings', 'cloud'], 'readonly'), result = {};
    for (const name of ['recipes', 'tags', 'settings']) {
      const r = tx.objectStore(name).getAll(); r.onsuccess = () => { result[name] = r.result; };
    }
    const r = tx.objectStore('cloud').get('main'); r.onsuccess = () => { result.meta = r.result || defaultCloudState(); };
    tx.oncomplete = () => resolve(result); tx.onabort = tx.onerror = () => reject(tx.error);
  });
}
export async function updateCloud(callback) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('cloud', 'readwrite'), store = tx.objectStore('cloud');
    let result;
    const r = store.get('main');
    r.onsuccess = () => {
      try { const meta = r.result || defaultCloudState(); result = callback(meta); store.put(meta); }
      catch (error) { tx.abort(); reject(error); }
    };
    tx.oncomplete = () => resolve(result); tx.onabort = tx.onerror = () => reject(tx.error);
  });
}

// Scheduling and status need only metadata, not a clone of every recipe.
export async function cloudMeta() {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('cloud', 'readonly'), r = tx.objectStore('cloud').get('main');
    r.onsuccess = () => resolve(r.result || defaultCloudState());
    r.onerror = () => reject(r.error);
  });
}

