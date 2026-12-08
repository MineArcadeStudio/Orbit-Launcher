// Ask to join: for a friend on a server that isn't shown (see public-servers.js), you ask through your chat
// with them, and if they say yes their launcher (or game) sends the address to you alone. Sent as chat
// messages, like GIFs, the same way as in Orbit Client: "[join-ask]", then "[join-invite:address]" or
// "[join-decline]". The address is never shown, only a Join button.
export const ASK = '[join-ask]';
export const DECLINE = '[join-decline]';
const INVITE = /^\[join-invite:([A-Za-z0-9._:[\]-]{1,100})\]$/;
export const ADDRESS = /^[A-Za-z0-9._:[\]-]{1,100}$/;
/** How long an ask or an invite stays open. */
const OPEN_MS = 15 * 60_000;

export const isAsk = (text) => text.trim() === ASK;
export const isDecline = (text) => text.trim() === DECLINE;
export const inviteAddress = (text) => INVITE.exec(text.trim())?.[1] ?? null;
export const isJoinToken = (text) => isAsk(text) || isDecline(text) || inviteAddress(text) !== null;

/** What a join message says in the chat and in notifications; null when it's an ordinary message. */
export function describeJoin(text, mine) {
  if (isAsk(text)) return mine ? 'You asked to join' : 'Asked to join you';
  if (isDecline(text)) return mine ? 'You said not right now' : "Can't take you right now";
  if (inviteAddress(text) !== null) return mine ? 'You let them join' : 'Let you join their server';
  return null;
}

const lastJoin = (messages) => {
  for (let i = messages.length - 1; i >= 0; i--) if (isJoinToken(messages[i].text)) return messages[i];
  return null;
};
const recent = (m) => Date.now() - m.time < OPEN_MS;

/**
 * Where Ask to join stands in a chat (`isMine(message)` says who sent it): 'asked' (they asked you),
 * 'waiting' (you asked them), { invite: address } (they said yes) or null.
 */
export function joinState(messages, isMine) {
  const last = lastJoin(messages);
  if (!last || !recent(last)) return null;
  const mine = isMine(last);
  if (isAsk(last.text)) return mine ? 'waiting' : 'asked';
  const address = inviteAddress(last.text);
  if (address && !mine) return { invite: address };
  return null;
}
