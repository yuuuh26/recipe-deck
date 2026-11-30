import {reflectionRuns} from './model.mjs';

const colors = ['red', 'blue'];
const plain = {strike: false, large: false, color: ''};

function styleOf(element, inherited) {
  if (!element.classList.contains('reflection-run')) return inherited;
  return {
    strike: element.classList.contains('reflection-strike'),
    large: element.classList.contains('reflection-large'),
    color: colors.find(color => element.classList.contains('reflection-' + color)) || ''
  };
}

function runNode(run, document) {
  if (!run.strike && !run.large && !run.color) return document.createTextNode(run.text);
  const span = document.createElement('span');
  span.classList.add('reflection-run');
  if (run.strike) span.classList.add('reflection-strike');
  if (run.large) span.classList.add('reflection-large');
  if (colors.includes(run.color)) span.classList.add('reflection-' + run.color);
  span.textContent = run.text;
  return span;
}

export function renderReflection(container, recipe) {
  container.replaceChildren(...reflectionRuns(recipe).map(run => runNode(run, container.ownerDocument)));
}

function readRuns(editor, readText) {
  const runs = [];
  let position = 0;
  function append(text, style = plain) {
    if (!text) return;
    position += text.length;
    const last = runs.at(-1);
    if (last && last.strike === style.strike && last.large === style.large && last.color === style.color) last.text += text;
    else runs.push({...style, text});
  }
  const isBlock = node => ['DIV', 'P'].includes(node?.nodeName);
  function read(parent, style) {
    for (const node of parent.childNodes) {
      if (node.nodeType === 3) {
        if (readText) readText(node, style, append, position);
        else append(node.data, style);
      }
      if (node.nodeType !== 1) continue;
      if (node.nodeName === 'BR') {
        // The browser adds a final BR to give empty lines a caret position.
        if (node.nextSibling) append('\n');
        continue;
      }
      if (isBlock(node) && node.previousSibling && node.previousSibling.nodeName !== 'BR') append('\n');
      read(node, styleOf(node, style));
      if (isBlock(node) && node.nextSibling && !isBlock(node.nextSibling) && node.nextSibling.nodeName !== 'BR') append('\n');
    }
  }
  read(editor, plain);
  return runs;
}

export function wireReflection(editor, toolbar, onChange, onMissingSelection) {
  const document = editor.ownerDocument;
  const selection = () => document.getSelection();
  const rangeInEditor = () => {
    const current = selection();
    if (!current?.rangeCount) return null;
    const range = current.getRangeAt(0);
    return editor.contains(range.commonAncestorContainer) ? range : null;
  };
  let selected = null;
  function rememberSelection() {
    const range = rangeInEditor();
    if (range) selected = range.collapsed ? null : range.cloneRange();
    else if (!toolbar.contains(document.activeElement) && document.activeElement !== editor) selected = null;
  }
  function save(runs = readRuns(editor)) {
    onChange(runs.map(run => run.text).join(''), runs.some(run => run.strike || run.large || run.color) ? runs : []);
  }
  document.addEventListener('selectionchange', rememberSelection);
  editor.addEventListener('input', () => { selected = null; save(); });
  editor.addEventListener('paste', event => {
    event.preventDefault();
    const text = event.clipboardData?.getData('text/plain');
    if (!text) return;
    if (document.execCommand?.('insertText', false, text)) return;
    const range = rangeInEditor();
    if (!range) return;
    range.deleteContents();
    const node = document.createTextNode(text);
    range.insertNode(node);
    range.setStartAfter(node);
    range.collapse(true);
    selection().removeAllRanges();
    selection().addRange(range);
    selected = null;
    save();
  });
  editor.addEventListener('drop', event => event.preventDefault());
  toolbar.addEventListener('pointerdown', event => {
    if (!event.target.closest('button')) return;
    rememberSelection();
    event.preventDefault();
  });
  toolbar.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    const range = rangeInEditor() || selected;
    if (!range || range.collapsed || !editor.contains(range.commonAncestorContainer)) {
      onMissingSelection();
      return;
    }
    const pieces = new Map();
    const {format, color} = button.dataset;
    const walker = document.createTreeWalker(editor, 4); // SHOW_TEXT
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!range.intersectsNode(node)) continue;
      const start = node === range.startContainer ? range.startOffset : 0;
      const end = node === range.endContainer ? range.endOffset : node.length;
      if (start === end) continue;
      const span = node.parentElement.closest('.reflection-run');
      pieces.set(node, {start, end, style: span ? styleOf(span, plain) : plain});
    }
    if (!pieces.size) return;
    const value = format === 'color' ? color : ![...pieces.values()].every(piece => piece.style[format]);
    let startOffset, endOffset, offset = 0;
    const runs = readRuns(editor, (node, style, append, position) => {
      const piece = pieces.get(node);
      if (!piece) { append(node.data, style); return; }
      startOffset ??= position + piece.start;
      endOffset = position + piece.end;
      append(node.data.slice(0, piece.start), style);
      append(node.data.slice(piece.start, piece.end), {...style, [format]: value});
      append(node.data.slice(piece.end), style);
    });
    editor.replaceChildren(...runs.map(run => runNode(run, document)));
    const restored = document.createRange();
    const textNodes = document.createTreeWalker(editor, 4);
    for (let node = textNodes.nextNode(); node; node = textNodes.nextNode()) {
      const end = offset + node.length;
      if (startOffset >= offset && startOffset < end) restored.setStart(node, startOffset - offset);
      if (endOffset > offset && endOffset <= end) {
        restored.setEnd(node, endOffset - offset);
        break;
      }
      offset = end;
    }
    selection().removeAllRanges();
    selection().addRange(restored);
    selected = restored.cloneRange();
    save(runs);
  });
}
