# Changelog

What changed in each Orbit Launcher release. The release build copies the section for its
version onto the GitHub release page (and the Discord announcement), so write it for players:
what they will notice, then what was fixed. A release without a section here does not build.

## v0.6.11

**Party Chat: voice calls with your Orbit friends on any server, plus groups, GIFs, Ask to join and a new installer.**

Everything from the 0.6.11 betas, now for everyone. Party Chat is still marked Beta and works on Windows for now.

- **Party Chat.** Call a friend from the Friends page and talk while you play, even on different servers or
  while one of you is still in the launcher. Up to 8 people per call. Incoming calls ring (in the game too, if
  it's open) with Answer and Decline, and the call card shows who's talking, with mute and deafen. Voice is
  encrypted, and players you've blocked can't call you or join your call.
- **Calls follow you into the game.** Starting Minecraft keeps the call going in the launcher; once Orbit
  Client is up, move it there (Y in game, Move call here in Friends, or Move to Minecraft on the call card).
  Close the game and the call comes back to the launcher.
- **Groups** (Friends > Groups): up to 8 friends who text together and can all be called at once.
- **GIFs in chats**, family-friendly (G-rated) only. They play in Orbit Client's chat too.
- **Voice chat settings** (Settings > Voice chat): pick your microphone and speakers, and turn on noise
  suppression. It uses RNNoise, an AI denoiser that keeps your voice and takes out fans, typing, hum and
  traffic (about 28 dB of background noise between words in our tests). It runs on your PC.
- **Your server stays private.** Friends and Discord only name well-known public servers like Hypixel; any
  other server shows as "Playing on a server" and its address is never shown.
- **Ask to join.** For a friend on a server that isn't shown, Join becomes Ask to join. They choose Let in or
  Not now, and if they let you in you get a Join button for 15 minutes, without ever seeing the address.
- **New installer and updater (Windows).** `Orbit-Launcher-Setup.exe` installs Orbit with an animated
  landscape and progress ring, and from the next update on, updates install the same way and reopen the
  launcher by themselves.
- **Discord.** Discord now recognises Minecraft started from Orbit, so it shows as Playing Minecraft and
  Discord's clipping can record it. Rich Presence follows where you really are (a server, singleplayer, Realms
  or the menus) instead of sometimes showing a server you left long ago.
- In Minecraft, all of this needs Orbit Client 1.1.12, which the launcher installs by itself.

## v0.6.11-beta.7

**Beta: AI noise suppression in Party Chat (RNNoise).**

- Party Chat's noise suppression is now RNNoise, the AI denoiser used by Crispy: a small neural network that
  keeps your voice and takes out fans, typing, hum and traffic. In our tests it removes about 28 dB of background
  noise between words, and your voice keeps its level. It replaces the web view's own suppression.
- Turn it on or off in Settings > Voice chat, as before. It runs on your PC, adds 10 ms of delay and nothing is
  sent anywhere else.

## v0.6.11-beta.6

**Beta: Ask to join, and your server stays private.**

- **Friends only see well-known public servers.** On Hypixel, CubeCraft, Wynncraft and other big public
  servers your friends still see "Playing on hypixel.net" and can Join. Any other server (your own SMP, an
  IP address, a LAN game) now shows as "Playing on a server", and its address is never shown.
- **Ask to join.** For a friend on a server that isn't shown, the Join button is now Ask to join. They get
  a notification and choose Let in or Not now in your chat. If they let you in, a Join button appears for
  15 minutes; the address goes only to you and isn't shown. Let in works when your game is on a server.
  Works the same in Orbit Client (1.1.12-beta.5).
- Fixed: Discord Rich Presence could show you on a server you had left long ago (the server the instance
  joins on start). It now follows the game: the server you're on, a singleplayer world, Realms, or the
  menus, and changes when you move. Leaving a server shows straight away with Orbit Client in the instance.
- Discord also only names well-known public servers now; any other server shows as "On a server".

## v0.6.11-beta.5

**Beta: choose your microphone and speakers for Party Chat.**

- **Voice chat settings.** Settings has a new Voice chat page: pick the microphone and speakers Party Chat
  uses instead of Windows' default. A change works straight away, also during a call, and the ringtone
  plays on the speakers you pick.
- **Noise suppression** can be turned on or off there (on by default). It takes background noise like
  fans and typing out of your microphone.
- In Minecraft, Orbit Client has the same settings in the Party Chat mod, with its own noise suppression.

## v0.6.11-beta.4

**Beta: Discord recognises Minecraft started from Orbit.**

- **Discord clips work.** Discord now sees the game when you start it from Orbit Launcher, so it shows
  as Playing Minecraft and Discord's clipping can record it, without adding it by hand under Registered Games.
- Fixed a wrong tip in the installer: Orbit Client covers Minecraft 1.15 to the newest version.

## v0.6.11-beta.3

**Beta: a new animated installer and updater.**

- **New installer.** Download `Orbit-Launcher-Setup.exe` and you get Orbit Setup: the launcher's
  landscape and orbiting star, animated from start to finish. Pick whether you want a desktop shortcut and
  whether to open the launcher when it's done, then watch the progress ring fill. It still installs just
  for you (no admin), in the same place as before, and finds an install you already have.
- **New updater**, from the next update on. Updating shows a full-screen update screen with download progress. Orbit Setup
  then installs the update in the same style and opens the launcher again by itself. No more plain
  installer window.
- Uninstalling works as before, from Windows Settings > Apps.

## v0.6.11-beta.2

**Beta: groups, GIFs, a ringtone, and calls that stay with you when you start a game.**

- **Calls stay in the launcher when you start a game.** Before, starting Minecraft cut you off until the game
  loaded. Now the call keeps going in the launcher. Once the game is up you can move it there: press the
  answer key (Y) in game, use Move call here in the Friends screen, or use Move to Minecraft on the call
  card. Move here brings it back to the launcher, and if you close the game with the call, it comes back
  to the launcher by itself.
- **Groups** (Friends > Groups): put up to 8 friends in a group to text together and call everyone at
  once. Anyone in a group can add their friends or rename it. The person who made it can remove people,
  and anyone can leave.
- **GIFs in chats**: the GIF button next to Send lets you search for GIFs and send them to a friend or a
  group. Only family-friendly (G-rated) GIFs are shown, and they play in Orbit Client's chat too.
- **Ringtone**: incoming calls now ring until you answer or decline. If a game with Orbit Client is open,
  the game rings instead.
- Fixed: in-game calls are now voice activated by default, like the launcher, so friends hear you without
  holding a key. You can switch back to Push to Talk in the Party Chat mod's settings.

## v0.6.11-beta.1

**Beta: Party Chat, voice calls with your Orbit friends on any server.**

This is a beta build for testers: it has everything in 0.6.10, plus the new features below. Turn off
Settings > Beta & help > Be a beta tester to go back to the stable release. If something goes wrong, use
Get logs there and send the zip in your report.

- **Party Chat**: call a friend from the Friends page and talk while you play, even when you're on
  different servers or one of you is still in the launcher. Up to 8 people in a call: call more friends to
  invite them.
- Incoming calls ring in the launcher with Answer and Decline. The call card shows who's in the call and
  who's talking, with mute and deafen, and how long the call has been going.
- When you start a game with Orbit Client, the game takes the call over and the launcher goes quiet, so
  you're never in the call twice.
- Voice is encrypted between you and Party Chat's server, and players you've blocked can't call you or join
  your call.
- Windows only for now.

## v0.6.10

**Become a beta tester, send your logs in one click, and instance folders with real names.**

- **Be a beta tester** (Settings > Beta & help): get new features early, like Party Chat voice calls, in
  beta builds of Orbit Launcher and Orbit Client. Betas can have bugs. Turn it off any time to go back to
  the stable release.
- **Get logs**: when something goes wrong, one click saves a zip to your Downloads with the launcher's logs
  and the game's logs and crash reports, ready to drag into your report on Discord. Passwords and sign-in
  tokens are taken out first. It's in Settings > Beta & help, in each instance's menu, and on the message
  you see when the game crashes.
- **Instance folders are named after the instance**: `Fabulously-Optimized` instead of `2ea0356805`. Your
  existing instances are renamed once when the launcher starts (an instance whose game is running keeps
  its folder until next time), and renaming an instance renames its folder too.
- **Game settings sync**: one set of Minecraft settings (video, sound, controls, key bindings and more) for
  every instance, like the Modrinth App. Turn it on in Settings > Game settings.
- **Advent calendar**: doors open on the right day wherever you live. A door that's already open somewhere
  else in the world says so, and so does one that's on its last chance.
- Security updates for the parts the launcher is built on.

## v0.6.9

**CurseForge modpacks install even when some of their mods can't be downloaded.**

- Before, one mod that couldn't be downloaded stopped the whole pack from installing. That happens when
  a mod's author turns off downloads in other launchers, or a file was removed from CurseForge. Those
  mods are now left out and the rest of the pack installs.
- A message names the mods that were left out and stays until you close it. **Copy list** copies each
  one with its CurseForge page, so you can download them yourself.
- Works for packs from Discover and for CurseForge `.zip` files you import.

## v0.6.8

**Fixed: Orbit Launcher couldn't be installed on a Mac.**

- macOS showed the app as "damaged" and wouldn't open it: the app is now signed, so macOS opens it.
  The first time, it asks you to confirm in System Settings > Privacy & Security ("Open Anyway").
- It now runs on Intel Macs too, not only Apple Silicon: there's one app for both.

## v0.6.7

- **Automatic FPS boost.** When you start an instance, the launcher adds the free mods that make Minecraft
  run much faster: Sodium (or Embeddium on Forge), Lithium, FerriteCore, ModernFix, Entity Culling,
  More Culling, ImmediatelyFast and Dynamic FPS. Only versions made for that exact Minecraft version and
  loader are used, so it works from old versions to the newest on Fabric, Quilt, Forge and NeoForge.
  Modpacks and instances that already have their own performance mods (Sodium, OptiFine and the like) are
  left exactly as they are, and a mod you delete is never added back. Turn it off in Settings > General.
- **Uses your fast graphics card.** On laptops with two graphics cards, Minecraft now runs on the
  high-performance one instead of the power-saving one.
- **Borderless fullscreen** for Minecraft (Settings > General): fills the screen, and Alt+Tab switches away instantly.
- **Java tuned for games:** memory clean-up that causes fewer stutters.
- **Security fix:** a hostile server can no longer crash the game through a bug in Java 17, 21 and 25
  on newer Intel and AMD processors (CVE-2026-114938). Java 8 isn't affected.
- **Safer downloads:** mods from Modrinth are only downloaded from Modrinth's own servers and must match
  Modrinth's SHA-512 checksum. The zip and SQLite libraries are updated with their security fixes, and links
  in the Microsoft sign-in window open in your browser.
- **Christmas advent calendar** on the Play page: open a door each day from December 1st to 24th to
  claim that day's limited-edition Orbit Client cosmetic (Orbit Client 1.1.8 or newer). Each door can
  only be opened on its own day. In November it counts down to the first door.
- **Orbit Updates:** a new tab with every Orbit announcement and the launcher and Orbit Client release
  notes, each opening in full inside the launcher.
- **First-time setup** for new players: pick your look, bring your instances over from Prism Launcher,
  the Modrinth App, CurseForge or the Minecraft Launcher, and sign in.
- **A new look:** an animated splash screen, frosted glass on every panel, smoother page changes and
  loading animations, and snowfall with pixel-art ice spikes in December. An Animations setting turns the
  motion off.
- **Easier Microsoft sign-in.** Signing in now opens Microsoft's own sign-in page in a launcher window.
  It closes by itself once you're signed in, and there's no code to type in anymore. Closing the
  window (or pressing Cancel) stops the sign-in.

## v0.6.6

**Security fix for friends. Please update.**

- **Fixed: someone on your network could log into Minecraft servers as you.** The friends feature
  signed in to Orbit's server over plain HTTP and signed whatever "challenge" it received with
  Mojang. Someone on the same Wi-Fi, or anyone who could fake the server, could hand over a real
  server's login value and join that server (for example Hypixel) under your name. The launcher now
  mixes a random number of its own into what it signs, so the value can't match any other server.
- **Friends now use HTTPS** (`orbit-social.minearcade.org`). Friend lists, messages and your friends
  sign-in can no longer be read or changed by anyone between you and the server.

## v0.6.5

**Orbit Launcher has a new home: [MineArcadeStudio/Orbit-Launcher](https://github.com/MineArcadeStudio/Orbit-Launcher).**

- Updates now come straight from the new repository. Older versions keep updating too:
  GitHub forwards the old address, so nothing needs reinstalling.
- Every link in the launcher points at the new place: Settings > Updates, the news on the
  home page, "All updates", and the "Get Orbit Launcher" button on your Discord profile.
- Orbit Client updates are checked at its new home, [MineArcadeStudio/OrbitClient](https://github.com/MineArcadeStudio/OrbitClient).

## v0.6.4

- Discord Rich Presence shows the new Orbit image on your profile while the launcher is open.

## v0.6.3

- Fixed: while a game was running, the top bar hid the instance's name and your account name
  and left a row of bare icons. Both names now stay, shortening with "…" when the window is
  narrow. The Online chip makes room first, and the tabs and window buttons never shrink.

## v0.6.2

- **Orbit Client updates itself.** While the launcher is open it checks for a new Orbit Client
  at startup, every 30 minutes and when your connection comes back, and puts the newest jar in
  every instance that has it. Running instances are left until they close, and a jar you
  removed or turned off stays that way.

## v0.6.1

- Minecraft 1.13.2 and older install with Legacy Fabric, so Orbit Client's cosmetics work there.
- Old instances with Orbit Client launch on Java 17, which it needs.
- Fabric API is no longer added where Orbit Client doesn't use it (the cosmetics-only versions).
- New **Performance mods** button on Fabric and Quilt instances (Content tab): Sodium, Lithium,
  FerriteCore, Entity Culling and ImmediatelyFast, only in versions made for the instance's
  Minecraft version.
- The Discord presence's "Join Discord" button opens the current invite.

## v0.6.0

- **New look:** the alpine glass design with the white twin-star logo, and Orbit news on the
  home page.
- Playing works more reliably: the exact Java 8 for old versions, Java on Windows ARM, the mod
  loader installed before launch, a real Reinstall, and fixes for memory and Quick Play settings.
- Clearer sign-in errors for Xbox and game-ownership problems, and honest install, account and
  settings states.
- Visual fixes: long pages stay inside their panel, the window buttons stay on screen, the
  running-game chip keeps Stop and Logs, better contrast in the light theme, and layouts that
  fit small windows.
