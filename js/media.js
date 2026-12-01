/* Kiosk dashboard: media cards and Music Assistant speaker controls.
 * Artwork, title, transport, volume and source chips are shown while
 * cfg.showWhen matches (or always). Compact on small screens. */
(() => {
  'use strict';
  const K = window.Kiosk;
  const { HA, states, el, esc, icon, cap, matches, stateText, setText, setClass, toast } = K;
  const { watch, hold, held, call, pressFx, makeSlider } = K;

  const F = { PAUSE: 1, VOLUME_SET: 4, PREV: 16, NEXT: 32, TURN_ON: 128, TURN_OFF: 256, VOLUME_STEP: 1024, SELECT_SOURCE: 2048, PLAY: 16384 };
  const GROUPING = 524288;
  const maPlayers = new Set(), speakerListeners = new Set();
  let speakerDiscoveryRequest = null, speakerConnectionStarted = false;

  function notifySpeakerPlayers() { for (const fn of speakerListeners) fn(); }

  function speakerSubscriptionIds() {
    const rooms = Object.values(K.CFG.rooms || {}).filter((room) => room
      && ((K.shape !== 'round' && room.music && room.player) || (room.media && room.media.entity)));
    if (rooms.some((room) => room.speakerPlayers == null)) return [...maPlayers];
    const allowed = new Set(rooms.flatMap((room) => Array.isArray(room.speakerPlayers) ? room.speakerPlayers : []));
    return [...maPlayers].filter((id) => allowed.has(id));
  }

  function loadSpeakerPlayers() {
    if (speakerDiscoveryRequest) return speakerDiscoveryRequest;
    speakerDiscoveryRequest = HA.request({ type: 'config/entity_registry/list_for_display' })
      .then((result) => {
        maPlayers.clear();
        for (const entity of (result && result.entities) || []) {
          if (entity.pl === 'music_assistant' && /^media_player\./.test(entity.ei || '')) maPlayers.add(entity.ei);
        }
        HA.add(speakerSubscriptionIds());
        notifySpeakerPlayers();
      })
      .catch((error) => {
        console.warn('Could not discover Music Assistant speakers', error);
        toast('Could not discover Music Assistant speakers');
        notifySpeakerPlayers();
      })
      .finally(() => { speakerDiscoveryRequest = null; });
    return speakerDiscoveryRequest;
  }

  HA.onStatus((status) => {
    if (status) { speakerConnectionStarted = true; return; }
    if (speakerConnectionStarted) loadSpeakerPlayers();
  });

  function allowedSpeakerIds(value) {
    if (value == null) return null;
    if (!Array.isArray(value)) {
      console.warn('config.js: speakerPlayers must be a list of media_player entity IDs');
      return new Set();
    }
    const ids = new Set();
    for (const id of value) {
      if (typeof id === 'string' && /^media_player\.[a-z0-9_]+$/.test(id)) ids.add(id);
      else console.warn('config.js: ignoring an invalid speakerPlayers entry', id);
    }
    return ids;
  }

  function makeSpeakerControls(entity, configuredPlayers) {
    const allowed = allowedSpeakerIds(configuredPlayers);
    const control = el('div', 'speaker-control');
    const toggle = el('button', 'media-btn speaker-toggle', icon('speaker-multiple'));
    toggle.type = 'button';
    toggle.setAttribute('aria-label', 'Manage speakers');
    toggle.setAttribute('aria-haspopup', 'dialog');
    toggle.setAttribute('aria-controls', 'popover');
    pressFx(toggle);
    control.appendChild(toggle);

    function actionButton(label, action, successText) {
      const button = el('button', 'chip sm speaker-action', label);
      button.type = 'button';
      pressFx(button);
      button.addEventListener('click', () => {
        button.disabled = true;
        action().then(
          () => toast(successText),
          () => toast('Home Assistant did not answer'),
        ).finally(() => { button.disabled = false; });
      });
      return button;
    }

    function speakerRows() {
      const source = states[entity];
      const targets = [...maPlayers].filter((id) => {
        const st = states[id];
        return id !== entity && (!allowed || allowed.has(id)) && st
          && !['unavailable', 'unknown'].includes(st.state);
      });
      const sourceGrouping = !!(source && ((source.attributes.supported_features || 0) & GROUPING));
      const group = new Set([entity, ...((source && source.attributes.group_members) || [])]);
      if (source && Array.isArray(source.attributes.group_members)) {
        for (const id of source.attributes.group_members) group.add(id);
      }

      const rows = [];
      for (const id of targets) {
        const st = states[id], attrs = st.attributes || {};
        const canJoin = sourceGrouping && !!((attrs.supported_features || 0) & GROUPING);
        const canTransfer = source && ['playing', 'paused', 'buffering'].includes(source.state) && attrs.device_class !== 'tv';
        if (!canJoin && !canTransfer) continue;

        const row = el('div', 'speaker-row');
        row.appendChild(el('span', 'speaker-name', esc(attrs.friendly_name || id)));
        if (canJoin) {
          const joined = group.has(id) || (Array.isArray(attrs.group_members) && attrs.group_members.includes(entity));
          row.appendChild(actionButton(
            joined ? 'Leave' : 'Join',
            () => joined
              ? HA.call('media_player', 'unjoin', {}, id)
              : HA.call('media_player', 'join', { group_members: [id] }, entity),
            joined ? `Left ${attrs.friendly_name || id}` : `Joined ${attrs.friendly_name || id}`,
          ));
        }
        if (canTransfer) {
          row.appendChild(actionButton('Move', () => HA.call(
            'music_assistant',
            'transfer_queue',
            { source_player: entity, auto_play: true },
            id,
          ), `Moved music to ${attrs.friendly_name || id}`));
        }
        rows.push(row);
      }
      return rows;
    }

    function updatePanel(body, stateEl) {
      const rows = speakerRows();
      const list = el('div', 'speaker-list');
      list.dataset.entity = entity;
      list.append(...rows);
      if (!rows.length) list.appendChild(el('div', 'event-row none', 'No compatible speakers available'));
      body.replaceChildren(list);
      setText(stateEl, rows.length ? `${rows.length} available` : 'No compatible speakers available');
    }

    function close() {
      const popover = document.getElementById('popover');
      const list = popover.querySelector('.speaker-list');
      if (!popover.hidden && list && list.dataset.entity === entity) K.closePopover();
    }

    toggle.addEventListener('click', () => K.openPanel({
      icon: 'speaker-multiple',
      name: 'Manage speakers',
      actions: [],
      update: updatePanel,
    }));

    function update() {
      watch([entity, ...maPlayers], update);
      const wasHidden = control.hidden;
      const show = maPlayers.has(entity) && speakerRows().length > 0;
      control.hidden = !show;
      if (wasHidden !== control.hidden && control.onvisibility) control.onvisibility(show);
    }

    watch([entity], update);
    speakerListeners.add(update);
    update();
    control.close = close;
    return control;
  }

  function makeMedia(m, compact) {
    const node = el('div', 'media' + (compact ? ' compact' : ''));
    node.innerHTML = `<div class="media-art">${icon(m.icon || 'television')}<img alt=""></div>`
      + `<div class="media-info"><div class="media-title"></div><div class="media-sub"></div></div>`
      + `<div class="media-transport"></div><div class="media-volume" hidden></div><div class="media-sources hscroll" hidden></div>`;
    const art = node.querySelector('.media-art'), img = node.querySelector('img');
    img.referrerPolicy = 'no-referrer';   // the artwork may come from the streaming service: the page's address stays home
    const title = node.querySelector('.media-title'), sub = node.querySelector('.media-sub');
    const transport = node.querySelector('.media-transport');
    const volWrap = node.querySelector('.media-volume'), sources = node.querySelector('.media-sources');
    const btn = (cls, ic, svc, data) => {
      const b = el('button', 'media-btn ' + cls, icon(ic));
      pressFx(b);
      b.addEventListener('click', () => call('media_player', typeof svc === 'function' ? svc() : svc, data || {}, m.entity));
      transport.appendChild(b);
      return b;
    };
    const prev = btn('prev', 'skip-previous', 'media_previous_track');
    const play = btn('play', 'play', 'media_play_pause');
    const next = btn('next', 'skip-next', 'media_next_track');
    const volDown = btn('vol', 'volume-low', 'volume_down');
    const volUp = btn('vol', 'volume-high', 'volume_up');
    const pwr = btn('pwr', 'power', () => (states[m.entity] && ['off', 'standby'].includes(states[m.entity].state) ? 'turn_on' : 'turn_off'));
    const speakerControls = makeSpeakerControls(m.entity, m.speakerPlayers);
    transport.appendChild(speakerControls);
    const vol = makeSlider({ label: 'Volume', labelIcon: 'volume-medium', format: (v) => v + '%', onCommit: (v, final) => { if (final) hold(m.entity + ':vol', v); call('media_player', 'volume_set', { volume_level: v / 100 }, m.entity); } });
    volWrap.appendChild(vol.el);
    let sourceKey = '', lastArt = null;
    img.addEventListener('error', () => art.classList.remove('has-art'));
    img.addEventListener('load', () => art.classList.add('has-art'));
    const ids = [m.entity].concat(m.showWhen && m.showWhen.entity ? [m.showWhen.entity] : []);
    node.hidden = true; // until showWhen first matches, which then fades it in
    watch(ids, () => {
      const visible = matches(m.showWhen, m.entity);
      if (node.hidden === visible) {
        node.hidden = !visible;
        if (visible) requestAnimationFrame(() => node.classList.add('show'));
        else { node.classList.remove('show'); speakerControls.close(); }
        if (node.onvisibility) node.onvisibility(visible);
      }
      const st = states[m.entity];
      const a = st ? st.attributes : {};
      const off = !st || ['off', 'unavailable', 'unknown', 'standby'].includes(st.state);
      const feats = a.supported_features || 0;
      setClass(node, 'off', off);
      setText(title, a.media_title || (off ? stateText(st) : (a.app_name || a.source || cap(st.state))));
      setText(sub, a.media_artist || a.media_series_title || a.media_album_name || (a.media_title ? (a.app_name || a.source || '') : ''));
      const pic = a.entity_picture || null;
      if (pic !== lastArt) { lastArt = pic; if (pic) img.src = pic; else { img.removeAttribute('src'); art.classList.remove('has-art'); } }
      const playHtml = icon(st && st.state === 'playing' ? 'pause' : 'play');
      if (play.innerHTML !== playHtml) play.innerHTML = playHtml;
      prev.hidden = !(feats & F.PREV); next.hidden = !(feats & F.NEXT);
      play.hidden = !(feats & (F.PLAY | F.PAUSE));
      const hasVolSet = !!(feats & F.VOLUME_SET) && !compact;
      volWrap.hidden = !hasVolSet;
      volDown.hidden = volUp.hidden = hasVolSet || !(feats & F.VOLUME_STEP);
      pwr.hidden = !(feats & (F.TURN_ON | F.TURN_OFF));
      if (hasVolSet) { const h = held(m.entity + ':vol'); vol.set(h != null ? h : Math.round((a.volume_level || 0) * 100)); }
      const list = (feats & F.SELECT_SOURCE) && Array.isArray(a.source_list) && !compact ? a.source_list : null;
      sources.hidden = !list;
      if (list) {
        const key = list.join('\u0000');
        if (key !== sourceKey) {
          sourceKey = key;
          sources.innerHTML = '';
          for (const s of list) {
            const c = el('button', 'chip sm', `<span class="name">${esc(s)}</span>`);
            c.dataset.source = s;
            pressFx(c);
            c.addEventListener('click', () => call('media_player', 'select_source', { source: s }, m.entity));
            sources.appendChild(c);
          }
        }
        for (const c of sources.children) setClass(c, 'on', c.dataset.source === a.source);
      }
    });
    return node;
  }

  Object.assign(K, { makeMedia, makeSpeakerControls });
})();
