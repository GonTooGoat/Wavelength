// Wavelength — Live API Connectors (Zero-Key Metadata + Optional Live Activity Sync)
// Works directly from the browser for iTunes, Open Library, AniList, Last.fm, and TMDB.
// Steam uses the local server.js /api/steam endpoint when running on localhost.

const API_KEYS_STORAGE = 'wavelength_api_config_v1';

function loadApiConfig() {
  try {
    return JSON.parse(localStorage.getItem(API_KEYS_STORAGE) || '{}');
  } catch {
    return {};
  }
}

function saveApiConfig(cfg) {
  try {
    localStorage.setItem(API_KEYS_STORAGE, JSON.stringify(cfg));
  } catch {
    // ignore quota errors
  }
}

// ============================================================================
// 1. Live Metadata Search (Powers "+ Log or Drop Media" auto-fill & real art)
// ============================================================================

async function searchItunesMusic(query) {
  const url = `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&entity=song&limit=6`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`iTunes HTTP ${res.status}`);
  const data = await res.json();
  return (data.results || []).map(r => ({
    type: 'music',
    title: r.trackName || r.collectionName || 'Untitled',
    creator: r.artistName || 'Unknown Artist',
    genre: r.primaryGenreName || 'Music',
    minutes: r.trackTimeMillis ? Math.max(1, Math.round(r.trackTimeMillis / 60000)) : 3.5,
    year: r.releaseDate ? String(r.releaseDate).slice(0, 4) : '',
    imageUrl: (r.artworkUrl100 || '').replace('100x100bb', '300x300bb'),
    source: 'itunes',
  }));
}

async function searchOpenLibraryBooks(query) {
  const url = `https://openlibrary.org/search.json?q=${encodeURIComponent(query)}&limit=6`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Open Library HTTP ${res.status}`);
  const data = await res.json();
  return (data.docs || []).map(d => ({
    type: 'books',
    title: d.title || 'Untitled',
    creator: (d.author_name && d.author_name[0]) || 'Unknown Author',
    genre: (d.subject && d.subject[0]) || 'Books',
    pages: d.number_of_pages_median || 260,
    minutes: Math.round((d.number_of_pages_median || 260) * 1.4),
    year: d.first_publish_year ? String(d.first_publish_year) : '',
    imageUrl: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : '',
    source: 'openlibrary',
  }));
}

async function searchAniListMedia(query) {
  const gql = `
    query ($search: String) {
      Page(perPage: 6) {
        media(search: $search, type: ANIME, sort: POPULARITY_DESC) {
          id
          title { english romaji }
          genres
          episodes
          averageScore
          seasonYear
          coverImage { medium large }
          studios(isMain: true) { nodes { name } }
        }
      }
    }
  `;
  const res = await fetch('https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query: gql, variables: { search: query } }),
  });
  if (!res.ok) throw new Error(`AniList HTTP ${res.status}`);
  const json = await res.json();
  return (json.data?.Page?.media || []).map(m => ({
    type: 'games',
    title: m.title?.english || m.title?.romaji || 'Untitled',
    creator: m.studios?.nodes?.[0]?.name || 'Anime',
    genre: m.genres?.[0] || 'Anime',
    minutes: (m.episodes || 1) * 24,
    year: m.seasonYear ? String(m.seasonYear) : '',
    imageUrl: m.coverImage?.large || m.coverImage?.medium || '',
    source: 'anilist',
  }));
}

async function searchTmdbMedia(query, apiKey) {
  if (!apiKey) {
    throw new Error('Add a free TMDB API key inside Live APIs to search real movie/TV posters.');
  }
  const url = `https://api.themoviedb.org/3/search/multi?api_key=${encodeURIComponent(apiKey)}&query=${encodeURIComponent(query)}&include_adult=false`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`TMDB HTTP ${res.status} — check your API key`);
  const data = await res.json();
  return (data.results || [])
    .filter(r => r.media_type === 'movie' || r.media_type === 'tv')
    .slice(0, 6)
    .map(r => ({
      type: 'film',
      title: r.title || r.name || 'Untitled',
      creator: r.media_type === 'tv' ? 'TV Series' : 'Movie',
      genre: r.media_type === 'tv' ? 'TV Series' : 'Cinema',
      minutes: r.media_type === 'tv' ? 50 : 110,
      year: (r.release_date || r.first_air_date || '').slice(0, 4),
      imageUrl: r.poster_path ? `https://image.tmdb.org/t/p/w342${r.poster_path}` : '',
      source: 'tmdb',
    }));
}

async function searchLiveCatalog(type, query, apiConfig = {}) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  if (type === 'music') return searchItunesMusic(q);
  if (type === 'books') return searchOpenLibraryBooks(q);
  if (type === 'games') return searchAniListMedia(q);
  if (type === 'film') return searchTmdbMedia(q, apiConfig.tmdbKey);
  return [];
}

// ============================================================================
// 2. Live User Activity Sync (AniList = NO KEY! Last.fm / Steam = Free Key)
// ============================================================================

// AniList public user list sync (no API key needed!)
async function syncAniListUser(username) {
  const user = String(username || '').trim();
  if (!user) throw new Error('Enter an AniList username.');
  const gql = `
    query ($userName: String) {
      MediaListCollection(userName: $userName, type: ANIME) {
        lists {
          name
          entries {
            status
            score(format: POINT_5)
            progress
            updatedAt
            media {
              title { english romaji }
              genres
              duration
              coverImage { large medium }
              studios(isMain: true) { nodes { name } }
            }
          }
        }
      }
    }
  `;
  const res = await fetch('https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query: gql, variables: { userName: user } }),
  });
  if (!res.ok) throw new Error(`AniList HTTP ${res.status} — make sure the profile is public`);
  const json = await res.json();
  if (json.errors?.length) throw new Error(json.errors[0].message || 'AniList error');

  const lists = json.data?.MediaListCollection?.lists || [];
  const entries = lists.flatMap(l => l.entries || []);
  const events = [];
  let liveItem = null;

  for (const en of entries.slice(0, 40)) {
    const m = en.media;
    if (!m) continue;
    const title = m.title?.english || m.title?.romaji || 'Untitled';
    const statusMap = { CURRENT: 'watching', COMPLETED: 'finished', PLANNING: 'want', PAUSED: 'paused', DROPPED: 'dropped' };
    const status = statusMap[en.status] || 'watching';
    const ts = en.updatedAt ? new Date(en.updatedAt * 1000).toISOString() : new Date().toISOString();
    const imageUrl = m.coverImage?.large || m.coverImage?.medium || '';
    const creator = m.studios?.nodes?.[0]?.name || 'Anime';
    const genre = m.genres?.[0] || 'Anime';
    const ev = {
      id: `live_al_${Math.random().toString(36).slice(2, 8)}`,
      userId: 'me',
      type: 'games',
      title,
      creator,
      genre,
      rating: en.score > 0 ? en.score : 0,
      minutes: Math.max(24, (en.progress || 1) * (m.duration || 24)),
      count: 1,
      status,
      imageUrl,
      source: 'anilist',
      ts,
    };
    events.push(ev);
    if (!liveItem && en.status === 'CURRENT') {
      liveItem = { type: 'games', verb: 'watching', title, sub: `Ep. ${en.progress || 1} · AniList`, imageUrl, grad: 'linear-gradient(135deg, #9b7bff, #0f172a)' };
    }
  }
  return { events, liveItem, label: `AniList @${user}` };
}

// Last.fm recent tracks + real "now playing" (free API key, works across Spotify / Apple Music / YT Music!)
async function syncLastFmUser(username, apiKey) {
  const user = String(username || '').trim();
  const key = String(apiKey || '').trim();
  if (!user || !key) throw new Error('Enter both your Last.fm username and free API key.');

  const url = `https://ws.audioscrobbler.com/2.0/?method=user.getrecenttracks&user=${encodeURIComponent(user)}&api_key=${encodeURIComponent(key)}&format=json&limit=50`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Last.fm HTTP ${res.status}`);
  const data = await res.json();
  if (data.error) throw new Error(data.message || `Last.fm error ${data.error}`);

  const tracks = data.recenttracks?.track || [];
  const agg = new Map();
  let liveItem = null;

  for (const t of tracks) {
    const title = t.name;
    const creator = t.artist?.['#text'] || 'Unknown Artist';
    const imageUrl = (t.image || []).find(im => im.size === 'large' || im.size === 'extralarge')?.['#text'] || '';
    const isNow = t['@attr']?.nowplaying === 'true';
    const ts = isNow ? new Date().toISOString() : (t.date?.uts ? new Date(Number(t.date.uts) * 1000).toISOString() : new Date().toISOString());

    if (isNow && !liveItem) {
      liveItem = { type: 'music', verb: 'listening to', title, sub: `${creator} · Last.fm live`, imageUrl, grad: 'linear-gradient(135deg, #ff5c77, #5b2c6f)' };
    }

    const k = `${title.toLowerCase()}||${creator.toLowerCase()}`;
    if (!agg.has(k)) {
      agg.set(k, { title, creator, imageUrl, count: 0, ts });
    }
    const g = agg.get(k);
    g.count += 1;
    if (ts > g.ts) g.ts = ts;
  }

  const events = [...agg.values()].map(it => ({
    id: `live_lfm_${Math.random().toString(36).slice(2, 8)}`,
    userId: 'me',
    type: 'music',
    title: it.title,
    creator: it.creator,
    genre: 'Last.fm Live',
    rating: 0,
    minutes: Math.round(it.count * 3.5),
    count: it.count,
    status: 'listened',
    imageUrl: it.imageUrl,
    source: 'lastfm',
    ts: it.ts,
  }));

  return { events, liveItem, label: `Last.fm @${user}` };
}

// Steam recently played games (via local /api/steam route in server.js to bypass browser CORS)
async function syncSteamUser(steamId, apiKey) {
  const sid = String(steamId || '').trim();
  const key = String(apiKey || '').trim();
  if (!sid || !key) throw new Error('Enter both your SteamID64 and free Steam Web API key.');

  const url = `/api/steam?steamid=${encodeURIComponent(sid)}&key=${encodeURIComponent(key)}`;
  const res = await fetch(url);
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(errText || `Steam proxy HTTP ${res.status} — make sure server.js is running`);
  }
  const data = await res.json();
  const games = data.response?.games || [];
  const events = games.map(g => ({
    id: `live_st_${g.appid}`,
    userId: 'me',
    type: 'games',
    title: g.name,
    creator: 'Steam Library',
    genre: 'PC Gaming',
    rating: 0,
    minutes: Number(g.playtime_2weeks || g.playtime_forever || 60),
    count: 1,
    status: 'playing',
    imageUrl: `https://cdn.cloudflare.steamstatic.com/steam/apps/${g.appid}/header.jpg`,
    source: 'steam',
    ts: new Date().toISOString(),
  }));

  const topGame = games[0];
  const liveItem = topGame ? {
    type: 'games',
    verb: 'playing',
    title: topGame.name,
    sub: `${((topGame.playtime_2weeks || 0) / 60).toFixed(1)} hrs past 2w · Steam`,
    imageUrl: `https://cdn.cloudflare.steamstatic.com/steam/apps/${topGame.appid}/header.jpg`,
    grad: 'linear-gradient(135deg, #6366f1, #0f172a)',
  } : null;

  return { events, liveItem, label: `Steam (${games.length} games)` };
}
