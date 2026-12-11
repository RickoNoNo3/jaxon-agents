import { CONVERSATION_HISTORY_JS } from "./conversation-history.ts";
import { consoleIcon } from "./icons.ts";

// JaxonChat: the console conversation pop-out for member sessions (PLAN §20.1).
// A dependency-free, same-origin equivalent of winbox.js: winbox injects an inline
// <style> element, which the console CSP (style-src 'self') blocks, so the window
// manager and its styling live in /assets/style.css instead of a vendored file.
export const CHAT_JS = String.raw`
(function () {
  "use strict";
  if (window.JaxonChat) return;
${CONVERSATION_HISTORY_JS}
  var MOBILE = "(max-width: 767px), (pointer: coarse)";
  var MAX_WINDOWS = 4;
  var POLL_MS = 5000;
  var PREFIX = "jaxon-chat:";
  var GEOM = "jaxon-chat:geom";
  var NOTE = "Images and attachments are not supported yet. Put files in the workspace and tell it the path.";
  var BUSY = ["starting", "running", "stopping", "waiting_input"];
  var STATUS = { unknown: "Connecting…", starting: "Starting", running: "Running", stopping: "Stopping",
    waiting_input: "Waiting for input", idle: "Idle", closed: "Closed", failed: "Failed", open: "Open" };
  var MINIMIZE = ${JSON.stringify(consoleIcon("minimize"))};
  var RESTORE = ${JSON.stringify(consoleIcon("restore"))};
  var STEER_ICON = ${JSON.stringify(consoleIcon("cue"))};
  var STOP_ICON = ${JSON.stringify(consoleIcon("close"))};
  var HUMAN_LINK = { NEEDS_HUMAN_AUTH: "/connections", AGENT_NOT_READY: "/agents", PRESET_NOT_FOUND: "/agents", CONNECTION_NOT_FOUND: "/connections" };
  var MESSAGES = {
    NEEDS_HUMAN_AUTH: "A human needs to configure credentials for this preset.",
    AGENT_NOT_READY: "This preset is not ready yet; check its connection.",
    CONNECTION_NOT_FOUND: "The preset connection is missing.",
    PRESET_NOT_FOUND: "This preset no longer exists.",
    SESSION_BUSY: "This session cannot accept another message yet. Wait for a turn to finish or interrupt it.",
    INVALID_ARGUMENT: "That message could not be sent. Check it and try again.",
    NOT_FOUND: "This session no longer exists.",
    CONSOLE_NOT_AVAILABLE: "The console did not answer; try again.",
    TURN_FAILED: "The turn failed."
  };
  var wins = Object.create(null);
  var mru = [];
  var lastUsed = 0;
  var root = null;
  var dockConversation;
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

  // Both surfaces use server-rendered tool and thinking blocks and the same safe Markdown renderer.
  function decorateMarkdown(container) {
    var renderer = window.JaxonConversation && window.JaxonConversation.renderMarkdown;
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
  function touch(id, restoring) {
    if (mru[mru.length - 1] === id) return;
    mru = mru.filter(function (x) { return x !== id; });
    mru.push(id);
    mru.forEach(function (key, index) { wins[key].el.style.zIndex = String(index + 1); });
    if (!restoring) {
      lastUsed = Math.max(Date.now(), lastUsed + 1);
      saveState(id, { usedAt: lastUsed });
    }
  }
  function errorLine(code) { return Object.hasOwn(MESSAGES, code) ? MESSAGES[code] : "The request failed."; }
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

  function paintError(target, code) {
    target.replaceChildren();
    var message = h("span", { text: errorLine(code), attrs: { role: "alert" } });
    var href = Object.hasOwn(HUMAN_LINK, code) ? HUMAN_LINK[code] : null;
    if (href) message.appendChild(h("a", { href: href, text: " Fix it", attrs: { target: "_blank", rel: "noopener" } }));
    var dismiss = h("button", { class: "secondary", text: "×", attrs: { type: "button", "aria-label": "Dismiss" } });
    dismiss.addEventListener("click", function () { target.hidden = true; });
    target.append(message, dismiss);
    target.hidden = false;
  }

  function showError(rec, code) { paintError(rec.error, code); }

  function paintTurnFailure(target, failure) {
    target.replaceChildren();
    var summary = failure || { message: "The agent did not report a specific failure reason.", retries: null };
    var text = errorLine("TURN_FAILED") + " " + summary.message;
    if (Number.isInteger(summary.retries) && summary.retries > 0) text += " Retried " + summary.retries + " time" + (summary.retries === 1 ? "" : "s") + ".";
    text += " Check existing output and actions before sending a new instruction.";
    var message = h("span", { text: text, attrs: { role: "alert" } });
    if (summary.console_url) message.appendChild(h("a", { href: summary.console_url, text: " Open settings", attrs: { target: "_blank", rel: "noopener" } }));
    var dismiss = h("button", { class: "secondary", text: "×", attrs: { type: "button", "aria-label": "Dismiss" } });
    dismiss.addEventListener("click", function () { target.hidden = true; });
    target.append(message, dismiss);
    target.hidden = false;
  }

  function renderTurnFailure(target, read) {
    if (!target) return;
    var failed = read.status !== "running" && ["failed", "not_delivered"].indexOf(read.last_turn_outcome) >= 0 &&
      Boolean(read.error_code || read.last_error);
    var key = failed ? JSON.stringify([read.turn_id, read.last_turn_outcome, read.error_code, read.last_error, read.turn_failure]) : null;
    if (key === target._turnFailure) return;
    target._turnFailure = key;
    if (!key) { target.hidden = true; return; }
    paintTurnFailure(target, read.turn_failure);
  }

  function renderTurnProjection(target, read) {
    if (!target) return;
    var events = Array.isArray(read.turn_events) ? read.turn_events : [];
    var event = events.filter(function (item) {
      return item && item.type === "steer" && (!item.turn_id || item.turn_id === read.turn_id);
    }).at(-1);
    var at = event && (typeof event.at === "number" ? event.at : Date.parse(event.at));
    var outputAge = read.turn_progress && read.turn_progress.last_output_age_ms;
    var outputAt = Number.isFinite(outputAge) ? Date.now() - outputAge : 0;
    var showSteer = event && read.status === "running" && !read.last_turn_outcome &&
      (!Number.isFinite(outputAt) || !Number.isFinite(at) || outputAt <= at) && target._steerDismissed !== event.event_id;
    if (showSteer) {
      if (target._projectionKey !== event.event_id) {
        target._projectionKey = event.event_id;
        var dismiss = h("button", { class: "secondary", text: "×", attrs: { type: "button", "aria-label": "Dismiss" } });
        dismiss.addEventListener("click", function () { target._steerDismissed = event.event_id; target.hidden = true; });
        target.dataset.kind = "steer";
        target.replaceChildren(frag(STEER_ICON), h("span", { text: "Steer received — continuing." }), dismiss);
      }
      target.hidden = false;
      return;
    }
    var stopped = read.status !== "running" && read.last_turn_outcome === "stopped";
    var key = stopped ? JSON.stringify([read.turn_id, read.last_turn_outcome, read.stop_reason]) : null;
    if (stopped && target._projectionKey !== key) {
      target._projectionKey = key;
      target.dataset.kind = "stopped";
      target.replaceChildren(frag(STOP_ICON), h("span", { text: "Stopped" }));
    }
    target._projectionKey = stopped ? key : null;
    target.dataset.kind = stopped ? "stopped" : "";
    target.hidden = !stopped;
  }

  function retryLabel(retry) {
    return retry ? "Retrying (" + retry.attempt + "/" + retry.max_attempts + ")…" : null;
  }

  function updateControls(rec) {
    var status = rec.status || "unknown";
    rec.badge.textContent = retryLabel(rec.retryProgress) || STATUS[status] || status.replace(/_/g, " ");
    rec.badge.dataset.status = status;
    rec.stop.disabled = rec.closed || !rec.busy || !rec.turnId || rec.interrupting;
    rec.send.disabled = rec.sending || (rec.transport.canSend && !rec.transport.canSend(rec));
    rec.send.textContent = status === "running" ? "Steer" : "Send";
    rec.input.readOnly = rec.sending;
    if (rec.newChat) rec.newChat.disabled = rec.sending || rec.interrupting;
    rec.el.classList.toggle("closed", rec.closed);
    rec.note.textContent = NOTE;
    renderQueue(rec.queueEl, rec.id, rec.queue || [], function (error) { showError(rec, error); });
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
    rec.thinking?.decorate(content);
    rec.historyView.replace(read, content, anchor);
    rec.thinking?.paint();
    rec.empty.textContent = "No messages yet.";
    rec.empty.hidden = !!(rec.history.firstElementChild || (!rec.liveThinking.hidden && rec.liveThinking.firstElementChild));
    syncOlder(rec);
    rec.scroll.scrollTop = rec.scroll.scrollHeight;
  }

  function applyRead(rec, read, html, initial) {
    rec.status = read.waiting_input ? "waiting_input" : read.status || "unknown";
    rec.turnId = read.turn_id || null;
    rec.busy = BUSY.indexOf(rec.status) >= 0;
    rec.closed = rec.status === "closed";
    rec.queue = read.queue || [];
    rec.queued = read.queued_turns ?? rec.queue.length;
    rec.retryProgress = rec.busy && read.turn_progress ? read.turn_progress.retry : null;
    if (initial || read.history_reset) applyInitial(rec, read, html);
    else {
      var atBottom = rec.scroll.scrollHeight - rec.scroll.scrollTop - rec.scroll.clientHeight <= 48;
      var appended = html ? frag(html) : null;
      if (appended) {
        decorateMarkdown(appended);
        rec.thinking?.decorate(appended);
      }
      rec.historyView.append(read, appended);
      if (appended) {
        rec.thinking?.paint();
        rec.empty.hidden = !!(rec.history.firstElementChild || (!rec.liveThinking.hidden && rec.liveThinking.firstElementChild));
        if (atBottom) rec.scroll.scrollTop = rec.scroll.scrollHeight;
      }
    }
    var pending = read.pending_request;
    var renderer = window.JaxonConversation && window.JaxonConversation.renderPending;
    rec.question.hidden = !pending || !renderer;
    if (renderer) {
      var changed = rec.pending.dataset.signature !== JSON.stringify(pending || null);
      renderer(pending, rec.id, rec.pending);
      if (pending && changed) {
        if (read.screen && pending.kind === "select") rec.pending.prepend(h("pre", { text: read.screen }));
        rec.scroll.scrollTop = rec.scroll.scrollHeight;
      }
    }
    renderTurnProjection(rec.projection, read);
    renderTurnFailure(rec.failure, read);
    updateControls(rec);
  }

  function applyTopic(node, text) {
    if (!node) return;
    var topic = typeof text === "string" && text.trim() ? text : "";
    if (node.textContent === topic) return;
    node.textContent = topic;
    node.hidden = !topic;
    if (topic) {
      node.title = topic;
      node.setAttribute("aria-label", topic);
    } else {
      node.removeAttribute("title");
      node.removeAttribute("aria-label");
    }
  }

  function refresh(rec) {
    if (!rec.id || !rec.open || rec.minimized || rec.el.hidden) return;
    if (rec.loading) { rec.refreshAfterLoad = true; return; }
    rec.loading = true;
    var readRequest = rec.historyView.ticket();
    var initial = !readRequest.cursor;
    var query = initial ? "" : "?after=" + encodeURIComponent(readRequest.cursor);
    fetch("/sessions/" + encodeURIComponent(rec.id) + "/live" + query, { credentials: "same-origin" })
      .then(function (response) {
        if (response.ok) return response.json();
        return response.json().catch(function () { return {}; }).then(function (body) {
          throw Object.assign(new Error(), { code: body.error && body.error.code });
        });
      })
      .then(function (data) {
        if (!rec.open || !rec.historyView.current(readRequest)) return;
        if (rec.readFailed) rec.error.hidden = true;
        rec.readFailed = false;
        applyTopic(rec.topic, data.topic);
        applyRead(rec, data.read || {}, data.conversation || "", initial);
      })
      .catch(function (error) {
        if (!rec.open || !rec.historyView.current(readRequest)) return;
        rec.readFailed = true;
        showError(rec, error.code || "CONSOLE_NOT_AVAILABLE");
        if (initial) { rec.empty.textContent = "Could not load the conversation."; rec.empty.hidden = false; }
      })
      .then(function () {
        rec.loading = false;
        rec.lastPoll = Date.now();
        if (rec.refreshAfterLoad) { rec.refreshAfterLoad = false; refresh(rec); }
      });
  }

  function poll(rec) {
    syncThinking(rec);
    if (!rec.id || !rec.open || rec.minimized || rec.el.hidden || document.hidden || rec.loading) return;
    if (Date.now() - rec.lastPoll < POLL_MS) return;
    rec.lastPoll = Date.now();
    refresh(rec);
  }

  function historyAnchor(rec, viewport) {
    var partial = null;
    for (var message of rec.history.querySelectorAll("article[data-entry-id]")) {
      var bounds = message.getBoundingClientRect();
      if (bounds.top >= viewport.top && bounds.bottom <= viewport.bottom) return message;
      if (!partial && bounds.bottom > viewport.top && bounds.top < viewport.bottom) partial = message;
    }
    return partial || rec.history.firstElementChild;
  }

  function syncOlder(rec) {
    var state = rec.historyView.ticket();
    rec.older.hidden = !state.before;
    rec.older.disabled = rec.loadingOlder || !state.cursor;
  }

  function loadOlder(rec) {
    var pageRequest = rec.historyView.ticket();
    if (!pageRequest.before || !pageRequest.cursor || rec.loadingOlder) return;
    rec.loadingOlder = true;
    syncOlder(rec);
    var query = "?before=" + encodeURIComponent(pageRequest.before);
    fetch("/sessions/" + encodeURIComponent(rec.id) + "/history" + query, { credentials: "same-origin" })
      .then(function (response) { if (!response.ok) throw new Error("status"); return response.json(); })
      .then(function (page) {
        if (!rec.open || !rec.historyView.pageCurrent(pageRequest)) return;
        if (page.reset) {
          rec.historyView.beginReset();
          refresh(rec);
          return;
        }
        var viewport = rec.scroll.getBoundingClientRect();
        var anchor = historyAnchor(rec, viewport);
        var top = anchor ? anchor.getBoundingClientRect().top - viewport.top : 0;
        var olderPage = frag(page.conversation);
        decorateMarkdown(olderPage);
        rec.thinking?.decorate(olderPage);
        rec.historyView.prepend(page, olderPage);
        rec.thinking?.paint();
        rec.empty.hidden = !!(rec.history.firstElementChild || (!rec.liveThinking.hidden && rec.liveThinking.firstElementChild));
        if (anchor) rec.scroll.scrollTop += anchor.getBoundingClientRect().top - rec.scroll.getBoundingClientRect().top - top;
      })
      .catch(function () { if (rec.open && rec.historyView.pageCurrent(pageRequest)) showError(rec, "CONSOLE_NOT_AVAILABLE"); })
      .then(function () { rec.loadingOlder = false; syncOlder(rec); });
  }

  function send(rec) {
    var text = rec.input.value.trim();
    if (!text || rec.send.disabled) return;
    rec.sending = true;
    rec.error.hidden = true;
    if (!rec.retry || rec.retry.text !== text) rec.retry = { text: text, id: requestId() };
    rec.save({ retry: rec.retry });
    updateControls(rec);
    rec.transport.send(rec, text, rec.retry.id)
      .then(function (body) {
        if (!body || body.ok !== true) { showError(rec, body && body.error && body.error.code); return; }
        var result = body.result || {};
        if (!rec.id && result.session_id) {
          rec.id = result.session_id;
          rec.onSession(rec.id);
          syncThinking(rec);
        }
        if (result.status) {
          rec.status = result.status;
          rec.busy = BUSY.indexOf(result.status) >= 0;
          if (!result.queued) rec.turnId = result.turn_id;
        }
        rec.input.value = "";
        sizeDraft(rec.input);
        rec.retry = undefined;
        rec.save({ draft: "", retry: undefined });
        notify(rec.transport === jaxonTransport ? "ask_jaxon" : "session_send", rec.id, result);
      })
      .catch(function () { showError(rec, "CONSOLE_NOT_AVAILABLE"); })
      .then(function () { rec.sending = false; updateControls(rec); });
  }

  function interrupt(rec) {
    if (rec.stop.disabled) return;
    var extra = rec.queued ? " This also cancels " + rec.queued + " queued message" + (rec.queued === 1 ? "" : "s") + "." : "";
    if (!window.confirm("Interrupt the current turn?" + extra)) return;
    rec.error.hidden = true;
    rec.interrupting = true;
    updateControls(rec);
    request("session_interrupt", { session_id: rec.id, client_request_id: requestId() })
      .then(function (body) {
        if (!body || body.ok !== true) showError(rec, body && body.error && body.error.code);
        else {
          notify("session_interrupt", rec.id, body.result);
        }
      })
      .catch(function () { showError(rec, "CONSOLE_NOT_AVAILABLE"); })
      .then(function () { rec.interrupting = false; updateControls(rec); });
  }

  function moveWindow(el, x, y) {
    // Keep the frame within reach after dragging or reopening at a smaller viewport.
    var viewport = document.documentElement;
    el.style.left = Math.max(0, Math.min(viewport.clientWidth - el.offsetWidth, x)) + "px";
    el.style.top = Math.max(0, Math.min(viewport.clientHeight - el.offsetHeight, y)) + "px";
  }

  function saveFrame(rec, includeSize) {
    if (rec.el.classList.contains("drawer")) return;
    var patch = { x: parseFloat(rec.el.style.left), y: parseFloat(rec.el.style.top) };
    if (!Number.isFinite(patch.x) || !Number.isFinite(patch.y)) return;
    if (includeSize && !rec.minimized) { patch.w = rec.el.offsetWidth; patch.h = rec.el.offsetHeight; }
    saveState(rec.id, patch);
  }

  function enableDrag(rec, head) {
    var drag;
    head.addEventListener("pointerdown", function (event) {
      if (drag || event.button !== 0 || isMobile() || event.target.closest("button,a,.jaxon-chat-id")) return;
      var rect = rec.el.getBoundingClientRect();
      try { head.setPointerCapture(event.pointerId); } catch (e) { return; }
      drag = { id: event.pointerId, dx: event.clientX - rect.left, dy: event.clientY - rect.top };
    });
    head.addEventListener("pointermove", function (event) {
      if (drag && drag.id === event.pointerId) moveWindow(rec.el, event.clientX - drag.dx, event.clientY - drag.dy);
    });
    var stopDrag = function (event) {
      if (!drag || drag.id !== event.pointerId) return;
      drag = undefined;
      saveFrame(rec, false);
    };
    head.addEventListener("pointerup", stopDrag);
    head.addEventListener("pointercancel", stopDrag);
    head.addEventListener("lostpointercapture", stopDrag);
  }

  function sizeDraft(input) {
    const composer = input.parentElement;
    composer.style.removeProperty("--composer-height");
    if (input.value && input.offsetHeight) {
      const height = Math.min(input.scrollHeight, 132, Math.floor(innerHeight * 0.23));
      if (height > input.offsetHeight) composer.style.setProperty("--composer-height", height + "px");
    }
  }

  // Both shells mount the same conversation, changing only the send operation and chrome.
  function mountConversation(el, options) {
    var agentName = options.agent;
    var head = h("header", { class: "jaxon-chat-head" });
    var topic = options.member ? h("div", { class: "jaxon-chat-topic", attrs: { role: "group", hidden: "" } }) : null;
    var badge = h("span", { class: "jaxon-chat-status", attrs: { role: "status" } });
    var identity = h("div", { class: "jaxon-chat-identity" }, [
      h("strong", { text: agentName, attrs: { title: agentName } }),
      h("span", { class: "jaxon-chat-meta" }, [badge])
    ]);
    var emblem = h("span", { class: "jaxon-chat-emblem" }, frag(${JSON.stringify(consoleIcon("chat"))}));
    head.append(emblem, identity, h("div", { class: "jaxon-chat-tools" }, options.tools));
    if (options.member) head.append(h("code", { class: "jaxon-chat-id", text: options.id }));
    var history = h("div", { class: "jaxon-chat-history" });
    var liveThinking = h("div", { class: "jaxon-chat-live-thinking" });
    var older = h("button", { class: "secondary jaxon-chat-older", text: options.member ? "Show more" : "Load earlier messages", attrs: { type: "button" } });
    older.hidden = true;
    var empty = h("p", { class: "jaxon-chat-empty", text: "Loading conversation…" });
    var question = h("div", { class: "jaxon-chat-question", attrs: { hidden: "" } });
    var pending = h("div"); question.appendChild(pending);
    var scroll = h("div", { class: "jaxon-chat-scroll", attrs: { role: "region", tabindex: "0", "aria-label": "Conversation" } }, [older, empty, history, liveThinking, question]);
    var queueEl = h("div", { class: "jaxon-chat-queue" }); queueEl.hidden = true;
    var error = h("div", { class: "jaxon-chat-error", attrs: { hidden: "" } });
    var projection = h("div", { class: "jaxon-chat-notice", attrs: { hidden: "", role: "status", "aria-live": "polite" } });
    var failure = h("div", { class: "jaxon-chat-error jaxon-turn-failure", attrs: { hidden: "" } });
    var input = h("textarea", { class: "jaxon-chat-input", attrs: { rows: "1", placeholder: "Send a message (will steer if running)...", "aria-label": "Message " + agentName } });
    var stop = h("button", { class: "secondary jaxon-chat-stop", text: "Interrupt", attrs: { type: "button" } });
    var sendBtn = h("button", { class: "jaxon-chat-send", text: "Send", attrs: { type: "button" } });
    var composer = h("div", { class: "jaxon-chat-composer" }, [input, stop, sendBtn]);
    var note = h("p", { class: "jaxon-chat-note", text: NOTE });
    var footer = h("footer", { class: "jaxon-chat-footer" }, [queueEl, projection, failure, error, composer, note]);
    el.replaceChildren(...(topic ? [head, topic, scroll, footer] : [head, scroll, footer]));
    var rec = { el: el, head: head, topic: topic, id: options.id, agent: agentName, transport: options.transport,
      save: options.save, onSession: options.onSession, retry: options.retry,
      history: history, liveThinking: liveThinking, empty: empty, older: older, scroll: scroll, question: question, pending: pending,
      queueEl: queueEl, error: error, projection: projection, failure: failure, input: input, send: sendBtn, stop: stop, badge: badge, note: note,
      historyView: conversationHistory(history), status: options.id ? "unknown" : "idle",
      turnId: null, busy: false, closed: false, queued: 0, queue: [], minimized: false, open: true, loading: false,
      loadingOlder: false, sending: false, lastPoll: 0 };

    input.addEventListener("input", function () {
      sizeDraft(input);
      rec.save({ draft: input.value });
    });
    input.addEventListener("keydown", function (event) {
      if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
      if (event.ctrlKey) {
        event.preventDefault();
        if (input.readOnly) return;
        input.setRangeText("\n", input.selectionStart, input.selectionEnd, "end");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      } else if (!event.shiftKey) {
        event.preventDefault();
        send(rec);
      }
    });
    sendBtn.addEventListener("click", function () { send(rec); });
    stop.addEventListener("click", function () { interrupt(rec); });
    older.addEventListener("click", function () { loadOlder(rec); });
    el.addEventListener("wheel", containWheel, { passive: false, signal: options.signal });
    if (typeof options.draft === "string") input.value = options.draft;
    if (!rec.id) empty.textContent = "No messages yet.";
    updateControls(rec);
    return rec;
  }

  function syncThinking(rec) {
    if (!rec.id) return;
    var makeView = window.JaxonConversation?.makeThinkingView;
    if (!rec.thinking && makeView) rec.thinking = makeView(rec.id, rec.history, rec.liveThinking, rec.scroll, function () {
      if (rec.history.firstElementChild || (!rec.liveThinking.hidden && rec.liveThinking.firstElementChild)) rec.empty.hidden = true;
    });
    rec.thinking?.setActive(rec.open && !rec.minimized && !rec.el.hidden && !document.hidden);
  }

  var memberTransport = {
    send: function (rec, text, clientId) {
      return request("session_send", { session_id: rec.id, prompt: text, delivery: "steer", client_request_id: clientId });
    }
  };
  var jaxonTransport = {
    canSend: function (rec) { return !rec.id || rec.status !== "unknown"; },
    send: function (rec, text, clientId) {
      return request("ask_jaxon", { text: text, session_id: rec.id || undefined, delivery: "steer", client_request_id: clientId });
    }
  };

  function create(id, opts) {
    var state = readState(id);
    var geom = state.w && state.h ? { w: state.w, h: state.h } : defaultGeom();
    var index = openIds().length;
    var agentName = opts.agent || opts.title || state.agent || "Session";
    var openLink = h("a", { class: "jaxon-chat-open", attrs: { title: "Open details in a new tab", href: "/sessions/" + encodeURIComponent(id), target: "_blank", rel: "noopener" } },
      ["Open details", frag(${JSON.stringify(consoleIcon("external"))})]);
    var duplicateLink = h("a", { class: "jaxon-chat-open", attrs: { title: "Duplicate session", href: "/sessions/" + encodeURIComponent(id) + "?duplicate=1#duplicate-session", target: "_blank", rel: "noopener" } },
      ["Duplicate"]);
    var minimize = h("button", { class: "secondary jaxon-chat-icon", attrs: { type: "button" } });
    var close = h("button", { class: "secondary jaxon-chat-icon jaxon-chat-close", attrs: { type: "button", title: "Close", "aria-label": "Close chat" } },
      frag(${JSON.stringify(consoleIcon("close"))}));
    var el = h("section", { class: "jaxon-conversation jaxon-chat-window" + (isMobile() ? " drawer" : ""),
      attrs: { role: "dialog", "aria-label": "Chat with " + agentName, "data-session-id": id } });
    el.style.width = geom.w + "px";
    el.style.height = geom.h + "px";
    var rec = mountConversation(el, { member: true, id: id, agent: agentName, tools: [openLink, duplicateLink, minimize, close],
      transport: memberTransport, draft: state.draft, retry: state.retry, save: function (patch) { saveState(id, patch); } });
    rec.minimize = minimize;
    minimize.addEventListener("click", function () { setMinimized(rec, !rec.minimized); });
    close.addEventListener("click", function () { closeWindow(id); });
    el.addEventListener("pointerdown", function () { touch(id); });
    el.addEventListener("focusin", function () { touch(id); });
    enableDrag(rec, rec.head);

    paintMinimized(rec, opts.restore && state.minimized === true);
    ensureRoot().appendChild(el);
    sizeDraft(rec.input);
    if (!isMobile()) {
      moveWindow(el, Number.isFinite(state.x) ? state.x : document.documentElement.clientWidth - el.offsetWidth - 28 - (index % 4) * 26,
        Number.isFinite(state.y) ? state.y : 68 + (index % 4) * 24);
      saveFrame(rec, true);
      if (window.ResizeObserver) {
        var lastWidth = el.offsetWidth, lastHeight = rec.minimized ? geom.h : el.offsetHeight;
        rec.resizeObserver = new ResizeObserver(function () {
          if (rec.minimized || (el.offsetWidth === lastWidth && el.offsetHeight === lastHeight)) return;
          lastWidth = el.offsetWidth; lastHeight = el.offsetHeight;
          moveWindow(el, parseFloat(el.style.left), parseFloat(el.style.top));
          saveGeom(lastWidth, lastHeight);
          saveFrame(rec, true);
        });
        rec.resizeObserver.observe(el);
      }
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
    if (!value && rec.minimized && !rec.el.classList.contains("drawer") && openCount() >= MAX_WINDOWS) minimizeOldestExcept(rec.id);
    if (value) saveFrame(rec, true);
    paintMinimized(rec, value);
    syncThinking(rec);
    saveState(rec.id, { minimized: value });
    if (!value) {
      if (!rec.el.classList.contains("drawer")) {
        moveWindow(rec.el, parseFloat(rec.el.style.left), parseFloat(rec.el.style.top));
        saveFrame(rec, true);
      }
      sizeDraft(rec.input);
      touch(rec.id); rec.lastPoll = Date.now(); refresh(rec);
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
  function closeOldestExcept(id) {
    for (var i = 0; i < mru.length; i++) {
      var candidate = wins[mru[i]];
      if (candidate && candidate.id !== id) { closeWindow(candidate.id); return true; }
    }
    var fallback = openIds().find(function (other) { return other !== id; });
    if (fallback) { closeWindow(fallback); return true; }
    return false;
  }

  function removeWindow(rec) {
    rec.open = false;
    syncThinking(rec);
    if (rec.resizeObserver) rec.resizeObserver.disconnect();
    rec.el.remove();
    delete wins[rec.id];
    mru = mru.filter(function (x) { return x !== rec.id; });
  }

  function closeWindow(id) {
    var rec = wins[id];
    if (!rec) return;
    var restoreFocus = rec.trigger && rec.trigger.isConnected && rec.trigger.getAttribute("data-jaxon-chat") === id &&
      rec.el.contains(document.activeElement);
    removeWindow(rec);
    if (restoreFocus) rec.trigger.focus({ preventScroll: true });
    saveState(id, { open: false });
  }

  function focusWindow(rec) {
    (rec.minimized || rec.closed ? rec.minimize : rec.input).focus({ preventScroll: true });
  }

  function open(id, opts) {
    if (!id) return null;
    opts = opts || {};
    var existing = wins[id], rec = existing;
    if (existing) {
      if (opts.trigger) rec.trigger = opts.trigger;
      if (rec.minimized) setMinimized(rec, false);
      touch(id);
    } else {
      if (isMobile()) { openIds().forEach(function (other) { closeWindow(other); }); }
      else while (openIds().length >= MAX_WINDOWS && closeOldestExcept(id)) {}
      rec = create(id, opts);
      rec.trigger = opts.trigger;
      wins[id] = rec;
      touch(id, opts.restore);
      saveState(id, { open: true, agent: rec.agent, minimized: rec.minimized });
      syncThinking(rec);
      refresh(rec);
    }
    if (existing || !opts.restore) focusWindow(rec);
    document.dispatchEvent(new CustomEvent("jaxon-chat-open", { detail: { sessionId: id, trigger: opts.trigger } }));
    return rec;
  }

  function mountDock() {
    var panel = document.getElementById("jaxon-panel"), launch = document.getElementById("jaxon-launch");
    if (!panel || !launch) return;
    var key = "jaxon.console.chat", state = {}, opener = launch, events;
    try { state = JSON.parse(sessionStorage.getItem(key) || "null") || {}; } catch (e) {}
    function save(patch) {
      Object.assign(state, patch);
      try { sessionStorage.setItem(key, JSON.stringify(state)); } catch (e) {}
    }
    function render() {
      if (dockConversation) { dockConversation.open = false; syncThinking(dockConversation); }
      if (events) events.abort();
      events = new AbortController();
      var fresh = h("button", { class: "secondary jaxon-chat-new", text: "New chat", attrs: { type: "button" } });
      var hide = h("button", { class: "secondary jaxon-chat-icon", attrs: { type: "button", title: "Minimize chat", "aria-label": "Minimize chat" } }, frag(MINIMIZE));
      dockConversation = mountConversation(panel, { id: state.id, agent: "JaXon", tools: [fresh, hide],
        transport: jaxonTransport, draft: state.draft, retry: state.retry, signal: events.signal,
        save: save, onSession: function (id) { save({ id: id }); } });
      dockConversation.newChat = fresh;
      hide.addEventListener("click", hideDock);
      fresh.addEventListener("click", function () {
        state = { open: true }; save({}); render(); dockConversation.input.focus({ preventScroll: true });
      });
    }
    function openDock(trigger, id) {
      if (id && id !== state.id) {
        if (dockConversation.sending || dockConversation.interrupting) return;
        state = { id: id, open: true }; render();
      }
      opener = trigger;
      save({ open: true });
      panel.hidden = false; launch.hidden = true;
      launch.setAttribute("aria-expanded", "true");
      sizeDraft(dockConversation.input);
      (dockConversation.closed ? dockConversation.newChat : dockConversation.input).focus({ preventScroll: true });
      syncThinking(dockConversation);
      refresh(dockConversation);
    }
    function hideDock() {
      save({ open: false });
      panel.hidden = true; launch.hidden = false;
      syncThinking(dockConversation);
      launch.setAttribute("aria-expanded", "false");
      (opener.isConnected ? opener : launch).focus({ preventScroll: true });
    }
    launch.addEventListener("click", function () { openDock(launch); });
    panel.addEventListener("keydown", function (event) {
      if (event.key === "Escape") { event.preventDefault(); hideDock(); }
    });
    document.addEventListener("click", function (event) {
      var trigger = event.target.closest && event.target.closest("[data-ask-jaxon]");
      if (trigger) openDock(trigger, trigger.dataset.askJaxon);
    });
    render();
    if (state.open || (location.pathname === "/sessions" && new URL(location.href).searchParams.get("view") === "jaxon")) openDock(launch);
  }

  function closeAll() { openIds().forEach(closeWindow); }

  document.addEventListener("click", function (event) {
    var target = event.target && event.target.closest ? event.target.closest("[data-jaxon-chat]") : null;
    if (!target || event.defaultPrevented) return;
    if (target.matches("a[href]") && (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)) return;
    event.preventDefault();
    open(target.getAttribute("data-jaxon-chat"), {
      agent: target.getAttribute("data-jaxon-chat-agent") || target.getAttribute("data-jaxon-chat-title") || "",
      trigger: target
    });
  });

  function refreshSession(id) {
    if (!id) return;
    if (wins[id]) refresh(wins[id]);
    if (dockConversation && dockConversation.id === id) refresh(dockConversation);
  }
  if (channel) channel.onmessage = function (event) { refreshSession(event.data && event.data.session_id); };
  document.addEventListener("session-queue", function (event) { refreshSession(event.detail); });
  document.addEventListener("console-operation", function (event) {
    if (updatesConversation(event.detail.operation)) refreshSession(event.detail.sessionId);
  });

  function pollAll() {
    for (var id in wins) poll(wins[id]);
    if (dockConversation) poll(dockConversation);
  }
  window.setInterval(pollAll, 1000);
  document.addEventListener("visibilitychange", pollAll);
  // Capture the live frame even if navigation beats the last resize or drag callback.
  window.addEventListener("pagehide", function () {
    openIds().forEach(function (id) { saveFrame(wins[id], true); wins[id].thinking?.setActive(false); });
    dockConversation?.thinking?.setActive(false);
  });

  function notify(operation, id, result) {
    if (channel) channel.postMessage({ session_id: id });
    document.dispatchEvent(new CustomEvent("console-operation", { detail: { operation: operation, sessionId: id, result: result } }));
  }

  function renderQueue(target, id, items, onError) {
    var key = JSON.stringify([id, items]);
    if (target._queueKey === key) return;
    target._queueKey = key;
    target.hidden = !items.length;
    if (!items.length) { target._queuePage = 0; target.replaceChildren(); return; }
    var drawerOpen = target.querySelector(":scope > .session-queue-drawer")?.open === true;
    var expanded = new Set(Array.from(target.querySelectorAll("details[open][data-queue-turn]"), function (node) { return node.dataset.queueTurn; }));
    var pageSize = 3, page = Math.min(target._queuePage || 0, Math.ceil(items.length / pageSize) - 1);
    function act(operation, fields) {
      if (target._queueBusy) return;
      target._queueBusy = true;
      target.querySelectorAll("[data-queue-action]").forEach(function (button) { button.disabled = true; });
      request(operation, Object.assign({ session_id: id, client_request_id: requestId() }, fields))
        .then(function (body) {
          if (body?.ok !== true) throw new Error(body?.error?.code || "CONSOLE_NOT_AVAILABLE");
          notify(operation, id, body.result);
        })
        .catch(function (error) { if (onError) onError(error.message); else toast(errorLine(error.message), true); })
        .finally(function () {
          target._queueBusy = false;
          target.querySelectorAll("[data-queue-action]").forEach(function (button) { button.disabled = false; });
        });
    }
    function paint() {
      target._queuePage = page;
      var rows = h("ul", { class: "session-queue-rows" });
      items.slice(page * pageSize, (page + 1) * pageSize).forEach(function (item) {
        var cancel = h("button", { class: "secondary", text: "Cancel", attrs: { type: "button", "data-queue-action": "cancel" } });
        cancel.disabled = !!target._queueBusy;
        cancel.onclick = function () { act("session_interrupt", { turn_ids: [item.turn_id] }); };
        var preview = h("div", { class: "session-queue-preview", text: (item.preview || "") + (item.truncated ? "…" : "") });
        var full = h("details", { dataset: { queueTurn: item.turn_id } }, [
          h("summary", { text: "Full message" }),
          h("code", { class: "muted", text: item.turn_id }),
          h("div", { class: "session-queue-full", text: item.truncated ? item.full_text : item.preview })
        ]);
        full.open = expanded.has(item.turn_id);
        full.ontoggle = function () { if (full.open) expanded.add(item.turn_id); else expanded.delete(item.turn_id); };
        rows.append(h("li", {}, [h("div", { class: "session-queue-row" }, [
          h("strong", { text: item.position }),
          item.sender ? h("code", { class: "session-queue-sender", text: item.sender }) : null,
          cancel
        ]), preview, full]));
      });
      var steer = h("button", { class: "secondary", text: "Steer", attrs: { type: "button", "data-queue-action": "steer" } });
      steer.disabled = !!target._queueBusy;
      steer.onclick = function () { act("session_send", { delivery: "steer", promote_turn_id: items[0].turn_id }); };
      var body = h("div", { class: "session-queue-body" });
      body.append(h("div", { class: "actions" }, [h("strong", { text: "Queued · " + items.length }), steer]), rows);
      if (items.length > pageSize) {
        var prev = h("button", { class: "secondary", text: "Previous", attrs: { type: "button" } });
        var next = h("button", { class: "secondary", text: "Next", attrs: { type: "button" } });
        prev.disabled = page <= 0; next.disabled = (page + 1) * pageSize >= items.length;
        prev.onclick = function () { page--; paint(); };
        next.onclick = function () { page++; paint(); };
        body.append(h("div", { class: "actions" }, [prev, next]));
      }
      var summary = h("summary", { text: items.length + " queued message" + (items.length === 1 ? "" : "s") });
      var drawer = h("details", { class: "session-queue-drawer" }, [summary, body]);
      drawer.open = drawerOpen;
      drawer.ontoggle = function () { drawerOpen = drawer.open; };
      target.replaceChildren(drawer);
    }
    paint();
  }

  var initialQueue = document.querySelector("[data-session-queue]");
  if (initialQueue) {
    var items = JSON.parse(initialQueue.dataset.items);
    delete initialQueue.dataset.items;
    renderQueue(initialQueue, initialQueue.closest("[data-session-id]").dataset.sessionId, items);
  }
  var detailProjection = document.getElementById("session-turn-projection");
  if (detailProjection) renderTurnProjection(detailProjection, JSON.parse(detailProjection.dataset.projectionState));
  var detailFailure = document.getElementById("session-failure");
  if (detailFailure) renderTurnFailure(detailFailure, JSON.parse(detailFailure.dataset.failureState));
  window.JaxonChat = { open: open, closeAll: closeAll, close: closeWindow, renderQueue: renderQueue, notify: notify,
    renderTurnProjection: renderTurnProjection, renderTurnFailure: renderTurnFailure, paintError: paintError };

  function restoreWindows() {
    try {
      var openStates = [];
      for (var i = 0; i < sessionStorage.length; i++) {
        var key = sessionStorage.key(i);
        if (key && key.indexOf(PREFIX) === 0) {
          var id = key.slice(PREFIX.length), state = readState(id);
          if (state.open) openStates.push({ id: id, state: state });
        }
      }
      openIds().forEach(function (id) { removeWindow(wins[id]); });
      openStates.sort(function (a, b) { return (a.state.usedAt || 0) - (b.state.usedAt || 0); });
      openStates.slice(0, -MAX_WINDOWS).forEach(function (entry) { saveState(entry.id, { open: false }); });
      openStates.slice(-MAX_WINDOWS).forEach(function (entry) {
        lastUsed = Math.max(lastUsed, entry.state.usedAt || 0);
        open(entry.id, { agent: entry.state.agent, restore: true });
      });
    } catch (e) {}
  }

  window.addEventListener("pageshow", function (event) { if (event.persisted) restoreWindows(); });
  restoreWindows();
  mountDock();
})();
`;
