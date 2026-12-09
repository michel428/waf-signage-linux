'use strict';
/**
 * WAF Lumières — appli du PC musique (Linux Mint / Ubuntu).
 *
 * 1. Écoute le son qui sort du PC (Spotify, YouTube…) ou l'entrée ligne (table de mixage),
 *    sans micro : lecture directe de la sortie audio avec « parec » (PulseAudio / PipeWire).
 * 2. Analyse en continu : basses, médiums, aigus, temps forts (beats) et tempo (BPM).
 * 3. Envoie ces valeurs ≈ 40 fois / s à la box Android des lyres, sur le réseau local
 *    (UDP 47712). La box garde la main sur les lumières : elle n'utilise le son que pendant
 *    les ambiances « musique » (cours zumba, cardio… ou console).
 * 4. Affiche la console lumière du signage (même lien que la télécommande coach).
 */
const { app, BrowserWindow, WebContentsView, ipcMain, shell, Menu } = require('electron');
const { spawn, execFile } = require('child_process');
const dgram = require('dgram');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 47712;
const RATE = 22050, FRAME = 512;                          // ≈ 23 ms par analyse
const PANEL = 380;                                        // largeur du panneau « Son »

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
app.commandLine.appendSwitch('disable-features', 'Translate,MediaSessionService');

// ───────────────────────── Configuration ─────────────────────────
const CFG_FILE = path.join(app.getPath('userData'), 'config.json');
let cfg = { source: '@DEFAULT_MONITOR@', sens: 6, box: '', consoleUrl: '', autostartAsked: false, screen: 'cours-co', spotifyStop: true };
try { cfg = Object.assign(cfg, JSON.parse(fs.readFileSync(CFG_FILE, 'utf8'))); } catch (e) {}
function saveCfg() { try { fs.mkdirSync(path.dirname(CFG_FILE), { recursive: true }); fs.writeFileSync(CFG_FILE, JSON.stringify(cfg, null, 2)); } catch (e) {} }

// Démarrage automatique à l'ouverture de session
const AUTOSTART = path.join(os.homedir(), '.config', 'autostart', 'waf-lumieres.desktop');
function execPath() { return process.env.APPIMAGE || process.execPath; }
function enableAutostart() {
  try {
    fs.mkdirSync(path.dirname(AUTOSTART), { recursive: true });
    fs.writeFileSync(AUTOSTART, ['[Desktop Entry]', 'Type=Application', 'Name=WAF Lumières', `Exec="${execPath()}"`, 'X-GNOME-Autostart-enabled=true', 'X-GNOME-Autostart-Delay=8', ''].join('\n'));
  } catch (e) {}
}

// ───────────────────────── Filtres audio ─────────────────────────
function biquad(type, f, q = 0.707) {
  const w = 2 * Math.PI * f / RATE, c = Math.cos(w), s = Math.sin(w), a = s / (2 * q);
  let b0, b1, b2; const a0 = 1 + a, a1 = -2 * c, a2 = 1 - a;
  if (type === 'lp') { b0 = (1 - c) / 2; b1 = 1 - c; b2 = (1 - c) / 2; }
  else { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = (1 + c) / 2; }
  const k = [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return (x) => { const y = k[0] * x + k[1] * x1 + k[2] * x2 - k[3] * y1 - k[4] * y2; x2 = x1; x1 = x; y2 = y1; y1 = y; return y; };
}
const F = {
  bass: [biquad('lp', 150), biquad('lp', 150)],
  mid:  [biquad('hp', 300), biquad('lp', 2500)],
  high: [biquad('hp', 5000)],
};
const run = (chain, x) => { for (const f of chain) x = f(x); return x; };

// ───────────────────────── Analyse ─────────────────────────
const A = { lvl: 0, bass: 0, mid: 0, high: 0, beat: 0, bpm: 0, silent: true, err: '' };
const peak = { all: 0.02, bass: 0.02, mid: 0.02, high: 0.02 };
const env = { lvl: 0, bass: 0, mid: 0, high: 0 };
let bassAvg = 0, lastBeat = 0, intervals = [];

function analyse(samples) {
  let sa = 0, sb = 0, sm = 0, sh = 0;
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i];
    const b = run(F.bass, x), m = run(F.mid, x), h = run(F.high, x);
    sa += x * x; sb += b * b; sm += m * m; sh += h * h;
  }
  const n = samples.length;
  const r = { all: Math.sqrt(sa / n), bass: Math.sqrt(sb / n), mid: Math.sqrt(sm / n), high: Math.sqrt(sh / n) };
  const now = Date.now();
  A.silent = r.all < 0.004;                                 // ≈ −48 dB : rien ne joue
  const gain = 0.55 + cfg.sens * 0.09;                      // sensibilité 1 à 10
  for (const k of ['all', 'bass', 'mid', 'high']) {
    peak[k] = Math.max(r[k], peak[k] * 0.9993, 0.003);      // contrôle de gain automatique (≈ 30 s)
    const v = A.silent ? 0 : Math.min(1, (r[k] / peak[k]) * gain);
    const key = k === 'all' ? 'lvl' : k;
    env[key] += (v - env[key]) * (v > env[key] ? 0.6 : 0.14);   // montée rapide, retombée douce
    A[key] = env[key];
  }
  // Temps forts : les basses dépassent nettement leur moyenne récente
  bassAvg += (r.bass - bassAvg) * 0.02;
  const thr = 1.22 + (10 - cfg.sens) * 0.05;
  if (!A.silent && r.bass > bassAvg * thr && r.bass > peak.bass * 0.25 && now - lastBeat > 290) {
    if (lastBeat && now - lastBeat < 1500) { intervals.push(now - lastBeat); if (intervals.length > 12) intervals.shift(); }
    lastBeat = now; A.beat = (A.beat + 1) % 100000;
    const ok = intervals.filter((x) => x >= 300 && x <= 1000).sort((a, b) => a - b);
    if (ok.length >= 4) A.bpm = Math.round(60000 / ok[Math.floor(ok.length / 2)]);
  }
  if (now - lastBeat > 4000) A.bpm = 0;
  send();
}

// ───────────────────────── Capture du son ─────────────────────────
let rec = null, recBuf = Buffer.alloc(0), restartT = null;
function startCapture() {
  stopCapture();
  A.err = '';
  try {
    rec = spawn('parec', ['-d', cfg.source || '@DEFAULT_MONITOR@', '--format=s16le', `--rate=${RATE}`, '--channels=1', '--latency-msec=25'], { stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) { A.err = 'parec introuvable (installe pulseaudio-utils)'; return; }
  rec.on('error', () => { A.err = 'parec introuvable : sudo apt install pulseaudio-utils'; });
  rec.stderr.on('data', (d) => { const t = String(d).trim(); if (t) A.err = t.slice(0, 160); });
  rec.stdout.on('data', (d) => {
    A.err = '';
    recBuf = recBuf.length ? Buffer.concat([recBuf, d]) : d;
    const bytes = FRAME * 2;
    while (recBuf.length >= bytes) {
      const s = new Float32Array(FRAME);
      for (let i = 0; i < FRAME; i++) s[i] = recBuf.readInt16LE(i * 2) / 32768;
      recBuf = recBuf.subarray(bytes);
      analyse(s);
    }
  });
  rec.on('exit', () => { rec = null; clearTimeout(restartT); restartT = setTimeout(startCapture, 2000); });
}
function stopCapture() {
  clearTimeout(restartT);
  if (rec) { const r = rec; rec = null; r.removeAllListeners('exit'); try { r.kill(); } catch (e) {} }
}

/** Sorties et entrées audio disponibles (pour choisir la source). */
function listSources() {
  return new Promise((resolve) => {
    execFile('pactl', ['-f', 'json', 'list', 'sources'], { timeout: 4000 }, (err, out) => {
      if (!err) {
        try {
          return resolve(JSON.parse(out).map((s) => ({ name: s.name, label: (s.description || s.name), monitor: String(s.name).endsWith('.monitor') })));
        } catch (e) {}
      }
      execFile('pactl', ['list', 'short', 'sources'], { timeout: 4000 }, (e2, o2) => {
        if (e2) return resolve([]);
        resolve(String(o2).split('\n').filter(Boolean).map((l) => { const n = l.split('\t')[1] || ''; return { name: n, label: n, monitor: n.endsWith('.monitor') }; }));
      });
    });
  });
}

// ───────────────────────── Envoi à la box ─────────────────────────
const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
let box = { ip: '', at: 0, mode: '', active: false, dmx: '' };
sock.on('message', (msg, rinfo) => {
  const s = String(msg);
  if (!s.startsWith('WAFB|')) return;
  const a = s.split('|');
  box = { ip: rinfo.address, at: Date.now(), mode: a[2] || '', active: a[3] === '1', dmx: a.slice(4).join('|') };
});
sock.on('error', () => {});
sock.bind(0, () => { try { sock.setBroadcast(true); } catch (e) {} });

let lastBroadcast = 0;
function send() {
  const f = (v) => (Math.round(v * 1000) / 1000).toString();
  const msg = Buffer.from(['WAFA', 1, f(A.lvl), f(A.bass), f(A.mid), f(A.high), A.beat, A.bpm].join('|'));
  const now = Date.now();
  const targets = new Set();
  if (cfg.box) targets.add(cfg.box.trim());
  if (box.ip && now - box.at < 10000) targets.add(box.ip);
  // Tant que la box n'a pas répondu : diffusion sur tout le réseau local (1 fois / 250 ms)
  if (!targets.size || now - box.at > 10000) { if (now - lastBroadcast > 250) { lastBroadcast = now; for (const b of broadcasts()) targets.add(b); } }
  for (const t of targets) { try { sock.send(msg, PORT, t); } catch (e) {} }
}
let bcCache = null, bcAt = 0;
function broadcasts() {
  if (bcCache && Date.now() - bcAt < 30000) return bcCache;
  const out = ['255.255.255.255'];
  for (const list of Object.values(os.networkInterfaces())) for (const i of list || []) {
    if (i.family !== 'IPv4' || i.internal || !i.netmask) continue;
    const ip = i.address.split('.').map(Number), m = i.netmask.split('.').map(Number);
    out.push(ip.map((x, k) => (x & m[k]) | (~m[k] & 255)).join('.'));
  }
  bcCache = out; bcAt = Date.now();
  return out;
}

// ───────────────────────── Fenêtre ─────────────────────────
let win = null, view = null, quitting = false;
function consoleUrl(u) {
  u = String(u || '').trim();
  const m = u.match(/^(https?:\/\/[^\s?#]+?)\/coach\/(?:lumieres|console)\.php\?k=([a-f0-9]{16})/i);
  return m ? `${m[1]}/coach/console.php?k=${m[2].toLowerCase()}` : '';
}
function layout() {
  if (!win || !view) return;
  const [w, h] = win.getContentSize();
  view.setBounds({ x: PANEL, y: 0, width: Math.max(0, w - PANEL), height: h });
}
function loadConsole() {
  if (!win) return;
  const url = consoleUrl(cfg.consoleUrl);
  if (!url) { if (view) { win.contentView.removeChildView(view); view = null; } return; }
  if (!view) {
    view = new WebContentsView({ webPreferences: { contextIsolation: true, sandbox: true } });
    view.setBackgroundColor('#0d0b0b');
    win.contentView.addChildView(view);
    view.webContents.setWindowOpenHandler(({ url: u }) => { shell.openExternal(u); return { action: 'deny' }; });
    view.webContents.on('did-fail-load', () => setTimeout(() => { if (view) view.webContents.reload(); }, 5000));
  }
  view.webContents.loadURL(url);
  layout();
}

function createWindow() {
  Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 900, minHeight: 600, backgroundColor: '#0d0b0b', title: 'WAF Lumières',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true },
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.on('resize', layout);
  // Fermer = réduire : l'analyse du son continue (bouton « Quitter » dans le panneau)
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.minimize(); } });
  win.on('closed', () => { win = null; view = null; });
  win.webContents.once('did-finish-load', loadConsole);
}

// Interface ↔ processus principal
ipcMain.handle('cfg', () => ({ ...cfg, consoleOk: !!consoleUrl(cfg.consoleUrl) }));
ipcMain.handle('sources', () => listSources());
ipcMain.handle('set', (e, patch) => {
  const before = { source: cfg.source, consoleUrl: cfg.consoleUrl };
  for (const k of ['source', 'sens', 'box', 'consoleUrl']) if (patch && k in patch) cfg[k] = patch[k];
  cfg.sens = Math.max(1, Math.min(10, parseInt(cfg.sens, 10) || 6));
  cfg.box = String(cfg.box || '').trim().replace(/[^0-9.]/g, '');
  saveCfg();
  if (cfg.source !== before.source) startCapture();
  if (cfg.consoleUrl !== before.consoleUrl) loadConsole();
  return { ...cfg, consoleOk: !!consoleUrl(cfg.consoleUrl) };
});
ipcMain.handle('quit', () => { quitting = true; app.quit(); });
ipcMain.handle('reloadConsole', () => { if (view) view.webContents.reload(); else loadConsole(); });

setInterval(() => {
  if (!win || win.isMinimized()) return;
  const now = Date.now();
  win.webContents.send('state', {
    lvl: A.lvl, bass: A.bass, mid: A.mid, high: A.high, beat: A.beat, bpm: A.bpm, silent: A.silent, err: rec ? A.err : (A.err || 'capture arrêtée'),
    box: { ok: now - box.at < 4000, ip: box.ip, mode: box.mode, active: box.active, dmx: box.dmx, ago: box.at ? Math.round((now - box.at) / 1000) : -1 },
  });
}, 50);

// ───────────────────────── Spotify suit la veille du signage (v1.1) ─────────────────────────
// Toutes les minutes : le club est-il fermé (horaires, congés, jours fermés) ? Au passage
// « ouvert → fermé », Spotify est mis en pause, en même temps que les écrans s'endorment ;
// au passage « fermé → ouvert », la lecture reprend (Spotify est lancé s'il était fermé).
const SIGNAGE = 'https://signage.waf-forme.fr';
let clubSleep = null;
function signageBase() {
  const m = String(cfg.consoleUrl || '').match(/^(https?:\/\/[^\s?#]+?)\/coach\//i);
  return m ? m[1] : SIGNAGE;
}
function spotify(cmd) {
  // MPRIS : playerctl s'il est installé, sinon dbus-send (toujours présent sur Mint / Ubuntu)
  const method = cmd === 'play' ? 'Play' : 'Pause';
  execFile('playerctl', ['--player=spotify', cmd], { timeout: 4000 }, (err) => {
    if (!err) return;
    execFile('dbus-send', ['--print-reply', '--dest=org.mpris.MediaPlayer2.spotify', '/org/mpris/MediaPlayer2',
      'org.mpris.MediaPlayer2.Player.' + method], { timeout: 4000 }, (e2) => {
      // Spotify fermé à l'ouverture du club : on le lance, puis on démarre la lecture
      if (e2 && cmd === 'play') {
        try { spawn('spotify', [], { detached: true, stdio: 'ignore' }).unref(); } catch (e) {}
        setTimeout(() => execFile('dbus-send', ['--print-reply', '--dest=org.mpris.MediaPlayer2.spotify', '/org/mpris/MediaPlayer2',
          'org.mpris.MediaPlayer2.Player.Play'], { timeout: 4000 }, () => {}), 15000);
      }
    });
  });
}
const pauseSpotify = () => spotify('pause');
async function checkClub() {
  if (!cfg.spotifyStop) return;
  try {
    const r = await fetch(signageBase() + '/api/club-state.php?screen=' + encodeURIComponent(cfg.screen || 'cours-co'), { cache: 'no-store' });
    const j = await r.json();
    if (!j || !j.success) return;
    const sleep = !!j.sleep;
    if (sleep && clubSleep === false) pauseSpotify();      // fermeture du club → pause
    if (!sleep && clubSleep === true) spotify('play');      // ouverture du club → reprise de la lecture
    clubSleep = sleep;
  } catch (e) { /* réseau coupé : on réessaie à la minute suivante */ }
}
setInterval(checkClub, 60 * 1000);
setTimeout(checkClub, 15 * 1000);

app.whenReady().then(() => {
  if (!cfg.autostartAsked) { enableAutostart(); cfg.autostartAsked = true; saveCfg(); }
  createWindow();
  startCapture();
});
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('before-quit', () => { quitting = true; stopCapture(); });
app.on('window-all-closed', () => app.quit());
