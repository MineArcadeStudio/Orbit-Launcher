// Groups (Party Chat beta): named groups of friends who text each other and can be called all at once.
// They live on Party Chat's server. Its call poll (party.js) also says each group's newest message number,
// so this only asks for a group's messages when something new arrived.
import * as api from './api.js';
import { store, activeAccount, prefs } from './store.js';
import { errorText } from './tauri.js';
import { toast } from './ui.js';
import { isGifOnly } from './gifs.js';

const HISTORY = 200;

store.state.groups = { list: [], loaded: false, error: '' };
store.state.groupChats = new Map();

let account = null;
/** Group id -> newest message id we have. */
const have = new Map();
let syncing = false;
let again = false;
/** The group chat on screen: its messages don't pop up. */
let openGroup = null;

const same = (a, b) => !!a && !!b && a.replace(/-/g, '').toLowerCase() === b.replace(/-/g, '').toLowerCase();
export const isMine = (uuid) => same(uuid, activeAccount()?.uuid);

export function startGroups() {
  store.on(['party'], () => sync());
}

/** Messages in a group you haven't seen (not counting your own or Orbit's notes). */
export function groupUnread(group) {
  const read = prefs.get(`groups.read.${group.id}`, 0);
  return (store.state.groupChats.get(group.id) ?? []).filter((m) => m.id > read && m.from && !isMine(m.from)).length;
}

export const totalGroupUnread = () => store.state.groups.list.reduce((sum, g) => sum + groupUnread(g), 0);

export function setOpenGroup(id) {
  openGroup = id;
  if (id) markRead(id);
}

function markRead(id) {
  const last = (store.state.groupChats.get(id) ?? []).at(-1)?.id ?? 0;
  if (last > prefs.get(`groups.read.${id}`, 0)) {
    prefs.set(`groups.read.${id}`, last);
    store.set('groupChats', store.state.groupChats);
  }
}

export const refreshGroups = () => sync(true);

/** Brings the group list and messages up to date with the newest ids from the call poll. */
async function sync(reload = false) {
  if (syncing) {
    again = true;
    return;
  }
  const me = activeAccount()?.uuid ?? null;
  if (me !== account) {
    account = me;
    have.clear();
    store.state.groupChats = new Map();
    store.set('groups', { list: [], loaded: false, error: '' });
  }
  if (!me) return;
  const summary = store.state.party?.groups ?? {};
  const listed = new Set(store.state.groups.list.map((g) => g.id));
  const ids = Object.keys(summary);
  const changed = reload || !store.state.groups.loaded || ids.length !== listed.size || ids.some((id) => !listed.has(id))
    || store.state.groups.list.some((g) => (summary[g.id] ?? 0) > g.last);
  const stale = ids.filter((id) => (summary[id] ?? 0) > (have.get(id) ?? 0));
  if (!changed && !stale.length) return;
  syncing = true;
  try {
    if (changed) {
      const { groups } = await api.groups.list();
      if (account !== me) return;
      const first = !store.state.groups.loaded;
      store.set('groups', { list: groups ?? [], loaded: true, error: '' });
      for (const id of [...store.state.groupChats.keys()]) if (!groups.some((g) => g.id === id)) store.state.groupChats.delete(id);
      for (const group of groups ?? []) {
        if ((have.get(group.id) ?? 0) < group.last) await fetchMessages(group, !first);
      }
    }
    for (const id of stale) {
      const group = store.state.groups.list.find((g) => g.id === id);
      if (group && (have.get(id) ?? 0) < (summary[id] ?? 0)) await fetchMessages(group, true);
    }
  } catch (error) {
    store.set('groups', { ...store.state.groups, loaded: true, error: errorText(error) });
  } finally {
    syncing = false;
    if (again) {
      again = false;
      sync();
    }
  }
}

async function fetchMessages(group, notify) {
  const known = have.get(group.id) ?? 0;
  const { messages } = await api.groups.messages(group.id, known);
  const chat = store.state.groupChats.get(group.id) ?? [];
  const fresh = [];
  for (const message of messages ?? []) {
    if (message.id <= (have.get(group.id) ?? 0)) continue;
    chat.push(message);
    have.set(group.id, message.id);
    if (message.from && !isMine(message.from)) fresh.push(message);
  }
  // One pop-up per group, for the newest message.
  const newest = fresh.at(-1);
  if (notify && newest && openGroup !== group.id) {
    const who = group.members.find((m) => same(m.uuid, newest.from))?.name || 'Someone';
    toast(`${who} in ${group.name}`, {
      description: (fresh.length > 1 ? `${fresh.length} new messages · ` : '') + (isGifOnly(newest.text) ? 'Sent a GIF' : newest.text),
      actions: [{ label: 'Reply', onClick: () => (location.hash = `#/friends?group=${group.id}`) }],
    });
  }
  while (chat.length > HISTORY) chat.shift();
  store.state.groupChats.set(group.id, chat);
  if (openGroup === group.id) markRead(group.id);
  store.set('groupChats', store.state.groupChats);
}

/** Runs a group action, shows its error, refreshes the list. Returns the result, or null. */
export async function groupAction(run, success) {
  try {
    const result = await run();
    if (success) toast(success, { kind: 'success' });
    await sync(true);
    return result ?? {};
  } catch (error) {
    toast(errorText(error), { kind: 'error' });
    return null;
  }
}

export async function sendToGroup(group, text) {
  try {
    await api.groups.send(group.id, text);
    // The next call poll would bring it too; fetch now so it shows at once.
    await fetchMessages(group, false);
    return true;
  } catch (error) {
    toast(errorText(error), { kind: 'error' });
    return false;
  }
}
