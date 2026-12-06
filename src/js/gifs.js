// GIFs in chats (friends and groups): family-friendly only. Searches go through Party Chat's server, which asks
// GIPHY for G-rated GIFs and checks every result again. A GIF is sent as the text "[gif:ID]"; an ID in a message
// is never trusted as it is: it's looked up the same way, and only shown when it comes back as a safe GIF.
import * as api from './api.js';
import { errorText } from './tauri.js';
import { $, debounce, html, icon, setHtml } from './ui.js';

const TOKEN = /\[gif:([A-Za-z0-9]{1,40})\]/g;
const MEDIA = /^https:\/\/media[0-9]?\.giphy\.com\//;
/** id -> gif, or null when it isn't available (not rated G, or gone). */
const known = new Map();
let pending = new Set();
let lookup = null;

/** Whether a message is only a GIF. */
export const isGifOnly = (text) => /^\s*\[gif:[A-Za-z0-9]{1,40}\]\s*$/.test(text);

/** A message's text with its GIFs as pictures (filled in by `showGifs`). */
export function messageBody(text) {
  const parts = [];
  let at = 0;
  for (const match of text.matchAll(TOKEN)) {
    if (match.index > at) parts.push(html`<span class="selectable">${text.slice(at, match.index)}</span>`);
    parts.push(html`<span class="chat-gif" data-gif-id="${match[1]}"><i class="chat-gif-wait">GIF</i></span>`);
    at = match.index + match[0].length;
  }
  if (at < text.length) parts.push(html`<span class="selectable">${text.slice(at)}</span>`);
  return parts;
}

/** Loads the GIFs shown under `root`. */
export function showGifs(root) {
  for (const slot of root.querySelectorAll('[data-gif-id]:not([data-done])')) {
    const id = slot.dataset.gifId;
    if (known.has(id)) fill(slot, known.get(id));
    else pending.add(id);
  }
  if (pending.size && !lookup) lookup = setTimeout(() => resolve(root), 50);
}

async function resolve(root) {
  const ids = [...pending].slice(0, 25);
  pending = new Set([...pending].slice(25));
  try {
    const { gifs } = await api.gifs.get(ids);
    for (const id of ids) known.set(id, null);
    for (const gif of gifs ?? []) if (MEDIA.test(gif.url)) known.set(gif.id, gif);
  } catch {
    // Not now: show "GIF" and try again the next time the chat redraws.
  }
  lookup = null;
  for (const slot of document.querySelectorAll('[data-gif-id]:not([data-done])')) {
    if (known.has(slot.dataset.gifId)) fill(slot, known.get(slot.dataset.gifId));
  }
  if (pending.size) showGifs(root);
}

function fill(slot, gif) {
  slot.dataset.done = '1';
  if (!gif) {
    setHtml(slot, html`<i class="chat-gif-gone">GIF unavailable</i>`);
    return;
  }
  const width = Math.min(220, gif.w || 200);
  const height = gif.w ? Math.round((gif.h / gif.w) * width) : 150;
  setHtml(slot, html`<img src="${gif.url}" width="${width}" height="${height}" alt="${gif.title || 'GIF'}" loading="lazy" draggable="false">`);
}

/**
 * The GIF picker, above `anchor`. `onPick(gif)` sends it. Starts with trending GIFs; typing searches.
 */
export function openGifPicker(anchor, onPick) {
  closeGifPicker();
  const picker = document.createElement('div');
  picker.className = 'gif-picker';
  picker.id = 'gif-picker';
  picker.setAttribute('role', 'dialog');
  picker.setAttribute('aria-label', 'Pick a GIF');
  setHtml(picker, html`
    <div class="gif-picker-search">
      ${icon('search', 'icon-sm')}
      <input class="input" data-gif-q placeholder="Search GIFs" aria-label="Search GIFs" autocomplete="off" spellcheck="false" maxlength="50">
    </div>
    <div class="gif-grid" data-gif-grid></div>
    <div class="gif-picker-foot"><span>Family-friendly GIFs</span><span class="faint">Powered by GIPHY</span></div>`);
  document.body.appendChild(picker);
  const rect = anchor.getBoundingClientRect();
  const width = 340;
  picker.style.left = `${Math.max(12, Math.min(window.innerWidth - width - 12, rect.right - width))}px`;
  picker.style.bottom = `${Math.max(12, window.innerHeight - rect.top + 8)}px`;

  const grid = picker.querySelector('[data-gif-grid]');
  const input = picker.querySelector('[data-gif-q]');
  let results = [];
  let next = 0;
  let query = '';
  let busy = false;
  let asked = 0;

  const load = async (more) => {
    if (busy && more) return;
    const ask = ++asked;
    busy = true;
    if (!more) {
      results = [];
      next = 0;
      setHtml(grid, html`<div class="gif-note">Loading…</div>`);
    }
    try {
      const reply = query ? await api.gifs.search(query, next) : await api.gifs.trending(next);
      if (ask !== asked) return;
      const fresh = (reply.gifs ?? []).filter((g) => MEDIA.test(g.url));
      for (const gif of fresh) known.set(gif.id, gif);
      results = more ? [...results, ...fresh] : fresh;
      next = reply.next ?? -1;
      draw();
    } catch (error) {
      if (ask === asked) setHtml(grid, html`<div class="gif-note">${errorText(error)}</div>`);
    } finally {
      if (ask === asked) busy = false;
    }
  };

  const draw = () => {
    if (!results.length) {
      setHtml(grid, html`<div class="gif-note">${query ? 'No GIFs found. Try another word.' : 'No GIFs right now.'}</div>`);
      return;
    }
    setHtml(grid, html`${results.map((g) => html`
      <button class="gif-cell" data-gif="${g.id}" title="${g.title || 'GIF'}" aria-label="Send ${g.title || 'GIF'}">
        <img src="${g.url}" alt="" loading="lazy" draggable="false" style="aspect-ratio:${g.w || 1} / ${g.h || 1}">
      </button>`)}`);
  };

  const search = debounce(() => {
    query = input.value.trim();
    load(false);
  }, 350);
  input.addEventListener('input', search);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      closeGifPicker();
      anchor.focus();
    }
  });
  grid.addEventListener('scroll', () => {
    if (next >= 0 && grid.scrollTop + grid.clientHeight > grid.scrollHeight - 120) load(true);
  });
  grid.addEventListener('click', (event) => {
    const cell = event.target.closest('[data-gif]');
    if (!cell) return;
    const gif = results.find((g) => g.id === cell.dataset.gif);
    closeGifPicker();
    if (gif) onPick(gif);
  });
  const outside = (event) => {
    if (!picker.contains(event.target) && !anchor.contains(event.target)) closeGifPicker();
  };
  setTimeout(() => document.addEventListener('mousedown', outside, true), 0);
  picker.cleanup = () => document.removeEventListener('mousedown', outside, true);
  input.focus();
  load(false);
}

export function closeGifPicker() {
  const picker = $('#gif-picker');
  if (!picker) return false;
  picker.cleanup?.();
  picker.remove();
  return true;
}

/** A GIF message's text. */
export const gifText = (gif) => `[gif:${gif.id}]`;
