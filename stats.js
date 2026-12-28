// Wavelength — Real Event-Based Stats Engine & Client-Side Importers
// Computes Taste Sync %, Circle Focus Recaps, Awards, Charts & Personal Recaps live from state.events.

const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const CLOCK_BUCKETS = [
  { label: '6a', hours: [5, 6, 7] },
  { label: '9a', hours: [8, 9, 10] },
  { label: '12p', hours: [11, 12, 13] },
  { label: '3p', hours: [14, 15, 16] },
  { label: '6p', hours: [17, 18, 19] },
  { label: '9p', hours: [20, 21, 22] },
  { label: '12a', hours: [23, 0, 1] },
  { label: '3a', hours: [2, 3, 4] },
];

const BAR_COLORS = ['#ff5c77', '#9b7bff', '#f5b942', '#34d399', '#60a5fa', '#ec4899'];

function normKey(title = '') {
  return String(title).trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function fmtHours(minutes = 0) {
  const hrs = minutes / 60;
  return hrs >= 10 ? `${hrs.toFixed(1)} hrs` : `${hrs.toFixed(1)} hrs`;
}

function stdDev(nums) {
  if (nums.length <= 1) return 0;
  const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
  const v = nums.reduce((s, n) => s + (n - mean) ** 2, 0) / nums.length;
  return Math.sqrt(v);
}

// Return events within last N days (0 = all time)
function filterWindow(events, days = 7) {
  if (!days) return events;
  const cutoff = Date.now() - days * 86400000;
  return events.filter(ev => {
    const t = new Date(ev.ts).getTime();
    return Number.isFinite(t) && t >= cutoff;
  });
}

// Compute real Taste Sync % between two users based on shared titles + rating agreement
function computeTasteSync(events, userA, userB) {
  if (userA === userB) return 100;
  const mapA = new Map();
  const mapB = new Map();

  for (const ev of events) {
    if (ev.status === 'want') continue;
    const k = `${ev.type}:${normKey(ev.title)}`;
    if (!k) continue;
    if (ev.userId === userA) {
      const prev = mapA.get(k);
      if (!prev || (ev.rating && (!prev.rating || ev.ts > prev.ts))) {
        mapA.set(k, { rating: ev.rating, genre: ev.genre, type: ev.type });
      }
    } else if (ev.userId === userB) {
      const prev = mapB.get(k);
      if (!prev || (ev.rating && (!prev.rating || ev.ts > prev.ts))) {
        mapB.set(k, { rating: ev.rating, genre: ev.genre, type: ev.type });
      }
    }
  }

  let shared = 0;
  let ratingSimSum = 0;
  let ratedShared = 0;
  const genresA = new Set([...mapA.values()].map(x => x.genre).filter(Boolean));
  const genresB = new Set([...mapB.values()].map(x => x.genre).filter(Boolean));

  for (const [k, a] of mapA.entries()) {
    const b = mapB.get(k);
    if (!b) continue;
    shared++;
    if (a.rating && b.rating) {
      ratedShared++;
      ratingSimSum += Math.max(0, 1 - Math.abs(a.rating - b.rating) / 4);
    }
  }

  let genreShared = 0;
  for (const g of genresA) if (genresB.has(g)) genreShared++;
  const genreUnion = new Set([...genresA, ...genresB]).size || 1;
  const unionItems = new Set([...mapA.keys(), ...mapB.keys()]).size || 1;

  if (shared === 0 && genreShared === 0) return 0;

  const overlapScore = shared / unionItems; // 0..1
  const ratingScore = ratedShared > 0 ? ratingSimSum / ratedShared : 0.78;
  const genreScore = genreShared / genreUnion;

  // Weighted blend tuned for friend-group readability
  const raw = 100 * (0.48 * Math.min(1, overlapScore * 2.1) + 0.34 * ratingScore + 0.18 * genreScore);
  return Math.max(12, Math.min(99, Math.round(raw)));
}

function getSharedCount(events, userA, userB) {
  const setA = new Set(events.filter(e => e.userId === userA && e.status !== 'want').map(e => `${e.type}:${normKey(e.title)}`));
  const setB = new Set(events.filter(e => e.userId === userB && e.status !== 'want').map(e => `${e.type}:${normKey(e.title)}`));
  let n = 0;
  for (const k of setA) if (setB.has(k)) n++;
  return n;
}

function buildClockSpark(events) {
  const counts = CLOCK_BUCKETS.map(b => ({ label: b.label, raw: 0 }));
  for (const ev of events) {
    const h = new Date(ev.ts).getHours();
    const idx = CLOCK_BUCKETS.findIndex(b => b.hours.includes(h));
    if (idx >= 0) counts[idx].raw += ev.count || 1;
  }
  const max = Math.max(...counts.map(c => c.raw), 1);
  return counts.map(c => ({ label: c.label, v: Math.round((c.raw / max) * 100), raw: c.raw }));
}

function buildDaySpark(events) {
  const order = [1, 2, 3, 4, 5, 6, 0]; // Mon..Sun
  const rawByDay = {};
  order.forEach(d => { rawByDay[d] = 0; });
  for (const ev of events) {
    const d = new Date(ev.ts).getDay();
    rawByDay[d] = (rawByDay[d] || 0) + (ev.count || 1);
  }
  const max = Math.max(...Object.values(rawByDay), 1);
  return order.map(d => ({
    label: DAY_LABELS[d],
    v: Math.round((rawByDay[d] / max) * 100),
    raw: rawByDay[d],
  }));
}

function groupByGenre(events, weightFn) {
  const map = new Map();
  let total = 0;
  for (const ev of events) {
    const g = ev.genre || 'Other';
    const w = weightFn(ev);
    map.set(g, (map.get(g) || 0) + w);
    total += w;
  }
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([label, val], i) => ({
      label,
      raw: val,
      pct: total ? Math.round((val / total) * 100) : 0,
      color: BAR_COLORS[i % BAR_COLORS.length],
    }));
}

function computeCircleWatchlistOverlap(circle, events) {
  const members = new Set(circle.members);
  const byTitle = new Map();
  for (const ev of events) {
    if (!members.has(ev.userId) || ev.type !== 'film' || ev.status !== 'want') continue;
    const k = normKey(ev.title);
    if (!byTitle.has(k)) {
      byTitle.set(k, {
        title: ev.title,
        runtime: ev.minutes ? `${ev.minutes} min` : 'Film',
        mood: ev.genre || 'Watchlist pick',
        users: new Set(),
      });
    }
    byTitle.get(k).users.add(ev.userId);
  }
  return [...byTitle.values()]
    .map(item => ({ title: item.title, votes: item.users.size, runtime: item.runtime, mood: item.mood }))
    .filter(item => item.votes >= 2)
    .sort((a, b) => b.votes - a.votes);
}

// Specialized live recap generator for any Circle
function computeCircleRecap(circle, allEvents, users, windowDays = 7) {
  const members = new Set(circle.members);
  const winEvents = filterWindow(allEvents, windowDays).filter(e => members.has(e.userId) && e.status !== 'want');
  const focusEvents = circle.focus === 'all' ? winEvents : winEvents.filter(e => e.type === circle.focus);
  const windowLabel = windowDays === 0 ? 'All Time' : windowDays === 30 ? 'Last 30 Days' : 'Last 7 Days';

  const byUserCounts = {};
  const byUserMinutes = {};
  const byUserPages = {};
  const byUserNight = {};
  for (const ev of focusEvents) {
    const c = ev.count || 1;
    byUserCounts[ev.userId] = (byUserCounts[ev.userId] || 0) + c;
    byUserMinutes[ev.userId] = (byUserMinutes[ev.userId] || 0) + (ev.minutes || 0);
    byUserPages[ev.userId] = (byUserPages[ev.userId] || 0) + (ev.pages || 0);
    const hr = new Date(ev.ts).getHours();
    if (hr >= 23 || hr < 4) {
      byUserNight[ev.userId] = (byUserNight[ev.userId] || 0) + (ev.minutes || c * 3.5);
    }
  }

  const topUser = (map) => {
    const entries = Object.entries(map).sort((a, b) => b[1] - a[1]);
    return entries[0] ? { userId: entries[0][0], val: entries[0][1] } : { userId: circle.members[0] || 'me', val: 0 };
  };

  // Item aggregates
  const itemMap = new Map();
  for (const ev of focusEvents) {
    const k = `${ev.type}:${normKey(ev.title)}`;
    if (!itemMap.has(k)) {
      itemMap.set(k, {
        title: ev.title, creator: ev.creator || '', type: ev.type,
        plays: 0, minutes: 0, pages: 0, users: new Set(), ratings: [], userRatings: [],
      });
    }
    const it = itemMap.get(k);
    it.plays += ev.count || 1;
    it.minutes += ev.minutes || 0;
    it.pages += ev.pages || 0;
    it.users.add(ev.userId);
    if (ev.rating) {
      it.ratings.push(ev.rating);
      it.userRatings.push({ userId: ev.userId, rating: ev.rating });
    }
  }
  const items = [...itemMap.values()];

  const base = {
    id: circle.id,
    name: circle.name,
    emoji: circle.emoji,
    focus: circle.focus,
    accent: circle.accent,
    eventCount: focusEvents.length,
    isComputed: true,
    storyGradient: circle.recap?.storyGradient || `linear-gradient(155deg, ${circle.accent} 0%, #312e81 58%, #0f172a 100%)`,
  };

  if (focusEvents.length === 0) {
    return {
      ...base,
      weekLabel: `${windowLabel} · ${MEDIA_META[circle.focus]?.label || 'All Media'} Focus`,
      heroStat: '0 logs',
      heroLabel: 'No activity in this window yet',
      heroSub: 'Drop media or import your history to populate live stats',
      secondStat: '—',
      secondLabel: 'Waiting for overlap',
      secondSub: 'Add 2+ members’ logs to compute consensus',
      chartTitle: 'Activity Breakdown',
      bars: [],
      sparkTitle: 'Activity Timeline',
      spark: buildDaySpark([]),
      awards: [],
      topListTitle: 'Top Picks',
      topList: [],
    };
  }

  // ---- MUSIC FOCUS ----
  if (circle.focus === 'music') {
    const totalMins = focusEvents.reduce((s, e) => s + (e.minutes || 3.5 * (e.count || 1)), 0);
    const totalPlays = focusEvents.reduce((s, e) => s + (e.count || 1), 0);
    const spark = buildClockSpark(focusEvents);
    const peak = [...spark].sort((a, b) => b.raw - a.raw)[0];
    const sharedTracks = items.filter(it => it.users.size >= 2);
    const overlapPct = items.length ? Math.round((sharedTracks.length / items.length) * 100) : 0;
    const nightOwl = topUser(byUserNight);
    const topListener = topUser(byUserMinutes);
    const topTrack = [...items].sort((a, b) => b.plays - a.plays)[0];

    // Most replayed single track by a user
    const userTrackPlays = {};
    for (const ev of focusEvents) {
      const k = `${ev.userId}||${ev.title}`;
      userTrackPlays[k] = (userTrackPlays[k] || 0) + (ev.count || 1);
    }
    const obsEntry = Object.entries(userTrackPlays).sort((a, b) => b[1] - a[1])[0];
    const [obsUser, obsTitle] = obsEntry ? obsEntry[0].split('||') : ['me', topTrack?.title || ''];

    const bars = groupByGenre(focusEvents, e => e.minutes || 3.5 * (e.count || 1)).map(b => ({
      ...b,
      value: `${(b.raw / 60).toFixed(1)} hrs`,
    }));

    return {
      ...base,
      weekLabel: `${windowLabel} · Music Focus · ${totalPlays} plays`,
      heroStat: fmtHours(totalMins),
      heroLabel: 'Total Circle Listening Time',
      heroSub: `${totalPlays} total plays · peak clock window ${peak?.label || '12a'}`,
      secondStat: `${overlapPct}%`,
      secondLabel: 'Shared Track Overlap',
      secondSub: `${sharedTracks.length} of ${items.length} tracks played by 2+ friends`,
      chartTitle: 'Circle Genre Split',
      bars,
      sparkTitle: 'When This Circle Listens (24h Clock)',
      spark,
      awards: [
        { emoji: '🦉', title: 'Night-Owl Listener', userId: nightOwl.userId, detail: `${(nightOwl.val / 60).toFixed(1)} hrs between 11 PM – 4 AM` },
        { emoji: '🎧', title: 'Top Streamer', userId: topListener.userId, detail: `${(topListener.val / 60).toFixed(1)} hrs listened in window` },
        { emoji: '🔁', title: 'Obsession Champion', userId: obsUser, detail: `Played “${obsTitle}” ${obsEntry?.[1] || 0}×` },
      ],
      topListTitle: 'Circle Top Tracks',
      topList: [...items].sort((a, b) => b.plays - a.plays).slice(0, 5).map((it, i) => ({
        rank: i + 1,
        title: it.title,
        sub: `${it.creator} · ${it.users.size}/${circle.members.length} members`,
        metric: `${it.plays} plays`,
      })),
    };
  }

  // ---- FILM & TV FOCUS ----
  if (circle.focus === 'film') {
    const totalMins = focusEvents.reduce((s, e) => s + (e.minutes || 95), 0);
    const ratedItems = items.filter(it => it.ratings.length > 0).map(it => {
      const avg = it.ratings.reduce((a, b) => a + b, 0) / it.ratings.length;
      const spread = stdDev(it.ratings);
      return { ...it, avg, spread, minR: Math.min(...it.ratings), maxR: Math.max(...it.ratings) };
    });

    const consensusPick = [...ratedItems].filter(i => i.ratings.length >= 2).sort((a, b) => (b.avg - b.spread) - (a.avg - a.spread))[0] || ratedItems[0];
    const divisivePick = [...ratedItems].filter(i => i.ratings.length >= 2).sort((a, b) => b.spread - a.spread)[0];
    const watcher = topUser(byUserCounts);

    // Biggest hot take (user rating furthest from item mean)
    let hotTake = { userId: circle.members[0], title: '', diff: 0, rating: 0, avg: 0 };
    for (const it of ratedItems) {
      if (it.userRatings.length < 2) continue;
      for (const ur of it.userRatings) {
        const diff = Math.abs(ur.rating - it.avg);
        if (diff > hotTake.diff) hotTake = { userId: ur.userId, title: it.title, diff, rating: ur.rating, avg: it.avg };
      }
    }

    const bars = [...ratedItems].sort((a, b) => b.avg - a.avg).slice(0, 4).map((it, i) => ({
      label: it.spread >= 0.9 ? `${it.title} (Divisive)` : it.title,
      pct: Math.round((it.avg / 5) * 100),
      value: it.ratings.length >= 2 && it.spread >= 0.9 ? `${it.minR}–${it.maxR}★` : `${it.avg.toFixed(1)}★ avg`,
      color: it.spread >= 0.9 ? '#ff5c77' : BAR_COLORS[(i + 2) % BAR_COLORS.length],
    }));

    return {
      ...base,
      weekLabel: `${windowLabel} · Film & TV Focus · ${focusEvents.length} logs`,
      heroStat: `${focusEvents.length} logs`,
      heroLabel: 'Films & Episodes Watched',
      heroSub: `${fmtHours(totalMins)} total runtime across ${circle.members.length} members`,
      secondStat: consensusPick ? `${consensusPick.avg.toFixed(1)} ★` : '—',
      secondLabel: 'Highest Consensus Pick',
      secondSub: consensusPick ? `${consensusPick.title} (${consensusPick.users.size} watched)` : 'Need more ratings',
      chartTitle: 'Rating Spread (Consensus vs Divisive)',
      bars,
      sparkTitle: 'Watch Activity Through the Week',
      spark: buildDaySpark(focusEvents),
      awards: [
        { emoji: '🍿', title: 'Most Active Watcher', userId: watcher.userId, detail: `${watcher.val} films/episodes logged` },
        ...(hotTake.diff > 0 ? [{ emoji: '🌶️', title: 'Hottest Take', userId: hotTake.userId, detail: `${hotTake.rating}★ on ${hotTake.title} (avg ${hotTake.avg.toFixed(1)}★)` }] : []),
        ...(divisivePick ? [{ emoji: '⚖️', title: 'Most Divisive', userId: consensusPick?.userId || 'me', detail: `${divisivePick.title} spanned ${divisivePick.minR}★–${divisivePick.maxR}★` }] : []),
      ],
      topListTitle: 'Highest Rated This Window',
      topList: [...ratedItems].sort((a, b) => b.avg - a.avg).slice(0, 5).map((it, i) => ({
        rank: i + 1,
        title: it.title,
        sub: `${it.users.size}/${circle.members.length} watched · spread ±${it.spread.toFixed(1)}`,
        metric: `${it.avg.toFixed(1)}★`,
      })),
    };
  }

  // ---- BOOKS FOCUS ----
  if (circle.focus === 'books') {
    const totalPages = focusEvents.reduce((s, e) => s + (e.pages || 0), 0);
    const finished = focusEvents.filter(e => e.status === 'finished').length;
    const reader = topUser(byUserPages);
    const buddyReads = items.filter(it => it.users.size >= 2);
    const syncPct = items.length ? Math.round((buddyReads.length / items.length) * 100) : 0;

    const bars = groupByGenre(focusEvents, e => e.pages || 100).map(b => ({
      ...b,
      value: `${b.raw} pgs`,
    }));

    return {
      ...base,
      weekLabel: `${windowLabel} · Reading Focus · ${focusEvents.length} logs`,
      heroStat: `${totalPages.toLocaleString()} pgs`,
      heroLabel: 'Pages Read Together',
      heroSub: `${finished} finished · ${buddyReads.length} shared buddy reads`,
      secondStat: `${syncPct}%`,
      secondLabel: 'Buddy Read Sync',
      secondSub: buddyReads[0] ? `${buddyReads[0].title} — ${buddyReads[0].users.size}/${circle.members.length} reading` : 'Start a shared read!',
      chartTitle: 'Circle Reading Moods',
      bars,
      sparkTitle: 'Reading Activity by Day',
      spark: buildDaySpark(focusEvents),
      awards: [
        { emoji: '📚', title: 'Page Turner', userId: reader.userId, detail: `${reader.val.toLocaleString()} pages logged` },
        { emoji: '✨', title: 'Buddy-Read Pick', userId: [...(buddyReads[0]?.users || ['me'])][0], detail: buddyReads[0] ? `${buddyReads[0].title} (${buddyReads[0].users.size} members)` : 'Solo reading streak' },
      ],
      topListTitle: 'Active Books & Buddy Reads',
      topList: [...items].sort((a, b) => b.users.size - a.users.size || b.pages - a.pages).slice(0, 5).map((it, i) => ({
        rank: i + 1,
        title: it.title,
        sub: `${it.creator} · ${it.users.size}/${circle.members.length} members`,
        metric: `${it.pages} pgs`,
      })),
    };
  }

  // ---- ALL-MEDIA / GAMES FOCUS ----
  const matrix = [];
  for (let i = 0; i < circle.members.length; i++) {
    for (let j = i + 1; j < circle.members.length; j++) {
      const a = circle.members[i], b = circle.members[j];
      const pct = computeTasteSync(allEvents, a, b);
      if (pct > 0) matrix.push({ a, b, pct });
    }
  }
  matrix.sort((x, y) => y.pct - x.pct);
  const avgSync = matrix.length ? Math.round(matrix.reduce((s, p) => s + p.pct, 0) / matrix.length) : 0;

  // Media-type mix bars
  const byType = { music: 0, film: 0, books: 0, games: 0 };
  for (const ev of focusEvents) byType[ev.type] = (byType[ev.type] || 0) + (ev.count || 1);
  const totalT = Object.values(byType).reduce((a, b) => a + b, 0) || 1;
  const bars = Object.entries(byType)
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([type, v]) => ({
      label: MEDIA_META[type]?.label || type,
      pct: Math.round((v / totalT) * 100),
      value: `${v} logs`,
      color: MEDIA_META[type]?.color || '#60a5fa',
    }));

  // Omnivore award (most distinct media types)
  const typesPerUser = {};
  for (const ev of focusEvents) {
    typesPerUser[ev.userId] = typesPerUser[ev.userId] || new Set();
    typesPerUser[ev.userId].add(ev.type);
  }
  const omni = Object.entries(typesPerUser).sort((a, b) => b[1].size - a[1].size)[0];
  const mostActive = topUser(byUserCounts);

  return {
    ...base,
    weekLabel: `${windowLabel} · ${circle.focus === 'games' ? 'Games & Anime' : 'Cross-Media'} Focus`,
    heroStat: avgSync ? `${avgSync}%` : `${focusEvents.length} logs`,
    heroLabel: avgSync ? 'Average Circle Taste Sync' : 'Total Circle Logs',
    heroSub: matrix[0] ? `Closest duo: ${users[matrix[0].a]?.name.split(' ')[0]} & ${users[matrix[0].b]?.name.split(' ')[0]} (${matrix[0].pct}%)` : `${focusEvents.length} events logged`,
    secondStat: `${focusEvents.length}`,
    secondLabel: 'Total Logged Events',
    secondSub: `${items.length} unique titles across ${bars.length} media types`,
    chartTitle: 'Cross-Media Activity Mix',
    bars,
    sparkTitle: 'Daily Circle Activity',
    spark: buildDaySpark(focusEvents),
    tasteMatrix: matrix.slice(0, 6),
    awards: [
      ...(omni ? [{ emoji: '🏆', title: 'Omnivore of the Week', userId: omni[0], detail: `Logged ${omni[1].size} media categories` }] : []),
      { emoji: '⚡', title: 'Most Active Member', userId: mostActive.userId, detail: `${mostActive.val} total logs/plays` },
      ...(matrix[0] ? [{ emoji: '💫', title: 'Top Taste Twin', userId: matrix[0].a === 'me' ? matrix[0].b : matrix[0].a, detail: `${matrix[0].pct}% live computed overlap` }] : []),
    ],
    topListTitle: 'Top Circle Obsessions',
    topList: [...items].sort((a, b) => b.users.size - a.users.size || b.plays - a.plays).slice(0, 5).map((it, i) => ({
      rank: i + 1,
      title: it.title,
      sub: `${MEDIA_META[it.type]?.label || it.type} · ${it.users.size}/${circle.members.length} members`,
      metric: it.ratings.length ? `${(it.ratings.reduce((a, b) => a + b, 0) / it.ratings.length).toFixed(1)}★` : `${it.plays} logs`,
    })),
  };
}

function computePersonalRecap(allEvents, users, meId = 'me', windowDays = 7) {
  const mine = filterWindow(allEvents, windowDays).filter(e => e.userId === meId && e.status !== 'want');
  const windowLabel = windowDays === 0 ? 'All Time' : windowDays === 30 ? 'Last 30 Days' : 'Last 7 Days';
  const totalMins = mine.reduce((s, e) => s + (e.minutes || (e.type === 'music' ? 3.5 * (e.count || 1) : e.type === 'film' ? 105 : e.type === 'books' ? (e.pages || 30) * 1.4 : 90)), 0);

  const byTypeMins = { music: 0, film: 0, games: 0, books: 0 };
  for (const ev of mine) {
    const mins = ev.minutes || (ev.type === 'music' ? 3.5 * (ev.count || 1) : ev.type === 'film' ? 105 : ev.type === 'books' ? (ev.pages || 30) * 1.4 : 90);
    byTypeMins[ev.type] = (byTypeMins[ev.type] || 0) + mins;
  }
  const grand = Object.values(byTypeMins).reduce((a, b) => a + b, 0) || 1;
  const bars = Object.entries(byTypeMins)
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([type, mins]) => ({
      label: MEDIA_META[type]?.label || type,
      pct: Math.round((mins / grand) * 100),
      value: `${(mins / 60).toFixed(1)} hrs`,
      color: MEDIA_META[type]?.color || '#60a5fa',
    }));

  // Closest taste twin computed live
  const twins = Object.keys(users)
    .filter(id => id !== meId)
    .map(id => ({ id, sync: computeTasteSync(allEvents, meId, id), shared: getSharedCount(allEvents, meId, id) }))
    .sort((a, b) => b.sync - a.sync);
  const topTwin = twins[0];

  // Top personal picks
  const map = new Map();
  for (const ev of mine) {
    const k = `${ev.type}:${normKey(ev.title)}`;
    if (!map.has(k)) map.set(k, { title: ev.title, creator: ev.creator, type: ev.type, plays: 0, rating: ev.rating || 0 });
    const it = map.get(k);
    it.plays += ev.count || 1;
    if (ev.rating > it.rating) it.rating = ev.rating;
  }
  const topList = [...map.values()]
    .sort((a, b) => (b.rating * 10 + b.plays) - (a.rating * 10 + a.plays))
    .slice(0, 5)
    .map((it, i) => ({
      rank: i + 1,
      title: it.title,
      sub: `${it.creator || ''} · ${MEDIA_META[it.type]?.label || it.type}`,
      metric: it.rating ? `${it.rating.toFixed(1)}★` : `${it.plays}×`,
    }));

  const spark = buildDaySpark(mine);
  const peak = [...buildClockSpark(mine)].sort((a, b) => b.raw - a.raw)[0];
  const musicTop = [...map.values()].filter(i => i.type === 'music').sort((a, b) => b.plays - a.plays)[0];

  return {
    id: 'personal',
    name: 'Your Sunday Recap',
    emoji: '◈',
    isPersonal: true,
    isComputed: true,
    eventCount: mine.length,
    accent: '#ff5c77',
    weekLabel: `${windowLabel} · Personal · ${mine.length} events`,
    heroStat: fmtHours(totalMins),
    heroLabel: 'Total Media Time',
    heroSub: `${mine.length} events across ${bars.length || 0} media types`,
    secondStat: topTwin ? `${topTwin.sync}%` : '—',
    secondLabel: 'Closest Taste Twin',
    secondSub: topTwin ? `${users[topTwin.id]?.name} — ${topTwin.shared} shared items` : 'Log media to sync',
    chartTitle: 'Your Media Diet',
    bars,
    sparkTitle: 'Your Activity by Day',
    spark,
    awards: [
      ...(musicTop ? [{ emoji: '🔁', title: 'Most Replayed', userId: meId, detail: `${musicTop.title} (${musicTop.plays}×)` }] : []),
      { emoji: '🌙', title: 'Peak Window', userId: meId, detail: `Most active around ${peak?.label || '9p'}` },
      ...(topTwin ? [{ emoji: '🫶', title: 'Top Sync Friend', userId: topTwin.id, detail: `${topTwin.sync}% match across shared logs` }] : []),
    ],
    topListTitle: 'Your Top Picks This Window',
    topList,
    storyGradient: 'linear-gradient(155deg, #ff5c77 0%, #8b5cf6 52%, #0ea5e9 100%)',
  };
}

// ============================================================================
// Client-Side CSV / JSON Importers (Letterboxd, Goodreads, Spotify)
// ============================================================================

function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') { field += '"'; i++; }
      else if (ch === '"') { inQuotes = false; }
      else { field += ch; }
    } else {
      if (ch === '"') { inQuotes = true; }
      else if (ch === ',') { row.push(field); field = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && next === '\n') i++;
        row.push(field);
        if (row.some(c => c.trim() !== '')) rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
  }
  if (field || row.length) {
    row.push(field);
    if (row.some(c => c.trim() !== '')) rows.push(row);
  }
  if (rows.length < 2) return [];
  const headers = rows[0].map(h => h.trim().toLowerCase());
  return rows.slice(1).map(r => {
    const obj = {};
    headers.forEach((h, i) => { obj[h] = (r[i] || '').trim(); });
    return obj;
  });
}

function safeIsoDate(val) {
  if (!val) return new Date().toISOString();
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

function parseLetterboxdCsv(csvText, fileName = '') {
  const rows = parseCsvRows(csvText);
  const isWatchlist = fileName.toLowerCase().includes('watchlist');
  const events = [];
  for (const r of rows) {
    const title = r.name || r.title;
    if (!title) continue;
    const rating = parseFloat(r.rating) || 0;
    const year = r.year || '';
    events.push({
      id: `imp_lb_${Math.random().toString(36).slice(2, 8)}`,
      userId: 'me',
      type: 'film',
      title,
      creator: year ? `Film · ${year}` : 'Imported from Letterboxd',
      genre: r.genre || 'Imported Film',
      rating: rating > 0 ? rating : 0,
      minutes: 112,
      count: 1,
      status: isWatchlist ? 'want' : 'watched',
      source: 'letterboxd',
      ts: safeIsoDate(r['watched date'] || r.date),
    });
  }
  return events;
}

function parseGoodreadsCsv(csvText) {
  const rows = parseCsvRows(csvText);
  const events = [];
  for (const r of rows) {
    const title = r.title;
    if (!title) continue;
    const rawRating = parseFloat(r['my rating']) || 0;
    const pages = parseInt(r['number of pages'], 10) || 240;
    const shelf = (r['exclusive shelf'] || '').toLowerCase();
    const status = shelf === 'to-read' ? 'want' : shelf === 'currently-reading' ? 'reading' : 'finished';
    events.push({
      id: `imp_gr_${Math.random().toString(36).slice(2, 8)}`,
      userId: 'me',
      type: 'books',
      title: title.replace(/\s*\([^)]*#\d+\)\s*$/, '').trim(),
      creator: r.author || 'Imported from Goodreads',
      genre: (r.bookshelves || '').split(',')[0]?.trim() || 'Imported Books',
      rating: rawRating > 0 ? rawRating : 0,
      pages,
      minutes: Math.round(pages * 1.4),
      count: 1,
      status,
      source: 'goodreads',
      ts: safeIsoDate(r['date read'] || r['date added']),
    });
  }
  return events;
}

function parseSpotifyJson(jsonText) {
  const data = JSON.parse(jsonText);
  const arr = Array.isArray(data) ? data : [];
  const agg = new Map();
  for (const row of arr) {
    const title = row.trackName || row.master_metadata_track_name;
    const creator = row.artistName || row.master_metadata_album_artist_name || 'Unknown Artist';
    const ms = Number(row.msPlayed ?? row.ms_played ?? 0);
    if (!title || ms < 15000) continue; // skip accidental <15s skips
    const ts = safeIsoDate(row.endTime || row.ts);
    const dayKey = `${normKey(title)}||${normKey(creator)}`;
    if (!agg.has(dayKey)) {
      agg.set(dayKey, { title, creator, count: 0, ms: 0, latestTs: ts });
    }
    const g = agg.get(dayKey);
    g.count += 1;
    g.ms += ms;
    if (ts > g.latestTs) g.latestTs = ts;
  }
  return [...agg.values()].map(it => ({
    id: `imp_sp_${Math.random().toString(36).slice(2, 8)}`,
    userId: 'me',
    type: 'music',
    title: it.title,
    creator: it.creator,
    genre: 'Spotify Import',
    rating: 0,
    minutes: Math.max(1, Math.round(it.ms / 60000)),
    count: it.count,
    status: 'listened',
    source: 'spotify',
    ts: it.latestTs,
  }));
}

// Built-in realistic sample exports so users can test live importing with 1 click
const SAMPLE_IMPORTS = {
  letterboxd: `Date,Name,Year,Letterboxd URI,Rating,Rewatch,Watched Date\n${new Date(Date.now() - 86400000).toISOString().slice(0,10)},In the Mood for Love,2000,https://boxd.it/1,5,Yes,${new Date(Date.now() - 86400000).toISOString().slice(0,10)}\n${new Date(Date.now() - 2*86400000).toISOString().slice(0,10)},Challengers,2024,https://boxd.it/2,4.5,,${new Date(Date.now() - 2*86400000).toISOString().slice(0,10)}\n${new Date(Date.now() - 3*86400000).toISOString().slice(0,10)},Spirited Away,2001,https://boxd.it/3,5,Yes,${new Date(Date.now() - 3*86400000).toISOString().slice(0,10)}`,
  goodreads: `Title,Author,My Rating,Number of Pages,Exclusive Shelf,Date Read,Bookshelves\nPachinko,Min Jin Lee,5,490,read,${new Date(Date.now() - 86400000).toISOString().slice(0,10)},Literary Drama\nProject Hail Mary,Andy Weir,4.5,476,read,${new Date(Date.now() - 4*86400000).toISOString().slice(0,10)},Cozy Sci-Fi\nKlara and the Sun,Kazuo Ishiguro,4,303,currently-reading,,Atmospheric`,
  spotify: JSON.stringify([
    { endTime: new Date(Date.now() - 3600000).toISOString(), artistName: 'Beach House', trackName: 'Space Song', msPlayed: 320000 },
    { endTime: new Date(Date.now() - 4000000).toISOString(), artistName: 'Beach House', trackName: 'Space Song', msPlayed: 320000 },
    { endTime: new Date(Date.now() - 5000000).toISOString(), artistName: 'Beach House', trackName: 'Space Song', msPlayed: 320000 },
    { endTime: new Date(Date.now() - 2 * 86400000).toISOString(), artistName: 'Lumen Park', trackName: 'Velvet Echoes', msPlayed: 245000 },
    { endTime: new Date(Date.now() - 2 * 86400000 - 300000).toISOString(), artistName: 'Lumen Park', trackName: 'Velvet Echoes', msPlayed: 245000 },
    { endTime: new Date(Date.now() - 3 * 86400000).toISOString(), artistName: 'Lamp', trackName: 'Hatachi No Koi', msPlayed: 258000 },
    { endTime: new Date(Date.now() - 3 * 86400000 - 600000).toISOString(), artistName: 'Lamp', trackName: 'Hatachi No Koi', msPlayed: 258000 },
  ]),
};
