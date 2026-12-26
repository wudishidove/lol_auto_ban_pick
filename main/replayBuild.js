const https = require('https');
const fs = require('fs');
const path = require('path');
const {execFile} = require('child_process');
const {promisify} = require('util');
const {setTimeout: sleep} = require('timers/promises');

const DOWNLOAD_TIMEOUT_MS = 20_000;

function request(port, route, body, password, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: '127.0.0.1', port, path: route, rejectUnauthorized: false,
      method: body ? 'POST' : 'GET', auth: password ? 'riot:' + password : undefined,
      headers: body ? {'Content-Type': 'application/json'} : {},
    }, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { raw += chunk; });
      res.on('error', reject);
      res.on('end', () => {
        if (res.statusCode >= 300) return reject(Object.assign(new Error('HTTP ' + res.statusCode), {status: res.statusCode}));
        try { resolve(raw ? JSON.parse(raw) : null); } catch { resolve(raw); }
      });
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

// Preserve unrelated settings and the original encoding. Only touch the Replay API switch.
function enableReplay(root) {
  const file = path.join(root, 'Config', 'game.cfg');
  const original = fs.readFileSync(file, 'latin1');
  const flag = /^EnableReplayApi=[01][ \t]*$/im;
  if (/^EnableReplayApi=1[ \t]*$/im.test(original)) return () => {};
  const line = 'EnableReplayApi=1';
  const before = original.match(flag)?.[0];
  const newline = original.includes('\r\n') ? '\r\n' : '\n';
  const changed = before ? original.replace(flag, line)
    : original.replace(/^\[General\][ \t]*$/im, '$&' + newline + line);
  if (original === changed) throw new Error('config');
  fs.writeFileSync(file, changed, 'latin1');
  return () => {
    const current = fs.readFileSync(file, 'latin1');
    const restored = before ? current.replace(/^EnableReplayApi=1[ \t]*$/im, before)
      : current.replace(/^EnableReplayApi=1[ \t]*\r?\n/im, '');
    if (current !== restored) fs.writeFileSync(file, restored, 'latin1');
  };
}

async function gameProcesses() {
  const {stdout} = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "Get-Process -Name 'League of Legends' -ErrorAction SilentlyContinue | ForEach-Object { Write-Output ($_.Id.ToString() + ':' + $_.StartTime.ToFileTimeUtc()) }; exit 0"
  ], {windowsHide: true, timeout: 6000});
  return stdout.trim().split(/\s+/).filter(Boolean);
}

function additions(previous, items, time, duration = Infinity) {
  const counts = new Map(previous);
  const next = new Map();
  const entries = [];
  for (const {itemID, count} of items) {
    if (!itemID) continue;
    const n = Math.max(1, count || 1);
    next.set(itemID, (next.get(itemID) || 0) + n);
    const retained = Math.min(n, counts.get(itemID) || 0);
    counts.set(itemID, (counts.get(itemID) || 0) - retained);
    // The last high-speed replay snapshot can run beyond the match history clock.
    if (n > retained) entries.push({id: itemID, time: Math.floor(Math.min(time, duration)), count: n - retained});
  }
  return {next, entries};
}

function isCore(item) {
  // A free transformation (e.g. Seraph's Embrace) isn't a second purchase.
  return !!item?.inStore && (item.priceTotal >= 2000 || item.id === 3041)
    && !item.categories.includes('Boots') && !item.to.some(id => id < 10000 && id !== 2530);
}

// A shop undo may briefly restore all the components, then the same completed
// item can appear again. Keep the raw observations but count only settled items.
const SETTLE_SECONDS = 25;
function updateCore(events, inventory, time) {
  const seen = new Set();
  for (const entry of events) {
    if (!entry.core) continue;
    if (seen.has(entry.id) || (time - entry.time < SETTLE_SECONDS && !inventory.has(entry.id))) {
      entry.core = false;
    } else {
      seen.add(entry.id);
    }
  }
  return events.filter(e => e.core);
}

const REPLAY_SPEED = 256;
const SAMPLE_INTERVAL_MS = 4;

// Keep components through the requested core item, excluding later purchases
// observed while waiting for a possible shop undo.
function capturedSteps(events, limit) {
  if (!limit) return events;
  const last = events.filter(e => e.core)[limit - 1];
  return last ? events.slice(0, events.indexOf(last) + 1) : events;
}

async function record(auth, gameId, limit, report, signal) {
  if (!auth?.port || !auth.password) throw new Error('offline');
  if (!Number.isSafeInteger(gameId) || ![0, 2, 3].includes(limit)) throw new Error('match');
  const lcu = (route, body, timeoutMs) => request(auth.port, '/' + route, body, auth.password, timeoutMs);
  const live = (route, body) => request(2999, '/' + route, body);
  const config = () => lcu('lol-replays/v1/configuration');
  const phase = () => lcu('lol-gameflow/v1/gameflow-phase');
  const check = () => { if (signal.aborted) throw new Error('cancelled'); };
  async function guard() {
    const cfg = await config();
    if (!cfg.isReplaysEnabled || cfg.isPatching || cfg.isPlayingGame || cfg.isPlayingReplay
      || (await gameProcesses()).length || !['None', 'Lobby', 'EndOfGame'].includes(await phase())) throw new Error('busy');
    check();
  }

  report({stage: 'prepare'});
  await guard();
  const [game, user, champions, items, root] = await Promise.all([
    lcu('lol-match-history/v1/games/' + gameId), lcu('lol-summoner/v1/current-summoner'),
    lcu('lol-game-data/assets/v1/champion-summary.json'), lcu('lol-game-data/assets/v1/items.json'),
    lcu('data-store/v1/install-dir')
  ]);
  const player = game.participantIdentities.find(p => p.player.puuid === user.puuid);
  const me = game.participants.find(p => p.participantId === player?.participantId);
  const champ = champions.find(c => c.id === me?.championId);
  if (!champ || !me || game.mapId !== 11 || !game.gameDuration) throw new Error('match');
  const catalog = new Map(items.map(item => [item.id, item]));
  const meta = 'lol-replays/v1/metadata/' + gameId;
  const rofl = 'lol-replays/v1/rofls/' + gameId;
  let status;
  try { status = await lcu(meta); } catch (err) {
    if (err.status !== 404) throw err;
    const {gameVersion, gameType, queueId} = game;
    await lcu('lol-replays/v2/metadata/' + gameId + '/create', {gameVersion, gameType, queueId});
    status = await lcu(meta);
  }
  check();
  if (status.state === 'download') {
    report({stage: 'download', percent: 0});
    try {
      await lcu(rofl + '/download', {componentType: 'match-history'}, DOWNLOAD_TIMEOUT_MS);
    } catch (err) {
      if (err.message === 'timeout') throw new Error('downloadTimeout');
      throw err;
    }
    status = await lcu(meta);
  }
  for (let i = 0; status.state !== 'watch'; i++) {
    check();
    if (i >= 100 || /expired|incompatible|unsupported|lost|failed|error/i.test(status.state)) throw new Error('unavailable');
    report({stage: 'download', percent: status.downloadProgress});
    await sleep(600);
    status = await lcu(meta);
  }

  await guard();
  report({stage: 'launch'});
  let restore;
  try { restore = enableReplay(root); } catch { throw new Error('config'); }
  const restoreOnExit = () => {
    try { restore(); } catch { /* No UI available during shutdown. */ }
  };
  process.once('exit', restoreOnExit);
  let processKey;
  const events = [];
  let inventory = new Map();
  let time = 0;
  let lastProgress = Date.now();
  let playbackSpeed;
  let lastReport = 0;
  let done = false;
  let warning;
  try {
    await lcu(rofl + '/watch', {componentType: 'match-history'});
    for (let i = 0; i < 75; i++) {
      await sleep(800);
      const cfg = await config();
      if (cfg.isPlayingGame) throw new Error('busy');
      if (!cfg.isPlayingReplay) {
        if (processKey) throw new Error('stopped');
        continue;
      }
      if (!processKey) {
        const keys = await gameProcesses();
        if (keys.length !== 1) continue;
        processKey = keys[0];
      }
      check();
      const playback = await live('replay/playback').catch(() => null);
      if (!playback) continue;
      await live('replay/playback', {speed: REPLAY_SPEED, paused: false});
      playbackSpeed = (await live('replay/playback')).speed;
      break;
    }
    if (!playbackSpeed) throw new Error('playback');
    try { restore(); } catch { throw new Error('config'); }
    process.removeListener('exit', restoreOnExit);
    lastProgress = Date.now();
    let failures = 0;
    while (!done) {
      check();
      const data = await live('liveclientdata/allgamedata').catch(() => null);
      if (!data?.allPlayers?.length) {
        if (++failures >= 6) throw new Error('stopped');
        await sleep(400);
        continue;
      }
      failures = 0;
      const current = data.gameData.gameTime;
      if (current < time - 1) throw new Error('stopped');
      if (current > time) lastProgress = Date.now();
      if (Date.now() - lastProgress > 18000) throw new Error('stopped');
      time = current;
      const target = data.allPlayers.find(p => p.team === (me.teamId === 100 ? 'ORDER' : 'CHAOS')
        && (p.championName === champ.name || p.rawChampionName === 'game_character_displayname_' + champ.alias));
      if (!target) throw new Error('match');
      const {next, entries} = additions(inventory, target.items, time, game.gameDuration);
      inventory = next;
      for (const entry of entries) {
        const item = catalog.get(entry.id);
        if (entry.id === 3340 || item?.categories.includes('Trinket')) continue;
        events.push({...entry, core: isCore(item)});
      }
      const core = updateCore(events, inventory, time);
      done = (limit > 0 && core.length >= limit && time - core[limit - 1].time >= SETTLE_SECONDS)
        || time >= game.gameDuration - 1;
      if (Date.now() - lastReport > 700 || entries.length || done) {
        report({stage: 'recording', speed: playbackSpeed, time: Math.min(time, game.gameDuration), duration: game.gameDuration,
          steps: capturedSteps(events, limit)});
        lastReport = Date.now();
      }
      if (!done) await sleep(SAMPLE_INTERVAL_MS);
    }
  } catch (error) {
    if (!events.length) throw error;
    warning = signal.aborted ? 'cancelled' : 'stopped';
  } finally {
    try {
      // A replay is the only game process we ever close. Recheck identity, phase and type.
      if (processKey && (await gameProcesses()).includes(processKey)) {
        const cfg = await config();
        if (cfg.isPlayingReplay && !cfg.isPlayingGame && !['InProgress', 'Reconnect', 'GameStart'].includes(await phase())) {
          process.kill(Number(processKey.split(':')[0]));
        } else warning = 'close';
      }
    } catch { warning = 'close'; }
    try { restore(); } catch { throw new Error('config'); }
    process.removeListener('exit', restoreOnExit);
  }
  if (!events.length) throw new Error('empty');
  return {events: capturedSteps(events, limit), warning};
}

function register(ipcMain, getWindow, getAuth) {
  let job;
  ipcMain.on('build-stop', event => {
    if (event.sender === getWindow()?.webContents) job?.abort();
  });
  ipcMain.handle('build-record', async ({sender}, gameId, limit) => {
    if (job || sender !== getWindow()?.webContents) return {error: 'busy'};
    job = new AbortController();
    const stop = () => job?.abort();
    sender.once('destroyed', stop);
    try {
      return await record(getAuth(), gameId, limit, state => {
        if (!sender.isDestroyed()) sender.send('build-progress', state);
      }, job.signal);
    } catch (err) {
      return {error: job.signal.aborted ? 'cancelled' : err.message};
    } finally {
      sender.removeListener('destroyed', stop);
      job = null;
    }
  });
}

module.exports = {register, record, additions, isCore, enableReplay, updateCore, capturedSteps};
