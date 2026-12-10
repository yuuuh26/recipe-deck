import {initCloud} from './cloud-ui.mjs';
import {renderReflection, wireReflection} from './reflection-editor.mjs';
import {initDraftInbox} from './draft-inbox.mjs';
import {titleOf, filterRecipes, questionText, improvementPrompt, recipeVersion, createRecipeVersion, aiExport, backupExport, validateBackup, reflectionText, DEFAULT_GENRES, TRASH_MS, isExpiredTrash} from './model.mjs';
import {all, putRecipe, putRecipeVersion, trashRecipes, restoreTrashedRecipes, purgeExpiredTrash, putTag, removeTagEverywhere, putGenreSettings, removeGenreEverywhere, replaceAll} from './db.mjs';

const $ = id => document.getElementById(id);
const settingsDefaults = {lastBackupRecipeCount: 0, lastBackupAt: null, createdSinceBackup: 0};
let recipes = [], tags = [], settings = {...settingsDefaults};
let active = null, page = 'home', revision = 0, savedRevision = 0, timer, cloud, editorChanged = false;
let saveQueue = Promise.resolve(), toastTimer, outputTags = new Set(), homeTags = new Set();
let bulkMode = false, bulkBusy = false, trashBusy = false, trashOpen = false;
const bulkIds = new Set();
const NOTES_SUMMARY_PROMPT = 'この料理について、ここまで私がした質問と、それぞれの回答を、次回作るときに活用できるよう簡潔にまとめて、「前回感じたこと」欄へそのままコピペできる形で出力して。';
const date = value => value ? new Date(value).toLocaleDateString('ja-JP') : 'なし';
const now = () => new Date().toISOString();
const id = prefix => prefix + '_' + crypto.randomUUID();
const element = (tag, className, value) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
};
function toast(message) {
  const node = $('toast'); node.textContent = message; node.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => node.classList.remove('show'), 3200);
}
function status(message, error = false) {
  $('saveStatus').textContent = message;
  $('saveStatus').classList.toggle('error', error);
}
function renderMinimum(select) {
  select.replaceChildren();
  for (let i = 0; i <= 10; i++) {
    const option = new Option(i === 0 ? 'すべて' : i === 10 ? '10点' : i + '点以上', String(i));
    select.add(option);
  }
}
const genreNames = () => [...new Set([...(settings.genreNames ?? DEFAULT_GENRES), ...recipes.map(recipe => recipe.genre).filter(Boolean)])];
const genreFilter = select => select.value === 'all' ? null : select.value === 'none' ? '' : select.value.slice(6);
function renderGenreSelect(select, filtering = false, selected = select.value) {
  select.replaceChildren(new Option(filtering ? 'すべて' : '未設定', filtering ? 'all' : ''));
  if (filtering) select.add(new Option('未設定', 'none'));
  for (const name of genreNames()) select.add(new Option(name, filtering ? 'genre:' + name : name));
  if ([...select.options].some(option => option.value === selected)) select.value = selected;
}
function homeFilter() { return {keyword: $('keyword').value, minimum: Number($('minimum').value), tagIds: [...homeTags], genre: genreFilter($('filterGenre'))}; }
function exportFilter() { return {keyword: $('exportKeyword').value, minimum: Number($('exportMinimum').value), tagIds: [...outputTags], genre: genreFilter($('exportGenre'))}; }
function clearHomeSearch() {
  $('keyword').value = ''; $('minimum').value = '0'; $('filterGenre').value = 'all'; homeTags.clear(); renderHome();
}
function showPage(next) {
  if (next !== 'home') { bulkMode = false; bulkIds.clear(); trashOpen = false; }
  page = next;
  document.querySelectorAll('.page').forEach(node => node.classList.toggle('active', node.id === next));
  document.querySelectorAll('.bottom-nav button').forEach(node => node.classList.toggle('selected', node.dataset.page === next || (next === 'editor' && node.dataset.page === 'home')));
  if (next === 'home') renderHome();
  if (next === 'settings') { renderTags(); renderGenres(); }
  if (next === 'export') renderExport();
  scrollTo({top: 0, behavior: 'instant'});
}
async function navigate(next) {
  if (bulkBusy || trashBusy) return;
  if (page === 'editor' && next !== 'editor') {
    const okay = await flush();
    if (!okay) return;
    active = null;
    if (editorChanged) void cloud?.flushPending();
    editorChanged = false;
  }
  showPage(next);
}
function renderChips(container, selected, onToggle, limit = null) {
  container.replaceChildren();
  if (!tags.length) {
    container.append(element('span', 'help', 'タグはまだありません'));
    return;
  }
  for (const tag of tags) {
    const button = element('button', 'chip' + (selected.has(tag.id) ? ' selected' : ''), tag.name);
    button.type = 'button'; button.setAttribute('aria-pressed', String(selected.has(tag.id)));
    button.disabled = limit !== null && selected.size >= limit && !selected.has(tag.id);
    button.addEventListener('click', () => onToggle(tag.id));
    container.append(button);
  }
}
function renderTrash() {
  const trashed = recipes.filter(r => r.deletedAt && !isExpiredTrash(r)).sort((a,b) => b.deletedAt.localeCompare(a.deletedAt));
  $('trashToggle').textContent = 'ゴミ箱 (' + trashed.length + ')';
  $('trashToggle').setAttribute('aria-expanded', String(trashOpen));
  $('trashToggle').disabled = bulkBusy || trashBusy;
  $('trashPanel').hidden = !trashOpen;
  const list = $('trashList'); list.replaceChildren();
  if (!trashOpen) return;
  if (!trashed.length) list.append(element('p','empty','ゴミ箱は空です'));
  for (const recipe of trashed) {
    const row = element('div','trash-row');
    const info = element('div','');
    info.append(element('strong','',recipe.title), element('p','help','削除日：' + date(recipe.deletedAt) + '・期限まで約' + Math.ceil((Date.parse(recipe.deletedAt)+TRASH_MS-Date.now())/86400000) + '日'));
    const restore = element('button','button outline','復元'); restore.type='button'; restore.disabled=trashBusy;
    restore.addEventListener('click', async () => {
      if (trashBusy || bulkBusy) return;
      trashBusy = true; renderTrash();
      try {
        await restoreTrashedRecipes([recipe.id]);
        recipes = await all('recipes');
        toast(recipes.some(r => r.id === recipe.id && !r.deletedAt) ? 'レシピを復元しました' : '復元期限を過ぎています');
      } catch { toast('復元できませんでした'); }
      finally { trashBusy = false; renderHome(); }
    });
    row.append(info,restore); list.append(row);
  }
}
async function cleanTrash() {
  if (trashBusy || bulkBusy) return;
  const timestamp = Date.now();
  const expired = recipes.filter(r => isExpiredTrash(r,timestamp)).map(r => r.id);
  if (!expired.length) return;
  trashBusy = true;
  try {
    await purgeExpiredTrash(expired,timestamp);
    recipes = await all('recipes');
  } catch { toast('ゴミ箱の自動整理に失敗しました。次回再試行します'); }
  finally { trashBusy = false; if (page === 'home') renderHome(); }
}
function renderBulkControls(found = filterRecipes(recipes, homeFilter())) {
  $('bulkToggle').textContent = bulkMode ? '選択を終了' : '複数選択';
  $('bulkToggle').setAttribute('aria-pressed', String(bulkMode));
  $('bulkToggle').disabled = bulkBusy || trashBusy || (!bulkMode && !found.length);
  $('bulkToolbar').hidden = !bulkMode;
  $('bulkCount').textContent = bulkIds.size + ' 件選択';
  $('bulkAll').textContent = found.length && found.every(r => bulkIds.has(r.id)) ? '選択をすべて解除' : '表示中を全選択';
  $('bulkAll').disabled = bulkBusy || !found.length;
  $('bulkDelete').disabled = bulkBusy || !bulkIds.size;
  $('addRecipe').disabled = bulkBusy;
}
function markBulkCard(card, recipeId) {
  const selected = bulkIds.has(recipeId);
  card.classList.toggle('bulk-selected', selected);
  card.setAttribute('aria-pressed', String(selected));
  card.querySelector('.bulk-check').textContent = selected ? '✓' : '';
}
async function deleteSelectedRecipes() {
  if (!bulkMode || bulkBusy || trashBusy || !bulkIds.size) return;
  const ids = [...bulkIds];
  const selected = new Set(ids);
  const titles = recipes.filter(r => selected.has(r.id)).map(r => r.title);
  const preview = titles.slice(0, 8).join('\n') + (titles.length > 8 ? '\nほか ' + (titles.length - 8) + ' 件' : '');
  if (!confirm(ids.length + ' 件のレシピをゴミ箱へ移動しますか？\n30日間は復元できます。\n\n' + preview)) return;
  bulkBusy = true; renderHome();
  try {
    await trashRecipes(ids);
    recipes = await all('recipes');
    bulkIds.clear(); bulkMode = false;
    toast(ids.length + ' 件のレシピをゴミ箱へ移動しました');
  } catch {
    toast('削除できませんでした。選択したレシピは保持されています');
  } finally {
    bulkBusy = false; renderHome();
  }
}
function renderHome() {
  renderGenreSelect($('filterGenre'), true);
  const found = filterRecipes(recipes, homeFilter());
  const visible = new Set(found.map(r => r.id));
  if (!bulkBusy) for (const recipeId of bulkIds) if (!visible.has(recipeId)) bulkIds.delete(recipeId);
  renderBulkControls(found); renderTrash();
  $('recipeList').hidden = trashOpen;
  $('bulkToolbar').hidden = trashOpen || !bulkMode;
  $('bulkToggle').hidden = trashOpen;
  $('resultCount').textContent = found.length + ' 件';
  const filter = homeFilter(), conditions = [];
  if (filter.keyword.trim()) conditions.push('「' + filter.keyword.trim() + '」');
  if (filter.minimum) conditions.push(filter.minimum + '点以上');
  if (filter.genre !== null) conditions.push(filter.genre || 'ジャンル未設定');
  if (homeTags.size) conditions.push('タグ' + homeTags.size + '個');
  $('searchSummary').textContent = conditions.length ? conditions.join('・') + 'で絞り込み中' : 'キーワード・点数・タグ・ジャンル';
  $('recipeSearch').classList.toggle('filtering', conditions.length > 0);
  renderChips($('filterTags'), homeTags, tagId => {
    homeTags.has(tagId) ? homeTags.delete(tagId) : homeTags.add(tagId); renderHome();
  });
  const list = $('recipeList'); list.replaceChildren();
  if (!found.length) list.append(element('p', 'empty', recipes.some(r => !r.deletedAt) ? '条件に合うレシピがありません。' : '最初のレシピを追加しましょう。'));
  for (const recipe of found) {
    const card = element('button', 'recipe-card'); card.type = 'button';
    card.append(element('h3', '', recipe.title));
    const meta = element('div', 'meta');
    meta.append(element('span', 'rating-badge' + (recipe.rating >= 7 ? ' liked' : ''), recipe.rating === null ? '評価 —' : '評価 ' + recipe.rating + ' / 10'));
    if (recipe.genre) meta.append(element('span', 'genre-badge', recipe.genre));
    for (const tagId of recipe.tagIds) {
      const tag = tags.find(item => item.id === tagId);
      if (tag) meta.append(element('span', 'mini-chip', tag.name));
    }
    meta.append(element('span', 'updated', '更新 ' + date(recipe.updatedAt)));
    card.append(meta);
    if (bulkMode) {
      card.classList.add('bulk-card');
      const check = element('span', 'bulk-check', '');
      check.setAttribute('aria-hidden', 'true');
      card.prepend(check); markBulkCard(card, recipe.id);
      card.disabled = bulkBusy;
      card.addEventListener('click', () => {
        if (bulkBusy) return;
        bulkIds.has(recipe.id) ? bulkIds.delete(recipe.id) : bulkIds.add(recipe.id);
        markBulkCard(card, recipe.id); renderBulkControls();
      });
    } else card.addEventListener('click', () => openRecipe(recipe));
    list.append(card);
  }
}
function renderEditor() {
  $('recipeText').value = active.recipeText;
  renderReflection($('reflection'), active);
  $('recipeVersion').textContent = '第' + recipeVersion(active) + '版・最新版';
  $('versionSummary').textContent = active.versionSummary || '';
  $('versionHistoryCount').textContent = (active.versions?.length || 0) + ' 件';
  renderVersionHistory();
  $('editorTitle').textContent = active.recipeText.trim() ? titleOf(active.recipeText) : '新しいレシピ';
  $('tagCounter').textContent = active.tagIds.length + ' / 3';
  $('ratings').replaceChildren();
  for (let i = 1; i <= 10; i++) {
    const button = element('button', active.rating === i ? 'selected' : '', String(i));
    button.type = 'button'; button.setAttribute('aria-pressed', String(active.rating === i));
    button.addEventListener('click', () => { active.rating = i; changed(); renderEditorControls(); });
    $('ratings').append(button);
  }
  renderEditorControls();
  $('deleteRecipe').hidden = !recipes.some(item => item.id === active.id);
  status(active.recipeText.trim() ? '保存済み' : '本文を入力してください');
}
function renderEditorControls() {
  renderGenreSelect($('editorGenre'), false, active.genre || '');
  $('ratings').querySelectorAll('button').forEach((button, index) => {
    button.classList.toggle('selected', active.rating === index + 1);
    button.setAttribute('aria-pressed', String(active.rating === index + 1));
  });
  const selected = new Set(active.tagIds);
  renderChips($('editorTags'), selected, tagId => {
    if (selected.has(tagId)) active.tagIds = active.tagIds.filter(item => item !== tagId);
    else if (selected.size < 3) active.tagIds.push(tagId);
    changed(); renderEditorControls();
  }, 3);
  $('tagCounter').textContent = active.tagIds.length + ' / 3';
}
function openRecipe(recipe = null) {
  if (bulkBusy || trashBusy) return;
  active = recipe ? structuredClone(recipe) : {
    id: id('recipe'), title: '無題のレシピ', recipeText: '', rating: null,
    tagIds: [], genre: '', notes: '', createdAt: now(), updatedAt: now()
  };
  revision = savedRevision = 0; editorChanged = false; renderEditor(); showPage('editor');
  if (!recipe) $('recipeText').focus();
}
function openCookingMode() {
  if (!active?.recipeText.trim()) { toast('レシピ本文を入力してください'); return; }
  const normalized = active.recipeText.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const titleIndex = lines.findIndex(line => line.trim());
  const title = titleIndex >= 0 ? lines[titleIndex].trim() : 'レシピ';
  const body = titleIndex >= 0 ? lines.slice(titleIndex + 1).join('\n').replace(/^\s*\n/, '') : '';
  $('cookingTitle').textContent = title;
  $('cookingBody').textContent = body;
  renderReflection($('cookingReflectionText'), active);
  $('cookingReflection').hidden = !reflectionText(active).trim();
  if (!$('cookingDialog').open) $('cookingDialog').showModal();
}
function renderVersionHistory() {
  const list = $('versionHistoryList'); list.replaceChildren();
  if (!active.versions?.length) list.append(element('p', 'help', '改良版を保存すると、以前の本文と振り返りがここに残ります。'));
  for (const version of [...(active.versions || [])].reverse()) {
    const entry = element('details', 'version-entry');
    entry.append(element('summary', '', '第' + version.version + '版 · ' + date(version.savedAt) + ' · ' + version.summary));
    entry.append(element('p', 'help', 'この版の最終更新 ' + date(version.updatedAt) + ' / 評価 ' + (version.rating === null ? '未評価' : version.rating + ' / 10')));
    entry.append(element('h3', 'field-heading', 'レシピ本文'), element('div', 'version-text', version.recipeText));
    if (reflectionText(version).trim()) {
      const memo = element('div', 'version-text');
      renderReflection(memo, version);
      entry.append(element('h3', 'field-heading', '前回感じたこと'), memo);
    }
    const restore = element('button', 'button outline full', 'この本文で新しい版を作る'); restore.type = 'button';
    restore.addEventListener('click', async () => {
      if ((active.improvementText || active.improvementSummary) && !confirm('貼り付け途中の改良案を、この版の本文に置き換えますか？')) return;
      if (!await flush()) return;
      active.improvementText = version.recipeText;
      active.improvementSummary = '第' + version.version + '版の本文に戻す';
      changed(); openImprovement();
    });
    entry.append(restore); list.append(entry);
  }
}
function renderImprovementContext() {
  const prompt = improvementPrompt(active, tags);
  $('improvementExport').value = prompt;
  $('improvementSource').textContent = '第' + recipeVersion(active) + '版をもとに、第' + (recipeVersion(active) + 1) + '版を作成します。';
}
function openImprovement() {
  if (!active?.recipeText.trim()) { toast('先にレシピ本文を入力してください'); return; }
  renderImprovementContext();
  $('improvementText').value = active.improvementText || '';
  $('improvementSummary').value = active.improvementSummary || '';
  $('improvementStatus').textContent = '';
  if (!$('improvementDialog').open) $('improvementDialog').showModal();
}
async function saveImprovement() {
  if ($('saveImprovement').disabled) return;
  $('saveImprovement').disabled = true;
  $('closeImprovement').disabled = true;
  $('improvementText').disabled = $('improvementSummary').disabled = true;
  try {
    if (!await flush()) return;
    const previous = structuredClone(recipes.find(item => item.id === active.id));
    const next = createRecipeVersion(previous, $('improvementText').value, $('improvementSummary').value);
    await putRecipeVersion(next, previous);
    active = structuredClone(next); recipes = recipes.filter(item => item.id !== next.id).concat(next);
    revision = savedRevision = 0; editorChanged = true;
    renderEditor(); $('improvementDialog').close();
    toast('第' + next.version + '版を保存しました。以前の版は改良履歴に残っています');
    void cloud?.flushPending();
  } catch (error) {
    $('improvementError').textContent = error.message || '改良版を保存できませんでした。貼り付けた内容は残っています';
  } finally {
    $('saveImprovement').disabled = $('closeImprovement').disabled = false;
    $('improvementText').disabled = $('improvementSummary').disabled = false;
  }
}
function changed() {
  revision++;
  status(active.recipeText.trim() ? '保存中…' : '本文を入力してください');
  clearTimeout(timer);
  if (active.recipeText.trim()) timer = setTimeout(() => persist(), 450);
}
async function persist() {
  clearTimeout(timer);
  if (!active || !active.recipeText.trim()) return true;
  const currentRevision = revision, snapshot = structuredClone(active);
  snapshot.title = titleOf(snapshot.recipeText);
  snapshot.updatedAt = now();
  saveQueue = saveQueue.catch(() => {}).then(async () => {
    if (currentRevision <= savedRevision) return;
    const previous = recipes.find(item => item.id === snapshot.id);
    if (previous && ['recipeText', 'notes', 'rating'].every(k => previous[k] === snapshot[k]) && ['reflection', 'nextChanges', 'improvementText', 'improvementSummary'].every(k => (previous[k] || '') === (snapshot[k] || '')) && JSON.stringify(previous.reflectionFormatting || []) === JSON.stringify(snapshot.reflectionFormatting || []) && JSON.stringify(previous.tagIds) === JSON.stringify(snapshot.tagIds) && (previous.genre || '') === (snapshot.genre || '')) {
      savedRevision = currentRevision; if (revision === currentRevision) status('保存済み'); return;
    }
    await putRecipe(snapshot);
    editorChanged = true;
    recipes = recipes.filter(item => item.id !== snapshot.id).concat(snapshot);
    savedRevision = currentRevision;
    if (active?.id === snapshot.id) {
      active.createdAt = snapshot.createdAt;
      if (revision === currentRevision) { active.updatedAt = snapshot.updatedAt; status('保存済み'); }
      $('deleteRecipe').hidden = false;
    }
  }).catch(error => {
    if (revision === currentRevision) status('保存できませんでした', true);
    throw error;
  });
  try { await saveQueue; return true; }
  catch (error) { toast('保存に失敗しました。内容をコピーして保護してください'); return false; }
}
async function flush() {
  if (!active || !active.recipeText.trim()) {
    if (active && revision > 0 && (active.notes || active.reflection || active.nextChanges || active.rating !== null || active.tagIds.length || active.genre)) {
      toast('保存するにはレシピ本文を入力してください'); return false;
    }
    return true;
  }
  if (revision > savedRevision) return persist();
  try { await saveQueue; return true; } catch { return false; }
}
async function makeTag() {
  const name = prompt('新しいタグ名（短い名前）');
  if (name === null) return;
  const trimmed = name.trim();
  if (!trimmed) { toast('タグ名を入力してください'); return; }
  if (tags.some(tag => tag.name === trimmed)) { toast('同じ名前のタグが既にあります'); return; }
  const tag = {id: id('tag'), name: trimmed, createdAt: now()};
  try {
    await putTag(tag); tags.push(tag);
    if (page === 'editor' && active.tagIds.length < 3) { active.tagIds.push(tag.id); changed(); renderEditorControls(); }
    renderHome(); renderTags(); toast('タグを作成しました');
  } catch { toast('タグを保存できませんでした'); }
}
async function makeGenre() {
  const name = prompt('新しいジャンル名（例：煮物、スープ、丼物）');
  if (name === null) return;
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 50) { toast('ジャンル名は1〜50文字で入力してください'); return; }
  if (genreNames().includes(trimmed)) { toast('同じ名前のジャンルが既にあります'); return; }
  try {
    if (page === 'editor' && !await flush()) return;
    const next = {...settings, genreNames: [...genreNames(), trimmed]};
    await putGenreSettings(next); settings = next;
    if (page === 'editor') { active.genre = trimmed; changed(); renderEditorControls(); }
    renderHome(); renderGenres(); toast('ジャンルを作成しました');
  } catch { toast('ジャンルを保存できませんでした'); }
}
function renderGenres() {
  const manager = $('managedGenres'); manager.replaceChildren();
  if (!genreNames().length) manager.append(element('p', 'help', 'ジャンルはまだありません'));
  for (const name of genreNames()) {
    const row = element('div', 'tag-row'); row.append(element('span', '', name));
    const button = element('button', '', '削除'); button.type = 'button';
    button.addEventListener('click', async () => {
      if (!confirm('「' + name + '」ジャンルを削除しますか？\nこのジャンルのレシピは未設定になります。本文やタグは残ります。')) return;
      try {
        const updatedAt = now(), next = {...settings, genreNames: genreNames().filter(item => item !== name)};
        await removeGenreEverywhere(name, recipes, next, updatedAt);
        settings = next; recipes = recipes.map(recipe => recipe.genre === name ? {...recipe, genre: '', updatedAt} : recipe);
        renderHome(); renderGenres(); toast('ジャンルを削除しました');
      } catch { toast('ジャンルを削除できませんでした'); }
    });
    row.append(button); manager.append(row);
  }
}
function renderTags() {
  const manager = $('managedTags'); manager.replaceChildren();
  if (!tags.length) manager.append(element('p', 'help', 'タグはまだありません'));
  for (const tag of tags) {
    const row = element('div', 'tag-row');
    row.append(element('span', '', tag.name));
    const button = element('button', '', '削除');
    button.addEventListener('click', async () => {
      if (!confirm('「' + tag.name + '」タグを削除しますか？\nこのタグは、使用中のすべてのレシピからも外れます。')) return;
      try {
        const changedAt = now();
        await removeTagEverywhere(tag.id, recipes, changedAt);
        recipes = recipes.map(recipe => recipe.tagIds.includes(tag.id) ? {...recipe, tagIds: recipe.tagIds.filter(item => item !== tag.id), updatedAt: changedAt} : recipe);
        tags = tags.filter(item => item.id !== tag.id);
        homeTags.delete(tag.id); outputTags.delete(tag.id); renderTags(); toast('タグを削除しました');
      } catch { toast('タグを削除できませんでした'); }
    });
    row.append(button); manager.append(row);
  }
}
function renderExport() {
  renderGenreSelect($('exportGenre'), true);
  renderChips($('exportTags'), outputTags, tagId => {
    outputTags.has(tagId) ? outputTags.delete(tagId) : outputTags.add(tagId); renderExport();
  });
  $('backupStats').replaceChildren(
    element('div', '', '現在のレシピ数：' + recipes.filter(r=>!r.deletedAt).length + ' 件（ゴミ箱 ' + recipes.filter(r=>r.deletedAt).length + ' 件）')
  );
}
function showJson(selected) {
  const json = JSON.stringify(aiExport(selected, tags), null, 2);
  $('jsonOutput').value = json;
  $('jsonSummary').textContent = selected.length + ' 件のレシピ（AI用。復旧には使えません）';
  $('jsonDialog').showModal();
}
function downloadJson(data, filename) {
  const url = URL.createObjectURL(new Blob([data], {type: 'application/json;charset=utf-8'}));
  const link = document.createElement('a'); link.href = url; link.download = filename;
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
async function copy(value) {
  try { await navigator.clipboard.writeText(value); toast('コピーしました'); return true; }
  catch { toast('コピーできませんでした。テキスト欄から手動でコピーしてください'); return false; }
}
async function shareText(value, title = 'Recipe Deck') {
  if (navigator.share) {
    try {
      await navigator.share({title, text: value});
      return true;
    } catch (error) {
      if (error?.name === 'AbortError') return false;
    }
  }
  const copied = await copy(value);
  if (copied) toast('共有画面を開けないため、クリップボードにコピーしました');
  return copied;
}
async function shareJsonFile(data, filename) {
  const file = new File([data], filename, {type: 'application/json'});
  if (navigator.share && navigator.canShare?.({files: [file]})) {
    try {
      await navigator.share({title: 'Recipe Deck AI用JSON', files: [file]});
      return true;
    } catch (error) {
      if (error?.name === 'AbortError') return false;
    }
  }
  downloadJson(data, filename);
  toast('共有画面を開けないため、JSONファイルを保存しました');
  return false;
}
async function importBackup(file) {
  if (!file) return;
  try {
    if (file.size > 30 * 1024 * 1024) throw new Error('ファイルが大きすぎます');
    const data = validateBackup(JSON.parse(await file.text()));
    if (!confirm('現在のデータ：' + recipes.length + ' 件\nバックアップ：' + data.recipeCount + ' 件\n\n復元すると現在のデータが置き換えられます。続けますか？')) return;
    await replaceAll(data);
    recipes = data.recipes; tags = data.tags; settings = {...settingsDefaults, ...data.settings};
    await cleanTrash();
    clearHomeSearch(); outputTags.clear(); $('exportGenre').value = 'all'; active = null;
    $('importFile').value = ''; showPage('home');
    toast(recipes.length + ' 件のレシピと ' + tags.length + ' 件のタグを復元しました');
  } catch (error) { toast(error.message || '復元に失敗しました。元のデータは変更していません'); }
  finally { $('importFile').value = ''; }
}
async function storageStatus() {
  const node = $('storageState');
  if (!navigator.storage?.persist) { node.textContent = '非対応'; return; }
  try {
    const already = await navigator.storage.persisted();
    node.textContent = already || await navigator.storage.persist() ? '有効' : '未取得';
  } catch { node.textContent = '未取得'; }
}
function wire() {
  renderMinimum($('minimum')); renderMinimum($('exportMinimum'));
  document.querySelectorAll('.bottom-nav button').forEach(button => button.addEventListener('click', () => navigate(button.dataset.page)));
  $('settingsShortcut').addEventListener('click', () => navigate('settings'));
  $('brandHome').addEventListener('click', () => navigate('home'));
  $('addRecipe').addEventListener('click', () => openRecipe());
  $('trashToggle').addEventListener('click', () => {
    if (bulkBusy || trashBusy) return;
    trashOpen = !trashOpen; bulkMode = false; bulkIds.clear(); renderHome();
    if (trashOpen) void cleanTrash();
  });
  $('bulkToggle').addEventListener('click', () => {
    if (bulkBusy) return;
    bulkMode = !bulkMode; bulkIds.clear(); renderHome();
  });
  $('bulkAll').addEventListener('click', () => {
    if (!bulkMode || bulkBusy) return;
    const found = filterRecipes(recipes, homeFilter());
    if (found.every(r => bulkIds.has(r.id))) bulkIds.clear();
    else for (const r of found) bulkIds.add(r.id);
    renderHome();
  });
  $('bulkDelete').addEventListener('click', deleteSelectedRecipes);
  $('backHome').addEventListener('click', () => navigate('home'));
  $('backHomeBottom').addEventListener('click', () => navigate('home'));
  $('keyword').addEventListener('input', renderHome);
  $('minimum').addEventListener('change', renderHome);
  $('filterGenre').addEventListener('change', renderHome);
  $('clearSearch').addEventListener('click', clearHomeSearch);
  $('editorGenre').addEventListener('change', event => { active.genre = event.target.value; changed(); });
  $('createGenreHere').addEventListener('click', makeGenre);
  $('createGenreInSettings').addEventListener('click', makeGenre);
  $('recipeText').addEventListener('input', event => { active.recipeText = event.target.value; $('editorTitle').textContent = titleOf(active.recipeText); changed(); });
  $('openCookingMode').addEventListener('click', async () => { if (await flush()) openCookingMode(); });
  $('closeCookingMode').addEventListener('click', () => $('cookingDialog').close());
  wireReflection($('reflection'), $('reflectionTools'), (text, formatting) => {
    if (!active) return;
    active.reflection = text;
    active.notes = '';
    active.nextChanges = '';
    active.reflectionFormatting = formatting;
    changed();
  }, () => toast('書式を変えたい文字を選択してください'));
  for (const key of ['improvementText', 'improvementSummary']) {
    $(key).addEventListener('input', event => { active[key] = event.target.value; changed(); $('improvementError').textContent = ''; });
  }
  $('openImprovement').addEventListener('click', () => { $('improvementError').textContent = ''; openImprovement(); });
  $('openImprovementFromNotes').addEventListener('click', () => { $('improvementError').textContent = ''; openImprovement(); });
  $('saveImprovement').addEventListener('click', saveImprovement);
  $('closeImprovement').addEventListener('click', () => { $('improvementDialog').close(); void flush(); });
  $('improvementDialog').addEventListener('cancel', event => { if ($('saveImprovement').disabled) event.preventDefault(); else void flush(); });
  $('shareImprovement').addEventListener('click', () => { renderImprovementContext(); void shareText($('improvementExport').value, titleOf(active.recipeText) + 'の改良を依頼'); });
  $('copyImprovement').addEventListener('click', async () => {
    renderImprovementContext();
    const copied = await copy($('improvementExport').value);
    $('improvementStatus').textContent = copied ? 'コピーしました。ChatGPTなどへ貼り付けて改良を依頼してください。' : 'コピーできませんでした。下の「AIへ渡す文章を確認・手動コピー」からコピーしてください。';
  });
  $('copyNotesSummaryPrompt').addEventListener('click', () => void copy(NOTES_SUMMARY_PROMPT));
  $('clearRating').addEventListener('click', () => { active.rating = null; changed(); renderEditorControls(); });
  $('createTagHere').addEventListener('click', makeTag);
  $('createTagInSettings').addEventListener('click', makeTag);
  $('deleteRecipe').addEventListener('click', async () => {
    if (!active || !confirm('「' + titleOf(active.recipeText) + '」をゴミ箱へ移動しますか？30日間は復元できます。')) return;
    clearTimeout(timer);
    if (!await flush()) return;
    try {
      await trashRecipes([active.id]); recipes = await all('recipes');
      active = null; showPage('home'); toast('レシピをゴミ箱へ移動しました');
    } catch { toast('削除できませんでした'); }
  });
  $('copyQuestion').addEventListener('click', () => {
    if (!active?.recipeText.trim()) { toast('レシピ本文を入力してください'); return; }
    if (revision > savedRevision) void persist();
    void shareText(questionText(active, tags), titleOf(active.recipeText) + 'について質問');
  });
  $('exportAll').addEventListener('click', () => showJson(filterRecipes(recipes)));
  $('exportResults').addEventListener('click', () => showJson(filterRecipes(recipes, homeFilter())));
  $('exportFiltered').addEventListener('click', () => showJson(filterRecipes(recipes, exportFilter())));
  $('copyJson').addEventListener('click', () => shareText($('jsonOutput').value, 'Recipe Deck AI用JSON'));
  $('downloadJson').addEventListener('click', () => shareJsonFile($('jsonOutput').value, 'recipe-deck-ai-' + new Date().toISOString().slice(0,10) + '.json'));
  $('closeJson').addEventListener('click', () => $('jsonDialog').close());
  $('downloadBackup').addEventListener('click', () => {
    try {
      const backup = backupExport(recipes, tags, settings);
      downloadJson(JSON.stringify(backup, null, 2), 'recipe-deck-backup-' + new Date().toISOString().slice(0,10) + '.json');
      toast('完全バックアップJSONの保存を開始しました');
    } catch { toast('バックアップを作成できませんでした'); }
  });
  $('importFile').addEventListener('change', event => importBackup(event.target.files[0]));
  $('copyUrl').addEventListener('click', () => copy(location.href.split('#')[0]));
  $('copyRepo').addEventListener('click', () => copy('https://github.com/yuuuh26/recipe-deck'));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void cleanTrash();
    if (document.visibilityState === 'hidden' && page === 'editor') void flush().then(okay => { if (okay && editorChanged) void cloud?.flushPending(); });
  });
}
async function init() {
  wire();
  try {
    [recipes, tags] = await Promise.all([all('recipes'), all('tags')]);
    settings = {...settingsDefaults, ...(await all('settings')).find(item => item.key === 'main')};
    await cleanTrash(); showPage('home'); storageStatus();
    cloud = await initCloud({flush, toast, download: downloadJson, restored: async data => {
      bulkMode = false; bulkIds.clear();
      recipes = data.recipes; tags = data.tags; settings = {...settingsDefaults, ...data.settings};
      clearHomeSearch(); outputTags.clear(); $('exportGenre').value = 'all'; active = null; showPage('home');
    }});
    await initDraftInbox({toast,isIdle:()=>page==='home'&&!active&&!bulkMode&&!bulkBusy&&!trashOpen&&!trashBusy,hasRecipe:recipeId=>recipes.some(r=>r.id===recipeId),received:items=>{
      const added=new Map(items.map(r=>[r.id,r]));
      recipes=recipes.filter(r=>!added.has(r.id)).concat(items);
      if(page==='home')renderHome();
      void cloud?.flushPending();
    },open:recipe=>{
      if(page==='home'&&!active&&!bulkMode&&!bulkBusy)openRecipe(recipe);
    }});
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('./service-worker.js').catch(() => {});
  } catch (error) {
    $('recipeList').replaceChildren(element('p', 'empty', 'データを開けませんでした。ブラウザーの保存設定を確認してください。'));
    toast('保存領域を開けませんでした');
    document.querySelectorAll('button,input,textarea').forEach(node => { if (node.id !== 'copyUrl') node.disabled = true; });
  }
}
init();

