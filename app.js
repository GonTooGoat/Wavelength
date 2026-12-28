// Wavelength — Main app logic (uses globals from data.js so it works via both file:// and HTTP)

const STORAGE_KEY = 'wavelength_state_v1';

// ============================================================================
// State & Persistence
// ============================================================================

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function defaultState() {
  return {
    view: 'discover',
    discoverFilter: 'all',
    activeCircleId: 'aux',
    circleTab: 'chat', // 'chat' | 'recap' | 'members'
    recapTargetId: 'aux', // 'personal' | circleId
    recapWindowDays: 7, // 7 | 30 | 0 (all time)
    profileShelfFilter: 'all',
    liveReactions: {}, // userId -> sticker
    joinedCommunities: {},
    expandedComments: {}, // postId -> bool
    revealedSpoilers: {}, // key -> bool
    anthemPlaying: false,
    users: clone(USERS),
    shelf: clone(INITIAL_SHELF),
    posts: clone(INITIAL_POSTS),
    circles: clone(INITIAL_CIRCLES),
    events: clone(INITIAL_EVENTS),
    roulettePick: null,
  };
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    const parsed = JSON.parse(raw);
    return { ...defaultState(), ...parsed };
  } catch {
    return defaultState();
  }
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      users: state.users,
      shelf: state.shelf,
      posts: state.posts,
      circles: state.circles,
      events: state.events,
      liveReactions: state.liveReactions,
      joinedCommunities: state.joinedCommunities,
    }));
  } catch {
    // ignore storage quota errors
  }
}

let state = loadState();
let storyDeckState = null; // { deck, index }
let storyKeyHandler = null;

// ============================================================================
// Helpers
// ============================================================================

function esc(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function userById(id) {
  return state.users[id] || state.users.me;
}

function activeCircle() {
  return state.circles.find(c => c.id === state.activeCircleId) || state.circles[0];
}

function metaFor(type) {
  return MEDIA_META[type] || MEDIA_META.all;
}

function starsString(rating = 0) {
  const full = Math.floor(rating);
  const half = rating - full >= 0.5 ? 1 : 0;
  const empty = Math.max(0, 5 - full - half);
  return '★'.repeat(full) + (half ? '⯪' : '') + '☆'.repeat(empty);
}

function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function timeNowLabel() {
  const d = new Date();
  let h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, '0');
  const am = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${m} ${am}`;
}

function toast(msg) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  root.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(8px)';
    el.style.transition = 'all 0.2s ease';
    setTimeout(() => el.remove(), 220);
  }, 2400);
}

function burstEmoji(emoji, x, y) {
  const root = document.getElementById('burst-root');
  if (!root) return;
  const el = document.createElement('span');
  el.className = 'burst-emoji';
  el.textContent = emoji;
  el.style.left = `${x || window.innerWidth / 2}px`;
  el.style.top = `${y || window.innerHeight / 2}px`;
  root.appendChild(el);
  setTimeout(() => el.remove(), 950);
}

function avatarHtml(user, sizeClass = '', liveRing = false) {
  const m = user.live ? metaFor(user.live.type) : null;
  const ringStyle = liveRing && m ? `--ring-color:${m.color}` : '';
  return `<div class="avatar ${sizeClass} ${liveRing ? 'avatar-live-ring' : ''}" style="background:${user.grad};${ringStyle}" title="${esc(user.name)}">${esc(user.initials || '??')}</div>`;
}

function artCoverHtml(item, sizeClass = 'art-cover-md', showVinyl = false) {
  const m = metaFor(item.type);
  const bg = item.grad || `linear-gradient(135deg, ${m.color}, #1b1b29)`;
  const showLabel = sizeClass !== 'art-cover-sm';
  if (item.imageUrl) {
    return `
      <div class="art-cover art-cover-has-img ${sizeClass}" style="background:${bg}">
        <img class="art-cover-img" src="${esc(item.imageUrl)}" alt="${esc(item.title)}" loading="lazy" onerror="this.style.display='none'" />
      </div>
    `;
  }
  return `
    <div class="art-cover ${sizeClass}" style="background:${bg}">
      <span class="art-glyph">${m.glyph}</span>
      ${showVinyl && item.type === 'music' ? '<span class="art-vinyl-dot"></span>' : ''}
      ${showLabel ? `<span class="art-cover-label">${esc(item.title)}</span>` : ''}
    </div>
  `;
}

function eqHtml(color) {
  return `<span class="eq" style="color:${color || 'currentColor'}" aria-hidden="true"><i></i><i></i><i></i></span>`;
}

function totalUnread() {
  return state.circles.reduce((sum, c) => sum + (c.unread || 0), 0);
}

function syncFor(userId) {
  if (userId === 'me') return 100;
  return computeTasteSync(state.events, 'me', userId);
}

function getDeckData(targetId) {
  const days = state.recapWindowDays ?? 7;
  if (targetId === 'personal') return computePersonalRecap(state.events, state.users, 'me', days);
  const c = state.circles.find(x => x.id === targetId);
  if (!c) return computePersonalRecap(state.events, state.users, 'me', days);
  return computeCircleRecap(c, state.events, state.users, days);
}

// ============================================================================
// Shell Rendering (Sidebar + Right Rail + Badges)
// ============================================================================

function renderShell() {
  // Active nav highlighting
  document.querySelectorAll('.nav-item, .mobile-nav-item').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.view === state.view);
  });

  const unread = totalUnread();
  const badge = document.getElementById('circles-unread-badge');
  const mBadge = document.getElementById('mobile-circles-badge');
  if (badge) {
    badge.textContent = unread;
    badge.style.display = unread > 0 ? 'inline-block' : 'none';
  }
  if (mBadge) {
    mBadge.textContent = unread;
    mBadge.style.display = unread > 0 ? 'inline-block' : 'none';
  }

  // Sidebar quick circle list
  const cList = document.getElementById('sidebar-circle-list');
  if (cList) {
    cList.innerHTML = state.circles.map(c => {
      const m = metaFor(c.focus);
      const isActive = state.view === 'circles' && state.activeCircleId === c.id;
      return `
        <button class="side-circle-btn ${isActive ? 'active' : ''}" data-open-circle="${esc(c.id)}">
          <div class="side-circle-emoji" style="background:${c.bgGrad}">${esc(c.emoji)}</div>
          <div class="side-circle-meta">
            <div class="side-circle-name">${esc(c.name)}</div>
            <div class="side-circle-focus">${m.label} · ${c.members.length} friends</div>
          </div>
          ${c.unread ? `<span class="side-circle-unread">${c.unread}</span>` : ''}
        </button>
      `;
    }).join('');
  }

  // Sidebar user card
  const me = state.users.me;
  const sideMe = document.getElementById('sidebar-me');
  if (sideMe) {
    sideMe.innerHTML = `
      ${avatarHtml(me, 'avatar-sm', false)}
      <div class="side-circle-meta">
        <div class="side-circle-name">${esc(me.name)}</div>
        <div class="side-circle-focus">${me.privacy.publicProfile ? 'Open profile · Live private' : 'Circles-only profile'}</div>
      </div>
      <span class="dim" style="font-size:12px;">⚙</span>
    `;
  }

  renderRightRail();
}

function renderRightRail() {
  const rail = document.getElementById('right-rail');
  if (!rail) return;

  if (state.view === 'circles') {
    const c = activeCircle();
    const m = metaFor(c.focus);
    rail.innerHTML = `
      <div class="rail-card">
        <div class="rail-title">
          <span>Active Circle</span>
          <span class="tag ${m.tagClass}">${m.glyph} ${m.label}</span>
        </div>
        <div style="font-weight:800;font-size:16px;display:flex;align-items:center;gap:8px;">
          <span>${esc(c.emoji)}</span><span>${esc(c.name)}</span>
        </div>
        <p class="muted" style="font-size:12.5px;margin:6px 0 12px;">${esc(c.desc)}</p>
        <button class="invite-code-btn" data-copy-invite="${esc(c.inviteCode)}" style="width:100%;justify-content:center;">
          Invite code: ${esc(c.inviteCode)} ⧉
        </button>
      </div>
      <div class="rail-card">
        <div class="rail-title"><span>Live in ${esc(c.name)}</span><span class="live-dot"></span></div>
        ${c.members.filter(id => id !== 'me' && userById(id).live).map(id => {
          const u = userById(id);
          const lm = metaFor(u.live.type);
          return `
            <div class="rail-live-item">
              ${avatarHtml(u, 'avatar-sm', true)}
              <div class="rail-live-info">
                <div class="rail-live-name">${esc(u.name)} ${eqHtml(lm.color)}</div>
                <div class="rail-live-track">${esc(u.live.title)} · ${esc(u.live.sub)}</div>
              </div>
            </div>
          `;
        }).join('') || '<div class="muted" style="font-size:12.5px;">Quiet right now — drop something in chat.</div>'}
      </div>
      <div class="rail-card" style="background:${c.bgGrad};border-color:rgba(255,255,255,0.16);">
        <div class="rail-title" style="color:rgba(255,255,255,0.85);"><span>Sunday Focus Recap</span><span>Ready</span></div>
        <div class="serif" style="font-size:28px;font-weight:700;line-height:1.1;">${esc(getDeckData(c.id).heroStat)}</div>
        <div style="font-size:12.5px;opacity:0.88;margin:4px 0 12px;">${esc(getDeckData(c.id).heroLabel)}</div>
        <button class="btn-primary btn-sm" style="width:100%;" data-launch-story="${esc(c.id)}">Open Story Recap ◈</button>
      </div>
    `;
    return;
  }

  // Default right rail (Discover / Recaps / Profile)
  const liveUsers = Object.values(state.users).filter(u => u.id !== 'me' && u.live && u.isFriend);
  const syncList = Object.values(state.users)
    .filter(u => u.id !== 'me')
    .map(u => ({ ...u, liveSync: syncFor(u.id) }))
    .sort((a, b) => b.liveSync - a.liveSync)
    .slice(0, 5);

  rail.innerHTML = `
    <div class="rail-card">
      <div class="rail-title">
        <span>Friends Live Now</span>
        <span class="live-dot"></span>
      </div>
      ${liveUsers.slice(0, 4).map(u => {
        const m = metaFor(u.live.type);
        return `
          <div class="rail-live-item">
            ${avatarHtml(u, 'avatar-sm', true)}
            <div class="rail-live-info">
              <div class="rail-live-name">${esc(u.name)} ${eqHtml(m.color)}</div>
              <div class="rail-live-track">${esc(u.live.title)}</div>
            </div>
            <button class="sticker-mini ${state.liveReactions[u.id] === '🔥' ? 'reacted' : ''}" data-live-react="${esc(u.id)}" data-sticker="🔥" title="React 🔥">
              ${state.liveReactions[u.id] || '🔥'}
            </button>
          </div>
        `;
      }).join('')}
      <div class="muted" style="font-size:11px;margin-top:10px;">
        🔒 Your own live status is <strong>${state.users.me.privacy.showLivePublic ? 'Public' : 'Circles-only'}</strong>.
      </div>
    </div>

    <div class="rail-card">
      <div class="rail-title"><span>Closest Taste Sync</span><span class="mono" style="font-size:10px;">no followers</span></div>
      ${syncList.map(u => `
        <div class="rail-live-item" style="border-bottom:none;padding:6px 0;">
          ${avatarHtml(u, 'avatar-xs', false)}
          <div class="rail-live-info">
            <div class="rail-live-name">${esc(u.name)}</div>
            <div class="bar-track" style="height:5px;margin-top:4px;">
              <div class="bar-fill" style="width:${u.liveSync}%;background:linear-gradient(90deg,#ff5c77,#9b7bff);"></div>
            </div>
          </div>
          <span class="sync-pill">${u.liveSync}%</span>
        </div>
      `).join('')}
    </div>

    <div class="rail-card" style="background:linear-gradient(145deg, rgba(255,92,119,0.16), rgba(155,123,255,0.14));border-color:rgba(255,255,255,0.14);">
      <div class="rail-title" style="color:#fff;"><span>Open + Private Circles</span></div>
      <p style="margin:0;font-size:12.5px;color:rgba(244,244,248,0.86);line-height:1.45;">
        Open taste-matched discovery on the front. Private invite-only <strong>Circles</strong> with specialized focus recaps right next door.
      </p>
      <div style="display:flex;gap:7px;margin-top:12px;">
        <button class="btn-secondary btn-sm" data-goto="circles" style="flex:1;">Open Circles</button>
        <button class="btn-secondary btn-sm" data-new-circle>+ Circle</button>
      </div>
    </div>
  `;
}

// ============================================================================
// Main View Router
// ============================================================================

function render() {
  renderShell();
  const container = document.getElementById('view-container');
  if (!container) return;

  if (state.view === 'discover') {
    container.innerHTML = renderDiscoverView();
  } else if (state.view === 'circles') {
    container.innerHTML = renderCirclesView();
  } else if (state.view === 'recaps') {
    container.innerHTML = renderRecapsView();
  } else if (state.view === 'profile') {
    container.innerHTML = renderProfileView();
  }
}

// ============================================================================
// View 1: Discover (Open-First Taste Feed + Tunesimo Live Strip)
// ============================================================================

function renderDiscoverView() {
  const liveUsers = Object.values(state.users).filter(u => u.live);
  const filters = [
    { id: 'all', label: '✦ For You (Taste Match)' },
    { id: 'friends', label: '◉ Friends & Mutuals' },
    { id: 'music', label: '♫ Music' },
    { id: 'film', label: '🎬 Film & TV' },
    { id: 'books', label: '📖 Books' },
    { id: 'games', label: '🎮 Games & Anime' },
  ];

  const posts = state.posts.filter(p => {
    if (state.discoverFilter === 'all') return true;
    if (state.discoverFilter === 'friends') return p.userId && userById(p.userId).isFriend;
    return p.type === state.discoverFilter || (p.kind === 'community_promo' && state.discoverFilter === 'all');
  });

  return `
    <div class="page-head">
      <div>
        <h1 class="page-title">Discover</h1>
        <p class="page-subtitle">Matched by taste overlap — zero follower counts, optional live sharing.</p>
      </div>
      <button class="btn-secondary btn-sm" data-goto="circles">◉ ${state.circles.length} Private Circles</button>
    </div>

    <!-- Live Widget Strip (Tunesimo-style) -->
    <div class="live-strip-wrap">
      <div class="section-label-row">
        <span class="section-label"><span class="live-dot"></span> Live right now</span>
        <span class="dim" style="font-size:11.5px;">Tap a sticker to react</span>
      </div>
      <div class="live-strip">
        ${liveUsers.map(u => {
          const m = metaFor(u.live.type);
          const reacted = state.liveReactions[u.id];
          return `
            <div class="live-widget">
              <div class="live-widget-glow" style="background:${m.color}"></div>
              <div class="live-widget-top">
                ${avatarHtml(u, 'avatar-sm', true)}
                <div class="live-widget-user">
                  <div class="live-widget-name">${esc(u.name)}</div>
                  <div class="live-widget-verb">${eqHtml(m.color)} <span>${esc(u.live.verb)}</span></div>
                </div>
                <span class="sync-pill" style="font-size:10px;padding:2px 6px;">${syncFor(u.id)}%</span>
              </div>
              <div class="live-widget-body">
                ${artCoverHtml({ type: u.live.type, title: u.live.title, grad: u.live.grad, imageUrl: u.live.imageUrl }, 'art-cover-sm', true)}
                <div class="live-widget-track">
                  <div class="live-widget-title">${esc(u.live.title)}</div>
                  <div class="live-widget-sub">${esc(u.live.sub)}</div>
                </div>
              </div>
              <div class="live-widget-stickers">
                ${['🔥', '🎧', '😭', '✨'].map(st => `
                  <button class="sticker-mini ${reacted === st ? 'reacted' : ''}" data-live-react="${esc(u.id)}" data-sticker="${st}">${st}</button>
                `).join('')}
              </div>
            </div>
          `;
        }).join('')}
      </div>
    </div>

    <!-- Sunday Recap Teaser -->
    <div class="recap-teaser-banner">
      <div style="position:relative;z-index:1;">
        <div class="mono" style="font-size:10.5px;letter-spacing:0.08em;text-transform:uppercase;color:#6ee7b7;font-weight:700;">Live Stats Engine · ${state.events.length} Events Tracked</div>
        <div class="recap-teaser-title">Your circle logged ${esc(getDeckData('aux').heroStat)} this week</div>
        <div class="recap-teaser-sub">Computed live from ratings, timestamps, and imports (Letterboxd, Goodreads, Spotify).</div>
      </div>
      <div style="display:flex;gap:8px;position:relative;z-index:1;flex-shrink:0;">
        <button class="btn-primary btn-sm" data-launch-story="aux">Watch Story ◈</button>
        <button class="btn-secondary btn-sm" data-goto="recaps">All Stats</button>
      </div>
    </div>

    <!-- Filters -->
    <div class="filter-row">
      ${filters.map(f => `
        <button class="filter-pill ${state.discoverFilter === f.id ? 'active' : ''}" data-discover-filter="${f.id}">${f.label}</button>
      `).join('')}
    </div>

    <!-- Feed Cards -->
    <div class="feed-list">
      ${posts.map(renderPostCard).join('') || '<div class="empty-state">No posts in this filter yet. Hit <strong>+ Log</strong> to drop the first one!</div>'}
    </div>
  `;
}

function renderPostCard(p) {
  if (p.kind === 'community_promo') {
    const joined = !!state.joinedCommunities[p.id];
    return `
      <article class="card community-callout">
        <div class="row-between" style="flex-wrap:wrap;margin-bottom:8px;">
          <span class="tag tag-games">✦ Public Community Spotlight</span>
          <span class="sync-pill">${p.avgSync}% avg taste sync</span>
        </div>
        <h3 style="margin:4px 0 4px;font-size:20px;font-weight:800;letter-spacing:-0.02em;">${esc(p.title)}</h3>
        <div class="muted" style="font-size:12.5px;margin-bottom:8px;">${esc(p.subtitle)} · ${p.memberCount} members</div>
        <p class="post-body plain-sans" style="color:rgba(244,244,248,0.88);">${esc(p.desc)}</p>
        <div class="post-actions">
          <div class="reaction-row">
            ${Object.entries(p.reactions).map(([em, count]) => `
              <button class="react-chip ${(p.myReactions || []).includes(em) ? 'active' : ''}" data-post-react="${esc(p.id)}" data-sticker="${em}">
                <span>${em}</span><span>${count}</span>
              </button>
            `).join('')}
          </div>
          <button class="${joined ? 'btn-secondary' : 'btn-primary'} btn-sm" data-join-community="${esc(p.id)}">
            ${joined ? '✓ Request Sent' : 'Request to Join'}
          </button>
        </div>
      </article>
    `;
  }

  const u = userById(p.userId);
  const m = metaFor(p.type);
  const spoilerKey = `post_${p.id}`;
  const isSpoilerHidden = p.spoiler && !state.revealedSpoilers[spoilerKey];
  const commentsOpen = !!state.expandedComments[p.id];

  const bodyContent = p.spoiler
    ? `<div class="spoiler-wrap ${isSpoilerHidden ? 'hidden' : ''}" data-reveal-spoiler="${spoilerKey}">
         <p class="post-body spoiler-content">“${esc(p.body)}”</p>
         <div class="spoiler-overlay">⚠ Spoiler — tap to reveal</div>
       </div>`
    : `<p class="post-body">“${esc(p.body)}”</p>`;

  const mediaBlock = p.kind === 'shelf'
    ? `
      <div style="font-weight:800;font-size:16px;margin-bottom:9px;">${esc(p.title)}</div>
      <div class="shelf-quad">
        ${p.items.map(it => artCoverHtml({ type: it.type, title: it.title, grad: it.grad }, 'art-cover-shelf', false)).join('')}
      </div>
    `
    : `
      <div class="post-media-box">
        ${artCoverHtml({ type: p.type, title: p.media.title, grad: p.media.grad }, p.type === 'film' || p.type === 'books' ? 'art-cover-poster' : 'art-cover-md', true)}
        <div class="post-media-info">
          <div style="margin-bottom:4px;"><span class="tag ${m.tagClass}">${m.glyph} ${m.label}</span></div>
          <div class="post-media-title">${esc(p.media.title)}</div>
          <div class="post-media-creator">${esc(p.media.creator)}</div>
          <div class="post-rating-row">
            <span class="stars">${starsString(p.rating)}</span>
            <span class="rating-num">${Number(p.rating).toFixed(1)}</span>
          </div>
        </div>
      </div>
    `;

  return `
    <article class="card">
      <div class="post-head">
        ${avatarHtml(u, '', !!u.live)}
        <div class="post-author-meta">
          <div class="post-author-row">
            <span class="post-author-name">${esc(u.name)}</span>
            <span class="post-handle">${esc(u.handle)}</span>
            ${u.id !== 'me' ? `<span class="sync-pill ${syncFor(u.id) < 85 ? 'warm' : ''}">${syncFor(u.id)}% sync</span>` : '<span class="tag tag-private">You</span>'}
          </div>
          <div class="post-time">${esc(p.time)} · ${esc(p.visibility || 'Open')}</div>
        </div>
      </div>

      ${mediaBlock}
      ${bodyContent}

      <div class="post-actions">
        <div class="reaction-row">
          ${Object.entries(p.reactions).map(([em, count]) => `
            <button class="react-chip ${(p.myReactions || []).includes(em) ? 'active' : ''}" data-post-react="${esc(p.id)}" data-sticker="${em}">
              <span>${em}</span><span>${count}</span>
            </button>
          `).join('')}
        </div>
        <div class="post-util-actions">
          <button class="btn-ghost" data-toggle-comments="${esc(p.id)}">💬 ${(p.comments || []).length}</button>
          ${p.kind !== 'shelf' ? `<button class="btn-ghost" data-save-shelf="${esc(p.id)}" title="Save to shelf">＋ Shelf</button>` : ''}
          <button class="btn-ghost" data-share-post="${esc(p.id)}" title="Drop into a private Circle">↗ Circle</button>
        </div>
      </div>

      ${commentsOpen ? `
        <div class="comment-drawer">
          ${(p.comments || []).map(cm => {
            const cu = userById(cm.userId);
            return `
              <div class="comment-item">
                ${avatarHtml(cu, 'avatar-xs', false)}
                <div class="comment-bubble">
                  <strong style="font-size:12px;">${esc(cu.name)}</strong>
                  <span class="dim" style="font-size:11px;margin-left:5px;">${esc(cm.time)}</span>
                  <div style="margin-top:2px;">${esc(cm.text)}</div>
                </div>
              </div>
            `;
          }).join('') || '<div class="dim" style="font-size:12px;">No replies yet — start the thread.</div>'}
          <form class="comment-form" data-comment-form="${esc(p.id)}">
            <input class="text-input" name="text" placeholder="Reply with a thought or hot take..." autocomplete="off" />
            <button class="btn-primary btn-sm" type="submit">Send</button>
          </form>
        </div>
      ` : ''}
    </article>
  `;
}

// ============================================================================
// View 2: Private Circles (Group Chats + Specialized Focus Recaps)
// ============================================================================

function renderCirclesView() {
  const c = activeCircle();
  const m = metaFor(c.focus);

  return `
    <div class="page-head">
      <div>
        <h1 class="page-title">Private Circles</h1>
        <p class="page-subtitle">Optional invite-only group chats with specialized focus recaps.</p>
      </div>
      <button class="btn-primary btn-sm" data-new-circle>+ New Circle</button>
    </div>

    <div class="circles-grid-pills">
      ${state.circles.map(ci => {
        const cm = metaFor(ci.focus);
        return `
          <button class="circle-selector-card ${ci.id === c.id ? 'active' : ''}" style="--circle-accent:${ci.accent}" data-select-circle="${esc(ci.id)}">
            <div class="circle-emoji-box" style="background:${ci.bgGrad}">${esc(ci.emoji)}</div>
            <div style="min-width:0;flex:1;">
              <div style="font-weight:800;font-size:13.2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(ci.name)}</div>
              <div style="font-size:11px;color:${cm.color};font-weight:700;">${cm.glyph} ${cm.label}</div>
            </div>
            ${ci.unread ? `<span class="nav-badge" style="margin-left:0;">${ci.unread}</span>` : ''}
          </button>
        `;
      }).join('')}
    </div>

    <!-- Active Circle Hero -->
    <section class="circle-hero">
      <div class="circle-hero-glow" style="background:${c.accent}"></div>
      <div class="circle-hero-top">
        <div>
          <h2 class="circle-hero-title"><span>${esc(c.emoji)}</span><span>${esc(c.name)}</span></h2>
          <p class="circle-hero-desc">${esc(c.desc)}</p>
        </div>
        <button class="btn-primary btn-sm" data-launch-story="${esc(c.id)}">◈ Story Recap</button>
      </div>
      <div class="circle-meta-strip">
        <span class="tag ${m.tagClass}">${m.glyph} ${m.label} Focus</span>
        <span class="tag tag-private">🔒 ${esc(c.privacyLabel)}</span>
        <button class="invite-code-btn" data-copy-invite="${esc(c.inviteCode)}">Code: ${esc(c.inviteCode)} ⧉</button>
        <div class="avatar-stack" style="margin-left:auto;">
          ${c.members.slice(0, 5).map(id => avatarHtml(userById(id), 'avatar-xs', false)).join('')}
        </div>
      </div>
    </section>

    <!-- Sub-tabs -->
    <div class="subtabs">
      <button class="subtab ${state.circleTab === 'chat' ? 'active' : ''}" data-circle-tab="chat">💬 Chat & Drops</button>
      <button class="subtab ${state.circleTab === 'recap' ? 'active' : ''}" data-circle-tab="recap">◈ ${m.label} Recap</button>
      <button class="subtab ${state.circleTab === 'members' ? 'active' : ''}" data-circle-tab="members">🔒 Members & Privacy</button>
    </div>

    ${state.circleTab === 'chat' ? renderCircleChat(c) : ''}
    ${state.circleTab === 'recap' ? renderRecapDashboard(getDeckData(c.id), c) : ''}
    ${state.circleTab === 'members' ? renderCircleMembers(c) : ''}
  `;
}

function renderCircleChat(c) {
  const m = metaFor(c.focus);
  const overlapList = c.focus === 'film' ? computeCircleWatchlistOverlap(c, state.events) : [];
  const rouletteHtml = c.focus === 'film' && overlapList.length ? `
    <div class="roulette-box">
      <div>
        <div class="mono" style="font-size:10.5px;letter-spacing:0.08em;text-transform:uppercase;color:#ffd166;font-weight:700;">Live Watchlist Overlap Picker</div>
        ${state.roulettePick
          ? `<div style="font-weight:800;font-size:16px;margin-top:2px;">Tonight’s pick: <span style="color:#ffd166;">${esc(state.roulettePick.title)}</span></div>
             <div class="muted" style="font-size:12px;">${state.roulettePick.votes}/${c.members.length} members want to watch · ${esc(state.roulettePick.runtime)} · ${esc(state.roulettePick.mood)}</div>`
          : `<div style="font-weight:700;font-size:14px;margin-top:2px;">${overlapList.length} overlapping movies ready for Friday night</div>
             <div class="muted" style="font-size:12px;">Computed live from members’ “Want to Watch” events in this Circle.</div>`}
      </div>
      <button class="btn-secondary btn-sm" data-spin-roulette="${esc(c.id)}">🎲 Spin Overlap Pick</button>
    </div>
  ` : '';

  return `
    ${rouletteHtml}
    <div class="chat-stream">
      ${c.messages.map(msg => {
        const u = userById(msg.userId);
        const isMine = msg.userId === 'me';
        const spKey = `msg_${c.id}_${msg.id}`;
        const spHidden = msg.spoiler && !state.revealedSpoilers[spKey];
        const body = msg.kind === 'drop'
          ? `
            <div class="chat-drop-card">
              <div class="chat-drop-row">
                ${artCoverHtml(msg.media, 'art-cover-sm', true)}
                <div style="min-width:0;flex:1;">
                  <div class="tag ${metaFor(msg.media.type).tagClass}" style="font-size:10px;padding:2px 7px;">${metaFor(msg.media.type).label}</div>
                  <div style="font-weight:800;font-size:14px;margin-top:3px;">${esc(msg.media.title)}</div>
                  <div class="muted" style="font-size:11.5px;">${esc(msg.media.creator || '')}${msg.media.rating ? ` · <span style="color:#fbbf24;">★ ${Number(msg.media.rating).toFixed(1)}</span>` : ''}</div>
                </div>
              </div>
              ${msg.text ? (msg.spoiler
                ? `<div class="spoiler-wrap ${spHidden ? 'hidden' : ''}" data-reveal-spoiler="${spKey}">
                     <div class="spoiler-content" style="font-size:13.2px;line-height:1.4;">${esc(msg.text)}</div>
                     <div class="spoiler-overlay" style="font-size:10.5px;">Spoiler · tap</div>
                   </div>`
                : `<div style="font-size:13.2px;line-height:1.4;">${esc(msg.text)}</div>`) : ''}
            </div>
          `
          : `<div class="chat-bubble">${esc(msg.text)}</div>`;

        return `
          <div class="chat-msg ${isMine ? 'mine' : ''}">
            ${avatarHtml(u, 'avatar-sm', !!u.live)}
            <div class="chat-msg-col">
              <div class="chat-msg-head">
                <span class="chat-msg-name">${esc(u.name)}</span>
                <span class="mono">${esc(msg.time)}</span>
              </div>
              ${body}
              <div class="chat-reactions">
                ${Object.entries(msg.reactions || {}).map(([em, cnt]) => `
                  <button class="react-chip ${(msg.myReactions || []).includes(em) ? 'active' : ''}" style="padding:3px 8px;font-size:11.5px;" data-msg-react="${esc(msg.id)}" data-sticker="${em}">
                    <span>${em}</span><span>${cnt}</span>
                  </button>
                `).join('')}
                <button class="react-chip" style="padding:3px 7px;font-size:11px;opacity:0.7;" data-msg-react="${esc(msg.id)}" data-sticker="🔥" title="React 🔥">＋</button>
              </div>
            </div>
          </div>
        `;
      }).join('')}
    </div>

    <form class="chat-composer" id="circle-chat-form">
      <div class="chat-quick-stickers">
        <span class="dim" style="font-size:11px;font-weight:700;">Quick sticker:</span>
        ${STICKERS.slice(0, 6).map(st => `<button type="button" class="sticker-mini" data-send-sticker="${st}">${st}</button>`).join('')}
        <button type="button" class="btn-ghost" style="margin-left:auto;color:${m.color};" data-open-log-circle="${esc(c.id)}">＋ Drop ${m.label}</button>
      </div>
      <div class="chat-composer-row">
        <input class="text-input" id="chat-input" placeholder="Message ${esc(c.name)} or drop a take..." autocomplete="off" />
        <button class="btn-primary btn-sm" type="submit">Send</button>
      </div>
    </form>
  `;
}

function renderRecapDashboard(recap, circle = null) {
  const maxSpark = Math.max(...(recap.spark || []).map(s => s.v), 1);
  const accent = circle ? circle.accent : '#ff5c77';
  const win = state.recapWindowDays ?? 7;

  return `
    <div class="row-between mb-1" style="flex-wrap:wrap;gap:10px;">
      <span class="engine-badge"><span class="live-dot"></span> Computed live from ${recap.eventCount || 0} events</span>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <div class="window-pills">
          <button class="window-pill ${win === 7 ? 'active' : ''}" data-recap-window="7">7 Days</button>
          <button class="window-pill ${win === 30 ? 'active' : ''}" data-recap-window="30">30 Days</button>
          <button class="window-pill ${win === 0 ? 'active' : ''}" data-recap-window="0">All Time</button>
        </div>
        <button class="btn-secondary btn-sm" data-open-live-apis="1">⚡ Live APIs</button>
        <button class="btn-secondary btn-sm" data-open-import="1">⇩ Import Data</button>
      </div>
    </div>

    <div class="card mb-2" style="background:${recap.storyGradient};border-color:rgba(255,255,255,0.2);">
      <div class="row-between" style="flex-wrap:wrap;">
        <div>
          <div class="mono" style="font-size:11px;text-transform:uppercase;letter-spacing:0.08em;opacity:0.88;">${esc(recap.weekLabel)}</div>
          <h3 class="serif" style="margin:4px 0 4px;font-size:28px;line-height:1.1;">${esc(recap.emoji)} ${esc(recap.name)}</h3>
          <div style="font-size:13px;opacity:0.9;">Tailored stats built automatically from everyone’s logs & live sessions.</div>
        </div>
        <div style="display:flex;gap:8px;">
          <button class="btn-primary btn-sm" style="background:#fff;color:#0b0b11;box-shadow:none;" data-launch-story="${esc(recap.id)}">Launch Story Deck ▸</button>
          <button class="btn-secondary btn-sm" style="background:rgba(0,0,0,0.28);border-color:rgba(255,255,255,0.25);" data-copy-recap="${esc(recap.id)}">Copy Summary</button>
        </div>
      </div>
    </div>

    <div class="recap-grid">
      <div class="recap-stat-hero">
        <div class="recap-stat-label">${esc(recap.heroLabel)}</div>
        <div class="recap-stat-val" style="color:${accent};">${esc(recap.heroStat)}</div>
        <div class="recap-stat-sub">${esc(recap.heroSub)}</div>
      </div>
      <div class="recap-stat-hero">
        <div class="recap-stat-label">${esc(recap.secondLabel)}</div>
        <div class="recap-stat-val">${esc(recap.secondStat)}</div>
        <div class="recap-stat-sub">${esc(recap.secondSub)}</div>
      </div>
    </div>

    <div class="recap-grid">
      <div class="card">
        <div class="rail-title" style="margin-bottom:14px;"><span>${esc(recap.chartTitle)}</span></div>
        <div class="bar-list">
          ${(recap.bars || []).map(b => `
            <div>
              <div class="bar-item-head">
                <span style="font-weight:700;">${esc(b.label)}</span>
                <span class="mono muted">${esc(b.value)}</span>
              </div>
              <div class="bar-track">
                <div class="bar-fill" style="width:${b.pct}%;background:${b.color};"></div>
              </div>
            </div>
          `).join('')}
        </div>
      </div>
      <div class="card">
        <div class="rail-title" style="margin-bottom:10px;"><span>${esc(recap.sparkTitle)}</span></div>
        <div class="spark-bars">
          ${recap.spark.map(s => `
            <div class="spark-col">
              <div class="spark-bar" style="height:${Math.max(10, Math.round((s.v / maxSpark) * 100))}%;background:linear-gradient(180deg, ${accent}, rgba(255,255,255,0.22));" title="${s.label}: ${s.v}%"></div>
              <span class="spark-label">${esc(s.label)}</span>
            </div>
          `).join('')}
        </div>
      </div>
    </div>

    ${recap.tasteMatrix ? `
      <div class="card mb-2">
        <div class="rail-title"><span>Circle Taste Sync Matrix</span><span class="mono" style="font-size:10.5px;">cross-media</span></div>
        <div class="matrix-grid">
          ${recap.tasteMatrix.map(pair => {
            const ua = userById(pair.a);
            const ub = userById(pair.b);
            return `
              <div class="matrix-pair">
                <div style="display:flex;align-items:center;gap:6px;">
                  ${avatarHtml(ua, 'avatar-xs', false)}
                  <span class="dim" style="font-size:11px;">×</span>
                  ${avatarHtml(ub, 'avatar-xs', false)}
                  <span style="font-size:12px;font-weight:700;">${esc(ua.name.split(' ')[0])} & ${esc(ub.name.split(' ')[0])}</span>
                </div>
                <span class="sync-pill">${pair.pct}%</span>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    ` : ''}

    <div class="card mb-2">
      <div class="rail-title"><span>Circle Superlatives & Awards</span></div>
      <div class="awards-grid">
        ${(recap.awards || []).map(a => {
          const u = userById(a.userId);
          return `
            <div class="award-card">
              <div class="award-emoji">${a.emoji}</div>
              <div class="award-title">${esc(a.title)}</div>
              <div class="award-winner">${avatarHtml(u, 'avatar-xs', false)}<span>${esc(u.name)}</span></div>
              <div class="award-detail">${esc(a.detail)}</div>
            </div>
          `;
        }).join('') || '<div class="muted" style="font-size:12.5px;">Add more logs in this window to unlock awards.</div>'}
      </div>
    </div>

    <div class="card">
      <div class="rail-title"><span>${esc(recap.topListTitle)}</span></div>
      <div class="stack-sm">
        ${(recap.topList || []).map(item => `
          <div class="row-between" style="padding:10px 12px;border-radius:12px;background:rgba(255,255,255,0.03);border:1px solid var(--line);">
            <div style="display:flex;align-items:center;gap:12px;">
              <span class="mono" style="font-size:14px;font-weight:700;color:${accent};width:20px;">#${item.rank}</span>
              <div>
                <div style="font-weight:800;font-size:14px;">${esc(item.title)}</div>
                <div class="muted" style="font-size:12px;">${esc(item.sub)}</div>
              </div>
            </div>
            <span class="sync-pill">${esc(item.metric)}</span>
          </div>
        `).join('')}
      </div>
    </div>
  `;
}

function renderCircleMembers(c) {
  const m = metaFor(c.focus);
  return `
    <div class="card mb-2">
      <div class="rail-title"><span>Your Privacy in ${esc(c.name)}</span><span class="tag tag-private">Private</span></div>
      <div class="toggle-row">
        <div>
          <div class="toggle-title">Share my live status in this circle</div>
          <div class="toggle-desc">Let friends here see what you’re listening/watching/reading in real time.</div>
        </div>
        <button class="switch ${c.privacySettings.shareLive ? 'on' : ''}" data-circle-privacy="${esc(c.id)}" data-key="shareLive" aria-label="Toggle live sharing"></button>
      </div>
      <div class="toggle-row">
        <div>
          <div class="toggle-title">Focus filter: ${m.label} only</div>
          <div class="toggle-desc">Only automatically include your ${m.label.toLowerCase()} logs in this Circle’s specialized recap.</div>
        </div>
        <button class="switch ${c.privacySettings.focusOnly ? 'on' : ''}" data-circle-privacy="${esc(c.id)}" data-key="focusOnly" aria-label="Toggle focus filter"></button>
      </div>
    </div>

    <div class="card">
      <div class="rail-title">
        <span>Members (${c.members.length})</span>
        <button class="invite-code-btn" data-copy-invite="${esc(c.inviteCode)}">Copy Invite: ${esc(c.inviteCode)}</button>
      </div>
      ${c.members.map(id => {
        const u = userById(id);
        return `
          <div class="member-row">
            ${avatarHtml(u, '', !!u.live)}
            <div style="flex:1;min-width:0;">
              <div style="font-weight:700;font-size:14px;">${esc(u.name)} <span class="dim" style="font-weight:500;font-size:12px;">${esc(u.handle)}</span></div>
              <div class="muted" style="font-size:12px;">${u.live ? `${u.live.verb} ${u.live.title}` : esc(u.bio || 'Circle member')}</div>
            </div>
            ${u.id !== 'me' ? `<span class="sync-pill">${syncFor(u.id)}% sync</span>` : '<span class="tag tag-private">Owner</span>'}
          </div>
        `;
      }).join('')}
    </div>
  `;
}

// ============================================================================
// View 3: Recaps Hub (Story Launcher + Switchable Focus Stats)
// ============================================================================

function renderRecapsView() {
  const decks = [
    getDeckData('personal'),
    ...state.circles.map(c => getDeckData(c.id)),
  ];
  const current = getDeckData(state.recapTargetId);
  const currentCircle = state.circles.find(c => c.id === state.recapTargetId) || null;

  return `
    <div class="page-head">
      <div>
        <h1 class="page-title">Recaps & Stats</h1>
        <p class="page-subtitle">Personal Sunday Wrapped + specialized focus recaps for every private Circle.</p>
      </div>
      <button class="btn-primary btn-sm" data-launch-story="${esc(current.id)}">◈ Play Story</button>
    </div>

    <div class="story-launch-grid">
      ${decks.map(d => `
        <button class="story-thumb" style="background:${d.storyGradient};${d.id === current.id ? 'box-shadow:0 0 0 2px #fff;' : ''}" data-select-recap="${esc(d.id)}">
          <div>
            <div class="story-thumb-kicker">${d.isPersonal ? 'Personal' : `${metaFor(d.focus).label} Circle`}</div>
            <div class="story-thumb-title">${esc(d.emoji)} ${esc(d.name)}</div>
          </div>
          <div>
            <div class="serif" style="font-size:26px;font-weight:700;line-height:1;">${esc(d.heroStat)}</div>
            <div class="story-thumb-foot" style="margin-top:4px;">${esc(d.heroLabel)}</div>
          </div>
        </button>
      `).join('')}
    </div>

    ${renderRecapDashboard(current, currentCircle)}
  `;
}

// ============================================================================
// View 4: Sharespot-style Customizable Profile + Layered Privacy
// ============================================================================

function renderProfileView() {
  const me = state.users.me;
  const theme = PROFILE_THEMES.find(t => t.id === me.themeId) || PROFILE_THEMES[0];
  const filteredShelf = state.profileShelfFilter === 'all'
    ? state.shelf
    : state.shelf.filter(it => it.type === state.profileShelfFilter);

  const tabs = [
    { id: 'all', label: `All (${state.shelf.length})` },
    { id: 'music', label: '♫ Music' },
    { id: 'film', label: '🎬 Film & TV' },
    { id: 'books', label: '📖 Books' },
    { id: 'games', label: '🎮 Games & Anime' },
  ];

  return `
    <div class="page-head">
      <div>
        <h1 class="page-title">Profile & Shelves</h1>
        <p class="page-subtitle">Your customizable media journal — you decide what’s open vs Circle-only.</p>
      </div>
      <button class="btn-secondary btn-sm" data-open-import="1">⇩ Import Data</button>
      <button class="btn-secondary btn-sm" id="edit-profile-btn">✎ Edit Profile</button>
    </div>

    <section class="profile-banner" style="background:${theme.bg};">
      <div class="profile-banner-inner">
        <div class="profile-top">
          <div class="profile-id">
            ${avatarHtml(me, 'avatar-xl', true)}
            <div>
              <h2 class="profile-name">${esc(me.name)}</h2>
              <div class="muted" style="font-size:13px;">${esc(me.handle)} · <span class="mono">${state.shelf.length} logs</span> · <span class="mono">${state.circles.length} private circles</span></div>
              <div style="display:flex;gap:6px;margin-top:7px;flex-wrap:wrap;">
                <span class="tag tag-private">${me.privacy.publicProfile ? '🌐 Open Profile' : '🔒 Circles-Only Profile'}</span>
                <span class="tag tag-private">${me.privacy.showLivePublic ? '🟢 Live Public' : '🔒 Live Private'}</span>
              </div>
            </div>
          </div>
          <button class="btn-primary btn-sm" data-open-log>+ Log Media</button>
        </div>

        <p class="profile-bio">${esc(me.bio)}</p>

        <div class="row-between" style="flex-wrap:wrap;gap:12px;">
          <button class="anthem-bar" id="toggle-anthem-btn">
            <span style="width:26px;height:26px;border-radius:50%;background:${theme.accent};display:flex;align-items:center;justify-content:center;font-size:12px;">${state.anthemPlaying ? '⏸' : '▶'}</span>
            <div style="text-align:left;">
              <div style="font-size:10px;text-transform:uppercase;letter-spacing:0.08em;opacity:0.75;font-weight:700;">Profile Anthem</div>
              <div style="font-size:12.5px;font-weight:700;display:flex;align-items:center;gap:6px;">
                <span>${esc(me.anthem.title)} — ${esc(me.anthem.artist)}</span>
                ${state.anthemPlaying ? eqHtml(theme.accent) : ''}
              </div>
            </div>
          </button>

          <div class="theme-swatches" aria-label="Profile themes">
            ${PROFILE_THEMES.map(t => `
              <button class="theme-swatch ${t.id === theme.id ? 'active' : ''}" style="background:${t.bg};" data-set-theme="${t.id}">${esc(t.name.split(' ')[0])}</button>
            `).join('')}
          </div>
        </div>
      </div>
    </section>

    <!-- Layered Privacy Controls (Option C!) -->
    <div class="card mb-2">
      <div class="rail-title"><span>Privacy & Exposure Controls</span><span class="mono" style="font-size:10.5px;">you’re in control</span></div>
      <div class="toggle-row">
        <div>
          <div class="toggle-title">Public Profile & Shelves</div>
          <div class="toggle-desc">Allow non-friends to discover your shelves & Taste Sync match.</div>
        </div>
        <button class="switch ${me.privacy.publicProfile ? 'on' : ''}" data-me-privacy="publicProfile"></button>
      </div>
      <div class="toggle-row">
        <div>
          <div class="toggle-title">Show Live “Now Playing” Publicly</div>
          <div class="toggle-desc">Recommended OFF — keeps real-time activity inside your private Circles only.</div>
        </div>
        <button class="switch ${me.privacy.showLivePublic ? 'on' : ''}" data-me-privacy="showLivePublic"></button>
      </div>
      <div class="toggle-row">
        <div>
          <div class="toggle-title">Auto-share new reviews to Discover</div>
          <div class="toggle-desc">You can always override this per post inside the Log modal.</div>
        </div>
        <button class="switch ${me.privacy.autoDiscoverReviews ? 'on' : ''}" data-me-privacy="autoDiscoverReviews"></button>
      </div>
    </div>

    <!-- Shelves -->
    <div class="filter-row">
      ${tabs.map(t => `
        <button class="filter-pill ${state.profileShelfFilter === t.id ? 'active' : ''}" data-shelf-filter="${t.id}">${t.label}</button>
      `).join('')}
    </div>

    <div class="shelf-grid">
      ${filteredShelf.map(it => {
        const m = metaFor(it.type);
        return `
          <div class="shelf-item">
            ${artCoverHtml(it, 'art-cover-shelf', true)}
            <div>
              <div style="display:flex;align-items:center;justify-content:space-between;gap:4px;">
                <span class="tag ${m.tagClass}" style="font-size:9.5px;padding:2px 6px;">${esc(it.status || m.label)}</span>
                <span class="mono" style="font-size:11px;color:#fbbf24;font-weight:700;">★ ${Number(it.rating).toFixed(1)}</span>
              </div>
              <div class="shelf-title" style="margin-top:6px;">${esc(it.title)}</div>
              <div class="shelf-creator">${esc(it.creator)}</div>
              ${it.note ? `<div class="shelf-note" style="margin-top:4px;">“${esc(it.note)}”</div>` : ''}
            </div>
          </div>
        `;
      }).join('') || '<div class="empty-state" style="grid-column:1/-1;">Nothing on this shelf yet.</div>'}
    </div>
  `;
}

// ============================================================================
// Modals (Log Media, New Circle, Share to Circle, Edit Profile, Story Viewer)
// ============================================================================

function openModal(html, bare = false) {
  const root = document.getElementById('modal-root');
  if (!root) return;
  root.hidden = false;
  root.innerHTML = bare ? html : `<div class="modal-panel" role="dialog" aria-modal="true">${html}</div>`;
}

function closeModal() {
  const root = document.getElementById('modal-root');
  if (!root) return;
  root.hidden = true;
  root.innerHTML = '';
  storyDeckState = null;
  if (storyKeyHandler) {
    document.removeEventListener('keydown', storyKeyHandler);
    storyKeyHandler = null;
  }
}

function openLogModal(preselectedCircleId = null) {
  let selectedRating = 4.5;
  let selectedType = preselectedCircleId
    ? (state.circles.find(c => c.id === preselectedCircleId)?.focus || 'music')
    : 'music';
  if (selectedType === 'all') selectedType = 'music';

  openModal(`
    <div class="modal-head">
      <h3 class="modal-title">+ Log or Drop Media</h3>
      <button class="modal-close" data-close-modal>×</button>
    </div>
    <form id="log-media-form">
      <div class="field">
        <label class="field-label">Search live (iTunes Music · Open Library Books · AniList Anime · TMDB*)</label>
        <div class="live-search-row">
          <input class="text-input" id="log-live-query" placeholder="Search real songs, books, anime, or movies..." autocomplete="off" />
          <button type="button" class="btn-secondary btn-sm" id="log-live-search-btn" style="flex-shrink:0;">Search</button>
        </div>
        <div id="log-live-results"></div>
        <input type="hidden" name="imageUrl" id="log-image-url" value="" />
      </div>
      <div class="field">
        <label class="field-label">Quick pick from catalog (optional)</label>
        <select class="select-input" id="log-catalog-pick">
          <option value="">— Type your own or choose a title —</option>
          ${CATALOG.map(c => `<option value="${esc(c.id)}">${metaFor(c.type).glyph} ${esc(c.title)} — ${esc(c.creator)}</option>`).join('')}
        </select>
      </div>
      <div class="field-row">
        <div class="field">
          <label class="field-label">Media Type</label>
          <select class="select-input" id="log-type" name="type">
            <option value="music" ${selectedType === 'music' ? 'selected' : ''}>♫ Music</option>
            <option value="film" ${selectedType === 'film' ? 'selected' : ''}>🎬 Film & TV</option>
            <option value="books" ${selectedType === 'books' ? 'selected' : ''}>📖 Books</option>
            <option value="games" ${selectedType === 'games' ? 'selected' : ''}>🎮 Games & Anime</option>
          </select>
        </div>
        <div class="field">
          <label class="field-label">Rating</label>
          <div class="star-picker" id="log-star-picker">
            ${[1, 2, 3, 4, 5].map(n => `<button type="button" class="star-pick-btn ${n <= selectedRating ? 'on' : ''}" data-pick-star="${n}">★</button>`).join('')}
            <span class="mono" id="log-rating-val" style="margin-left:6px;font-weight:700;">${selectedRating.toFixed(1)}</span>
          </div>
          <input type="hidden" name="rating" id="log-rating-input" value="${selectedRating}" />
        </div>
      </div>
      <div class="field-row">
        <div class="field">
          <label class="field-label">Title</label>
          <input class="text-input" id="log-title" name="title" placeholder="e.g. Velvet Echoes" required />
        </div>
        <div class="field">
          <label class="field-label">Artist / Director / Author</label>
          <input class="text-input" id="log-creator" name="creator" placeholder="e.g. Lumen Park" required />
        </div>
      </div>
      <div class="field-row">
        <div class="field">
          <label class="field-label">Genre / Mood (powers Recap bars)</label>
          <input class="text-input" id="log-genre" name="genre" placeholder="e.g. Dream-Pop, Quiet Drama, Sci-Fi" />
        </div>
        <div class="field">
          <label class="field-label">Status</label>
          <select class="select-input" name="status">
            <option value="logged">✓ Completed / Listened / Watched</option>
            <option value="want">★ Want to Watch / Read / Play</option>
          </select>
        </div>
      </div>
      <div class="field">
        <label class="field-label">Review or hot take</label>
        <textarea class="text-area" name="note" placeholder="What did it make you feel? (Keep it honest—no clout chasing.)"></textarea>
      </div>
      <div class="field">
        <label class="check-chip" id="log-spoiler-chip">
          <input type="checkbox" name="spoiler" style="display:none;" /> ⚠ Mark as spoiler
        </label>
      </div>
      <div class="field">
        <label class="field-label">Where should this go?</label>
        <div class="checkbox-chip-row">
          <label class="check-chip selected"><input type="checkbox" name="toShelf" checked style="display:none;" /> ◎ My Profile Shelf</label>
          <label class="check-chip ${state.users.me.privacy.autoDiscoverReviews && !preselectedCircleId ? 'selected' : ''}">
            <input type="checkbox" name="toDiscover" ${state.users.me.privacy.autoDiscoverReviews && !preselectedCircleId ? 'checked' : ''} style="display:none;" /> ✦ Public Discover
          </label>
          ${state.circles.map(c => {
            const checked = preselectedCircleId === c.id;
            return `<label class="check-chip ${checked ? 'selected' : ''}"><input type="checkbox" name="toCircle" value="${esc(c.id)}" ${checked ? 'checked' : ''} style="display:none;" /> ${esc(c.emoji)} ${esc(c.name)}</label>`;
          }).join('')}
        </div>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px;">
        <button type="button" class="btn-secondary" data-close-modal>Cancel</button>
        <button type="submit" class="btn-primary">Post Media</button>
      </div>
    </form>
  `);

  // Wire catalog quick pick
  const pick = document.getElementById('log-catalog-pick');
  pick?.addEventListener('change', () => {
    const found = CATALOG.find(x => x.id === pick.value);
    if (!found) return;
    document.getElementById('log-type').value = found.type;
    document.getElementById('log-title').value = found.title;
    document.getElementById('log-creator').value = found.creator;
    document.getElementById('log-image-url').value = '';
  });

  // Wire live API search (iTunes, Open Library, AniList, optional TMDB)
  const runLiveSearch = async () => {
    const type = document.getElementById('log-type')?.value || 'music';
    const q = document.getElementById('log-live-query')?.value.trim() || '';
    const box = document.getElementById('log-live-results');
    if (!box) return;
    if (q.length < 2) {
      box.innerHTML = `<div class="muted" style="font-size:12px;margin-top:6px;">Type at least 2 characters to search live.</div>`;
      return;
    }
    box.innerHTML = `<div class="muted" style="font-size:12px;margin-top:6px;">Searching live ${metaFor(type).label}...</div>`;
    try {
      const results = await searchLiveCatalog(type, q, loadApiConfig());
      if (!results.length) {
        box.innerHTML = `<div class="muted" style="font-size:12px;margin-top:6px;">No matches found. Try another query.</div>`;
        return;
      }
      box.innerHTML = `<div class="live-results-grid">${results.map((r, i) => `
        <button type="button" class="live-result-item" data-live-pick="${i}">
          ${r.imageUrl ? `<img class="live-result-thumb" src="${esc(r.imageUrl)}" alt="" />` : `<div class="live-result-thumb" style="display:flex;align-items:center;justify-content:center;">${metaFor(r.type).glyph}</div>`}
          <div style="min-width:0;flex:1;">
            <div style="font-weight:700;font-size:12.2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(r.title)}</div>
            <div class="muted" style="font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(r.creator)}${r.year ? ` · ${r.year}` : ''}</div>
          </div>
        </button>
      `).join('')}</div>`;
      box.querySelectorAll('[data-live-pick]').forEach(btn => {
        btn.addEventListener('click', () => {
          const item = results[Number(btn.dataset.livePick)];
          if (!item) return;
          document.getElementById('log-title').value = item.title;
          document.getElementById('log-creator').value = item.creator;
          document.getElementById('log-genre').value = item.genre || '';
          document.getElementById('log-image-url').value = item.imageUrl || '';
          box.innerHTML = `<div class="live-sync-status">✓ Selected “${esc(item.title)}” with real cover art from ${esc(item.source)}</div>`;
        });
      });
    } catch (err) {
      box.innerHTML = `<div class="live-sync-status err">${esc(err.message)}</div>`;
    }
  };
  document.getElementById('log-live-search-btn')?.addEventListener('click', runLiveSearch);
  document.getElementById('log-live-query')?.addEventListener('keydown', ev => {
    if (ev.key === 'Enter') { ev.preventDefault(); runLiveSearch(); }
  });

  // Wire star picker
  document.getElementById('log-star-picker')?.addEventListener('click', e => {
    const btn = e.target.closest('[data-pick-star]');
    if (!btn) return;
    const val = Number(btn.dataset.pickStar);
    document.getElementById('log-rating-input').value = val;
    document.getElementById('log-rating-val').textContent = val.toFixed(1);
    document.querySelectorAll('#log-star-picker .star-pick-btn').forEach(b => {
      b.classList.toggle('on', Number(b.dataset.pickStar) <= val);
    });
  });

  // Toggle visual check chips
  document.querySelectorAll('.check-chip input').forEach(inp => {
    inp.addEventListener('change', () => {
      inp.closest('.check-chip')?.classList.toggle('selected', inp.checked);
    });
  });

  document.getElementById('log-media-form')?.addEventListener('submit', e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const type = fd.get('type');
    const title = String(fd.get('title') || '').trim();
    const creator = String(fd.get('creator') || '').trim();
    const genre = String(fd.get('genre') || '').trim() || metaFor(type).label;
    const statusChoice = String(fd.get('status') || 'logged');
    const imageUrl = String(fd.get('imageUrl') || '').trim();
    const rating = Number(fd.get('rating') || 4);
    const note = String(fd.get('note') || '').trim() || 'Added to the rotation.';
    const spoiler = !!fd.get('spoiler');
    const toShelf = !!fd.get('toShelf');
    const toDiscover = !!fd.get('toDiscover');
    const toCircles = fd.getAll('toCircle');
    const m = metaFor(type);
    const catalogMatch = CATALOG.find(x => x.title.toLowerCase() === title.toLowerCase());
    const grad = catalogMatch?.grad || `linear-gradient(135deg, ${m.color}, #1e1b4b)`;

    // Always append a normalized event so Recaps, Taste Sync & Watchlist Overlap update live!
    state.events.push({
      id: uid('ev'),
      userId: 'me',
      type,
      title,
      creator,
      genre,
      rating: statusChoice === 'want' ? 0 : rating,
      minutes: type === 'music' ? 18 : type === 'film' ? 110 : type === 'books' ? 120 : 120,
      pages: type === 'books' ? 85 : 0,
      count: type === 'music' ? 5 : 1,
      status: statusChoice === 'want' ? 'want' : (type === 'film' ? 'watched' : type === 'books' ? 'reading' : 'listened'),
      imageUrl,
      source: imageUrl ? 'live-api' : 'manual',
      ts: new Date().toISOString(),
    });

    if (toShelf) {
      state.shelf.unshift({
        id: uid('shelf'), type, title, creator, rating,
        status: type === 'music' ? 'Spinning' : type === 'books' ? 'Reading' : 'Logged',
        note, grad, imageUrl,
      });
    }

    if (toDiscover) {
      state.posts.unshift({
        id: uid('post'), userId: 'me', kind: 'review', type, time: 'just now',
        visibility: 'Open · Opted In',
        media: { title, creator, grad, imageUrl }, rating, body: note, spoiler,
        reactions: { '🔥': 1 }, myReactions: ['🔥'], comments: [],
      });
    }

    toCircles.forEach(cid => {
      const c = state.circles.find(x => x.id === cid);
      if (!c) return;
      c.messages.push({
        id: uid('msg'), userId: 'me', time: timeNowLabel(), kind: 'drop',
        media: { type, title, creator, rating, grad, imageUrl }, text: note, spoiler,
        reactions: {}, myReactions: [],
      });
    });

    saveState();
    closeModal();
    render();
    const where = [toShelf && 'Shelf', toDiscover && 'Discover', toCircles.length && `${toCircles.length} Circle${toCircles.length > 1 ? 's' : ''}`].filter(Boolean).join(', ');
    toast(`Posted “${title}” → ${where || 'saved'}`);
  });
}

function openNewCircleModal() {
  const emojis = ['🎧', '🍿', '📖', '🎮', '🌙', '☕', '💿', '✨'];
  openModal(`
    <div class="modal-head">
      <h3 class="modal-title">Create Private Circle</h3>
      <button class="modal-close" data-close-modal>×</button>
    </div>
    <p class="muted" style="font-size:13px;margin:0 0 14px;">Every Circle gets a private group chat + specialized weekly recaps tailored to its focus.</p>
    <form id="new-circle-form">
      <div class="field">
        <label class="field-label">Circle Name</label>
        <input class="text-input" name="name" placeholder="e.g. Midnight Anime Club" required />
      </div>
      <div class="field-row">
        <div class="field">
          <label class="field-label">Specialized Focus</label>
          <select class="select-input" name="focus">
            <option value="music">♫ Music (BPM, genres, night-owls)</option>
            <option value="film">🎬 Film & TV (consensus, watchlist wheel)</option>
            <option value="books">📖 Books (pages, buddy reads, quotes)</option>
            <option value="games">🎮 Games & Anime (hours, arcs, tiers)</option>
            <option value="all">✦ All Media (Taste Sync matrix)</option>
          </select>
        </div>
        <div class="field">
          <label class="field-label">Icon</label>
          <select class="select-input" name="emoji">
            ${emojis.map(em => `<option value="${em}">${em}</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="field">
        <label class="field-label">Short Description</label>
        <input class="text-input" name="desc" placeholder="What do y’all drop here?" />
      </div>
      <div class="field">
        <label class="field-label">Privacy</label>
        <select class="select-input" name="privacy">
          <option value="Private · Invite Only">🔒 Private · Invite Only (default)</option>
          <option value="Public · Request to Join">🌐 Public Community · Request to Join</option>
        </select>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px;">
        <button type="button" class="btn-secondary" data-close-modal>Cancel</button>
        <button type="submit" class="btn-primary">Create Circle</button>
      </div>
    </form>
  `);

  document.getElementById('new-circle-form')?.addEventListener('submit', e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const name = String(fd.get('name') || '').trim();
    const focus = String(fd.get('focus') || 'all');
    const emoji = String(fd.get('emoji') || '✦');
    const desc = String(fd.get('desc') || '').trim() || `A cozy ${metaFor(focus).label.toLowerCase()} space for friends.`;
    const privacyLabel = String(fd.get('privacy') || 'Private · Invite Only');
    const m = metaFor(focus);
    const code = `${name.replace(/[^a-zA-Z]/g, '').slice(0, 4).toUpperCase() || 'WAVE'}-${Math.floor(100 + Math.random() * 899)}`;
    const id = uid('circle');

    state.circles.push({
      id, name, emoji, focus, accent: m.color,
      bgGrad: `linear-gradient(135deg, ${m.color}44, rgba(155,123,255,0.16))`,
      inviteCode: code, privacyLabel, desc,
      members: ['me', 'maya', 'leo'],
      unread: 0,
      privacySettings: { shareLive: true, focusOnly: focus !== 'all' },
      messages: [
        {
          id: uid('msg'), userId: 'me', time: timeNowLabel(), kind: 'text',
          text: `Welcome to ${name}! Share your invite code (${code}) — our first specialized ${m.label} recap drops Sunday.`,
          reactions: { '✨': 1 }, myReactions: ['✨'],
        },
      ],
      recap: {
        weekLabel: `New Circle · ${m.label} Focus`,
        heroStat: 'Day 1',
        heroLabel: `${m.label} Recap Warming Up`,
        heroSub: 'Drop 3 logs this week to unlock full charts',
        secondStat: '91%',
        secondLabel: 'Starter Taste Sync',
        secondSub: 'Based on invited members’ shelves',
        chartTitle: `${m.label} Breakdown Preview`,
        bars: [
          { label: `${m.label} Drops`, pct: 45, value: 'Ready', color: m.color },
          { label: 'Shared Overlap', pct: 82, value: 'High', color: '#34d399' },
        ],
        sparkTitle: 'Circle Activity',
        spark: [
          { label: 'Mon', v: 10 }, { label: 'Tue', v: 15 }, { label: 'Wed', v: 20 },
          { label: 'Thu', v: 25 }, { label: 'Fri', v: 40 }, { label: 'Sat', v: 60 }, { label: 'Sun', v: 90 },
        ],
        awards: [
          { emoji: '🏁', title: 'Founding Host', userId: 'me', detail: `Started ${name}` },
          { emoji: '💫', title: 'First Sync Partner', userId: 'maya', detail: '94% overlap ready to go' },
        ],
        topListTitle: 'Waiting for Your First Top Pick',
        topList: [{ rank: 1, title: 'Drop something in chat!', sub: `Uses ${m.label} focus tracking`, metric: 'NEW' }],
        storyGradient: `linear-gradient(155deg, ${m.color} 0%, #312e81 58%, #0f172a 100%)`,
      },
    });

    state.activeCircleId = id;
    state.view = 'circles';
    state.circleTab = 'chat';
    saveState();
    closeModal();
    render();
    toast(`Created Circle “${name}” · Invite ${code}`);
  });
}

function openShareToCircleModal(postId) {
  const p = state.posts.find(x => x.id === postId);
  if (!p) return;
  const title = p.kind === 'shelf' ? p.title : p.kind === 'community_promo' ? p.title : p.media.title;
  openModal(`
    <div class="modal-head">
      <h3 class="modal-title">Send to Private Circle</h3>
      <button class="modal-close" data-close-modal>×</button>
    </div>
    <p class="muted" style="font-size:13px;margin:0 0 12px;">Drop <strong>${esc(title)}</strong> straight into a friend-group chat.</p>
    <div class="stack-sm">
      ${state.circles.map(c => `
        <button class="circle-selector-card" style="width:100%;" data-confirm-share="${esc(c.id)}" data-post-id="${esc(p.id)}">
          <div class="circle-emoji-box" style="background:${c.bgGrad}">${esc(c.emoji)}</div>
          <div style="text-align:left;flex:1;">
            <div style="font-weight:800;">${esc(c.name)}</div>
            <div class="muted" style="font-size:11.5px;">${metaFor(c.focus).label} · ${c.members.length} friends</div>
          </div>
          <span class="btn-secondary btn-sm">Drop ↗</span>
        </button>
      `).join('')}
    </div>
  `);
}

function openEditProfileModal() {
  const me = state.users.me;
  openModal(`
    <div class="modal-head">
      <h3 class="modal-title">Edit Profile</h3>
      <button class="modal-close" data-close-modal>×</button>
    </div>
    <form id="edit-profile-form">
      <div class="field-row">
        <div class="field">
          <label class="field-label">Display Name</label>
          <input class="text-input" name="name" value="${esc(me.name)}" required />
        </div>
        <div class="field">
          <label class="field-label">Handle</label>
          <input class="text-input" name="handle" value="${esc(me.handle)}" required />
        </div>
      </div>
      <div class="field">
        <label class="field-label">Bio</label>
        <textarea class="text-area" name="bio">${esc(me.bio)}</textarea>
      </div>
      <div class="field-row">
        <div class="field">
          <label class="field-label">Profile Anthem Title</label>
          <input class="text-input" name="anthemTitle" value="${esc(me.anthem.title)}" />
        </div>
        <div class="field">
          <label class="field-label">Anthem Artist</label>
          <input class="text-input" name="anthemArtist" value="${esc(me.anthem.artist)}" />
        </div>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:8px;">
        <button type="button" class="btn-secondary" data-close-modal>Cancel</button>
        <button type="submit" class="btn-primary">Save Changes</button>
      </div>
    </form>
  `);

  document.getElementById('edit-profile-form')?.addEventListener('submit', e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    me.name = String(fd.get('name') || me.name).trim();
    me.handle = String(fd.get('handle') || me.handle).trim();
    me.bio = String(fd.get('bio') || me.bio).trim();
    me.anthem.title = String(fd.get('anthemTitle') || me.anthem.title).trim();
    me.anthem.artist = String(fd.get('anthemArtist') || me.anthem.artist).trim();
    me.initials = me.name.split(/\s+/).map(s => s[0]).join('').slice(0, 2).toUpperCase() || 'ME';
    saveState();
    closeModal();
    render();
    toast('Profile updated');
  });
}

// Story Recap Carousel Viewer + Real PNG Card Export
function launchStoryViewer(targetId) {
  const deck = getDeckData(targetId);
  const slides = [
    {
      kicker: deck.weekLabel,
      headline: `${deck.emoji} ${deck.name}`,
      big: deck.heroStat,
      copy: `${deck.heroLabel}. ${deck.heroSub}.`,
      rows: [],
    },
    {
      kicker: 'What Defined the Week',
      headline: deck.chartTitle,
      big: deck.secondStat,
      copy: deck.secondSub,
      rows: (deck.bars || []).slice(0, 4).map(b => ({ left: b.label, right: b.value })),
    },
    {
      kicker: 'Circle Superlatives',
      headline: 'This week’s awards',
      big: '',
      copy: 'Shoutouts generated automatically from your group’s logs & live plays.',
      rows: (deck.awards || []).slice(0, 4).map(a => ({ left: `${a.emoji} ${a.title}`, right: userById(a.userId).name })),
    },
    {
      kicker: 'Top Obsessions',
      headline: deck.topListTitle,
      big: '',
      copy: 'Save this card to share to Instagram Stories or TikTok without exposing your private Circle.',
      rows: (deck.topList || []).slice(0, 4).map(t => ({ left: `#${t.rank} ${t.title}`, right: t.metric })),
    },
  ];

  storyDeckState = { deck, slides, index: 0 };
  renderStorySlide();

  if (storyKeyHandler) document.removeEventListener('keydown', storyKeyHandler);
  storyKeyHandler = (ev) => {
    if (!storyDeckState) return;
    if (ev.key === 'ArrowRight') { advanceStory(1); }
    else if (ev.key === 'ArrowLeft') { advanceStory(-1); }
    else if (ev.key === 'Escape') { closeModal(); }
  };
  document.addEventListener('keydown', storyKeyHandler);
}

function advanceStory(delta) {
  if (!storyDeckState) return;
  const next = storyDeckState.index + delta;
  if (next < 0) return;
  if (next >= storyDeckState.slides.length) {
    closeModal();
    return;
  }
  storyDeckState.index = next;
  renderStorySlide();
}

function renderStorySlide() {
  const { deck, slides, index } = storyDeckState;
  const s = slides[index];
  openModal(`
    <div class="story-viewer-wrap">
      <div class="story-card" style="background:${deck.storyGradient};">
        <div>
          <div class="story-progress">
            ${slides.map((_, i) => `<div class="story-seg ${i <= index ? 'done' : ''}"></div>`).join('')}
          </div>
          <div class="row-between">
            <span class="mono" style="font-size:10.5px;text-transform:uppercase;letter-spacing:0.08em;opacity:0.88;">${esc(s.kicker)}</span>
            <button style="color:#fff;font-size:20px;line-height:1;position:relative;z-index:5;" data-close-modal>×</button>
          </div>
        </div>

        <div>
          ${s.big ? `<div class="story-big-num">${esc(s.big)}</div>` : ''}
          <h3 class="story-headline">${esc(s.headline)}</h3>
          <p class="story-copy">${esc(s.copy)}</p>
          ${s.rows.length ? `
            <div class="story-list">
              ${s.rows.map(r => `
                <div class="story-list-row">
                  <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(r.left)}</span>
                  <span class="mono" style="opacity:0.9;flex-shrink:0;">${esc(r.right)}</span>
                </div>
              `).join('')}
            </div>
          ` : ''}
        </div>

        <div class="row-between" style="font-size:11px;opacity:0.8;">
          <span style="font-weight:800;">Wavelength</span>
          <span class="mono">${index + 1} / ${slides.length}</span>
        </div>

        <div class="story-nav-zones">
          <button aria-label="Previous slide" data-story-step="-1"></button>
          <button aria-label="Next slide" data-story-step="1"></button>
        </div>
      </div>

      <div class="story-controls">
        <button class="btn-secondary btn-sm" data-story-step="-1">← Prev</button>
        <button class="btn-primary btn-sm" data-download-story="1">Download Card PNG</button>
        <button class="btn-secondary btn-sm" data-story-step="1">${index === slides.length - 1 ? 'Done' : 'Next →'}</button>
      </div>
    </div>
  `, true);
}

function downloadStoryCardPng() {
  if (!storyDeckState) return;
  const { deck, slides, index } = storyDeckState;
  const s = slides[index];
  const W = 720, H = 1200;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  // Vibrant gradient backdrop
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, deck.accent || '#ff5c77');
  g.addColorStop(0.55, '#4c1d95');
  g.addColorStop(1, '#0f172a');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  // Subtle corner glow
  const rg = ctx.createRadialGradient(W * 0.82, H * 0.12, 20, W * 0.82, H * 0.12, 340);
  rg.addColorStop(0, 'rgba(255,255,255,0.26)');
  rg.addColorStop(1, 'transparent');
  ctx.fillStyle = rg;
  ctx.fillRect(0, 0, W, H);

  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  ctx.font = '700 22px system-ui, sans-serif';
  ctx.fillText(s.kicker.toUpperCase(), 60, 110);

  let y = 320;
  if (s.big) {
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 120px Georgia, serif';
    ctx.fillText(s.big, 60, y);
    y += 88;
  }

  ctx.fillStyle = '#ffffff';
  ctx.font = '700 54px Georgia, serif';
  ctx.fillText(s.headline.slice(0, 28), 60, y);
  y += 58;

  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  ctx.font = '500 28px system-ui, sans-serif';
  ctx.fillText(s.copy.slice(0, 44), 60, y);
  y += 70;

  s.rows.forEach(r => {
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.beginPath();
    ctx.roundRect(60, y, W - 120, 74, 20);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = '700 26px system-ui, sans-serif';
    ctx.fillText(r.left.slice(0, 26), 88, y + 46);
    ctx.textAlign = 'right';
    ctx.fillText(r.right, W - 88, y + 46);
    ctx.textAlign = 'left';
    y += 92;
  });

  ctx.fillStyle = 'rgba(255,255,255,0.8)';
  ctx.font = '800 28px system-ui, sans-serif';
  ctx.fillText('Wavelength · Live Media Journal', 60, H - 72);

  canvas.toBlob(blob => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `wavelength-${deck.id}-recap.png`;
    a.click();
    URL.revokeObjectURL(url);
    toast('Recap card PNG downloaded!');
  });
}

// ============================================================================
// Global Event Delegation
// ============================================================================

document.addEventListener('click', e => {
  const t = e.target;

  // Navigation buttons
  const navBtn = t.closest('[data-view]');
  if (navBtn) {
    state.view = navBtn.dataset.view;
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }

  const gotoBtn = t.closest('[data-goto]');
  if (gotoBtn) {
    state.view = gotoBtn.dataset.goto;
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }

  if (t.closest('#brand-home')) {
    state.view = 'discover';
    render();
    return;
  }
  if (t.closest('#sidebar-me')) {
    state.view = 'profile';
    render();
    return;
  }

  // Open Live APIs modal
  if (t.closest('#open-live-apis-btn') || t.closest('[data-open-live-apis]')) {
    openLiveApisModal();
    return;
  }

  // Open Import Data modal
  if (t.closest('#open-import-btn') || t.closest('[data-open-import]')) {
    openImportModal();
    return;
  }

  // Recap time window switcher
  const winBtn = t.closest('[data-recap-window]');
  if (winBtn) {
    state.recapWindowDays = Number(winBtn.dataset.recapWindow);
    render();
    return;
  }

  // 1-click sample importer
  const sampleBtn = t.closest('[data-sample-import]');
  if (sampleBtn) {
    const kind = sampleBtn.dataset.sampleImport;
    applyImportedEvents(kind, SAMPLE_IMPORTS[kind], `sample-${kind}`);
    return;
  }

  // Reset demo data
  if (t.closest('[data-reset-demo]')) {
    localStorage.removeItem(STORAGE_KEY);
    state = defaultState();
    closeModal();
    render();
    toast('Demo data restored');
    return;
  }

  // Open Log modal
  if (t.closest('#open-log-btn') || t.closest('#mobile-log-btn') || t.closest('[data-open-log]')) {
    openLogModal();
    return;
  }
  const logCircleBtn = t.closest('[data-open-log-circle]');
  if (logCircleBtn) {
    openLogModal(logCircleBtn.dataset.openLogCircle);
    return;
  }

  // New Circle modal
  if (t.closest('#sidebar-new-circle-btn') || t.closest('#mobile-new-circle-btn') || t.closest('[data-new-circle]')) {
    openNewCircleModal();
    return;
  }

  // Close modal
  if (t.closest('[data-close-modal]') || (t.id === 'modal-root')) {
    closeModal();
    return;
  }

  // Discover filter
  const df = t.closest('[data-discover-filter]');
  if (df) {
    state.discoverFilter = df.dataset.discoverFilter;
    render();
    return;
  }

  // Live widget reaction
  const liveReact = t.closest('[data-live-react]');
  if (liveReact) {
    const uidKey = liveReact.dataset.liveReact;
    const st = liveReact.dataset.sticker;
    state.liveReactions[uidKey] = st;
    const rect = liveReact.getBoundingClientRect();
    burstEmoji(st, rect.left + rect.width / 2, rect.top);
    saveState();
    render();
    toast(`Sent ${st} to ${userById(uidKey).name}`);
    return;
  }

  // Post reaction toggle
  const postReact = t.closest('[data-post-react]');
  if (postReact) {
    const p = state.posts.find(x => x.id === postReact.dataset.postReact);
    if (!p) return;
    const em = postReact.dataset.sticker;
    p.myReactions = p.myReactions || [];
    const idx = p.myReactions.indexOf(em);
    if (idx >= 0) {
      p.myReactions.splice(idx, 1);
      p.reactions[em] = Math.max(0, (p.reactions[em] || 1) - 1);
    } else {
      p.myReactions.push(em);
      p.reactions[em] = (p.reactions[em] || 0) + 1;
      const rect = postReact.getBoundingClientRect();
      burstEmoji(em, rect.left + rect.width / 2, rect.top);
    }
    saveState();
    render();
    return;
  }

  // Toggle spoiler
  const sp = t.closest('[data-reveal-spoiler]');
  if (sp) {
    state.revealedSpoilers[sp.dataset.revealSpoiler] = true;
    render();
    return;
  }

  // Toggle comments drawer
  const tc = t.closest('[data-toggle-comments]');
  if (tc) {
    const id = tc.dataset.toggleComments;
    state.expandedComments[id] = !state.expandedComments[id];
    render();
    return;
  }

  // Save post media to profile shelf
  const saveShelfBtn = t.closest('[data-save-shelf]');
  if (saveShelfBtn) {
    const p = state.posts.find(x => x.id === saveShelfBtn.dataset.saveShelf);
    if (!p || !p.media) return;
    const exists = state.shelf.some(s => s.title === p.media.title);
    if (exists) {
      toast(`“${p.media.title}” is already on your shelf`);
      return;
    }
    state.shelf.unshift({
      id: uid('shelf'), type: p.type, title: p.media.title,
      creator: p.media.creator, rating: p.rating || 4, status: 'Saved',
      note: p.body.slice(0, 72), grad: p.media.grad,
    });
    saveState();
    toast(`Saved “${p.media.title}” to your shelf`);
    return;
  }

  // Share post to Circle
  const sharePostBtn = t.closest('[data-share-post]');
  if (sharePostBtn) {
    openShareToCircleModal(sharePostBtn.dataset.sharePost);
    return;
  }

  const confirmShare = t.closest('[data-confirm-share]');
  if (confirmShare) {
    const c = state.circles.find(x => x.id === confirmShare.dataset.confirmShare);
    const p = state.posts.find(x => x.id === confirmShare.dataset.postId);
    if (!c || !p) return;
    const title = p.kind === 'shelf' ? p.title : p.kind === 'community_promo' ? p.title : p.media.title;
    const grad = p.media?.grad || c.bgGrad;
    c.messages.push({
      id: uid('msg'), userId: 'me', time: timeNowLabel(), kind: 'drop',
      media: { type: p.type || 'all', title, creator: p.media?.creator || `Shared from Discover`, rating: p.rating, grad },
      text: p.body || p.desc || '', reactions: {}, myReactions: [],
    });
    state.activeCircleId = c.id;
    state.view = 'circles';
    state.circleTab = 'chat';
    saveState();
    closeModal();
    render();
    toast(`Dropped into ${c.name}`);
    return;
  }

  // Request to join public community
  const joinBtn = t.closest('[data-join-community]');
  if (joinBtn) {
    const id = joinBtn.dataset.joinCommunity;
    state.joinedCommunities[id] = !state.joinedCommunities[id];
    saveState();
    render();
    toast(state.joinedCommunities[id] ? 'Join request sent to community mods' : 'Request cancelled');
    return;
  }

  // Sidebar / Grid select Circle
  const openCircle = t.closest('[data-open-circle]') || t.closest('[data-select-circle]');
  if (openCircle) {
    const cid = openCircle.dataset.openCircle || openCircle.dataset.selectCircle;
    const c = state.circles.find(x => x.id === cid);
    if (c) c.unread = 0;
    state.activeCircleId = cid;
    state.view = 'circles';
    saveState();
    render();
    return;
  }

  // Circle sub-tab
  const cTab = t.closest('[data-circle-tab]');
  if (cTab) {
    state.circleTab = cTab.dataset.circleTab;
    render();
    return;
  }

  // Copy invite code
  const inv = t.closest('[data-copy-invite]');
  if (inv) {
    const code = inv.dataset.copyInvite;
    navigator.clipboard?.writeText(code).catch(() => {});
    toast(`Copied invite code: ${code}`);
    return;
  }

  // Circle message reaction
  const msgReact = t.closest('[data-msg-react]');
  if (msgReact) {
    const c = activeCircle();
    const msg = c.messages.find(x => x.id === msgReact.dataset.msgReact);
    if (!msg) return;
    const em = msgReact.dataset.sticker;
    msg.reactions = msg.reactions || {};
    msg.myReactions = msg.myReactions || [];
    const idx = msg.myReactions.indexOf(em);
    if (idx >= 0) {
      msg.myReactions.splice(idx, 1);
      msg.reactions[em] = Math.max(0, (msg.reactions[em] || 1) - 1);
      if (msg.reactions[em] === 0) delete msg.reactions[em];
    } else {
      msg.myReactions.push(em);
      msg.reactions[em] = (msg.reactions[em] || 0) + 1;
      const rect = msgReact.getBoundingClientRect();
      burstEmoji(em, rect.left + rect.width / 2, rect.top);
    }
    saveState();
    render();
    return;
  }

  // Quick sticker blast into chat
  const sendSticker = t.closest('[data-send-sticker]');
  if (sendSticker) {
    const c = activeCircle();
    const st = sendSticker.dataset.sendSticker;
    c.messages.push({
      id: uid('msg'), userId: 'me', time: timeNowLabel(), kind: 'text',
      text: st, reactions: {}, myReactions: [],
    });
    saveState();
    render();
    return;
  }

  // Watchlist Overlap Roulette (live computed!)
  const rouletteBtn = t.closest('[data-spin-roulette]');
  if (rouletteBtn) {
    const c = state.circles.find(x => x.id === rouletteBtn.dataset.spinRoulette);
    if (!c) return;
    const pool = computeCircleWatchlistOverlap(c, state.events);
    if (!pool.length) return;
    state.roulettePick = pool[Math.floor(Math.random() * pool.length)];
    render();
    toast(`🎲 Picked: ${state.roulettePick.title}`);
    return;
  }

  // Circle privacy toggle
  const cPriv = t.closest('[data-circle-privacy]');
  if (cPriv) {
    const c = state.circles.find(x => x.id === cPriv.dataset.circlePrivacy);
    const key = cPriv.dataset.key;
    if (c && key) {
      c.privacySettings[key] = !c.privacySettings[key];
      saveState();
      render();
      toast('Circle privacy setting updated');
    }
    return;
  }

  // Recaps Hub selector
  const recSel = t.closest('[data-select-recap]');
  if (recSel) {
    state.recapTargetId = recSel.dataset.selectRecap;
    render();
    return;
  }

  // Launch Story Recap Viewer
  const storyBtn = t.closest('[data-launch-story]');
  if (storyBtn) {
    launchStoryViewer(storyBtn.dataset.launchStory);
    return;
  }

  const storyStep = t.closest('[data-story-step]');
  if (storyStep) {
    advanceStory(Number(storyStep.dataset.storyStep));
    return;
  }

  if (t.closest('[data-download-story]')) {
    downloadStoryCardPng();
    return;
  }

  // Copy recap summary text
  const copyRecap = t.closest('[data-copy-recap]');
  if (copyRecap) {
    const d = getDeckData(copyRecap.dataset.copyRecap);
    const summary = `${d.emoji} ${d.name} (${d.weekLabel})\n${d.heroStat} — ${d.heroLabel}\n${d.secondStat} — ${d.secondLabel}\nTop: ${(d.topList || []).map(x => `#${x.rank} ${x.title}`).join(' · ')}\nMade on Wavelength`;
    navigator.clipboard?.writeText(summary).catch(() => {});
    toast('Copied shareable recap text!');
    return;
  }

  // Profile theme switcher
  const themeBtn = t.closest('[data-set-theme]');
  if (themeBtn) {
    state.users.me.themeId = themeBtn.dataset.setTheme;
    saveState();
    render();
    toast('Profile theme updated');
    return;
  }

  // Profile anthem toggle
  if (t.closest('#toggle-anthem-btn')) {
    state.anthemPlaying = !state.anthemPlaying;
    render();
    return;
  }

  // Edit profile modal
  if (t.closest('#edit-profile-btn')) {
    openEditProfileModal();
    return;
  }

  // Profile privacy toggles
  const mePriv = t.closest('[data-me-privacy]');
  if (mePriv) {
    const k = mePriv.dataset.mePrivacy;
    state.users.me.privacy[k] = !state.users.me.privacy[k];
    saveState();
    render();
    toast('Privacy setting saved');
    return;
  }

  // Shelf filter
  const sf = t.closest('[data-shelf-filter]');
  if (sf) {
    state.profileShelfFilter = sf.dataset.shelfFilter;
    render();
    return;
  }
});

// Form submissions (comments & circle chat)
document.addEventListener('submit', e => {
  const commentForm = e.target.closest('[data-comment-form]');
  if (commentForm) {
    e.preventDefault();
    const p = state.posts.find(x => x.id === commentForm.dataset.commentForm);
    const input = commentForm.querySelector('input[name="text"]');
    const text = input?.value.trim();
    if (!p || !text) return;
    p.comments = p.comments || [];
    p.comments.push({ id: uid('cm'), userId: 'me', text, time: 'now' });
    saveState();
    render();
    return;
  }

  if (e.target.id === 'circle-chat-form') {
    e.preventDefault();
    const input = document.getElementById('chat-input');
    const text = input?.value.trim();
    if (!text) return;
    const c = activeCircle();
    c.messages.push({
      id: uid('msg'), userId: 'me', time: timeNowLabel(), kind: 'text',
      text, reactions: {}, myReactions: [],
    });
    saveState();
    render();
    const nextInput = document.getElementById('chat-input');
    nextInput?.focus();
  }
});

// Initial render
render();

// ============================================================================
// Data & Importers Modal (Letterboxd CSV, Goodreads CSV, Spotify JSON)
// ============================================================================

function applyImportedEvents(kind, rawText, fileName = '') {
  try {
    let imported = [];
    if (kind === 'letterboxd') imported = parseLetterboxdCsv(rawText, fileName);
    else if (kind === 'goodreads') imported = parseGoodreadsCsv(rawText);
    else if (kind === 'spotify') imported = parseSpotifyJson(rawText);

    if (!imported.length) {
      toast(`No valid ${kind} rows found in that file.`);
      return;
    }

    // Deduplicate against exact same source+userId+title+status
    const existing = new Set(state.events.map(e => `${e.source || 'seed'}:${e.userId}:${e.type}:${normKey(e.title)}:${e.status}`));
    const fresh = [];
    for (const ev of imported) {
      const k = `${ev.source}:${ev.userId}:${ev.type}:${normKey(ev.title)}:${ev.status}`;
      if (!existing.has(k)) {
        fresh.push(ev);
        existing.add(k);
      }
    }

    state.events.push(...fresh);

    // Mirror top imported items into Profile Shelf so user sees them immediately
    const shelfTitles = new Set(state.shelf.map(s => normKey(s.title)));
    let addedShelf = 0;
    for (const ev of fresh.slice(0, 12)) {
      if (shelfTitles.has(normKey(ev.title))) continue;
      const m = metaFor(ev.type);
      state.shelf.unshift({
        id: uid('shelf'),
        type: ev.type,
        title: ev.title,
        creator: ev.creator,
        rating: ev.rating || 4,
        status: ev.status === 'want' ? 'Watchlist' : `Imported (${ev.source})`,
        note: ev.count > 1 ? `${ev.count} plays imported from ${ev.source}.` : `Imported from ${ev.source}.`,
        grad: `linear-gradient(135deg, ${m.color}, #1e1b4b)`,
      });
      shelfTitles.add(normKey(ev.title));
      addedShelf++;
    }

    saveState();
    closeModal();
    render();
    toast(`Imported ${fresh.length} ${kind} events (+${addedShelf} to shelf) — Recaps recalculated!`);
  } catch (err) {
    toast(`Could not parse ${kind} file: ${err.message}`);
  }
}

function openImportModal() {
  const counts = { manual: 0, letterboxd: 0, goodreads: 0, spotify: 0, seed: 0 };
  for (const e of state.events) {
    const s = e.source || 'seed';
    counts[s] = (counts[s] || 0) + 1;
  }

  openModal(`
    <div class="modal-head">
      <h3 class="modal-title">⇩ Import Real History & Data</h3>
      <button class="modal-close" data-close-modal>×</button>
    </div>
    <p class="muted" style="font-size:13px;margin:0 0 12px;">
      Everything parses <strong>100% locally in your browser</strong> (no uploads, no API keys). Imported events immediately recalculate your <strong>Taste Sync %</strong>, <strong>Circle Recaps</strong>, and <strong>Story Cards</strong>.
    </p>
    <div class="row-between mb-2" style="padding:9px 12px;border-radius:12px;background:rgba(255,255,255,0.04);border:1px solid var(--line);font-size:12px;flex-wrap:wrap;gap:6px;">
      <span><strong>${state.events.length}</strong> total events</span>
      <span class="mono dim">Seed ${counts.seed} · Manual ${counts.manual} · LB ${counts.letterboxd} · GR ${counts.goodreads} · SP ${counts.spotify}</span>
    </div>

    <div class="importer-grid">
      <div class="importer-card">
        <div class="importer-top">
          <div>
            <div style="font-weight:800;font-size:14px;">🎬 Letterboxd CSV</div>
            <div class="muted" style="font-size:11.8px;">Upload <code>watched.csv</code>, <code>ratings.csv</code>, or <code>watchlist.csv</code></div>
          </div>
          <span class="tag tag-film">Film & TV</span>
        </div>
        <div class="importer-actions">
          <label class="file-pick-label">Choose CSV<input type="file" accept=".csv,text/csv" data-import-file="letterboxd" /></label>
          <button class="btn-ghost" data-sample-import="letterboxd">Try sample import</button>
        </div>
      </div>

      <div class="importer-card">
        <div class="importer-top">
          <div>
            <div style="font-weight:800;font-size:14px;">📖 Goodreads CSV</div>
            <div class="muted" style="font-size:11.8px;">Upload <code>goodreads_library_export.csv</code> (pages, shelves & ratings)</div>
          </div>
          <span class="tag tag-books">Books</span>
        </div>
        <div class="importer-actions">
          <label class="file-pick-label">Choose CSV<input type="file" accept=".csv,text/csv" data-import-file="goodreads" /></label>
          <button class="btn-ghost" data-sample-import="goodreads">Try sample import</button>
        </div>
      </div>

      <div class="importer-card">
        <div class="importer-top">
          <div>
            <div style="font-weight:800;font-size:14px;">♫ Spotify History JSON</div>
            <div class="muted" style="font-size:11.8px;">Supports <code>StreamingHistory_music_*.json</code> & Extended History</div>
          </div>
          <span class="tag tag-music">Music</span>
        </div>
        <div class="importer-actions">
          <label class="file-pick-label">Choose JSON<input type="file" accept=".json,application/json" data-import-file="spotify" /></label>
          <button class="btn-ghost" data-sample-import="spotify">Try sample import</button>
        </div>
      </div>
    </div>

    <div class="row-between" style="margin-top:10px;border-top:1px solid var(--line);padding-top:12px;">
      <button class="btn-ghost" style="color:#ff8ea1;" data-reset-demo="1">↺ Reset demo data</button>
      <button class="btn-secondary btn-sm" data-close-modal>Close</button>
    </div>
  `);

  document.querySelectorAll('[data-import-file]').forEach(inp => {
    inp.addEventListener('change', async () => {
      const file = inp.files?.[0];
      if (!file) return;
      const text = await file.text();
      applyImportedEvents(inp.dataset.importFile, text, file.name);
    });
  });
}

// ============================================================================
// Live APIs & Activity Sync Modal (AniList, Last.fm, Steam, TMDB)
// ============================================================================

function mergeLiveSyncEvents(result) {
  const { events, liveItem, label } = result;
  if (liveItem) {
    state.users.me.live = liveItem;
  }
  const existing = new Set(state.events.map(e => `${e.source || 'seed'}:${e.userId}:${e.type}:${normKey(e.title)}`));
  const fresh = [];
  for (const ev of events) {
    const k = `${ev.source}:${ev.userId}:${ev.type}:${normKey(ev.title)}`;
    if (!existing.has(k)) {
      fresh.push(ev);
      existing.add(k);
    }
  }
  state.events.push(...fresh);

  // Mirror top synced items onto shelf with real cover art
  const shelfTitles = new Set(state.shelf.map(s => normKey(s.title)));
  let addedShelf = 0;
  for (const ev of fresh.slice(0, 10)) {
    if (shelfTitles.has(normKey(ev.title))) continue;
    const m = metaFor(ev.type);
    state.shelf.unshift({
      id: uid('shelf'),
      type: ev.type,
      title: ev.title,
      creator: ev.creator,
      rating: ev.rating || 4,
      status: ev.status === 'want' ? 'Watchlist' : `Live (${ev.source})`,
      note: `Synced live from ${label}.`,
      grad: `linear-gradient(135deg, ${m.color}, #1e1b4b)`,
      imageUrl: ev.imageUrl || '',
    });
    shelfTitles.add(normKey(ev.title));
    addedShelf++;
  }

  saveState();
  render();
  return { addedEvents: fresh.length, addedShelf, hasLive: !!liveItem };
}

function openLiveApisModal() {
  const cfg = loadApiConfig();

  openModal(`
    <div class="modal-head">
      <h3 class="modal-title">⚡ Live APIs & Activity Sync</h3>
      <button class="modal-close" data-close-modal>×</button>
    </div>
    <p class="muted" style="font-size:12.8px;margin:0 0 12px;">
      <strong>iTunes Music</strong>, <strong>Open Library Books</strong>, and <strong>AniList Anime</strong> already work with <strong>zero API keys</strong> inside <em>+ Log → Search Live</em>. Connect your accounts below to pull real live activity & stats straight into your Circles! Keys stay strictly in your browser’s <code>localStorage</code>.
    </p>

    <div class="importer-grid">
      <!-- AniList (Zero Key!) -->
      <div class="importer-card">
        <div class="importer-top">
          <div>
            <div style="font-weight:800;font-size:14px;">🎌 AniList Live Anime Sync</div>
            <div class="muted" style="font-size:11.5px;">Pulls watching list, scores, genres & real posters from any public username.</div>
          </div>
          <span class="api-badge-free">NO KEY NEEDED</span>
        </div>
        <div class="live-search-row">
          <input class="text-input" id="api-anilist-user" placeholder="AniList username (e.g. Josh)" value="${esc(cfg.anilistUser || '')}" />
          <button class="btn-primary btn-sm" id="btn-sync-anilist" style="flex-shrink:0;">Sync Now</button>
        </div>
        <div id="status-anilist"></div>
      </div>

      <!-- Last.fm (Live Music!) -->
      <div class="importer-card">
        <div class="importer-top">
          <div>
            <div style="font-weight:800;font-size:14px;">🎧 Last.fm Live Music & Scrobbles</div>
            <div class="muted" style="font-size:11.5px;">Best free option for live “Now Playing” across Spotify, Apple Music & YT Music.</div>
          </div>
          <span class="api-badge-key">FREE KEY</span>
        </div>
        <div class="field-row" style="gap:8px;">
          <input class="text-input" id="api-lastfm-user" placeholder="Last.fm username" value="${esc(cfg.lastfmUser || '')}" />
          <input class="text-input" id="api-lastfm-key" type="password" placeholder="Last.fm API key" value="${esc(cfg.lastfmKey || '')}" />
        </div>
        <div class="row-between">
          <span class="dim" style="font-size:11px;">Get free key: last.fm/api/account/create</span>
          <button class="btn-secondary btn-sm" id="btn-sync-lastfm">Sync Last.fm</button>
        </div>
        <div id="status-lastfm"></div>
      </div>

      <!-- Steam (Recent Games!) -->
      <div class="importer-card">
        <div class="importer-top">
          <div>
            <div style="font-weight:800;font-size:14px;">🎮 Steam Recently Played Games</div>
            <div class="muted" style="font-size:11.5px;">Pulls real playtime & game headers via local <code>server.js</code> proxy.</div>
          </div>
          <span class="api-badge-key">FREE KEY</span>
        </div>
        <div class="field-row" style="gap:8px;">
          <input class="text-input" id="api-steam-id" placeholder="SteamID64 (17 digits)" value="${esc(cfg.steamId || '')}" />
          <input class="text-input" id="api-steam-key" type="password" placeholder="Steam Web API key" value="${esc(cfg.steamKey || '')}" />
        </div>
        <div class="row-between">
          <span class="dim" style="font-size:11px;">Free key: steamcommunity.com/dev/apikey</span>
          <button class="btn-secondary btn-sm" id="btn-sync-steam">Sync Steam</button>
        </div>
        <div id="status-steam"></div>
      </div>

      <!-- TMDB (Posters for Movie/TV Search) -->
      <div class="importer-card">
        <div class="importer-top">
          <div>
            <div style="font-weight:800;font-size:14px;">🎬 TMDB Movie & TV Posters</div>
            <div class="muted" style="font-size:11.5px;">Unlocks live movie/TV search with real posters inside <em>+ Log → Search Live</em>.</div>
          </div>
          <span class="api-badge-key">FREE KEY</span>
        </div>
        <div class="live-search-row">
          <input class="text-input" id="api-tmdb-key" type="password" placeholder="TMDB v3 API key" value="${esc(cfg.tmdbKey || '')}" />
          <button class="btn-secondary btn-sm" id="btn-save-tmdb" style="flex-shrink:0;">Save Key</button>
        </div>
        <div class="dim" style="font-size:11px;">Free key: themoviedb.org/settings/api</div>
        <div id="status-tmdb"></div>
      </div>
    </div>

    <div style="display:flex;justify-content:flex-end;margin-top:8px;">
      <button class="btn-secondary btn-sm" data-close-modal>Done</button>
    </div>
  `);

  const setStatus = (id, msg, isErr = false) => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = `<div class="live-sync-status ${isErr ? 'err' : ''}">${esc(msg)}</div>`;
  };

  document.getElementById('btn-sync-anilist')?.addEventListener('click', async () => {
    const user = document.getElementById('api-anilist-user').value.trim();
    saveApiConfig({ ...loadApiConfig(), anilistUser: user });
    setStatus('status-anilist', 'Fetching from AniList GraphQL...');
    try {
      const res = await syncAniListUser(user);
      const out = mergeLiveSyncEvents(res);
      setStatus('status-anilist', `✓ Synced ${out.addedEvents} new anime events (+${out.addedShelf} to shelf)${out.hasLive ? ' · Live card updated!' : ''}`);
      toast(`AniList synced: +${out.addedEvents} events`);
    } catch (err) {
      setStatus('status-anilist', err.message, true);
    }
  });

  document.getElementById('btn-sync-lastfm')?.addEventListener('click', async () => {
    const user = document.getElementById('api-lastfm-user').value.trim();
    const key = document.getElementById('api-lastfm-key').value.trim();
    saveApiConfig({ ...loadApiConfig(), lastfmUser: user, lastfmKey: key });
    setStatus('status-lastfm', 'Fetching recent scrobbles from Last.fm...');
    try {
      const res = await syncLastFmUser(user, key);
      const out = mergeLiveSyncEvents(res);
      setStatus('status-lastfm', `✓ Synced ${out.addedEvents} tracks (+${out.addedShelf} to shelf)${out.hasLive ? ' · Now Playing live!' : ''}`);
      toast(`Last.fm synced: +${out.addedEvents} tracks`);
    } catch (err) {
      setStatus('status-lastfm', err.message, true);
    }
  });

  document.getElementById('btn-sync-steam')?.addEventListener('click', async () => {
    const sid = document.getElementById('api-steam-id').value.trim();
    const key = document.getElementById('api-steam-key').value.trim();
    saveApiConfig({ ...loadApiConfig(), steamId: sid, steamKey: key });
    setStatus('status-steam', 'Fetching recently played games via /api/steam...');
    try {
      const res = await syncSteamUser(sid, key);
      const out = mergeLiveSyncEvents(res);
      setStatus('status-steam', `✓ Synced ${out.addedEvents} Steam games (+${out.addedShelf} to shelf)`);
      toast(`Steam synced: +${out.addedEvents} games`);
    } catch (err) {
      setStatus('status-steam', err.message, true);
    }
  });

  document.getElementById('btn-save-tmdb')?.addEventListener('click', () => {
    const key = document.getElementById('api-tmdb-key').value.trim();
    saveApiConfig({ ...loadApiConfig(), tmdbKey: key });
    setStatus('status-tmdb', key ? '✓ TMDB key saved locally — try Search Live in + Log (Film & TV)!' : 'TMDB key cleared.');
    toast(key ? 'TMDB API key saved' : 'TMDB key cleared');
  });
}
