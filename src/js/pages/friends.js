// Friends: the same friends, requests and chats as in Orbit Client. Left: friends (online first),
// groups, requests or blocked players, and a box to add someone by Minecraft name. Right: the chat with
// the selected friend, with Join (launches Orbit Client into their server when it's a well-known public one) or
// Ask to join (any other server: they let you in from their chat), Remove and Block; or the
// selected group's chat, with Call (everyone rings), Add, Rename and Leave. Both chats can send GIFs.
import * as api from '../api.js';
import { playOrbitClient } from '../actions.js';
import { askable, friendAction, friendName, friendStatus, joinable, onServer, refreshFriends, setFast, setOpenChat } from '../friends.js';
import { ADDRESS, ASK, DECLINE, describeJoin, joinState } from '../join-requests.js';
import { callFriend, callGroup, inCall, partySupported, ringing } from '../party.js';
import { groupAction, groupUnread, isMine, refreshGroups, sendToGroup, setOpenGroup } from '../groups.js';
import { closeGifPicker, gifText, messageBody, openGifPicker, showGifs } from '../gifs.js';
import { store, activeAccount, prefs } from '../store.js';
import { confirmDialog, emptyState, html, icon, openModal, playerHead, promptDialog, setHtml, showMenu, toast } from '../ui.js';

const TABS = ['friends', 'groups', 'requests', 'blocked'];
const MAX_GROUP = 8;
const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export function render(root, _params, query) {
  let tab = prefs.get('friends.tab', 'friends');
  if (!TABS.includes(tab)) tab = 'friends';
  let selected = query.get('chat') ?? prefs.get('friends.chat', null);
  let selectedGroup = query.get('group') ?? prefs.get('friends.group', null);
  let listScroll = 0;
  if (query.get('chat')) tab = 'friends';
  if (query.get('group')) tab = 'groups';

  setHtml(
    root,
    html`
      <header class="page-head">
        <div>
          <h1>Friends</h1>
          <p>The same friends as in Orbit Client: see who's online, chat, and join their server.</p>
        </div>
      </header>
      <section class="card friends-card">
        <aside class="friends-side">
          <div class="segmented friends-tabs" data-tabs></div>
          <form class="friends-add" data-add>
            <input class="input" data-name maxlength="16" aria-label="Minecraft name" placeholder="Add by Minecraft name" autocomplete="off" spellcheck="false">
            <button class="btn btn-primary" type="submit">${icon('plus', 'icon-sm')} Add</button>
          </form>
          <div class="friends-list" data-list></div>
          <div class="small muted friends-error" data-error></div>
        </aside>
        <div class="friends-chat" data-chat></div>
      </section>`,
  );

  const tabsEl = root.querySelector('[data-tabs]');
  const listEl = root.querySelector('[data-list]');
  const chatEl = root.querySelector('[data-chat]');
  const errorEl = root.querySelector('[data-error]');
  const nameInput = root.querySelector('[data-name]');

  const person = (p, actions, extra = '') => html`
    <div class="friend-row ${extra}" data-select="${p.uuid}">
      <span class="friend-head">${playerHead({ uuid: p.uuid, username: friendName(p) }, 32)}</span>
      <span class="grow" style="min-width:0">
        <b class="truncate">${friendName(p)}</b>
      </span>
      ${actions}
    </div>`;

  const drawTabs = () => {
    const { friends, incoming } = store.state.social;
    const online = friends.filter((f) => f.online).length;
    setHtml(
      tabsEl,
      html`
        <button data-tab="friends" aria-pressed="${tab === 'friends'}">Friends <span class="faint">${online}/${friends.length}</span></button>
        ${partySupported() && html`<button data-tab="groups" aria-pressed="${tab === 'groups'}">Groups ${groupsUnread() ? html`<span class="badge badge-critical">${groupsUnread()}</span>` : ''}</button>`}
        <button data-tab="requests" aria-pressed="${tab === 'requests'}">Requests ${incoming.length ? html`<span class="badge badge-critical">${incoming.length}</span>` : ''}</button>
        <button data-tab="blocked" aria-pressed="${tab === 'blocked'}">Blocked</button>`,
    );
  };

  const groupsUnread = () => store.state.groups.list.reduce((n, g) => n + groupUnread(g), 0);

  const drawList = () => {
    const { friends, incoming, outgoing, blocked, loaded, error } = store.state.social;
    errorEl.textContent = tab === 'groups' ? store.state.groups.error : error;
    root.querySelector('[data-add]').hidden = tab === 'groups';
    if (!activeAccount()) {
      setHtml(listEl, emptyState({ iconName: 'user', title: 'Sign in to see your friends' }));
      return;
    }
    if (!loaded && tab !== 'groups') {
      setHtml(listEl, html`<div class="small muted" style="padding:12px">${error ? 'Friends are unavailable right now.' : 'Loading friends…'}</div>`);
      return;
    }
    if (tab === 'friends') {
      setHtml(
        listEl,
        friends.length
          ? html`${friends.map((f) => {
              const unread = store.state.unread.get(f.uuid) ?? 0;
              return html`
                <button class="friend-row ${f.uuid === selected ? 'is-on' : ''} ${f.online ? '' : 'is-offline'}" data-select="${f.uuid}">
                  <span class="friend-head">${playerHead({ uuid: f.uuid, username: friendName(f) }, 32)}<i class="friend-dot ${f.online ? 'on' : ''}"></i></span>
                  <span class="grow" style="min-width:0">
                    <b class="truncate">${friendName(f)}</b>
                    <small class="truncate ${f.online ? (onServer(f) ? 'is-join' : 'is-online') : ''}">${friendStatus(f)}</small>
                  </span>
                  ${unread ? html`<span class="badge badge-critical">${unread}</span>` : ''}
                </button>`;
            })}`
          : html`<div class="small muted" style="padding:12px">No friends yet. Add someone by their Minecraft name: they accept in Orbit Client or here.</div>`,
      );
    } else if (tab === 'groups') {
      const { list, loaded: groupsLoaded } = store.state.groups;
      setHtml(
        listEl,
        html`
          <button class="btn btn-primary friends-new-group" data-new-group>${icon('users', 'icon-sm')} New group</button>
          ${!groupsLoaded
            ? html`<div class="small muted" style="padding:12px">Loading groups…</div>`
            : list.length
              ? list.map((g) => {
                  const unread = groupUnread(g);
                  const others = g.members.filter((m) => !isMine(m.uuid));
                  return html`
                    <button class="friend-row ${g.id === selectedGroup ? 'is-on' : ''}" data-select-group="${g.id}">
                      <span class="group-heads">${others.slice(0, 2).map((m) => playerHead({ uuid: m.uuid, username: friendName(m) }, 22))}</span>
                      <span class="grow" style="min-width:0">
                        <b class="truncate">${g.name}</b>
                        <small class="truncate">${g.members.length} ${g.members.length === 1 ? 'person' : 'people'}</small>
                      </span>
                      ${unread ? html`<span class="badge badge-critical">${unread}</span>` : ''}
                    </button>`;
                })
              : html`<div class="small muted" style="padding:12px">No groups yet. Make one to text and call a few friends at once.</div>`}`,
      );
    } else if (tab === 'requests') {
      setHtml(
        listEl,
        html`
          <div class="friends-section">Incoming</div>
          ${incoming.length
            ? incoming.map((p) => person(p, html`
                <button class="btn btn-sm btn-primary" data-accept="${p.uuid}">${icon('check', 'icon-sm')} Accept</button>
                <button class="btn btn-sm btn-ghost" data-decline="${p.uuid}" title="Decline">${icon('x', 'icon-sm')}</button>`))
            : html`<div class="small muted friends-none">No requests.</div>`}
          <div class="friends-section">Sent</div>
          ${outgoing.length
            ? outgoing.map((p) => person(p, html`<button class="btn btn-sm btn-ghost" data-cancel="${p.uuid}">Cancel</button>`))
            : html`<div class="small muted friends-none">No pending requests.</div>`}`,
      );
    } else {
      setHtml(
        listEl,
        blocked.length
          ? html`${blocked.map((p) => person(p, html`<button class="btn btn-sm btn-outline" data-unblock="${p.uuid}">Unblock</button>`))}`
          : html`<div class="small muted" style="padding:12px">Nobody blocked. Blocked players can't add or message you.</div>`,
      );
    }
  };

  let renderedChat = null;
  const drawGroupChat = (group) => {
    setOpenChat(null);
    setOpenGroup(group.id);
    const messages = store.state.groupChats.get(group.id) ?? [];
    const draft = chatEl.querySelector('[data-text]')?.value ?? '';
    const list = chatEl.querySelector('[data-messages]');
    const atBottom = !list || list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    const others = group.members.filter((m) => !isMine(m.uuid));
    const inThisCall = others.length > 0 && others.every((m) => inCall(m.uuid) || ringing(m.uuid));
    const nameOf = (uuid) => friendName(group.members.find((m) => m.uuid === uuid) ?? { uuid, name: '' });
    let lastFrom = '';
    setHtml(
      chatEl,
      html`
        <div class="friends-chat-head">
          <button class="btn btn-outline friends-back" data-back-friends aria-label="Back to groups">${icon('chevron-left')} Back</button>
          <span class="group-heads is-big">${others.slice(0, 3).map((m) => playerHead({ uuid: m.uuid, username: friendName(m) }, 26))}</span>
          <div class="grow" style="min-width:0">
            <h2 class="truncate">${group.name}</h2>
            <small class="truncate muted">${group.members.map((m) => (isMine(m.uuid) ? 'You' : friendName(m))).join(', ')}</small>
          </div>
          ${inThisCall
            ? html`<button class="btn btn-sm btn-outline" disabled>${icon('phone', 'icon-sm')} In call</button>`
            : html`<button class="btn btn-sm btn-primary" data-group-call ${others.length ? '' : 'disabled'} title="Party Chat (beta): everyone in the group rings">${icon('phone', 'icon-sm')} ${store.state.party?.party ? 'Invite to call' : 'Call group'}</button>`}
          <button class="btn btn-sm btn-outline" data-group-add ${group.members.length >= MAX_GROUP ? 'disabled' : ''} title="Add a friend">${icon('user-plus', 'icon-sm')} Add</button>
          <button class="btn btn-sm btn-outline btn-icon" data-group-more aria-label="More for ${group.name}" title="More">${icon('more')}</button>
        </div>
        <div class="friends-messages" data-messages>
          ${messages.length
            ? messages.map((m) => {
                if (!m.from) {
                  lastFrom = '';
                  return html`<div class="group-note">${m.text}</div>`;
                }
                const mine = isMine(m.from);
                const showName = !mine && m.from !== lastFrom;
                lastFrom = m.from;
                return html`<div class="bubble ${mine ? 'mine' : ''}">${showName && html`<b class="bubble-name">${nameOf(m.from)}</b>`}${messageBody(m.text)}<small>${time(m.at)}</small></div>`;
              })
            : html`<div class="small muted friends-hello">Say hi to ${group.name}!</div>`}
        </div>
        <form class="friends-send" data-send>
          <input class="input" data-text maxlength="500" aria-label="Message ${group.name}" placeholder="Message ${group.name}" autocomplete="off">
          <button class="btn btn-outline friends-gif" type="button" data-gif-open title="Send a GIF" aria-label="Send a GIF">GIF</button>
          <button class="btn btn-primary" type="submit">Send</button>
        </form>`,
    );
    showGifs(chatEl);
    const input = chatEl.querySelector('[data-text]');
    input.value = draft;
    if (renderedChat !== group.id || document.activeElement === document.body) input.focus();
    const newList = chatEl.querySelector('[data-messages]');
    if (atBottom || renderedChat !== group.id) newList.scrollTop = newList.scrollHeight;
    renderedChat = group.id;
  };

  const drawChat = () => {
    const group = tab === 'groups' ? store.state.groups.list.find((g) => g.id === selectedGroup) : null;
    if (group) {
      root.classList.add('friends-chat-open');
      return drawGroupChat(group);
    }
    setOpenGroup(null);
    const friend = tab === 'friends' ? store.state.social.friends.find((f) => f.uuid === selected) : null;
    root.classList.toggle('friends-chat-open', !!friend);
    setOpenChat(friend?.uuid ?? null);
    if (!friend) {
      renderedChat = null;
      setHtml(chatEl, emptyState({
        iconName: tab === 'groups' ? 'users' : 'user',
        title: tab === 'friends' ? 'Pick a friend to chat' : tab === 'groups' ? 'Pick a group' : tab === 'requests' ? 'Friend requests' : 'Blocked players',
        description: tab === 'friends'
          ? 'Messages are shared with Orbit Client and kept on every device you sign in on.'
          : tab === 'groups' ? 'Groups (beta) are up to 8 friends who text together and can be called all at once.'
          : tab === 'requests' ? 'Requests reach players the next time they open Orbit Client or the launcher.'
          : "Blocked players can't send you requests or messages.",
      }));
      return;
    }
    const messages = store.state.chats.get(friend.uuid) ?? [];
    const me = (activeAccount()?.uuid ?? '').replace(/-/g, '');
    const join = joinState(messages, (m) => m.from.replace(/-/g, '') === me);
    const draft = chatEl.querySelector('[data-text]')?.value ?? '';
    const list = chatEl.querySelector('[data-messages]');
    const atBottom = !list || list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    setHtml(
      chatEl,
      html`
        <div class="friends-chat-head">
          <button class="btn btn-outline friends-back" data-back-friends aria-label="Back to friends">${icon('chevron-left')} Back</button>
          <span class="friend-head">${playerHead({ uuid: friend.uuid, username: friendName(friend) }, 36)}<i class="friend-dot ${friend.online ? 'on' : ''}"></i></span>
          <div class="grow" style="min-width:0">
            <h2 class="truncate">${friendName(friend)}</h2>
            <small class="truncate ${friend.online ? (onServer(friend) ? 'is-join' : 'is-online') : 'muted'}">${friendStatus(friend)}</small>
          </div>
          ${partySupported() && (inCall(friend.uuid)
            ? html`<button class="btn btn-sm btn-outline" disabled>${icon('phone', 'icon-sm')} In call</button>`
            : ringing(friend.uuid)
              ? html`<button class="btn btn-sm btn-outline" disabled>${icon('phone', 'icon-sm')} Ringing</button>`
              : html`<button class="btn btn-sm btn-primary" data-call title="Party Chat (beta): talk on any server">${icon('phone', 'icon-sm')} ${store.state.party?.party ? 'Invite to call' : 'Call'}</button>`)}
          ${joinable(friend) && html`<button class="btn btn-sm btn-primary" data-join title="Launch Orbit Client into ${friendStatus(friend).replace('Playing on ', '')}">${icon('play', 'icon-sm')} Join</button>`}
          ${askable(friend) && (join === 'waiting'
            ? html`<button class="btn btn-sm btn-outline" disabled title="Waiting for ${friendName(friend)} to answer">${icon('play', 'icon-sm')} Asked</button>`
            : html`<button class="btn btn-sm btn-primary" data-ask-join title="Ask ${friendName(friend)} to let you join their server">${icon('play', 'icon-sm')} Ask to join</button>`)}
          <button class="btn btn-sm btn-outline" data-remove>Remove</button>
          <button class="btn btn-sm btn-danger" data-block>Block</button>
        </div>
        <div class="friends-messages" data-messages>
          ${messages.length
            ? messages.map((m) => {
                const mine = m.from.replace(/-/g, '') === me;
                // Ask to join's messages read as what they mean (the address in a yes is never shown).
                const joinText = describeJoin(m.text, mine);
                const body = joinText ? html`<span class="bubble-join">${icon('play', 'icon-sm')} ${joinText}</span>` : messageBody(m.text);
                return html`<div class="bubble ${mine ? 'mine' : ''}">${body}<small>${time(m.time)}</small></div>`;
              })
            : html`<div class="small muted friends-hello">Say hi to ${friendName(friend)}!</div>`}
        </div>
        ${join === 'asked' && html`
          <div class="join-answer">
            <span class="grow truncate"><b>${friendName(friend)}</b> wants to join you</span>
            <button class="btn btn-sm btn-outline" data-join-decline>Not now</button>
            <button class="btn btn-sm btn-primary" data-join-accept title="Sends ${friendName(friend)} the server you're on">Let in</button>
          </div>`}
        ${join?.invite && html`
          <div class="join-answer">
            <span class="grow truncate"><b>${friendName(friend)}</b> said yes: join their server</span>
            <button class="btn btn-sm btn-primary" data-join-invite>${icon('play', 'icon-sm')} Join</button>
          </div>`}
        <form class="friends-send" data-send>
          <input class="input" data-text maxlength="256" aria-label="Message ${friendName(friend)}" placeholder="Message ${friendName(friend)}" autocomplete="off">
          ${partySupported() && html`<button class="btn btn-outline friends-gif" type="button" data-gif-open title="Send a GIF" aria-label="Send a GIF">GIF</button>`}
          <button class="btn btn-primary" type="submit">Send</button>
        </form>`,
    );
    showGifs(chatEl);
    const input = chatEl.querySelector('[data-text]');
    input.value = draft;
    if (renderedChat !== friend.uuid || document.activeElement === document.body) input.focus();
    const newList = chatEl.querySelector('[data-messages]');
    if (atBottom || renderedChat !== friend.uuid) newList.scrollTop = newList.scrollHeight;
    renderedChat = friend.uuid;
  };

  // The chat keeps its input focused and its draft across redraws; only redraw it when its data changes.
  let chatKey = '';
  const drawChatIfChanged = () => {
    const friend = store.state.social.friends.find((f) => f.uuid === selected);
    const call = selected ? [inCall(selected), ringing(selected), !!store.state.party?.party] : null;
    const group = tab === 'groups' ? store.state.groups.list.find((g) => g.id === selectedGroup) : null;
    const groupCall = group ? group.members.map((m) => [inCall(m.uuid), ringing(m.uuid)]).concat(!!store.state.party?.party) : null;
    const groupChat = group ? store.state.groupChats.get(group.id) ?? [] : [];
    const key = JSON.stringify([tab, selected, friend, (store.state.chats.get(selected) ?? []).length, (store.state.chats.get(selected) ?? []).at(-1)?.id, call,
      selectedGroup, group, groupChat.length, groupChat.at(-1)?.id, groupCall]);
    if (key === chatKey) return;
    chatKey = key;
    drawChat();
  };

  const draw = () => {
    drawTabs();
    drawList();
    drawChatIfChanged();
  };

  root.addEventListener('click', async (event) => {
    const t = event.target;
    if (t.closest('[data-gif-open]')) {
      const button = t.closest('[data-gif-open]');
      if (closeGifPicker()) return;
      openGifPicker(button, (gif) => sendText(gifText(gif)));
      return;
    }
    if (t.closest('[data-back-friends]') && tab === 'groups') {
      const previous = selectedGroup;
      selectedGroup = null;
      prefs.set('friends.group', null);
      draw();
      listEl.scrollTop = listScroll;
      [...listEl.querySelectorAll('[data-select-group]')].find((row) => row.dataset.selectGroup === previous)?.focus({ preventScroll: true });
      return;
    }
    if (t.closest('[data-back-friends]')) {
      const previous = selected;
      selected = null;
      prefs.set('friends.chat', null);
      draw();
      listEl.scrollTop = listScroll;
      [...listEl.querySelectorAll('[data-select]')].find(row => row.dataset.select === previous)?.focus({ preventScroll: true });
      return;
    }
    const tabBtn = t.closest('[data-tab]');
    if (tabBtn) {
      tab = tabBtn.dataset.tab;
      prefs.set('friends.tab', tab);
      return draw();
    }
    const uuidOf = (attr) => t.closest(`[${attr}]`)?.getAttribute(attr);
    let uuid;
    if ((uuid = uuidOf('data-accept'))) return friendAction(() => api.social.accept(uuid), 'Friend request accepted');
    if ((uuid = uuidOf('data-decline'))) return friendAction(() => api.social.remove(uuid), 'Request declined');
    if ((uuid = uuidOf('data-cancel'))) return friendAction(() => api.social.remove(uuid), 'Request cancelled');
    if ((uuid = uuidOf('data-unblock'))) return friendAction(() => api.social.block(uuid, false), 'Unblocked');
    if (t.closest('[data-new-group]')) return newGroup();
    const groupRow = t.closest('[data-select-group]');
    if (groupRow) {
      listScroll = listEl.scrollTop;
      selectedGroup = groupRow.dataset.selectGroup;
      prefs.set('friends.group', selectedGroup);
      return draw();
    }
    const group = tab === 'groups' ? store.state.groups.list.find((g) => g.id === selectedGroup) : null;
    if (group && t.closest('[data-group-call]')) return callGroup(group);
    if (group && t.closest('[data-group-add]')) return addToGroup(group, t.closest('[data-group-add]'));
    if (group && t.closest('[data-group-more]')) return groupMenu(group, t.closest('[data-group-more]'));
    const friend = store.state.social.friends.find((f) => f.uuid === selected);
    if (t.closest('[data-call]') && friend) return callFriend(friend);
    if (t.closest('[data-join]') && friend && joinable(friend)) return playOrbitClient({ type: 'multiplayer', address: friend.server });
    if (t.closest('[data-ask-join]') && friend) return friendAction(() => api.social.message(friend.uuid, ASK), `Asked ${friendName(friend)} to join`);
    if (t.closest('[data-join-decline]') && friend) return friendAction(() => api.social.message(friend.uuid, DECLINE), `Told ${friendName(friend)} not right now`);
    if (t.closest('[data-join-accept]') && friend) return letIn(friend);
    if (t.closest('[data-join-invite]') && friend) {
      const me = (activeAccount()?.uuid ?? '').replace(/-/g, '');
      const join = joinState(store.state.chats.get(friend.uuid) ?? [], (m) => m.from.replace(/-/g, '') === me);
      if (join?.invite) return playOrbitClient({ type: 'multiplayer', address: join.invite });
      return toast('That invite ran out: ask again', { kind: 'warn' });
    }
    if (t.closest('[data-remove]') && friend) {
      const ok = await confirmDialog({ title: `Remove ${friendName(friend)}?`, message: 'You can add each other again later.', confirmLabel: 'Remove', danger: true });
      if (ok) friendAction(() => api.social.remove(friend.uuid), `Removed ${friendName(friend)}`);
      return;
    }
    if (t.closest('[data-block]') && friend) {
      const ok = await confirmDialog({
        title: `Block ${friendName(friend)}?`,
        message: "This removes them from your friends. They can't send you requests or messages until you unblock them.",
        confirmLabel: 'Block',
        danger: true,
      });
      if (ok) friendAction(() => api.social.block(friend.uuid, true), `Blocked ${friendName(friend)}`);
      return;
    }
    const row = t.closest('button.friend-row[data-select]');
    if (row) {
      listScroll = listEl.scrollTop;
      selected = row.dataset.select;
      prefs.set('friends.chat', selected);
      draw();
    }
  });

  root.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (event.target.matches('[data-add]')) {
      const name = nameInput.value.trim();
      if (!/^[A-Za-z0-9_]{1,16}$/.test(name)) return nameInput.focus();
      if (await friendAction(() => api.social.request(name), `Friend request sent to ${name}`)) nameInput.value = '';
    } else if (event.target.matches('[data-send]')) {
      const input = event.target.querySelector('[data-text]');
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      const sent = await sendText(text);
      if (!sent && !input.value) input.value = text;
    }
  });

  /** Ask to join, yes: sends the friend the server your game is on (only them, and only now). */
  const letIn = async (friend) => {
    let address = null;
    try {
      address = await api.party.gameServer();
    } catch {
      address = null;
    }
    if (!address) return toast('Join a server first, then let them in', { kind: 'warn' });
    if (!ADDRESS.test(address)) return toast("This server's address can't be shared", { kind: 'warn' });
    return friendAction(() => api.social.message(friend.uuid, `[join-invite:${address}]`), `Sent ${friendName(friend)} your server`);
  };

  /** Sends to the open chat: the friend's or the group's. */
  const sendText = (text) => {
    const group = tab === 'groups' ? store.state.groups.list.find((g) => g.id === selectedGroup) : null;
    if (group) return sendToGroup(group, text);
    if (!selected || tab !== 'friends') return Promise.resolve(false);
    return friendAction(() => api.social.message(selected, text));
  };

  const newGroup = () => {
    const friends = store.state.social.friends;
    const modal = openModal({
      title: 'New group',
      description: `Up to ${MAX_GROUP} people. Everyone can text, add their friends and call the whole group.`,
      size: 'sm',
      body: html`
        <label class="field">
          <span>Name</span>
          <input class="input" data-group-name maxlength="32" placeholder="The crew" spellcheck="false">
        </label>
        <div class="field"><span>Friends</span></div>
        <div class="group-pick">
          ${friends.length
            ? friends.map((f) => html`
                <label class="group-pick-row">
                  <input type="checkbox" value="${f.uuid}">
                  <span class="friend-head">${playerHead({ uuid: f.uuid, username: friendName(f) }, 26)}</span>
                  <span class="truncate">${friendName(f)}</span>
                </label>`)
            : html`<div class="small muted">Add some friends first.</div>`}
        </div>`,
      footer: html`
        <button class="btn btn-ghost" data-close>Cancel</button>
        <button class="btn btn-primary" data-confirm>${icon('users', 'icon-sm')} Make group</button>`,
    });
    const name = modal.body.querySelector('[data-group-name]');
    const boxes = [...modal.body.querySelectorAll('input[type=checkbox]')];
    const limit = () => {
      const full = boxes.filter((b) => b.checked).length >= MAX_GROUP - 1;
      for (const b of boxes) b.disabled = full && !b.checked;
    };
    boxes.forEach((b) => b.addEventListener('change', limit));
    name.focus();
    modal.foot.querySelector('[data-confirm]').addEventListener('click', async (event) => {
      const title = name.value.trim();
      if (!title) return name.focus();
      event.currentTarget.disabled = true;
      const result = await groupAction(() => api.groups.create(title, boxes.filter((b) => b.checked).map((b) => b.value)), `Made ${title}`);
      if (!result) {
        event.currentTarget.disabled = false;
        return;
      }
      modal.close();
      selectedGroup = result.group?.id ?? selectedGroup;
      prefs.set('friends.group', selectedGroup);
      draw();
    });
  };

  const addToGroup = (group, anchor) => {
    const options = store.state.social.friends.filter((f) => !group.members.some((m) => m.uuid === f.uuid));
    if (!options.length) return toast('All your friends are in this group already', { kind: 'info' });
    showMenu(anchor, options.map((f) => ({
      label: friendName(f),
      leading: String(playerHead({ uuid: f.uuid, username: friendName(f) }, 20)),
      onSelect: () => groupAction(() => api.groups.add(group.id, f.uuid), `Added ${friendName(f)}`),
    })), { align: 'end' });
  };

  const groupMenu = (group, anchor) => {
    const owner = isMine(group.owner);
    const others = group.members.filter((m) => !isMine(m.uuid));
    showMenu(anchor, [
      { label: 'Rename group', icon: 'pencil', onSelect: async () => {
        const name = await promptDialog({ title: 'Rename group', label: 'Name', value: group.name, confirmLabel: 'Rename' });
        if (name) groupAction(() => api.groups.rename(group.id, name));
      } },
      ...(owner && others.length ? [{ separator: true }, { header: 'Remove from group' }, ...others.map((m) => ({
        label: friendName(m),
        icon: 'x',
        onSelect: async () => {
          const ok = await confirmDialog({ title: `Remove ${friendName(m)}?`, message: `They stop getting ${group.name}'s messages and calls.`, confirmLabel: 'Remove', danger: true });
          if (ok) groupAction(() => api.groups.remove(group.id, m.uuid), `Removed ${friendName(m)}`);
        },
      }))] : []),
      { separator: true },
      { label: 'Leave group', icon: 'log-out', danger: true, onSelect: async () => {
        const ok = await confirmDialog({ title: `Leave ${group.name}?`, message: 'Someone in the group can add you again later.', confirmLabel: 'Leave', danger: true });
        if (!ok) return;
        const me = activeAccount()?.uuid ?? '';
        const self = group.members.find((m) => isMine(m.uuid))?.uuid ?? me;
        if (await groupAction(() => api.groups.remove(group.id, self), `You left ${group.name}`)) {
          selectedGroup = null;
          prefs.set('friends.group', null);
          draw();
        }
      } },
    ], { align: 'end' });
  };

  setFast(true);
  refreshFriends();
  refreshGroups();
  draw();
  const off = store.on(['social', 'chats', 'unread', 'accounts', 'party', 'groups', 'groupChats'], draw);
  return () => {
    off();
    setFast(false);
    setOpenChat(null);
    setOpenGroup(null);
    closeGifPicker();
  };
}
