import PouchDB from 'pouchdb';
import axios from 'axios';

const db = new PouchDB('matchBuilds');
const icons = new Map();

// Fetch through the local authenticated proxy. Never forward LCU headers to a CDN.
export function itemImage(id, iconPath) {
  if (!icons.has(id)) {
    const fallback = 'https://raw.communitydragon.org/latest/game/assets/items/icons2d/';
    const remote = iconPath ? fallback + iconPath.split('/').pop().toLowerCase()
      : 'https://cdn.communitydragon.org/latest/item/' + id;
    if (!iconPath?.startsWith('/lol-game-data/assets/')) return Promise.resolve(remote);
    const image = axios.get('/lol' + iconPath, {responseType: 'blob', timeout: 5000})
      .then(({data}) => {
        if (!data.type.startsWith('image/')) throw new Error('missing');
        return URL.createObjectURL(data);
      }).catch(() => {
        icons.delete(id);
        return remote;
      });
    icons.set(id, image);
  }
  return icons.get(id);
}

export async function getBuilds() {
  const result = await db.allDocs({include_docs: true});
  return result.rows.map(row => row.doc).sort((a, b) => b.gameCreation - a.gameCreation);
}

export function saveBuild(match, steps, recorded) {
  return db.put({...match, _id: String(match.gameId), steps, recorded});
}

export function deleteBuild(build) {
  return db.remove(build);
}

export async function loadItems(port, language) {
  const locale = language === 'en' ? 'en_us' : 'zh_tw';
  const list = port ? await axios.get('/lol/lol-game-data/assets/v1/items.json', {timeout: 5000})
    .then(r => r.data).catch(() => null) : null;
  const items = Array.isArray(list) ? list : await fetch(
    `https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/${locale}/v1/items.json`
  ).then(res => res.json());
  return new Map(items.filter(i => i.name).map(i => [i.id, i]));
}

export function clock(seconds) {
  if (seconds == null) return '';
  return [Math.floor(seconds / 60), Math.floor(seconds % 60)].map(n => String(n).padStart(2, '0')).join(':');
}

export function readClock(text) {
  if (!text.trim()) return null;
  const match = /^(\d{1,3}):([0-5]\d)$/.exec(text.trim());
  return match ? Number(match[1]) * 60 + Number(match[2]) : NaN;
}

export function selectSteps(events, limit) {
  return limit ? events.filter(e => e.core).slice(0, limit) : events;
}
