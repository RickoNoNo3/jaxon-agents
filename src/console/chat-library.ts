import { consoleIcon } from "./icons.ts";

// JaxonChat: the console conversation pop-out for member sessions (PLAN §20.1).
// A dependency-free, same-origin equivalent of winbox.js: winbox injects an inline
// <style> element, which the console CSP (style-src 'self') blocks, so the window
// manager and its styling live in /assets/style.css instead of a vendored file.
export const CHAT_JS = String.raw`
(function () {
  "use strict";
  if (window.JaxonChat) return;
  var MOBILE = "(max-width: 767px), (pointer: coarse)";
  var MAX_WINDOWS = 4;
  var POLL_MS = 5000;
  var PREFIX = "jaxon-chat:";
  var GEOM = "jaxon-chat:geom";
  var NOTE = "Text only. To share a file, give its workspace path.";
  var BUSY = ["starting", "running", "stopping", "waiting_input"];
  var STATUS = { unknown: "Connecting…", starting: "Starting", running: "Running", stopping: "Stopping",
    waiting_input: "Waiting for input", idle: "Idle", closed: "Closed", failed: "Failed", open: "Open" };
  var MINIMIZE = ${JSON.stringify(consoleIcon("minimize"))};
  var RESTORE = ${JSON.stringify(consoleIcon("restore"))};
  var HUMAN_LINK = { NEEDS_HUMAN_AUTH: "/connections", AGENT_NOT_READY: "/agents", PRESET_NOT_FOUND: "/agents", CONNECTION_NOT_FOUND: "/connections" };
  var MESSAGES = {
    NEEDS_HUMAN_AUTH: "A human needs to configure credentials for this preset.",
    AGENT_NOT_READY: "This preset is not ready yet; check its connection.",
    CONNECTION_NOT_FOUND: "The preset connection is missing.",
    PRESET_NOT_FOUND: "This preset no longer exists.",
    SESSION_CLOSED: "This session is closed and cannot receive messages.",
    SESSION_BUSY: "The queue is full; wait for a turn to finish or interrupt it.",
    INVALID_PARAMS: "That message could not be sent. Check it and try again.",
    NOT_FOUND: "This session no longer exists.",
    CONSOLE_NOT_AVAILABLE: "The console did not answer; try again."
  };
  var wins = Object.create(null);
  var mru = [];
  var root = null;
  var channel = null;
  try { channel = new BroadcastChannel("jaxon-chat"); } catch (e) { channel = null; }

  function h(tag, attrs, kids) {
    var node = document.createElement(tag);
    if (attrs) for (var key in attrs) {
      var value = attrs[key];
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = value;
      else if (key === "dataset") { for (var datum in value) node.dataset[datum] = value[datum]; }
      else if (key === "attrs") { for (var attr in value) node.setAttribute(attr, value[attr]); }
      else if (key.slice(0, 2) === "on" && typeof value === "function") node.addEventListener(key.slice(2), value);
      else if (value !== null && value !== undefined) node.setAttribute(key, value);
    }
    if (kids) (Array.isArray(kids) ? kids : [kids]).forEach(function (kid) {
      if (kid === null || kid === undefined || kid === false) return;
      node.appendChild(typeof kid === "string" ? document.createTextNode(kid) : kid);
    });
    return node;
  }

  function frag(html) {
    var template = document.createElement("template");
    template.innerHTML = html || "";
    return template.content;
  }

  // Reuse the Ask JaXon safe renderer (no raw HTML, validated links) for assistant text.
  // Tool results and thinking stay collapsed plain text inside their <details> blocks.
  function decorateMarkdown(container) {
    var renderer = window.JaxonMarkdown && window.JaxonMarkdown.render;
    if (!renderer) return;
    var blocks = container.querySelectorAll('article.message[data-role="assistant"] > pre.message-text');
    for (var i = 0; i < blocks.length; i++) {
      var pre = blocks[i];
      var text = pre.textContent || "";
      if (!text.trim()) continue;
      var holder = document.createElement("div");
      holder.className = "jaxon-markdown";
      holder.appendChild(renderer(text));
      pre.replaceWith(holder);
    }
  }

  function ensureRoot() {
    if (root) return root;
    root = h("div", { class: "jaxon-chat-root", id: "jaxon-chat-root" });
    document.body.appendChild(root);
    return root;
  }

  function isMobile() { return window.matchMedia(MOBILE).matches; }
  function readState(id) { try { return JSON.parse(sessionStorage.getItem(PREFIX + id) || "null") || {}; } catch (e) { return {}; } }
  function saveState(id, patch) {
    var state = readState(id);
    for (var key in patch) state[key] = patch[key];
    try { sessionStorage.setItem(PREFIX + id, JSON.stringify(state)); } catch (e) {}
  }
  function defaultGeom() { try { var g = JSON.parse(localStorage.getItem(GEOM) || "null"); if (g && g.w > 220 && g.h > 200) return g; } catch (e) {} return { w: 456, h: 568 }; }
  function saveGeom(w, hgt) { try { localStorage.setItem(GEOM, JSON.stringify({ w: Math.round(w), h: Math.round(hgt) })); } catch (e) {} }
  function requestId() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    return "chat-" + Date.now() + "-" + Math.random().toString(16).slice(2);
  }
  function request(name, params) {
    return fetch("/api/op", { method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: name, params: params }) })
      .then(function (response) { return response.json().catch(function () { return {}; }); });
  }
  function touch(id) {
    if (mru[mru.length - 1] === id) return;
    mru = mru.filter(function (x) { return x !== id; });
    mru.push(id);
    mru.forEach(function (key, index) { wins[key].el.style.zIndex = String(index + 1); });
  }
  function errorLine(code) { return MESSAGES[code] || "The request failed."; }
  function openIds() { return Object.keys(wins); }

  // CSS contains the native scroll chain. This also consumes wheels on the title,
  // composer and short histories, where there may be no eligible inner scroller.
  function containWheel(event) {
    if (event.ctrlKey || !event.cancelable) return;
    var horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY) || (event.shiftKey && !event.deltaX);
    var delta = horizontal ? event.deltaX || event.deltaY : event.deltaY;
    for (var node = event.target; node && node !== event.currentTarget; node = node.parentElement) {
      if (!(node instanceof HTMLElement)) continue;
      var range = horizontal ? node.scrollWidth - node.clientWidth : node.scrollHeight - node.clientHeight;
      var position = horizontal ? node.scrollLeft : node.scrollTop;
      if (range > 0 && (delta < 0 ? position > 0 : position < range) &&
          /^(auto|scroll|overlay)$/.test(getComputedStyle(node)[horizontal ? "overflowX" : "overflowY"])) return;
    }
    event.preventDefault();
  }

  function showError(rec, code) {
    rec.error.replaceChildren();
    rec.error.appendChild(document.createTextNode(errorLine(code)));
    var href = HUMAN_LINK[code];
    if (href) rec.error.appendChild(h("a", { href: href, text: " Fix it", attrs: { target: "_blank", rel: "noopener" } }));
    rec.error.hidden = false;
  }

  function updateControls(rec) {
    var status = rec.status || "unknown";
    rec.badge.textContent = STATUS[status] || status.replace(/_/g, " ");
    rec.badge.dataset.status = status;
    rec.stop.disabled = rec.closed || !rec.busy || !rec.turnId;
    rec.send.disabled = rec.closed || rec.sending;
    rec.input.disabled = rec.closed;
    rec.el.classList.toggle("closed", rec.closed);
    rec.note.textContent = rec.closed ? "This session is closed; the conversation is read-only." : NOTE;
    rec.queueEl.hidden = !rec.queued;
    var queueLabel = "Queued · position " + rec.queuePosition;
    if (rec.queued && rec.queueEl.textContent !== queueLabel) rec.queueEl.textContent = queueLabel;
  }

  function applyInitial(rec, read, html) {
    var content = frag(html);
    var users = content.querySelectorAll('[data-role="user"]');
    var anchor = null;
    if (users.length > 3) {
      var start = users[users.length - 3];
      anchor = start.getAttribute("data-entry-id");
      while (content.firstChild && content.firstChild !== start) content.removeChild(content.firstChild);
    }
    decorateMarkdown(content);
    rec.history.replaceChildren(content);
    rec.empty.textContent = "No messages yet.";
    rec.empty.hidden = !!rec.history.firstElementChild;
    rec.before = anchor || read.history_before || null;
    rec.older.hidden = !rec.before;
    rec.scroll.scrollTop = rec.scroll.scrollHeight;
  }

  function applyRead(rec, read, html, initial) {
    rec.status = read.status || "unknown";
    rec.turnId = read.turn_id || null;
    rec.busy = BUSY.indexOf(rec.status) >= 0;
    rec.closed = rec.status === "closed";
    rec.queued = read.queued_turns || 0;
    var positions = (read.queue || []).map(function (item) { return item.position || 0; });
    rec.queuePosition = positions.length ? Math.max.apply(null, positions) : rec.queued;
    if (initial || read.history_reset) applyInitial(rec, read, html);
    else if (html) {
      var atBottom = rec.scroll.scrollHeight - rec.scroll.scrollTop - rec.scroll.clientHeight <= 48;
      var appended = frag(html);
      decorateMarkdown(appended);
      rec.history.appendChild(appended);
      rec.empty.hidden = !!rec.history.firstElementChild;
      if (atBottom) rec.scroll.scrollTop = rec.scroll.scrollHeight;
    }
    rec.cursor = initial ? (read.cursor || null) : (read.cursor || rec.cursor);
    updateControls(rec);
  }

  function refresh(rec, initial) {
    if (!rec.open || rec.loading) return;
    rec.loading = true;
    var query = (!initial && rec.cursor) ? "?after=" + encodeURIComponent(rec.cursor) : "";
    fetch("/sessions/" + encodeURIComponent(rec.id) + "/live" + query, { credentials: "same-origin" })
      .then(function (response) { if (!response.ok) throw new Error("status"); return response.json(); })
      .then(function (data) { applyRead(rec, data.read || {}, data.conversation || "", initial); rec.lastPoll = Date.now(); })
      .catch(function () {
        if (!initial) return;
        rec.empty.textContent = "Could not load the conversation.";
        rec.empty.hidden = false;
        rec.badge.textContent = "Unavailable";
        rec.badge.dataset.status = "failed";
      })
      .then(function () { rec.loading = false; });
  }

  function poll(rec) {
    if (!rec.open || rec.minimized || document.hidden) return;
    if (Date.now() - rec.lastPoll < POLL_MS) return;
    rec.lastPoll = Date.now();
    refresh(rec, false);
  }

  function loadOlder(rec) {
    if (!rec.before || rec.loadingOlder) return;
    rec.loadingOlder = true;
    rec.older.disabled = true;
    var query = "?before=" + encodeURIComponent(rec.before);
    fetch("/sessions/" + encodeURIComponent(rec.id) + "/history" + query, { credentials: "same-origin" })
      .then(function (response) { if (!response.ok) throw new Error("status"); return response.json(); })
      .then(function (page) {
        if (page.reset) { rec.before = null; refresh(rec, true); return; }
        var anchor = rec.history.firstElementChild;
        var top = anchor ? anchor.getBoundingClientRect().top : 0;
        var olderPage = frag(page.conversation);
        decorateMarkdown(olderPage);
        rec.history.insertBefore(olderPage, anchor);
        rec.empty.hidden = !!rec.history.firstElementChild;
        rec.before = page.before || null;
        rec.older.hidden = !rec.before;
        if (anchor) rec.scroll.scrollTop += anchor.getBoundingClientRect().top - top;
      })
      .catch(function () {})
      .then(function () { rec.loadingOlder = false; rec.older.disabled = false; });
  }

  function send(rec) {
    var text = rec.input.value.trim();
    if (!text || rec.closed || rec.sending) return;
    rec.sending = true;
    rec.error.hidden = true;
    updateControls(rec);
    request("session_send", { session_id: rec.id, prompt: text, delivery: "queued", client_request_id: requestId() })
      .then(function (body) {
        if (!body || body.ok !== true) { showError(rec, body && body.error && body.error.code); return; }
        rec.input.value = "";
        rec.input.style.height = "auto";
        saveState(rec.id, { draft: "" });
        if (channel) channel.postMessage({ session_id: rec.id });
        refresh(rec, false);
      })
      .catch(function () { showError(rec, "CONSOLE_NOT_AVAILABLE"); })
      .then(function () { rec.sending = false; updateControls(rec); });
  }

  function interrupt(rec) {
    if (rec.closed || !rec.busy || !rec.turnId) return;
    var extra = rec.queued ? " This also cancels " + rec.queued + " queued message" + (rec.queued === 1 ? "" : "s") + "." : "";
    if (!window.confirm("Interrupt the current turn?" + extra)) return;
    rec.error.hidden = true;
    rec.stop.disabled = true;
    request("session_interrupt", { session_id: rec.id, turn_id: rec.turnId })
      .then(function (body) { if (!body || body.ok !== true) showError(rec, body && body.error && body.error.code); else refresh(rec, false); })
      .catch(function () { showError(rec, "CONSOLE_NOT_AVAILABLE"); })
      .then(function () { rec.stop.disabled = false; updateControls(rec); });
  }

  function moveWindow(el, x, y) {
    // Keep the frame within reach after dragging or reopening at a smaller viewport.
    var viewport = document.documentElement;
    el.style.left = Math.max(0, Math.min(viewport.clientWidth - el.offsetWidth, x)) + "px";
    el.style.top = Math.max(0, Math.min(viewport.clientHeight - el.offsetHeight, y)) + "px";
  }

  function enableDrag(rec, head) {
    head.addEventListener("pointerdown", function (event) {
      if (event.button !== 0 || isMobile() || event.target.closest("button,a")) return;
      var rect = rec.el.getBoundingClientRect();
      var startX = event.clientX, startY = event.clientY, originX = rect.left, originY = rect.top;
      try { head.setPointerCapture(event.pointerId); } catch (e) { return; }
      var move = function (ev) {
        moveWindow(rec.el, originX + ev.clientX - startX, originY + ev.clientY - startY);
      };
      var up = function () {
        head.removeEventListener("pointermove", move);
        head.removeEventListener("lostpointercapture", up);
        saveState(rec.id, { x: parseFloat(rec.el.style.left) || 0, y: parseFloat(rec.el.style.top) || 0 });
      };
      head.addEventListener("pointermove", move);
      head.addEventListener("lostpointercapture", up);
    });
  }

  function create(id, opts) {
    var state = readState(id);
    var geom = state.w && state.h ? { w: state.w, h: state.h } : defaultGeom();
    var index = openIds().length;
    var head = h("header", { class: "jaxon-chat-head" });
    var agentName = (opts && (opts.agent || opts.title)) || state.agent || "Session";
    var seat = (opts && opts.seat !== undefined) ? opts.seat : state.seat;
    var badge = h("span", { class: "jaxon-chat-status" });
    var identity = h("div", { class: "jaxon-chat-identity" }, [
      h("strong", { text: agentName, attrs: { title: agentName } }),
      h("span", { class: "jaxon-chat-meta" }, [badge,
        typeof seat === "boolean" ? h("small", { text: seat ? "Seat" : "Independent" }) : null])
    ]);
    var emblem = h("span", { class: "jaxon-chat-emblem" }, frag(${JSON.stringify(consoleIcon("chat"))}));
    var openLink = h("a", { class: "jaxon-chat-open", attrs: { title: "Open details in a new tab", href: "/sessions/" + encodeURIComponent(id), target: "_blank", rel: "noopener" } },
      ["Open details", frag(${JSON.stringify(consoleIcon("external"))})]);
    var minimize = h("button", { class: "secondary jaxon-chat-icon", attrs: { type: "button" } });
    var close = h("button", { class: "secondary jaxon-chat-icon jaxon-chat-close", attrs: { type: "button", title: "Close", "aria-label": "Close chat" } },
      frag(${JSON.stringify(consoleIcon("close"))}));
    head.append(emblem, identity, h("div", { class: "jaxon-chat-tools" }, [openLink, minimize, close]));

    var history = h("div", { class: "jaxon-chat-history" });
    var older = h("button", { class: "secondary jaxon-chat-older", text: "Load earlier messages", attrs: { type: "button" } });
    older.hidden = true;
    var empty = h("p", { class: "jaxon-chat-empty", text: "Loading conversation…" });
    var scroll = h("div", { class: "jaxon-chat-scroll", attrs: { role: "region", tabindex: "0", "aria-label": "Conversation" } }, [older, empty, history]);
    var queueEl = h("p", { class: "jaxon-chat-queue", attrs: { role: "status" } }); queueEl.hidden = true;
    var error = h("p", { class: "jaxon-chat-error", attrs: { role: "alert" } }); error.hidden = true;
    var input = h("textarea", { class: "jaxon-chat-input", attrs: { rows: "1", placeholder: "Message " + agentName, "aria-label": "Message " + agentName } });
    var stop = h("button", { class: "secondary jaxon-chat-stop", text: "Interrupt", attrs: { type: "button" } });
    var sendBtn = h("button", { class: "jaxon-chat-send", text: "Send", attrs: { type: "button" } });
    var composer = h("div", { class: "jaxon-chat-composer" }, [input, stop, sendBtn]);
    var note = h("p", { class: "jaxon-chat-note", text: NOTE });
    var footer = h("footer", { class: "jaxon-chat-footer" }, [queueEl, error, composer, note]);
    var el = h("section", { class: "jaxon-chat-window" + (isMobile() ? " drawer" : ""), attrs: { role: "dialog", "aria-label": "Chat with " + agentName, "data-session-id": id } },
      [head, scroll, footer]);

    el.style.width = geom.w + "px";
    el.style.height = geom.h + "px";
    var rec = { id: id, el: el, minimize: minimize, history: history, empty: empty, older: older, scroll: scroll, queueEl: queueEl, error: error,
      input: input, send: sendBtn, stop: stop, badge: badge, note: note, cursor: null, before: null, status: "unknown",
      turnId: null, busy: false, closed: false, queued: 0, queuePosition: 0, minimized: false, open: true, loading: false,
      loadingOlder: false, sending: false, lastPoll: 0 };

    input.addEventListener("input", function () {
      input.style.height = "auto";
      input.style.height = Math.min(input.scrollHeight, 132) + "px";
      saveState(id, { draft: input.value });
    });
    input.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); send(rec); }
    });
    sendBtn.addEventListener("click", function () { send(rec); });
    stop.addEventListener("click", function () { interrupt(rec); });
    older.addEventListener("click", function () { loadOlder(rec); });
    minimize.addEventListener("click", function () { setMinimized(rec, !rec.minimized); });
    close.addEventListener("click", function () { closeWindow(id); });
    el.addEventListener("pointerdown", function () { touch(id); });
    el.addEventListener("focusin", function () { touch(id); });
    el.addEventListener("wheel", containWheel, { passive: false });
    enableDrag(rec, head);

    if (state.draft) { input.value = state.draft; input.style.height = "auto"; input.style.height = Math.min(input.scrollHeight, 132) + "px"; }
    paintMinimized(rec, opts.restore && state.minimized === true);
    ensureRoot().appendChild(el);
    if (!isMobile()) {
      moveWindow(el, typeof state.x === "number" ? state.x : document.documentElement.clientWidth - el.offsetWidth - 28 - (index % 4) * 26,
        typeof state.y === "number" ? state.y : 68 + (index % 4) * 24);
    }
    if (window.ResizeObserver && !isMobile()) {
      rec.resizeObserver = new ResizeObserver(function () {
        if (rec.minimized) return;
        saveGeom(el.offsetWidth, el.offsetHeight);
        saveState(id, { w: el.offsetWidth, h: el.offsetHeight });
      });
      rec.resizeObserver.observe(el);
    }
    updateControls(rec);
    return rec;
  }

  function paintMinimized(rec, value) {
    rec.minimized = !!value;
    rec.el.classList.toggle("minimized", rec.minimized);
    rec.minimize.title = rec.minimized ? "Restore chat" : "Minimize chat";
    rec.minimize.setAttribute("aria-label", rec.minimize.title);
    rec.minimize.setAttribute("aria-expanded", String(!rec.minimized));
    rec.minimize.replaceChildren(frag(rec.minimized ? RESTORE : MINIMIZE));
  }

  function setMinimized(rec, value) {
    paintMinimized(rec, value);
    saveState(rec.id, { minimized: value });
    if (!value) {
      if (!isMobile()) moveWindow(rec.el, rec.el.offsetLeft, rec.el.offsetTop);
      touch(rec.id); rec.lastPoll = Date.now(); refresh(rec, false);
    }
  }

  function openCount() {
    return openIds().filter(function (id) { return !wins[id].minimized; }).length;
  }
  function minimizeOldestExcept(id) {
    for (var i = 0; i < mru.length; i++) {
      var candidate = wins[mru[i]];
      if (candidate && candidate.id !== id && !candidate.minimized) { setMinimized(candidate, true); return true; }
    }
    return false;
  }

  function closeWindow(id) {
    var rec = wins[id];
    if (!rec) return;
    rec.open = false;
    if (rec.resizeObserver) rec.resizeObserver.disconnect();
    var restoreFocus = rec.trigger && rec.trigger.isConnected && rec.trigger.getAttribute("data-jaxon-chat") === id &&
      rec.el.contains(document.activeElement);
    rec.el.remove();
    if (restoreFocus) rec.trigger.focus({ preventScroll: true });
    delete wins[id];
    mru = mru.filter(function (x) { return x !== id; });
    saveState(id, { open: false });
  }

  function focusWindow(rec) {
    (rec.minimized || rec.closed ? rec.minimize : rec.input).focus({ preventScroll: true });
  }

  function open(id, opts) {
    opts = opts || {};
    var existing = wins[id];
    if (existing) {
      if (opts.trigger) existing.trigger = opts.trigger;
      if (existing.minimized) setMinimized(existing, false);
      touch(id);
      focusWindow(existing);
      return existing;
    }
    if (!id) return null;
    if (isMobile()) { openIds().forEach(function (other) { closeWindow(other); }); }
    else while (openCount() >= MAX_WINDOWS && minimizeOldestExcept(id)) {}
    var rec = create(id, opts);
    rec.trigger = opts.trigger;
    wins[id] = rec;
    touch(id);
    saveState(id, { open: true, agent: opts.agent || opts.title || readState(id).agent || "", seat: opts.seat, minimized: rec.minimized });
    refresh(rec, true);
    if (!opts.restore) focusWindow(rec);
    return rec;
  }

  function closeAll() { openIds().forEach(closeWindow); }

  document.addEventListener("click", function (event) {
    var target = event.target && event.target.closest ? event.target.closest("[data-jaxon-chat]") : null;
    if (!target) return;
    event.preventDefault();
    open(target.getAttribute("data-jaxon-chat"), {
      agent: target.getAttribute("data-jaxon-chat-agent") || target.getAttribute("data-jaxon-chat-title") || "",
      seat: target.getAttribute("data-jaxon-chat-seat") === "1",
      trigger: target
    });
  });

  if (channel) channel.onmessage = function (event) {
    var id = event.data && event.data.session_id;
    if (id && wins[id]) refresh(wins[id], false);
  };

  window.setInterval(function () { for (var id in wins) poll(wins[id]); }, 1000);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) for (var id in wins) poll(wins[id]); });

  window.JaxonChat = { open: open, closeAll: closeAll, close: closeWindow };

  try {
    var openStates = [];
    for (var i = 0; i < sessionStorage.length; i++) {
      var key = sessionStorage.key(i);
      if (key && key.indexOf(PREFIX) === 0) {
        var stored = readState(key.slice(PREFIX.length));
        if (stored.open) openStates.push(key.slice(PREFIX.length));
      }
    }
    openStates.forEach(function (id) { var stored = readState(id); open(id, { agent: stored.agent, seat: stored.seat, restore: true }); });
  } catch (e) {}
})();
`;
