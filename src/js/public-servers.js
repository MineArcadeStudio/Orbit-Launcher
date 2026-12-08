// Well-known public servers: the only ones named to friends and on Discord. Any other server (a friend's own,
// a bare IP, a LAN game) shows as "a server", and friends ask to join instead of joining.
// The same list is in src-tauri/src/core/discord.rs and Orbit Client's PublicServers: change all three.
export const PUBLIC_SERVERS = [
  'hypixel.net', 'minemen.club', 'cubecraft.net', 'wynncraft.com', '2b2t.org', 'mineplex.com', 'manacube.com',
  'pika-network.net', 'jartexnetwork.com', 'blocksmc.com', 'minehut.com', 'minehut.gg', 'mccentral.org',
  'purpleprison.org', 'lemoncloud.net', 'herobrine.org', 'oplegends.com', 'extremecraft.net', 'earthmc.net',
  'mineclub.com', 'hoplite.gg', 'universocraft.com', 'gommehd.net', 'invadedlands.net', 'munchymc.com',
  'minearcade.org',
];

/** The host to show for a server address (no port), when it's a well-known public server; else null. */
export function shownServer(address) {
  if (!address) return null;
  let host = String(address).trim().toLowerCase();
  if (host.startsWith('[')) return null;
  host = host.replace(/:\d+$/, '').replace(/\.$/, '');
  return PUBLIC_SERVERS.some((k) => host === k || host.endsWith(`.${k}`)) ? host : null;
}
