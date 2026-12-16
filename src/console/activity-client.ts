import { consoleIcon } from "./icons.ts";
import { CONTEXT_EXHAUSTED_LABEL } from "./cue-state.ts";

export const ACTIVITY_JS = String.raw`
function mountStationActivity() {
  const root = document.querySelector('[data-station-activity]');
  if (!root || root.dataset.mounted) return;
  root.dataset.mounted = 'true';
  const overview = root.hasAttribute('data-overview-activity');
  const find = selector => root.querySelector(selector);
  const stage = find('[data-activity-stage]'), scene = stage.parentElement;
  const hub = find('.activity-hub'), lanes = [...root.querySelectorAll('.activity-lane')];
  const svg = find('[data-activity-edges]'), trails = find('[data-activity-trails]'), pulseLayer = find('[data-activity-pulses]');
  const status = find('[data-activity-status]'), empty = find('[data-activity-empty]'), title = find('[data-activity-title]');
  const buttons = [...root.querySelectorAll('[data-activity-window]')];
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const cards = new Map(), edges = new Map(), watchTopics = new Map(), departures = new Map(), moves = new Map(), pulses = new Set();
  const animated = new Set(), pendingStarts = new Map(), seenAnimations = new Set(), animationOrder = [];
  let windowName = '10m', snapshot, cursor, clock = 0, offline = false, ghost, tooltipOwner;
  let generation = 0, controller, timer, lastStart = -Infinity, failures = 0, frame = 0, needsLayout = false, motionUntil = 0;
  const svgNode = name => document.createElementNS('http://www.w3.org/2000/svg', name);
  const icons = {
    external: ${JSON.stringify(consoleIcon("external"))},
    spark: ${JSON.stringify(consoleIcon("spark"))},
    settings: ${JSON.stringify(consoleIcon("settings"))},
    cue: ${JSON.stringify(consoleIcon("cue"))},
  };
  const icon = name => {
    const template = document.createElement('template');
    template.innerHTML = icons[name];
    return template.content.firstElementChild;
  };
  const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  const dates = value => Date.parse(value) || 0;
  const edgeKey = edge => [edge.from, edge.to, edge.kind].join('\0');
  const closedEvent = event => !event || event.op === 'closed' || event.kind === 'closed' || event.event === 'closed' ||
    event.last?.op === 'closed' || event.last?.kind === 'closed' || event.last?.event === 'closed';
  const hues = [204, 266, 172, 325, 218, 28];
  const hueFor = id => hues[[...id].reduce((hash, ch) => (31 * hash + ch.codePointAt(0)) >>> 0, 0) % hues.length];
  const tooltip = el('div', {className:'activity-tooltip', attrs:{'aria-hidden':'true'}});
  tooltip.hidden = true;

  function animate(element, keyframes, options, finish) {
    if (motion.matches) { finish?.(); return; }
    const animation = element.animate(keyframes, options);
    animated.add(animation);
    animation.onfinish = () => { animated.delete(animation); finish?.(); };
    animation.oncancel = () => animated.delete(animation);
    return animation;
  }
  const restOpacity = element => element.classList.contains('activity-node')
    ? Number(getComputedStyle(element).getPropertyValue('--card-opacity')) : 1;
  function fadeIn(element) { animate(element, [{opacity:0}, {opacity:restOpacity(element)}], {duration:420, easing:'ease-out'}); }
  function leave(element, remove) {
    if (departures.has(element)) return;
    if (motion.matches) { remove(); return; }
    element.inert = true;
    const finish = () => { departures.delete(element); remove(); };
    departures.set(element, {finish, animation:animate(element, [{opacity:getComputedStyle(element).opacity}, {opacity:0}],
      {duration:380, easing:'ease-in', fill:'forwards'}, finish)});
  }
  function revive(element) {
    const departure = departures.get(element);
    if (!departure) return;
    const opacity = getComputedStyle(element).opacity;
    departure.animation.cancel(); departures.delete(element);
    element.inert = false;
    animate(element, [{opacity}, {opacity:restOpacity(element)}], {duration:350, easing:'ease-out'});
  }

  function toggleTopic(row, over, focus) {
    if (row.tooltipSuppressed && (over === true || focus === true)) return;
    if (over !== undefined) row.over = over;
    if (focus !== undefined) row.focus = focus;
    if (row.scroll) {
      if (row.over || row.focus || document.hidden) row.scroll.pause();
      else if (row.scroll.playState === 'paused') row.scroll.play();
    }
    if ((over === true || focus === true) && row.text) {
      tooltipOwner = row;
      setText(tooltip, row.description);
      if (!tooltip.isConnected) root.append(tooltip);
      tooltip.hidden = false;
      locateTooltip();
    } else if (tooltipOwner === row && !row.over && !row.focus) hideTooltip();
  }
  function hideTooltip() { tooltip.hidden = true; tooltip.remove(); tooltipOwner = undefined; }
  function suppressTooltip(row) {
    if (!row) { hideTooltip(); return; }
    row.tooltipSuppressed = true; row.tooltipPointerLeft = false;
    row.over = false; row.focus = false;
    if (tooltipOwner === row) hideTooltip();
  }
  function locateTooltip() {
    if (!tooltipOwner) return;
    const box = tooltipOwner.trigger.getBoundingClientRect(), bounds = root.getBoundingClientRect();
    const clip = tooltipOwner.trigger.closest('.activity-sessions').getBoundingClientRect();
    if (box.bottom < clip.top || box.top > clip.bottom) { hideTooltip(); return; }
    tooltip.style.left = Math.max(10, Math.min(box.left - bounds.left, bounds.width - tooltip.offsetWidth - 10)) + 'px';
    tooltip.style.top = Math.min(bounds.height - tooltip.offsetHeight - 8, box.bottom - bounds.top + 6) + 'px';
  }
  function measureTopic(row) {
    const distance = Math.ceil(row.track.offsetWidth - row.viewport.clientWidth);
    if (row.distance === distance && row.reduced === motion.matches) return;
    row.distance = distance; row.reduced = motion.matches;
    row.scroll?.cancel(); row.scroll = null;
    row.viewport.classList.toggle('overflowing', distance > 2);
    if (motion.matches || distance <= 2) return;
    const leg = distance / 45 * 1000, pause = 850, duration = (leg + pause) * 2;
    row.scroll = row.track.animate([
      {transform:'translateX(0px)', offset:0}, {transform:'translateX(0px)', offset:pause / duration},
      {transform:'translateX(-' + distance + 'px)', offset:(pause + leg) / duration},
      {transform:'translateX(-' + distance + 'px)', offset:(2 * pause + leg) / duration},
      {transform:'translateX(0px)', offset:1},
    ], {duration, iterations:Infinity});
    if (row.over || row.focus || document.hidden) row.scroll.pause();
  }
  const resize = new ResizeObserver(entries => {
    for (const entry of entries) {
      const row = watchTopics.get(entry.target);
      if (row) measureTopic(row);
      else scheduleFrame(true);
    }
  });
  resize.observe(stage);

  function sessionState(session) {
    if (session.waiting_input) return ['waiting_input', 'Waiting for input'];
    if (session.failed) return ['failed', 'Failed'];
    if (session.status === 'running') return ['running', 'Running'];
    if (session.queued_turns > 0) return ['queued', 'Queued'];
    return ['idle', 'Idle'];
  }

  function setChatTarget(trigger, agent, session) {
    if (trigger.matches('a')) trigger.href = '/sessions/' + encodeURIComponent(session.session_id);
    trigger.dataset.jaxonChat = session.session_id;
    trigger.dataset.jaxonChatAgent = agent;
  }
  function sessionRow(session) {
    const badge = el('span', {className:'activity-state-dot', attrs:{'aria-hidden':'true'}});
    const track = el('span', {className:'activity-topic-track'});
    const viewport = el('span', {className:'activity-topic-viewport'}, [track]);
    const cueIcon = el('span', {className:'activity-cue-origin'}, [icon('cue')]); cueIcon.hidden = true;
    const exhaustedBadge = el('span', {className:'badge warning activity-context-exhausted', text:'!',
      attrs:{'aria-hidden':'true', 'data-cue-context-exhausted':''}});
    exhaustedBadge.hidden = true;
    const chat = el('button', {className:'activity-session', attrs:{'data-session-id':session.session_id,
      type:'button', 'aria-haspopup':'dialog'}}, [badge, cueIcon, exhaustedBadge, viewport]);
    const details = el('a', {className:'activity-session-details', attrs:{target:'_blank', rel:'noopener'}}, [icon('external')]);
    const trigger = el('div', {className:'activity-session-row'}, [chat, details]);
    const row = {trigger, details, chat, badge, cueIcon, exhaustedBadge, track, viewport};
    chat.addEventListener('click', () => suppressTooltip(row));
    const openDetails = event => {
      event.stopPropagation();
      suppressTooltip(row);
    };
    details.addEventListener('click', openDetails);
    details.addEventListener('auxclick', event => { if (event.button === 1) openDetails(event); });
    trigger.addEventListener('pointermove', event => {
      if (event.pointerType === 'touch') return;
      if (row.tooltipSuppressed) {
        if (!row.tooltipPointerLeft) return;
        row.tooltipSuppressed = false; row.tooltipPointerLeft = false; row.over = false;
      }
      if (!row.over) toggleTopic(row, true);
    });
    trigger.addEventListener('pointerleave', () => {
      if (row.tooltipSuppressed) row.tooltipPointerLeft = true;
      else toggleTopic(row, false);
      if (tooltipOwner === row) hideTooltip();
    });
    trigger.addEventListener('focusin', () => toggleTopic(row, undefined, true));
    trigger.addEventListener('focusout', event => { if (!trigger.contains(event.relatedTarget)) toggleTopic(row, undefined, false); });
    watchTopics.set(viewport, row); resize.observe(viewport);
    return row;
  }
  function clearRow(row) {
    if (tooltipOwner === row) hideTooltip();
    const start = pendingStarts.get(row.latestSession?.session_id);
    if (start?.row === row) finishStart(start, false);
    resize.unobserve(row.viewport); watchTopics.delete(row.viewport);
    row.scroll?.cancel(); row.trigger.remove();
  }
  function updateRow(row, session) {
    row.latestSession = session;
    const [state, name] = sessionState(session), topic = session.topic;
    const topicText = topic?.text || 'Session';
    const summary = topic?.state === 'generating' || topic?.stale ? 'Updating summary'
      : topic?.source === 'fallback' ? 'No model summary yet' : '';
    row.chat.dataset.state = row.badge.dataset.state = state;
    row.chat.classList.toggle('activity-fallback', topic?.source === 'fallback');
    row.chat.dataset.topicSource = topic?.source ?? 'fallback';
    row.cueOrigin = session.origin === 'cue';
    row.cueIcon.hidden = !row.cueOrigin;
    const origin = row.cueOrigin ? 'Woken by a cue' : '';
    row.exhaustedBadge.hidden = !session.cue_context_exhausted;
    const exhausted = session.cue_context_exhausted ? ${JSON.stringify(CONTEXT_EXHAUSTED_LABEL)} : '';
    row.description = [topicText, name, origin, exhausted, summary, session.session_id].filter(Boolean).join(' · ');
    row.chat.setAttribute('aria-label', ['Open chat', topicText, name, origin, exhausted].filter(Boolean).join(' · '));
    row.details.setAttribute('aria-label', ['Open details', topicText, name].join(' · '));
    if (row.text !== topicText) {
      row.text = topicText;
      setText(row.track, topicText);
      row.distance = undefined;
    }
    if (tooltipOwner === row) setText(tooltip, row.description);
  }

  function createCard(node) {
    const master = node.kind === 'master';
    const light = el('div', {className:'activity-light', attrs:{'aria-hidden':'true'}});
    const badge = el('span', {className:'activity-emblem', attrs:{'aria-hidden':'true'}},
      [master ? icon('spark') : el('span', {text:[...node.id][0]?.toUpperCase() ?? ''})]);
    const name = el('span', {text:master ? 'Master' : node.id});
    const heading = el('h3', {className:'activity-name'}, [name]);
    const count = el('small', {className:'activity-count'});
    const identity = el('div', {className:'activity-identity'}, [heading, count]);
    const top = el('div', {className:'activity-node-head'}, [badge, identity]);
    const card = el('article', {className:'activity-node' + (master ? ' master' : ''), attrs:{'data-agent-id':node.id}}, [light, top]);
    card.style.setProperty('--role-hue', String(master ? 42 : hueFor(node.id)));
    const rows = new Map();
    if (master) { hub.append(card); return {card, name, count, rows}; }
    const openSession = el('a', {className:'activity-name-chat', text:node.id,
      attrs:{'aria-haspopup':'dialog'}});
    openSession.hidden = true;
    heading.append(openSession);
    const gear = el('a', {className:'activity-gear', attrs:{href:node.url}}, [icon('settings')]);
    top.append(gear);
    const list = el('div', {className:'activity-sessions'});
    const more = el('a', {className:'activity-more', attrs:{href:'/sessions?' + new URLSearchParams({station:snapshot.station_id, agent:node.id})}});
    const stack = el('div', {className:'activity-session-stack'}, [more]);
    list.append(stack); card.append(list);
    const lane = lanes[0].childElementCount <= lanes[1].childElementCount ? lanes[0] : lanes[1];
    lane.append(card);
    return {card, name, openSession, count, gear, list, stack, more, rows};
  }
  function fitSessions(view, change, first = false) {
    const before = view.list.getBoundingClientRect().height;
    const previous = view.listMotion;
    change();
    const max = parseFloat(getComputedStyle(view.list).maxHeight) || Infinity;
    const after = Math.min(view.stack.offsetHeight, max);
    if (previous && previous.target === after) return;
    previous?.animation.cancel(); view.listMotion = undefined;
    if (first || motion.matches || Math.abs(before - after) < 1) return;
    // Resize in flow so the cards below move without crossing each other.
    const animation = animate(view.list, [{height:before + 'px'}, {height:after + 'px'}],
      {duration:460, easing:'cubic-bezier(.25,.7,.25,1)'}, () => { view.listMotion = undefined; scheduleFrame(true); });
    view.listMotion = {animation, target:after};
    motionUntil = performance.now() + 475;
    scheduleFrame(true);
  }
  function updateCard(view, node, first) {
    view.node = node;
    if (node.kind === 'master') {
      setText(view.name, 'Master');
      setText(view.count, 'Station coordinator');
      return;
    }
    view.card.classList.toggle('former', !node.in_roster);
    const count = node.active_sessions + ' active' + ' / ' + node.window_sessions + ' in window';
    setText(view.count, count + (node.in_roster ? '' : ' · former'));
    const single = node.window_sessions === 1 && node.sessions.length === 1;
    view.openSession.hidden = !single; view.name.hidden = single;
    if (single) {
      setChatTarget(view.openSession, node.id, node.sessions[0]);
      view.openSession.setAttribute('aria-label', 'Open chat with ' + node.id);
    } else {
      delete view.openSession.dataset.jaxonChat;
      view.openSession.removeAttribute('href');
    }
    view.gear.title = 'Open agent settings';
    view.gear.setAttribute('aria-label', view.gear.title + ': ' + node.id);
    fitSessions(view, () => {
      const truncated = node.window_sessions - node.sessions.length;
      view.more.hidden = truncated <= 0;
      if (truncated > 0) setText(view.more, 'View all sessions →');
      const ids = new Set(node.sessions.map(session => session.session_id));
      for (const [id, row] of view.rows) {
        if (!ids.has(id)) {
          if (tooltipOwner === row) hideTooltip();
          const clear = () => { clearRow(row); view.rows.delete(id); };
          if (motion.matches) clear();
          else leave(row.trigger, () => fitSessions(view, clear));
        }
      }
      const focused = document.activeElement;
      let next = view.more;
      for (let i = node.sessions.length - 1; i >= 0; i--) {
        const session = node.sessions[i];
        let row = view.rows.get(session.session_id);
        const fresh = !row;
        if (fresh) { row = sessionRow(session); view.rows.set(session.session_id, row); }
        revive(row.trigger);
        setChatTarget(row.chat, node.id, session);
        row.details.href = session.url ?? ('/sessions/' + encodeURIComponent(session.session_id));
        updateRow(row, session);
        const starting = pendingStarts.get(session.session_id);
        if (starting) { starting.row = row; starting.view = view; }
        if (fresh || row.trigger.nextElementSibling !== next) {
          if (!fresh && typeof view.stack.moveBefore === 'function') view.stack.moveBefore(row.trigger, next);
          else view.stack.insertBefore(row.trigger, next);
        }
        if (fresh) {
          if (starting && !motion.matches) row.trigger.classList.add('activity-start-pending');
          else fadeIn(row.trigger);
        }
        if (row.distance === undefined) measureTopic(row);
        next = row.trigger;
      }
      if (focused !== document.activeElement && view.stack.contains(focused)) focused.focus({preventScroll:true});
    }, first);
    cueCardActivity(view);
  }
  function cueCardActivity(view) {
    const delayed = view.node.sessions.filter(session => pendingStarts.has(session.session_id)).length;
    view.card.classList.toggle('active', view.node.active_sessions > delayed);
  }
  function compactCard(view) {
    const before = new Map([...cards.values()].filter(other => other !== view && other.node.kind !== 'master')
      .map(other => [other.card, other.card.getBoundingClientRect().top]));
    disposeCard(view);
    const after = [...before].map(([card, y]) => [card, y - (card.getBoundingClientRect().top - (moves.get(card) ? translateY(card) : 0))]);
    if (!motion.matches) for (const [card, delta] of after) {
      if (Math.abs(delta) < .5) continue;
      moves.get(card)?.cancel();
      moves.set(card, animate(card, [{transform:'translateY(' + delta + 'px)'}, {transform:'translateY(0px)'}],
        {duration:520, easing:'cubic-bezier(.25,.7,.25,1)'}, () => { moves.delete(card); scheduleFrame(true); }));
      motionUntil = performance.now() + 530;
    }
    scheduleFrame(true);
  }
  function translateY(card) {
    const transform = getComputedStyle(card).transform;
    return transform === 'none' ? 0 : new DOMMatrixReadOnly(transform).m42;
  }
  function disposeCard(view) {
    for (const row of view.rows.values()) { departures.get(row.trigger)?.animation.cancel(); departures.delete(row.trigger); clearRow(row); }
    view.listMotion?.animation.cancel();
    moves.get(view.card)?.cancel(); moves.delete(view.card);
    view.card.remove(); cards.delete(view.node.id);
  }

  function route(edge, boxes) {
    const a = boxes.get(edge.from), b = boxes.get(edge.to);
    if (!a || !b) return null;
    const returning = edge.kind === 'observe_return';
    const port = box => Math.min(box.bottom - 6, box.top + (edge.kind === 'cue' ? 25 : returning ? 20 : 11));
    const master = boxes.get('master');
    if (edge.from === edge.to || (a.lane !== hub && b.lane !== hub && Math.abs(a.left - b.left) < 2)) {
      // Same-column cues stay outside the lane rather than crossing other cards.
      const left = master && a.right <= master.left;
      const outer = box => left ? box.left : box.right;
      const side = left ? -1 : 1;
      const x = outer(a), y = port(a);
      if (edge.from === edge.to) return [x, y - 12, x + side * 21, y - 14, x + side * 21, y + 15, x, y + 9];
      const end = port(b);
      return [x, y, x + side * 23, y, outer(b) + side * 23, end, outer(b), end];
    }
    const toMaster = edge.to === 'master';
    const agent = toMaster ? a : b;
    if (master && (toMaster || edge.from === 'master') && master.left < agent.right && master.right > agent.left) {
      const x = master.left + (returning ? 17 : 8), y = master.bottom, end = port(agent);
      const rail = agent.left - (returning ? 11 : 18);
      const curve = [x, y, rail, y + 9, rail, end, agent.left, end];
      return toMaster ? [curve[6], curve[7], curve[4], curve[5], curve[2], curve[3], x, y] : curve;
    }
    const direction = a.left < b.left ? 1 : -1;
    const x1 = direction > 0 ? a.right : a.left, x2 = direction > 0 ? b.left : b.right;
    const y1 = port(a), y2 = port(b);
    const bend = direction * Math.min(100, Math.abs(x1 - x2) * .45);
    const bypassHub = edge.kind === 'cue' && master && master.left > Math.min(x1, x2) && master.right < Math.max(x1, x2);
    const under = bypassHub ? (master.bottom + 10 - .125 * (y1 + y2)) / .75 : -Infinity;
    return [x1, y1, x1 + bend, Math.max(y1, under), x2 - bend, Math.max(y2, under), x2, y2];
  }
  function layoutEdges() {
    if (stage.hidden) return;
    const rect = stage.getBoundingClientRect();
    const boxes = new Map();
    for (const [id, view] of cards) {
      const box = view.card.getBoundingClientRect();
      boxes.set(id, {left:box.left - rect.left, right:box.right - rect.left,
        top:box.top - rect.top, bottom:box.bottom - rect.top, lane:view.card.parentNode});
    }
    for (const item of edges.values()) {
      const next = route(item.edge, boxes);
      if (!next) { item.curve = null; continue; }
      item.curve = next;
      const d = 'M ' + next[0] + ' ' + next[1] + ' C ' + next.slice(2).join(' ');
      if (item.d !== d) { item.d = d; item.path.setAttribute('d', d); }
    }
  }
  function flash(view, kind) {
    if (!view || !view.card.isConnected) return;
    view.flash?.cancel();
    const color = kind === 'cue' ? '#cbafff' : kind === 'steer' ? '#ffb97c' : kind === 'dispatch' ? '#ffd592' : '#9ceceb';
    view.flash = animate(view.card, [{outline:'2px solid ' + color, outlineOffset:'-1px'},
      {outline:'2px solid transparent', outlineOffset:'5px'}], {duration:490, easing:'ease-out'});
  }
  function finishStart(start, effects = true) {
    if (!start || pendingStarts.get(start.event.session_id) !== start) return;
    pendingStarts.delete(start.event.session_id);
    const { row, view } = start;
    if (row?.trigger.isConnected) {
      row.trigger.classList.remove('activity-start-pending');
      if (effects && !motion.matches) {
        fadeIn(row.trigger);
        animate(row.trigger, [{backgroundColor:'#294b3e'}, {backgroundColor:'transparent'}], {duration:600, easing:'ease-out'});
      }
    }
    if (view?.card.isConnected) { cueCardActivity(view); decay(); }
  }
  function clearPulses() {
    for (const {point} of pulses) point.remove();
    pulses.clear();
    for (const start of [...pendingStarts.values()]) finishStart(start, false);
  }
  function launch(item, count, event, start = false) {
    const edge = event ?? item.edge;
    const kind = !start && edge.kind === 'dispatch' && edge.last?.delivery === 'steered' ? 'steer' : edge.kind;
    for (let i = 0; i < count; i++) {
      const point = svgNode('circle');
      point.setAttribute('class', 'activity-pulse ' + kind);
      point.setAttribute('r', kind === 'cue' ? '3.5' : '3');
      point.setAttribute('visibility', 'hidden');
      pulseLayer.append(point);
      pulses.add({point, item, target:cards.get(edge.to), kind, start:performance.now() + i * 135, last:i === count - 1});
    }
    scheduleFrame(true);
  }
  function movePulses(now) {
    for (const pulse of pulses) {
      const {point, item, target, kind, last} = pulse, p = item.curve;
      const t = (now - pulse.start) / 890;
      if (t < 0) continue;
      if (t >= 1 || !p || !item.path.isConnected) {
        point.remove(); pulses.delete(pulse);
        if (t >= 1 && last) flash(target, kind);
        continue;
      }
      const u = 1 - t;
      point.setAttribute('visibility', 'visible');
      point.setAttribute('transform', 'translate(' + (u*u*u*p[0] + 3*u*u*t*p[2] + 3*u*t*t*p[4] + t*t*t*p[6]) + ' '
        + (u*u*u*p[1] + 3*u*u*t*p[3] + 3*u*t*t*p[5] + t*t*t*p[7]) + ')');
    }
  }
  function scheduleFrame(layout = false) {
    needsLayout ||= layout;
    if (frame || document.hidden) return;
    frame = requestAnimationFrame(now => {
      frame = 0;
      if (needsLayout || now < motionUntil) { needsLayout = false; layoutEdges(); locateTooltip(); }
      movePulses(now);
      if (pulses.size || now < motionUntil) scheduleFrame();
    });
  }
  function newEdgeEvent(edge, old, previous) {
    return old ? dates(edge.last_at) > dates(old.last_at) || edge.count > old.count
      : dates(edge.last_at) >= dates(previous.now);
  }
  function collectAnimations(effects) {
    const animations = [];
    if (!effects || !Array.isArray(snapshot.animations)) return animations;
    const sessions = new Map();
    for (const node of snapshot.nodes) for (const session of node.sessions ?? []) {
      sessions.set(session.session_id, {session, agent:node.id});
    }
    for (const start of [...pendingStarts.values()]) {
      if (sessions.get(start.event.session_id)?.session.turn_id !== start.event.turn_id) finishStart(start, false);
    }
    for (const event of snapshot.animations) {
      if (!event || typeof event.event_id !== 'string') continue;
      animations.push(event);
      if (seenAnimations.has(event.event_id)) continue;
      seenAnimations.add(event.event_id); animationOrder.push(event.event_id);
      const current = sessions.get(event.session_id);
      if (motion.matches || !current || current.agent !== event.to || current.session.status !== 'running'
          || current.session.turn_id !== event.turn_id) continue;
      let start = pendingStarts.get(event.session_id);
      if (!start) {
        start = {event, events:new Set()};
        pendingStarts.set(event.session_id, start);
      }
      start.events.add(event);
    }
    while (animationOrder.length > 2048) seenAnimations.delete(animationOrder.shift());
    return animations;
  }
  function syncEdges(previous, effects, animations) {
    const animationCounts = new Map();
    for (const event of animations) animationCounts.set(edgeKey(event), (animationCounts.get(edgeKey(event)) ?? 0) + 1);
    const nextKeys = new Set(snapshot.edges.map(edgeKey));
    for (const [key, item] of edges) {
      if (!nextKeys.has(key)) leave(item.path, () => { item.path.remove(); edges.delete(key); });
    }
    const prior = new Map((previous?.edges ?? []).map(edge => [edgeKey(edge), edge]));
    for (const edge of snapshot.edges) {
      const key = edgeKey(edge);
      let item = edges.get(key);
      const fresh = !item;
      if (fresh) {
        const path = svgNode('path');
        path.setAttribute('class', 'activity-edge ' + edge.kind);
        trails.append(path);
        item = {edge, path}; edges.set(key, item);
      }
      revive(item.path); item.edge = edge;
      if (fresh && !animationCounts.has(key)) fadeIn(item.path);
      if (!effects || motion.matches || edge.kind === 'observe_return') continue;
      const old = prior.get(key);
      // The server separates generic traffic from starts, including completed turns that cannot animate.
      const pulse = edge.pulse ? {...edge, ...edge.pulse} : edge;
      const priorPulse = edge.pulse ? (old?.pulse ?? { count:0, last_at:null }) : old;
      if (pulse.count && newEdgeEvent(pulse, priorPulse, previous)) {
        const total = priorPulse ? Math.max(1, pulse.count - priorPulse.count) : Math.max(1, pulse.count);
        const aggregate = Math.max(0, total - (edge.pulse ? 0 : animationCounts.get(key) ?? 0));
        if (aggregate) launch(item, Math.min(3, aggregate), pulse);
      }
    }
    scheduleFrame(true);
  }
  function launchAnimations(animations) {
    layoutEdges();
    const starts = new Set();
    for (const event of animations) {
      const start = pendingStarts.get(event.session_id);
      if (!start?.events.has(event)) continue;
      starts.add(start);
    }
    // Let the newly routed paths reach a painted frame before activating any session row.
    if (starts.size) requestAnimationFrame(() => requestAnimationFrame(() => {
      for (const start of starts) {
        if (pendingStarts.get(start.event.session_id) !== start) continue;
        for (const event of start.events) {
          const item = edges.get(edgeKey(event));
          if (item?.curve && !motion.matches) launch(item, 1, event, true);
        }
        finishStart(start);
      }
    }));
  }

  function brightness(at, now) {
    const delta = Math.max(0, now - at);
    return delta >= snapshot.window_ms ? 0 : Math.max(.08, Math.exp(-4 * delta / snapshot.window_ms));
  }
  function decay() {
    if (!snapshot || document.hidden) return;
    const now = Date.now() - clock;
    const businessHeat = new Map();
    for (const edge of snapshot.edges) {
      const value = brightness(dates(edge.last_at), now);
      const item = edges.get(edgeKey(edge));
      if (item) setHeat(item.path, value);
      if (edge.kind !== 'observe_return' && value > 0) {
        for (const id of [edge.from, edge.to]) businessHeat.set(id, Math.max(businessHeat.get(id) ?? 0, value));
      }
    }
    for (const view of cards.values()) {
      if (departures.has(view.card)) continue;
      const node = view.node;
      const edgeHeat = businessHeat.get(node.id) ?? 0;
      const value = node.kind === 'master' ? edgeHeat : view.card.classList.contains('active') ? 1
        : node.window_sessions ? Math.max(edgeHeat, brightness(dates(Object.hasOwn(node, 'heat_activity_at') ? node.heat_activity_at : node.last_activity_at ?? node.sessions[0]?.last_activity_at), now))
        : edgeHeat || .15;
      setHeat(view.card, value);
    }
  }
  function setHeat(element, value) {
    const next = value.toFixed(4);
    if (element.style.getPropertyValue('--heat') !== next) element.style.setProperty('--heat', next);
  }

  function crossFade() {
    hideTooltip(); ghost?.remove();
    if (!stage.hidden && !motion.matches) {
      const old = stage.cloneNode(true);
      old.classList.add('activity-outgoing'); old.setAttribute('aria-hidden', 'true'); old.inert = true;
      old.style.height = stage.offsetHeight + 'px';
      old.querySelector('[data-activity-pulses]').replaceChildren();
      const oldRows = old.querySelectorAll('.activity-sessions');
      stage.querySelectorAll('.activity-sessions').forEach((list, index) => { oldRows[index].dataset.scrollTop = list.scrollTop; });
      scene.append(old); ghost = old;
      for (const list of oldRows) list.scrollTop = Number(list.dataset.scrollTop);
      animate(old, [{opacity:1}, {opacity:0}], {duration:460, easing:'ease-in-out'}, () => { old.remove(); if (ghost === old) ghost = null; });
    }
    for (const departure of departures.values()) departure.animation.cancel();
    departures.clear();
    for (const view of cards.values()) disposeCard(view);
    clearPulses();
    edges.clear(); trails.replaceChildren();
    if (!stage.hidden) fadeIn(stage);
  }
  function updateStatus() {
    const batch = snapshot?.topics_batch;
    setText(status, offline ? 'Offline · retrying' : batch?.pending
      ? 'Updating topics' + ' · ' + batch.pending : batch?.state === 'off'
      ? 'Topics off' : '');
    root.classList.toggle('activity-offline', offline);
  }
  function render(previous, effects) {
    if (overview && previous && snapshot._selected?.station_id !== previous._selected?.station_id) crossFade();
    if (!effects && pendingStarts.size) clearPulses();
    updateStatus();
    if (overview) {
      setText(title, snapshot._selected?.name ?? 'Activity');
      title.href = snapshot._selected?.url ?? '/stations';
    }
    stage.hidden = !snapshot.nodes.length;
    empty.hidden = false;
    if (!snapshot.nodes.length) empty.replaceChildren('No Stations yet. ',
      el('a', {text:'Create a Station →', attrs:{href:'/stations?view=new'}}));
    else if (!snapshot.edges.length && !snapshot.nodes.some(node => node.window_sessions)) {
      setText(empty, 'No activity in this window.');
    } else empty.hidden = true;
    const animations = collectAnimations(effects);
    const ids = new Set(snapshot.nodes.map(node => node.id));
    for (const [id, view] of cards) {
      if (!ids.has(id)) {
        if (tooltipOwner?.trigger.closest('.activity-node') === view.card) hideTooltip();
        leave(view.card, () => compactCard(view));
      }
    }
    for (const node of snapshot.nodes) {
      let view = cards.get(node.id);
      const fresh = !view;
      if (fresh) { view = createCard(node); cards.set(node.id, view); }
      revive(view.card); updateCard(view, node, fresh);
      if (fresh) fadeIn(view.card);
    }
    syncEdges(previous, effects, animations);
    launchAnimations(animations);
    decay();
  }

  const interval = () => windowName === '1m' || windowName === '10m' ? 5000 : 30000;
  function queue(wait = 0) {
    clearTimeout(timer);
    if (!document.hidden) timer = setTimeout(requestActivity, Math.max(wait, lastStart + interval() + 12 - performance.now(), 0));
  }
  async function requestActivity() {
    if (document.hidden) return;
    const version = ++generation;
    controller?.abort(); controller = new AbortController();
    lastStart = performance.now();
    const query = new URLSearchParams({window:windowName});
    if (cursor) { query.set('since', cursor); query.set('wait_ms', interval() === 5000 ? '25000' : '55000'); }
    const endpoint = overview ? '/api/overview/activity' : '/api/stations/' + encodeURIComponent(root.dataset.stationActivity) + '/activity';
    try {
      const response = await fetch(endpoint + '?' + query, {signal:controller.signal, cache:'no-store'});
      if (!response.ok) throw new Error('activity_unavailable');
      const body = await response.json();
      if (version !== generation) return;
      const received = overview ? {...(body.snapshot ?? {nodes:[], edges:[], topic_language:body.topic_language}), _selected:body.selected} : body;
      const next = {...received,
        edges:(received.edges ?? []).filter(edge => edge && ['dispatch', 'cue', 'observe_return'].includes(edge.kind) && !closedEvent(edge)),
        animations:(received.animations ?? []).filter(event => event && ['dispatch', 'cue'].includes(event.kind) && !closedEvent(event))};
      const changed = !snapshot || body.changed !== false;
      const recovered = offline;
      offline = false; failures = 0;
      if (next.now) clock = Date.now() - dates(next.now);
      if (changed) {
        const previous = snapshot;
        const effects = Boolean(cursor && previous && previous.window === next.window &&
          (!overview || previous._selected?.station_id === next._selected?.station_id));
        snapshot = next;
        render(previous, effects);
      } else if (recovered) updateStatus();
      cursor = body.cursor ?? next.cursor;
      queue();
    } catch (error) {
      if (version !== generation || error.name === 'AbortError') return;
      offline = true; updateStatus();
      if (!snapshot) {
        empty.hidden = false;
        setText(empty, 'Activity is temporarily unavailable.');
      }
      queue([5000, 15000, 60000][Math.min(2, failures++)]);
    }
  }
  for (const button of buttons) button.addEventListener('click', () => {
    if (windowName === button.dataset.activityWindow) return;
    windowName = button.dataset.activityWindow;
    for (const choice of buttons) choice.setAttribute('aria-pressed', String(choice === button));
    generation++; controller?.abort(); cursor = undefined; lastStart = -Infinity;
    // The previous window's graph is not valid under the new label: drop it instead of leaving
    // stale sessions on screen until the next snapshot arrives.
    snapshot = undefined;
    crossFade();
    setText(status, 'Loading ' + windowName + '…');
    queue();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      generation++; clearTimeout(timer); controller?.abort();
      cancelAnimationFrame(frame); frame = 0;
      clearPulses(); hideTooltip();
      for (const row of watchTopics.values()) row.scroll?.pause();
    } else {
      for (const row of watchTopics.values()) if (!row.focus && !row.over) row.scroll?.play();
      decay(); scheduleFrame(true); queue();
    }
  });
  motion.addEventListener('change', () => {
    if (motion.matches) {
      for (const {animation, finish} of [...departures.values()]) { animation.cancel(); finish(); }
      for (const animation of animated) animation.cancel();
      animated.clear(); moves.clear(); motionUntil = 0;
      for (const view of cards.values()) view.listMotion = undefined;
      clearPulses();
      ghost?.remove();
    }
    for (const row of watchTopics.values()) measureTopic(row);
    scheduleFrame(true);
  });
  root.addEventListener('click', event => {
    const trigger = event.target.closest?.('.activity-name-chat');
    if (!trigger || !root.contains(trigger)) return;
    if (tooltipOwner?.latestSession.session_id === trigger.dataset.jaxonChat) {
      suppressTooltip(tooltipOwner);
    }
  }, true);
  document.addEventListener('jaxon-chat-open', event => {
    const { trigger, sessionId } = event.detail;
    if ((trigger && root.contains(trigger)) || tooltipOwner?.latestSession.session_id === sessionId) {
      suppressTooltip(tooltipOwner);
    }
  });
  root.addEventListener('scroll', () => { if (tooltipOwner) hideTooltip(); }, true);
  root.addEventListener('keydown', event => { if (event.key === 'Escape') hideTooltip(); });
  setInterval(decay, 250);
  queue();
}
`;
