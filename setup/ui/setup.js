// Orbit Setup's window: welcome -> working -> done (or error), each step animated. The Rust side
// (src/main.rs) runs the installer and reports stages as `setup://stage` events. Opened in a plain
// browser (no Tauri), it runs a pretend install so the screens can be looked at.
(() => {
  const tauri = window.__TAURI__;
  const params = new URLSearchParams(location.search);

  // ---------- Bridge (real, or pretend in a browser) ----------
  const fake = (() => {
    const handlers = {};
    const mode = params.get('mode') === 'update' ? 'update' : 'install';
    return {
      invoke: async (cmd) => {
        if (cmd === 'setup_info') {
          return {
            mode, version: params.get('to') || '0.6.11-beta.3', from: mode === 'update' ? '0.6.11-beta.2' : params.get('from'),
            installed: params.get('from') ? { version: params.get('from'), dir: 'C:\\Users\\Player\\AppData\\Local\\Orbit Launcher' } : null,
            installDir: 'C:\\Users\\Player\\AppData\\Local\\Orbit Launcher', ready: true, demo: true,
          };
        }
        if (cmd === 'setup_run') {
          const fail = params.has('fail');
          let t = 0;
          for (const [stage, ms] of [['prepare', 1200], ['install', 4200], ['shortcuts', 900], ['finish', 900]]) {
            setTimeout(() => handlers['setup://stage']?.({ payload: { stage } }), t);
            t += ms;
            if (fail && stage === 'install') break;
          }
          setTimeout(() => fail
            ? handlers['setup://error']?.({ payload: { message: "The installer stopped partway. Close Orbit Launcher if it's open and try again." } })
            : handlers['setup://done']?.({ payload: { dir: 'C:\\Users\\Player\\AppData\\Local\\Orbit Launcher' } }), t);
        }
        return null;
      },
      listen: async (name, fn) => { handlers[name] = fn; },
      win: { show() {}, minimize() {}, close() {} },
    };
  })();
  const invoke = tauri ? tauri.core.invoke : fake.invoke;
  const listen = tauri ? tauri.event.listen : fake.listen;
  const win = tauri ? tauri.window.getCurrentWindow() : fake.win;

  const $ = (sel, root = document) => root.querySelector(sel);
  const panel = $('[data-panel]');
  const emblem = $('.emblem');
  let info = null;
  let options = { desktopShortcut: true, launch: true };
  let busy = false;

  // ---------- Stars ----------
  const stars = $('.stars');
  for (let i = 0; i < 46; i++) {
    const s = document.createElement('i');
    s.className = 'star';
    const size = Math.random() < 0.18 ? 3 : 2;
    s.style.cssText = `left:${Math.random() * 100}%;top:${Math.random() * 70}%;width:${size}px;height:${size}px;--d:${4 + Math.random() * 6}s;--delay:${-Math.random() * 8}s;--o:${0.35 + Math.random() * 0.6}`;
    stars.appendChild(s);
  }

  // ---------- Burst for the finish ----------
  const burst = $('.emblem-burst');
  for (let i = 0; i < 18; i++) {
    const p = document.createElement('i');
    const angle = (i / 18) * Math.PI * 2 + Math.random() * 0.3;
    const dist = 120 + Math.random() * 60;
    p.style.setProperty('--x', `${Math.cos(angle) * dist}px`);
    p.style.setProperty('--y', `${Math.sin(angle) * dist}px`);
    if (i % 3 === 0) p.style.background = '#fff';
    if (i % 4 === 1) { p.style.width = p.style.height = '4px'; }
    burst.appendChild(p);
  }

  // ---------- Screens ----------
  function show(name, fill) {
    const old = panel.firstElementChild;
    const next = $(`#screen-${name}`).content.firstElementChild.cloneNode(true);
    fill?.(next);
    if (old) {
      old.classList.add('is-leaving');
      setTimeout(() => old.remove(), 380);
    }
    panel.appendChild(next);
    return next;
  }


  function welcome() {
    emblem.dataset.state = 'idle';
    show('welcome', (el) => {
      const installed = info.installed;
      const version = info.version;
      if (version) { $('[data-version]', el).textContent = `v${version}`; $('[data-version]', el).hidden = false; }
      $('[data-dir]', el).textContent = info.installDir;
      $('[data-dir]', el).title = info.installDir;
      const label = $('[data-install-label]', el);
      if (installed) {
        $('[data-where-label]', el).textContent = 'Installed in';
        // An existing install keeps whatever shortcuts it has.
        $('[data-desktop-option]', el).hidden = true;
        const same = installed.version && version && installed.version === version;
        label.textContent = same ? 'Reinstall' : version ? `Update to ${version}` : 'Update';
        $('[data-eyebrow]', el).textContent = same ? 'Already installed' : 'Update';
        $('[data-lead]', el).textContent = installed.version
          ? `You have Orbit Launcher ${installed.version}. Your instances, worlds, accounts and settings all stay as they are.`
          : 'Your instances, worlds, accounts and settings all stay as they are.';
      }
      if (!info.ready) {
        $('[data-install]', el).disabled = true;
        $('[data-fine]', el).textContent = 'This copy of Orbit Setup has no installer inside it. Download Orbit-Launcher-Setup.exe again.';
      }
      $('[data-desktop]', el).checked = options.desktopShortcut;
      $('[data-launch]', el).checked = options.launch;
    });
  }

  const STEPS = {
    install: [
      ['prepare', 'Getting ready'],
      ['install', 'Installing Orbit Launcher'],
      ['shortcuts', 'Adding shortcuts'],
      ['finish', 'Finishing up'],
    ],
    update: [
      ['prepare', 'Closing Orbit Launcher'],
      ['install', 'Installing the update'],
      ['shortcuts', 'Tidying up'],
      ['finish', 'Starting Orbit Launcher'],
    ],
  };
  // Where each stage sits on the bar; inside a stage the bar eases toward its end (it never knows
  // exactly how long the installer takes) and jumps ahead when the next stage starts.
  const RANGE = { prepare: [0, 0.1, 1.2], install: [0.1, 0.86, 3.2], shortcuts: [0.86, 0.94, 0.8], finish: [0.94, 0.995, 0.8] };
  const TIPS = [
    '<b>Tip:</b> press <b>Y</b> in game to move a Party Chat call from the launcher into Minecraft.',
    '<b>Tip:</b> import your instances from Modrinth, CurseForge, Prism and more in Library.',
    '<b>Tip:</b> Orbit Client comes built in on every version from 1.8.9 to the newest.',
    '<b>Tip:</b> Settings > Beta & help gets you new features before anyone else.',
    '<b>Tip:</b> make a group in Friends to call or text a few friends at once.',
  ];

  let progress = 0;
  let stage = null;
  let stageAt = 0;
  let finished = false;
  let raf = 0;
  let tipTimer = 0;

  function working() {
    busy = true;
    emblem.dataset.state = 'working';
    $('[data-close]').disabled = true;
    const update = info.mode === 'update';
    const el = show('working', (el) => {
      if (update) {
        $('[data-eyebrow]', el).textContent = 'Updating';
        $('[data-title-text]', el).textContent = info.version ? `Updating to ${info.version}` : 'Updating Orbit';
        $('[data-lead]', el).textContent = info.from
          ? `From ${info.from}. Orbit Launcher opens again by itself when it's done.`
          : "Orbit Launcher opens again by itself when it's done.";
      } else if (info.installed) {
        $('[data-eyebrow]', el).textContent = 'Updating';
        $('[data-title-text]', el).textContent = info.version ? `Installing ${info.version}` : 'Updating Orbit';
      }
      const list = $('[data-steps]', el);
      for (const [key, label] of STEPS[update ? 'update' : 'install']) {
        const li = document.createElement('li');
        li.className = 'step';
        li.dataset.step = key;
        li.innerHTML = `<span class="step-dot"><svg viewBox="0 0 12 12"><path d="M2.5 6.2 5 8.6 9.6 3.6" pathLength="1"/></svg></span><span>${label}</span>`;
        list.appendChild(li);
      }
    });
    progress = 0;
    stage = null;
    finished = false;
    cancelAnimationFrame(raf);
    const bar = $('[data-bar]', el);
    const pct = $('[data-pct]', el);
    const ring = $('.emblem-progress');
    const tick = (now) => {
      let goal = progress;
      if (finished) goal = 1;
      else if (stage) {
        const [from, to, tau] = RANGE[stage];
        const t = (now - stageAt) / 1000;
        goal = from + (to - from) * (1 - Math.exp(-t / tau));
      }
      progress += (goal - progress) * 0.09;
      if (goal - progress < 0.0008) progress = goal;
      bar.style.transform = `scaleX(${progress})`;
      ring.style.strokeDashoffset = String(1 - progress);
      pct.textContent = `${Math.round(progress * 100)}%`;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    const tip = $('[data-tip]', el);
    let i = Math.floor(Math.random() * TIPS.length);
    tip.innerHTML = TIPS[i];
    clearInterval(tipTimer);
    tipTimer = setInterval(() => {
      tip.classList.add('is-swapping');
      setTimeout(() => { i = (i + 1) % TIPS.length; tip.innerHTML = TIPS[i]; tip.classList.remove('is-swapping'); }, 400);
    }, 4200);

    invoke('setup_run', { desktopShortcut: options.desktopShortcut });
  }

  function markStage(name) {
    stage = name;
    stageAt = performance.now();
    let reached = false;
    for (const li of panel.querySelectorAll('.step')) {
      if (li.dataset.step === name) { li.className = 'step is-active'; reached = true; }
      else li.className = reached ? 'step' : 'step is-done';
    }
  }

  async function done() {
    finished = true;
    for (const li of panel.querySelectorAll('.step')) li.className = 'step is-done';
    clearInterval(tipTimer);
    await wait(900);
    cancelAnimationFrame(raf);
    busy = false;
    $('[data-close]').disabled = false;
    $('.emblem-progress').style.strokeDashoffset = '0';
    emblem.dataset.state = 'done';
    const update = info.mode === 'update';
    if (update || options.launch) {
      show('done', (el) => {
        $('[data-title-text]', el).textContent = update ? 'Updated' : "You're all set";
        $('[data-lead]', el).textContent = update
          ? `Orbit Launcher ${info.version ?? ''} is ready. Opening it now…`.replace('  ', ' ')
          : 'Opening Orbit Launcher…';
        $('.actions', el).remove();
      });
      await wait(1900);
      await launch();
      return;
    }
    show('done', (el) => {
      $('[data-lead]', el).textContent = `Orbit Launcher ${info.version ?? ''} is installed. Find it in the Start menu${options.desktopShortcut ? ' or on your desktop' : ''}.`.replace('  ', ' ');
    });
  }

  function failed(message) {
    finished = false;
    busy = false;
    cancelAnimationFrame(raf);
    clearInterval(tipTimer);
    $('[data-close]').disabled = false;
    for (const li of panel.querySelectorAll('.step.is-active')) li.className = 'step is-failed';
    emblem.dataset.state = 'error';
    setTimeout(() => show('error', (el) => { $('[data-message]', el).textContent = message; }), 700);
  }

  async function launch() {
    try {
      await invoke('setup_launch');
    } catch (error) {
      failed(String(error));
      return;
    }
    leave();
  }

  function leave() {
    document.body.classList.add('is-leaving');
    setTimeout(() => (tauri ? invoke('setup_quit') : location.reload()), 460);
  }

  const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

  // ---------- Events ----------
  document.addEventListener('click', (e) => {
    const t = e.target;
    if (t.closest('[data-install]')) {
      const el = panel.firstElementChild;
      options = { desktopShortcut: $('[data-desktop]', el)?.checked ?? true, launch: $('[data-launch]', el)?.checked ?? true };
      working();
    } else if (t.closest('[data-retry]')) working();
    else if (t.closest('[data-launch-now]')) launch();
    else if (t.closest('[data-finish]')) leave();
    else if (t.closest('[data-minimize]')) win.minimize();
    else if (t.closest('[data-close]') && !busy) leave();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') panel.querySelector('.screen:not(.is-leaving) .btn-primary:not(:disabled)')?.click();
  });
  document.addEventListener('contextmenu', (e) => e.preventDefault());

  listen('setup://stage', (e) => markStage(e.payload.stage));
  listen('setup://done', () => done());
  listen('setup://error', (e) => failed(e.payload.message));

  // ---------- Start ----------
  (async () => {
    info = await invoke('setup_info');
    if (info.mode === 'update') {
      $('[data-title]').textContent = 'Updating Orbit Launcher';
      document.title = 'Updating Orbit Launcher';
    }
    // Paint the first frame, then show the window and fade up.
    requestAnimationFrame(() => requestAnimationFrame(async () => {
      await win.show();
      document.body.classList.remove('is-booting');
      if (info.mode === 'update') working();
      else welcome();
    }));
  })();
})();
