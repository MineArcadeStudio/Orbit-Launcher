// Self-updater: signed releases from GitHub, via Tauri's updater plugin. The check runs in the
// backend (updater_check), which reads the beta repo too when Beta tester is on.
// State lives in store.state.updater so the startup prompt and the Settings
// page stay in sync:
//   { status: 'idle'|'checking'|'up-to-date'|'available'|'downloading'|'installed'|'error',
//     update, discoveredBy: 'startup'|'manual'|null, progress: { downloaded, total }, error }
import * as api from './api.js';
import { errorText, listen, updaterPlugin } from './tauri.js';
import { store } from './store.js';
import { dismissToast, formatBytes, toast } from './ui.js';

const STARTUP_DELAY_MS = 3000;
const TOAST_ID = 'orbit-update';

function setUpdater(patch) {
  store.set('updater', { ...store.state.updater, ...patch });
}

/** Look for a newer version. `silent` swallows errors (used at startup). */
export async function checkForUpdates({ silent = false } = {}) {
  if (!updaterPlugin.available) {
    if (!silent) setUpdater({ status: 'error', error: 'Updates are only available in installed builds.' });
    return;
  }
  setUpdater({ status: 'checking', error: null });
  try {
    const update = await api.updater.check();
    if (update) {
      setUpdater({ status: 'available', update, discoveredBy: silent ? 'startup' : 'manual' });
    } else {
      setUpdater({ status: 'up-to-date', update: null, discoveredBy: null });
    }
  } catch (error) {
    if (silent) setUpdater({ status: 'idle', update: null, discoveredBy: null });
    else setUpdater({ status: 'error', error: errorText(error) });
  }
}

/** Download and install the pending update, with progress in a toast. */
export async function installUpdate() {
  const { update } = store.state.updater;
  if (!update) return;
  setUpdater({ status: 'downloading', progress: { downloaded: 0, total: null }, error: null });
  dismissToast(TOAST_ID);

  const screen = updateScreen(update);
  const unlisten = await listen('updater://progress', (progress) => {
    setUpdater({ progress });
    screen.progress(progress);
  });

  try {
    const how = await api.updater.install();
    if (how === 'handoff') {
      // Orbit Setup has the update now and opens its window; the launcher lifts away and quits.
      screen.handoff();
      return;
    }
    screen.close();
    setUpdater({ status: 'installed', progress: null });
    toast(`Orbit Launcher ${update.version} installed`, {
      id: TOAST_ID,
      kind: 'success',
      description: 'Restart Orbit Launcher to finish the update.',
      actions: [{ label: 'Restart now', onClick: relaunchApp }],
    });
  } catch (error) {
    screen.close();
    setUpdater({ status: 'error', error: errorText(error), progress: null });
    toast("The update couldn't be installed", { id: TOAST_ID, kind: 'error', description: errorText(error) });
  } finally {
    unlisten();
  }
}

/** The full-window update screen (css/self-update.css) shown while the update downloads. */
function updateScreen(update) {
  const el = document.createElement('div');
  el.className = 'self-update';
  el.setAttribute('role', 'status');
  el.setAttribute('aria-live', 'polite');
  el.setAttribute('data-tauri-drag-region', '');
  el.innerHTML = `
    <div class="su-core">
      <div class="su-emblem" aria-hidden="true">
        <span class="su-glow"></span>
        <svg class="su-svg" viewBox="0 0 220 220">
          <circle class="su-track" cx="110" cy="110" r="104" />
          <circle class="su-progress" cx="110" cy="110" r="104" pathLength="1" />
          <ellipse class="su-ring is-tilted" cx="110" cy="110" rx="96" ry="37" pathLength="1" />
          <circle class="su-ring is-round" cx="110" cy="110" r="76" pathLength="1" />
          <g class="su-orbiter"><circle cx="110" cy="34" r="4.5" /></g>
          <g class="su-orbiter is-slow"><circle cx="110" cy="14" r="3" /></g>
        </svg>
        <span class="su-logo"></span>
      </div>
      <p class="su-eyebrow">${update.downgrade ? 'Going back' : 'Updating'}</p>
      <h2 class="su-title">Orbit Launcher ${escapeText(update.version)}</h2>
      <p class="su-status" data-su-status>Starting the download…</p>
      <div class="su-bar is-unknown"><span data-su-bar></span></div>
    </div>`;
  document.body.appendChild(el);
  const status = el.querySelector('[data-su-status]');
  const bar = el.querySelector('[data-su-bar]');
  const ring = el.querySelector('.su-progress');
  return {
    progress({ downloaded, total }) {
      if (total) {
        const p = Math.min(1, downloaded / total);
        bar.parentElement.classList.remove('is-unknown');
        bar.style.transform = `scaleX(${p})`;
        ring.style.strokeDashoffset = String(1 - p);
        status.textContent = `Downloading… ${formatBytes(downloaded)} of ${formatBytes(total)}`;
      } else {
        status.textContent = `Downloading… ${formatBytes(downloaded)}`;
      }
    },
    handoff() {
      bar.parentElement.classList.remove('is-unknown');
      bar.style.transform = 'scaleX(1)';
      status.textContent = 'Installing. Orbit Launcher opens again in a moment.';
      el.classList.add('is-handoff');
      setTimeout(() => el.classList.add('is-leaving'), 700);
    },
    close() {
      el.classList.add('is-leaving');
      setTimeout(() => el.remove(), 700);
    },
  };
}

function escapeText(text) {
  return String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function relaunchApp() {
  return updaterPlugin.relaunch();
}

/** Silent check shortly after startup; offers a one-click install when something is found. */
export function startUpdateCheck() {
  if (store.state.settings && store.state.settings.checkUpdatesOnStart === false) return;
  setTimeout(async () => {
    await checkForUpdates({ silent: true });
    const { status, update, discoveredBy } = store.state.updater;
    if (status === 'available' && discoveredBy === 'startup' && update) {
      toast(update.downgrade ? `Go back to Orbit Launcher ${update.version}` : `Orbit Launcher ${update.version}${update.beta ? ' beta' : ''} is available`, {
        id: TOAST_ID,
        description: `You're running ${update.currentVersion}.`,
        actions: [
          { label: 'Update', onClick: installUpdate },
          { label: 'Later', primary: false },
        ],
      });
    }
  }, STARTUP_DELAY_MS);
}
