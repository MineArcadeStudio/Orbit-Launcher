// Party Chat (beta): voice calls with Orbit friends wherever they're playing, up to 8 people.
// Calls go through Party Chat's server (party.minearcade.org, signed in with the friends server's token);
// the voice through its UDP relay (Rust side: core/party.rs).
// Here: polling the call, the floating call dock, and the audio. The microphone is Opus-encoded with
// WebCodecs and each frame handed to Rust to seal and send; frames from the party come back as
// `party-voice` events, are decoded with WebCodecs and played with Web Audio.
//
// The same account in Orbit Client is in the same call, but only one of the two does the audio: the server says
// which (voice.device). A call started here stays here when you launch a game; the game offers to take it, and
// the dock can move it either way. If the game with the call closes, the call comes back here by itself.
// Windows only for now.
import * as api from './api.js';
import { friendName } from './friends.js';
import { store, activeAccount } from './store.js';
import { errorText, listen } from './tauri.js';
import { $, html, icon, playerHead, setHtml, toast } from './ui.js';

export const MAX_PARTY = 8;
const IDLE_MS = 4000;
const ACTIVE_MS = 1000;
const SPEAKING_MS = 250;
const HANGOVER_MS = 300;
/** Voice activation threshold in dBFS (the browser's noise suppression does most of the work). */
const ACTIVATION_DB = -48;

export const partySupported = () => /Windows/i.test(navigator.userAgent);

/** Whether a party member is the signed-in account (the launcher keeps uuids without dashes, servers may not). */
const isMe = (uuid) => {
  const mine = activeAccount()?.uuid;
  return !!mine && !!uuid && mine.replace(/-/g, '').toLowerCase() === uuid.replace(/-/g, '').toLowerCase();
};

const blank = () => ({ party: null, invites: [], voice: null, gameHasCall: false, gameRunning: false, groups: {}, problem: '', moving: false });
store.state.party = blank();

let timer = null;
let polling = false;
let account = null;
let voiceKey = '';
/** When this call started, for the dock's timer. */
let callStarted = 0;
/** Which invite's Answer/Decline is waiting on the server, so the buttons show it. */
let answering = '';

export function startParty() {
  if (!partySupported()) return;
  ensureDock();
  listen('party-voice', onVoiceFrame);
  store.on(['party'], drawDock);
  schedule(1500);
}

function schedule(ms) {
  clearTimeout(timer);
  timer = setTimeout(poll, ms);
}

export const refreshParty = () => schedule(0);

async function poll() {
  if (polling) return;
  const me = activeAccount()?.uuid ?? null;
  if (me !== account) {
    account = me;
    await stopAudio();
    store.set('party', blank());
  }
  if (!me) return schedule(IDLE_MS);
  polling = true;
  try {
    const [state, gameRunning] = await Promise.all([api.party.poll(), api.party.gameRunning()]);
    if (account === me) await apply(state, gameRunning);
  } catch {
    // Keep the last state; the dock shows nothing new until the server answers again.
  } finally {
    polling = false;
    const busy = store.state.party.party || store.state.party.invites.length;
    schedule(busy ? ACTIVE_MS : IDLE_MS);
  }
}

async function apply(state, gameRunning) {
  const before = store.state.party;
  const invites = state.invites ?? [];
  // The ringtone plays while a call is waiting; a game with Orbit Client rings in the game instead.
  ringtone(invites.length > 0 && !gameRunning);
  if (before.party && !state.party) toast('The call ended', { kind: 'info', id: 'party-ended' });
  if (state.party?.id !== before.party?.id) callStarted = state.party ? Date.now() : 0;

  // Voice: the launcher does the audio when the server says the launcher has your side of the call. A server from
  // before devices sends none: then the launcher only steps aside for a running game, as it used to.
  const holder = state.voice?.device ?? 'legacy';
  const here = !!state.voice && (holder === 'launcher' || (holder === 'legacy' && !gameRunning));
  const key = here ? JSON.stringify({ ...state.voice, device: undefined }) : '';
  let problem = before.problem;
  if (key !== voiceKey) {
    voiceKey = key;
    await stopAudio();
    problem = '';
    if (key) {
      try {
        await api.party.voiceStart(state.voice);
        await startAudio();
      } catch (error) {
        problem = errorText(error);
      }
    }
  }
  store.set('party', {
    party: state.party, invites, voice: state.voice, gameHasCall: !!state.voice && !here, gameRunning, groups: state.groups ?? {}, problem,
    moving: before.moving,
  });
}

// ---------------------------------------------------------------- actions

async function act(run, success) {
  try {
    const state = await run();
    if (success) toast(success, { kind: 'success' });
    if (state) await apply(state, await api.party.gameRunning());
    refreshParty();
    return true;
  } catch (error) {
    toast(errorText(error), { kind: 'error' });
    return false;
  }
}

export const callFriend = (friend) => act(() => api.party.call(friend.uuid), `Calling ${friendName(friend)}...`);
export async function answer(invite) {
  answering = invite.party;
  drawDock();
  await act(() => api.party.accept(invite.party));
  answering = '';
  drawDock();
}

export async function decline(invite) {
  answering = invite.party;
  drawDock();
  await act(() => api.party.decline(invite.party));
  answering = '';
  drawDock();
}
export const leaveCall = () => act(() => api.party.leave(), 'You left the call');

/** Moves your side of the call to the game ("game") or back here ("launcher"). */
export async function moveCall(to) {
  store.set('party', { ...store.state.party, moving: true });
  await act(() => api.party.move(to), to === 'game' ? 'Call moved to Minecraft' : 'Call moved to the launcher');
  store.set('party', { ...store.state.party, moving: false });
}

/** Calls everyone in a group at once (or adds them to the call you're in). */
export const callGroup = (group) => act(() => api.groups.call(group.id), `Calling ${group.name}...`);

export const inCall = (uuid) => !!store.state.party.party?.members.some((m) => m.uuid === uuid);
export const ringing = (uuid) => !!store.state.party.party?.ringing.some((m) => m.uuid === uuid);

// ---------------------------------------------------------------- audio

const audio = {
  ctx: null,
  stream: null,
  source: null,
  processor: null,
  encoder: null,
  output: null,
  seq: 0,
  pending: null,
  pendingAt: 0,
  /** Noise suppression (RNNoise, in the launcher's Rust side): frames wait their turn so they stay in order. */
  denoiseQueue: Promise.resolve(),
  denoiseBehind: 0,
  denoiseReset: true,
  timestamp: 0,
  voiceUntil: 0,
  lastSent: 0,
  level: 0,
  muted: false,
  deafened: false,
  speakers: new Map(), // slot -> { decoder, nextTime, lastHeard }
};

export const voiceState = () => audio;

// ---------------------------------------------------------------- microphone, speakers, noise suppression

const VOICE_KEY = 'orbit.voice';
const VOICE_DEFAULTS = { input: 'default', output: 'default', noise: true };

/** Which microphone and speakers Party Chat uses, and noise suppression. Kept on this PC (device ids are). */
export function voicePrefs() {
  try {
    return { ...VOICE_DEFAULTS, ...JSON.parse(localStorage.getItem(VOICE_KEY) ?? '{}') };
  } catch {
    return { ...VOICE_DEFAULTS };
  }
}

/** Saves a change and applies it at once, also in a call that's going on. */
export async function setVoicePrefs(patch) {
  const before = voicePrefs();
  const next = { ...before, ...patch };
  localStorage.setItem(VOICE_KEY, JSON.stringify(next));
  if (next.output !== before.output) await applyOutput();
  if (audio.ctx && (next.input !== before.input || next.noise !== before.noise)) await switchMic();
}

/** The microphones and speakers Windows has. Names need microphone access once, so it's asked for when they're missing. */
export async function voiceDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) return { inputs: [], outputs: [] };
  let list = await navigator.mediaDevices.enumerateDevices();
  if (list.some((d) => d.kind === 'audioinput' && !d.label)) {
    try {
      const probe = await navigator.mediaDevices.getUserMedia({ audio: true });
      probe.getTracks().forEach((track) => track.stop());
      list = await navigator.mediaDevices.enumerateDevices();
    } catch {
      // No access: the list shows without names.
    }
  }
  // "default" and "communications" are Windows' own picks; Default stands for them.
  const real = (d) => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications';
  const named = (d, i, kind) => ({ id: d.deviceId, label: d.label || `${kind} ${i + 1}` });
  const defaultName = (kind) => list.find((d) => d.kind === kind && d.deviceId === 'default')?.label.replace(/^Default - /, '') ?? '';
  return {
    inputs: list.filter((d) => d.kind === 'audioinput' && real(d)).map((d, i) => named(d, i, 'Microphone')),
    outputs: list.filter((d) => d.kind === 'audiooutput' && real(d)).map((d, i) => named(d, i, 'Speakers')),
    defaultInput: defaultName('audioinput'),
    defaultOutput: defaultName('audiooutput'),
  };
}

/** The chosen microphone, or Windows' default one if it isn't plugged in. */
async function openMicStream() {
  const prefs = voicePrefs();
  // The web view's own noise suppression stays off: RNNoise (see `frame`) does it, and better.
  const audioConstraints = { channelCount: 1, echoCancellation: true, noiseSuppression: false, autoGainControl: true };
  if (prefs.input !== 'default') {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: { ...audioConstraints, deviceId: { exact: prefs.input } } });
    } catch {
      // Unplugged or blocked: the default microphone below.
    }
  }
  return navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
}

/** Plays calls (and the ringtone) on the chosen speakers. */
async function applyOutput() {
  const id = voicePrefs().output === 'default' ? '' : voicePrefs().output;
  try {
    if (audio.ctx?.setSinkId) await audio.ctx.setSinkId(id);
  } catch {
    // Unplugged: stays on the default speakers.
  }
  try {
    if (ringer?.setSinkId) await ringer.setSinkId(id);
  } catch {
    // Same.
  }
}

/** Another microphone (or noise suppression changed) during a call: swap the stream under the encoder. */
async function switchMic() {
  let stream;
  try {
    stream = await openMicStream();
  } catch {
    return;
  }
  if (!audio.ctx || !audio.processor) {
    stream.getTracks().forEach((track) => track.stop());
    return;
  }
  audio.source?.disconnect();
  audio.stream?.getTracks().forEach((track) => track.stop());
  audio.stream = stream;
  audio.denoiseReset = true;
  audio.source = audio.ctx.createMediaStreamSource(stream);
  audio.source.connect(audio.processor);
}

async function startAudio() {
  if (!('AudioEncoder' in window)) throw new Error("This version of Windows' web view can't do Party Chat audio");
  audio.ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
  audio.denoiseReset = true;
  audio.output = audio.ctx.createGain();
  audio.output.gain.value = audio.deafened ? 0 : 1;
  audio.output.connect(audio.ctx.destination);
  await applyOutput();
  try {
    audio.stream = await openMicStream();
  } catch {
    store.set('party', { ...store.state.party, problem: 'No microphone (or it was blocked). You can still listen.' });
    return;
  }
  audio.encoder = new AudioEncoder({
    output: (chunk) => {
      const bytes = new Uint8Array(chunk.byteLength);
      chunk.copyTo(bytes);
      audio.seq = (audio.seq + 1) & 0xffff;
      api.party.voiceSend(audio.seq, Array.from(bytes)).catch(() => {});
    },
    error: () => {},
  });
  audio.encoder.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1, bitrate: 24000, opus: { frameDuration: 20000, useinbandfec: true } });
  audio.source = audio.ctx.createMediaStreamSource(audio.stream);
  // ScriptProcessor is old but works everywhere and needs no extra module; 1024-sample blocks become 20 ms frames.
  audio.processor = audio.ctx.createScriptProcessor(1024, 1, 1);
  audio.pending = new Float32Array(960);
  audio.pendingAt = 0;
  audio.processor.onaudioprocess = (event) => {
    const input = event.inputBuffer.getChannelData(0);
    let offset = 0;
    while (offset < input.length) {
      const take = Math.min(960 - audio.pendingAt, input.length - offset);
      audio.pending.set(input.subarray(offset, offset + take), audio.pendingAt);
      audio.pendingAt += take;
      offset += take;
      if (audio.pendingAt === 960) {
        frame(audio.pending);
        audio.pendingAt = 0;
      }
    }
  };
  audio.source.connect(audio.processor);
  // The processor only runs while connected to the output; a silent gain keeps the mic from playing back.
  const silent = audio.ctx.createGain();
  silent.gain.value = 0;
  audio.processor.connect(silent);
  silent.connect(audio.ctx.destination);
}

/**
 * A 20 ms microphone frame. With noise suppression on it goes through RNNoise first, the denoiser Crispy uses
 * (a small neural network that keeps voices and takes out fans, typing, hum and traffic), so the level meter and
 * voice activation only hear what's sent. If the denoiser falls behind or fails, the frame goes as it is.
 */
function frame(samples) {
  if (!voicePrefs().noise || audio.denoiseBehind > 4) return sendFrame(samples);
  const raw = Array.from(samples);
  const reset = audio.denoiseReset;
  audio.denoiseReset = false;
  audio.denoiseBehind++;
  audio.denoiseQueue = audio.denoiseQueue
    .then(() => api.party.denoise(raw, reset))
    .then((clean) => sendFrame(Float32Array.from(clean)), () => sendFrame(Float32Array.from(raw)))
    .finally(() => audio.denoiseBehind--);
}

function sendFrame(samples) {
  if (!audio.ctx) return;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  const rms = Math.sqrt(sum / samples.length);
  const db = rms > 0 ? 20 * Math.log10(rms) : -100;
  audio.level = Math.max(0, Math.min(1, (db + 60) / 60));
  const now = performance.now();
  if (db >= ACTIVATION_DB) audio.voiceUntil = now + HANGOVER_MS;
  if (audio.muted || audio.deafened || now >= audio.voiceUntil || !audio.encoder || audio.encoder.state !== 'configured') return;
  const data = new AudioData({ format: 'f32', sampleRate: 48000, numberOfFrames: 960, numberOfChannels: 1, timestamp: audio.timestamp, data: samples.slice() });
  audio.timestamp += 20000;
  audio.encoder.encode(data);
  data.close();
  audio.lastSent = now;
}

function onVoiceFrame({ slot, seq, data }) {
  if (!audio.ctx || audio.deafened) return;
  let speaker = audio.speakers.get(slot);
  if (!speaker) {
    speaker = { nextTime: 0, lastHeard: 0, decoder: null, timestamp: 0 };
    speaker.decoder = new AudioDecoder({
      output: (decoded) => play(speaker, decoded),
      error: () => audio.speakers.delete(slot),
    });
    speaker.decoder.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1 });
    audio.speakers.set(slot, speaker);
  }
  speaker.lastHeard = performance.now();
  speaker.timestamp += 20000;
  speaker.decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: speaker.timestamp, data: new Uint8Array(data) }));
}

function play(speaker, decoded) {
  const ctx = audio.ctx;
  if (!ctx) return decoded.close();
  const frames = decoded.numberOfFrames;
  const buffer = ctx.createBuffer(1, frames, decoded.sampleRate);
  const channel = new Float32Array(frames);
  decoded.copyTo(channel, { planeIndex: 0, format: 'f32-planar' });
  decoded.close();
  buffer.copyToChannel(channel, 0);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(audio.output);
  // A short buffer (60 ms) smooths uneven arrival; if we fell behind, start fresh instead of drifting.
  const now = ctx.currentTime;
  if (speaker.nextTime < now || speaker.nextTime > now + 0.4) speaker.nextTime = now + 0.06;
  source.start(speaker.nextTime);
  speaker.nextTime += buffer.duration;
}

async function stopAudio() {
  try {
    await api.party.voiceStop();
  } catch {
    // Already stopped.
  }
  audio.stream?.getTracks().forEach((track) => track.stop());
  try {
    audio.encoder?.close();
  } catch {
    // Already closed.
  }
  for (const speaker of audio.speakers.values()) {
    try {
      speaker.decoder.close();
    } catch {
      // Already closed.
    }
  }
  audio.speakers.clear();
  await audio.ctx?.close().catch(() => {});
  Object.assign(audio, { ctx: null, stream: null, source: null, processor: null, encoder: null, output: null, level: 0 });
}

export function setMuted(on) {
  audio.muted = on;
  drawDock();
}

export function setDeafened(on) {
  audio.deafened = on;
  if (audio.output) audio.output.gain.value = on ? 0 : 1;
  drawDock();
}

/** Whether this member is talking right now (you included). */
export function talking(member) {
  const now = performance.now();
  if (isMe(member.uuid)) return now - audio.lastSent < SPEAKING_MS;
  const speaker = audio.speakers.get(member.slot);
  return !!speaker && now - speaker.lastHeard < SPEAKING_MS;
}

let ringer = null;

/** Starts or stops the looping ringtone. */
function ringtone(on) {
  if (!on) {
    if (ringer && !ringer.paused) {
      ringer.pause();
      ringer.currentTime = 0;
    }
    return;
  }
  if (!ringer) {
    ringer = new Audio('assets/sounds/ringtone.ogg');
    ringer.loop = true;
    ringer.volume = 0.7;
    applyOutput();
  }
  if (ringer.paused) ringer.play().catch(chime);
}

function chime() {
  // If the ringtone can't play, a soft two-note chime made here.
  try {
    const ctx = new AudioContext();
    [0, 0.18].forEach((at, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = i ? 880 : 660;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + at);
      gain.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + at + 0.3);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + at);
      osc.stop(ctx.currentTime + at + 0.32);
    });
    setTimeout(() => ctx.close(), 800);
  } catch {
    // No audio output: the call card still shows.
  }
}

// ---------------------------------------------------------------- the call dock

function ensureDock() {
  if ($('#party-dock')) return;
  const dock = document.createElement('section');
  dock.id = 'party-dock';
  dock.className = 'party-dock';
  dock.hidden = true;
  dock.setAttribute('aria-label', 'Party Chat');
  document.body.appendChild(dock);
  dock.addEventListener('click', (event) => {
    const t = event.target.closest('button');
    if (!t || t.disabled) return;
    const invite = store.state.party.invites.find((i) => i.party === t.dataset.invite);
    if (t.matches('[data-party-mute]')) setMuted(!audio.muted);
    else if (t.matches('[data-party-deafen]')) setDeafened(!audio.deafened);
    else if (t.matches('[data-party-leave]')) leaveCall();
    else if (t.matches('[data-party-move]')) moveCall(t.dataset.partyMove);
    else if (t.matches('[data-party-answer]') && invite) answer(invite);
    else if (t.matches('[data-party-decline]') && invite) decline(invite);
  });
  // Talking rings, the mic meter and the timer change many times a second: update just those.
  setInterval(() => {
    const party = store.state.party.party;
    if (!party) return;
    for (const member of party.members) {
      const tile = dock.querySelector(`[data-member="${CSS.escape(member.uuid)}"]`);
      if (!tile) continue;
      const on = talking(member);
      tile.classList.toggle('is-talking', on);
      const status = tile.querySelector('small');
      if (status && !tile.dataset.fixed) status.textContent = on ? 'Talking' : '';
    }
    const meter = dock.querySelector('[data-party-level]');
    if (meter) {
      meter.style.transform = `scaleX(${audio.muted || audio.deafened ? 0 : audio.level.toFixed(3)})`;
      meter.classList.toggle('is-sending', performance.now() - audio.lastSent < SPEAKING_MS);
    }
    const clock = dock.querySelector('[data-party-clock]');
    if (clock && callStarted) clock.textContent = duration(Date.now() - callStarted);
  }, 100);
}

function duration(ms) {
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

function inviteCard(invite) {
  const who = friendName(invite.from);
  const busy = answering === invite.party;
  return html`
    <div class="party-invite">
      <span class="party-invite-head">${playerHead({ uuid: invite.from.uuid, username: who }, 44)}</span>
      <div class="party-invite-text">
        <strong class="truncate">${who}</strong>
        <small>${invite.members > 1 ? `Group call · ${invite.members}` : 'is calling you'}</small>
      </div>
      <div class="party-invite-actions">
        <button class="party-round is-decline" data-party-decline data-invite="${invite.party}" ${busy ? 'disabled' : ''} title="Decline" aria-label="Decline ${who}'s call">${icon('phone-off')}</button>
        <button class="party-round is-answer" data-party-answer data-invite="${invite.party}" ${busy ? 'disabled' : ''} title="Answer" aria-label="Answer ${who}'s call">${icon('phone')}</button>
      </div>
    </div>`;
}

function memberTile(member, me) {
  const mine = isMe(member.uuid);
  const name = mine ? 'You' : friendName(member);
  const fixed = mine && (audio.muted || audio.deafened) ? (audio.deafened ? 'Deafened' : 'Muted') : '';
  const waiting = !mine && !member.connected ? 'Joining…' : '';
  return html`
    <span class="party-member ${fixed ? 'is-muted' : ''}" data-member="${member.uuid}" ${fixed || waiting ? 'data-fixed="1"' : ''} title="${friendName(member)}">
      <span class="party-member-head">${playerHead({ uuid: member.uuid, username: friendName(member) }, 40)}${fixed && html`<i class="party-member-badge">${icon(audio.deafened ? 'headphones-off' : 'mic-off')}</i>`}</span>
      <span class="truncate">${name}</span>
      <small>${fixed || waiting}</small>
    </span>`;
}

function drawDock() {
  const dock = $('#party-dock');
  if (!dock) return;
  const { party, invites, gameHasCall, gameRunning, problem, moving } = store.state.party;
  const show = !!party || invites.length > 0;
  dock.hidden = !show;
  if (!show) return setHtml(dock, '');
  const me = activeAccount()?.uuid;
  setHtml(
    dock,
    html`
      ${invites.map(inviteCard)}
      ${party && html`
        <div class="party-call">
          <div class="party-dock-head">
            <i class="party-live" aria-hidden="true"></i>
            <strong>Party Chat</strong><span class="party-beta">Beta</span>
            <small class="party-clock" data-party-clock>${callStarted ? duration(Date.now() - callStarted) : ''}</small>
          </div>
          <div class="party-members">
            ${party.members.map((m) => memberTile(m, me))}
            ${party.ringing.map((m) => html`
              <span class="party-member is-ringing" title="Ringing ${friendName(m)}">
                <span class="party-member-head">${playerHead({ uuid: m.uuid, username: friendName(m) }, 40)}</span>
                <span class="truncate">${friendName(m)}</span>
                <small>Ringing…</small>
              </span>`)}
          </div>
          ${gameHasCall
            ? html`<div class="party-where">
                <p class="party-note">${icon('gamepad', 'icon-sm')} Your call is in Minecraft.</p>
                <button class="btn btn-sm btn-outline" data-party-move="launcher" ${moving ? 'disabled' : ''}>Move here</button>
              </div>`
            : html`<div class="party-meter" title="Your microphone"><i data-party-level></i></div>
              ${gameRunning && html`<div class="party-where">
                <p class="party-note">${icon('gamepad', 'icon-sm')} Minecraft is open.</p>
                <button class="btn btn-sm btn-primary" data-party-move="game" ${moving ? 'disabled' : ''}>Move to Minecraft</button>
              </div>`}`}
          ${problem && html`<p class="party-note is-problem">${icon('alert', 'icon-sm')} ${problem}</p>`}
          <div class="party-actions">
            <button class="party-round ${audio.muted ? 'is-off' : ''}" data-party-mute ${gameHasCall ? 'disabled' : ''} aria-pressed="${audio.muted}" title="${audio.muted ? 'Unmute' : 'Mute'}" aria-label="${audio.muted ? 'Unmute' : 'Mute'}">${icon(audio.muted ? 'mic-off' : 'mic')}</button>
            <button class="party-round ${audio.deafened ? 'is-off' : ''}" data-party-deafen ${gameHasCall ? 'disabled' : ''} aria-pressed="${audio.deafened}" title="${audio.deafened ? 'Undeafen' : 'Deafen'}" aria-label="${audio.deafened ? 'Undeafen' : 'Deafen'}">${icon(audio.deafened ? 'headphones-off' : 'headphones')}</button>
            <button class="btn btn-sm btn-danger party-leave" data-party-leave>${icon('phone-off', 'icon-sm')} Leave</button>
          </div>
        </div>`}`,
  );
}
