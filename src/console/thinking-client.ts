export const THINKING_JS = String.raw`
const thinkingStreams = new Map();
let thinkingSource, thinkingReopen = false;
function updateThinkingSource() {
  if (thinkingReopen) return;
  thinkingReopen = true;
  queueMicrotask(() => {
    thinkingReopen = false;
    thinkingSource?.close();
    thinkingSource = undefined;
    const [first, ...rest] = thinkingStreams.keys();
    if (!first) return;
    const query = new URLSearchParams(rest.map(id => ["also", id]));
    const source = new EventSource("/sessions/" + encodeURIComponent(first) + "/thinking/events" + (rest.length ? "?" + query : ""));
    thinkingSource = source;
    source.onopen = () => {
      if (source !== thinkingSource) return;
      for (const live of thinkingStreams.values()) live.refresh();
    };
    source.addEventListener("session-queue", event => {
      if (source !== thinkingSource) return;
      document.dispatchEvent(new CustomEvent("session-queue", { detail: JSON.parse(event.data) }));
    });
    source.addEventListener("thinking", event => {
      if (source !== thinkingSource) return;
      const frame = JSON.parse(event.data);
      thinkingStreams.get(frame.session_id ?? first)?.onFrame(frame);
    });
  });
}
const thinkingKey = mark => JSON.stringify([mark.turn_id, mark.thinking_block_id]);

function subscribeThinking(id, notify) {
  let live = thinkingStreams.get(id);
  if (!live) {
    const url = "/sessions/" + encodeURIComponent(id) + "/thinking";
    const subscribers = new Set();
    const abort = new AbortController();
    const blocks = new Map();
    let generation, announced, loading = false, needsSnapshot = true, pending = [];
    let lastSeq = 0, retryDelay = 250, retryTimer;
    let fetchedOnce = false;
    const visible = () => generation === announced || announced === undefined ? [...blocks.values()] : [];
    const changed = () => { for (const watch of subscribers) watch(visible()); };
    function drain() {
      let updated = false, gap = false;
      const keep = [];
      const ordered = new Map();
      for (const queued of pending.sort((a, b) => a.event.seq - b.event.seq)) {
        if (queued.generation !== generation) {
          if (queued.generation === announced) keep.push(queued);
          continue;
        }
        const key = thinkingKey(queued.event.block.watermark);
        if (!ordered.has(key)) ordered.set(key, []);
        ordered.get(key).push(queued);
      }
      for (const [key, events] of ordered) {
        events.sort((a, b) => a.event.block.watermark.through_position - b.event.block.watermark.through_position || a.event.seq - b.event.seq);
        for (const queued of events) {
          const {event} = queued;
          const {block} = event;
          const old = blocks.get(key);
          if (event.seq <= lastSeq || old?.finalized) continue;
          const before = old?.watermark.through_position ?? 0;
          const through = block.watermark.through_position;
          if (event.kind === "replace") {
            blocks.set(key, block);
            updated = true;
          } else if (through === before + 1) {
            blocks.set(key, {...block, text:(old?.text ?? "") + block.text});
            updated = true;
          } else if (through > before) {
            gap = true;
            keep.push(queued);
          }
        }
      }
      pending = keep;
      if (updated) changed();
      return gap;
    }
    async function recover() {
      if (loading || abort.signal.aborted) return;
      loading = true;
      clearTimeout(retryTimer);
      try {
        const response = await fetch(url, {cache:"no-store", signal:abort.signal});
        if (!response.ok) throw new Error(String(response.status));
        const frame = await response.json();
        if (abort.signal.aborted) return;
        generation = frame.generation;
        lastSeq = frame.seq;
        needsSnapshot = announced !== undefined && generation !== announced;
        blocks.clear();
        for (const block of frame.blocks) blocks.set(thinkingKey(block.watermark), block);
        const gap = drain();
        needsSnapshot ||= gap;
        if (!needsSnapshot) retryDelay = 250;
        fetchedOnce = true;
        changed();
      } catch {
        if (!abort.signal.aborted) needsSnapshot = true;
      } finally {
        loading = false;
        if (needsSnapshot && !abort.signal.aborted) {
          retryTimer = setTimeout(recover, retryDelay);
          retryDelay = Math.min(5000, retryDelay * 2);
        }
      }
    }
    function onFrame(frame) {
      const previous = announced;
      announced = frame.generation;
      if (previous !== announced && announced !== generation) changed();
      for (const event of frame.events) pending.push({generation:frame.generation,event});
      if (pending.length > 512) { pending = pending.slice(-512); needsSnapshot = true; }
      const rollback = frame.generation === generation && frame.seq >= lastSeq && frame.watermarks?.some(mark => {
        const block = blocks.get(thinkingKey(mark));
        return block && !block.finalized && mark.through_position < block.watermark.through_position;
      });
      if (frame.reset || frame.generation !== generation || rollback) needsSnapshot = true;
      if (loading) return;
      if (needsSnapshot || drain()) void recover();
    }
    live = { subscribers, visible, onFrame, fetched:() => fetchedOnce, refresh:() => { needsSnapshot = true; void recover(); },
      close:() => { clearTimeout(retryTimer); abort.abort(); } };
    thinkingStreams.set(id, live);
    updateThinkingSource();
  }
  live.subscribers.add(notify);
  if (live.fetched()) notify(live.visible());
  live.refresh();
  return () => {
    live.subscribers.delete(notify);
    if (!live.subscribers.size) { live.close(); thinkingStreams.delete(id); updateThinkingSource(); }
  };
}

function makeThinkingView(id, history, target, scroll, onPaint) {
  const key = "jaxon-thinking:" + id;
  const manual = new Map();
  try { for (const pair of JSON.parse(sessionStorage.getItem(key) || "[]")) manual.set(...pair); } catch {}
  let latest = [], detach;
  const hosts = new Map();
  target.hidden = true;
  function save() { try { sessionStorage.setItem(key, JSON.stringify([...manual].slice(-256))); } catch {} }
  function remember(block, open) { manual.set(block.dataset.thinkingKey, open); }
  const root = history.parentElement;
  root.addEventListener("click", event => {
    const summary = event.target.closest("summary");
    const block = summary?.parentElement;
    if (!block?.matches("details[data-thinking-key]")) return;
    remember(block, !block.open);
    save();
    setTimeout(() => onPaint?.(), 0);
  });
  function all() { return root.querySelectorAll("details[data-thinking-key]"); }
  function decorate(container) {
    for (const block of container.querySelectorAll("[data-thinking-key]")) {
      const raw = block.querySelector("[data-thinking-raw]");
      if (raw) raw.replaceWith(el("div", { className:"jaxon-markdown thinking-markdown" }, [renderMarkdown(raw.textContent)]));
      if (block.tagName === "DETAILS") block.open = manual.get(block.dataset.thinkingKey) ?? false;
    }
    return container;
  }
  function paint() {
    const bottom = scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 48;
    const final = new Set([...history.querySelectorAll("[data-thinking-key]")]
      .filter(node => !node.closest("[data-live-thinking-message]")).map(node => node.dataset.thinkingKey));
    const old = new Map([...history.querySelectorAll("[data-live-thinking-message] [data-thinking-key]")]
      .map(node => [node.dataset.thinkingKey, node]));
    const bounds = scroll.getBoundingClientRect();
    const anchor = [...history.children].find(node => node.getBoundingClientRect().bottom > bounds.top);
    const top = anchor?.getBoundingClientRect().top;
    const used = new Set();
    for (const block of latest) {
      const k = thinkingKey(block.watermark);
      if (final.has(k)) continue;
      const { turn_id, thinking_block_id } = block.watermark;
      const parent = thinking_block_id.slice(0, thinking_block_id.lastIndexOf(":"));
      const owner = JSON.stringify([turn_id, parent]);
      let host = hosts.get(owner);
      if (!host) {
        host = el("article", { className: "message" }, [el("header", {}, [el("strong", {text:"Agent"})])]);
        host.dataset.role = "assistant";
        host.dataset.liveThinkingMessage = "true";
        hosts.set(owner, host);
      }
      if (!used.has(owner)) { history.append(host); used.add(owner); }
      let node = old.get(k) ?? [...host.querySelectorAll("[data-thinking-key]")].find(candidate => candidate.dataset.thinkingKey === k);
      old.delete(k);
      const placeholder = block.omitted || block.redacted;
      if (!node || (node.tagName === "DETAILS") === placeholder) {
        const replacement = el(placeholder ? "div" : "details", { className: "tool-result session-thinking" + (placeholder ? " session-thinking-placeholder" : "") });
        replacement.dataset.thinkingKey = k;
        const summary = el(placeholder ? "span" : "summary", {}, [el("span", {className:"tool-heading"}, [el("strong", {text:"Thinking"})]), el("span", {className:"tool-summary"})]);
        replacement.append(summary);
        if (!placeholder) replacement.append(el("div", {className:"tool-detail"}, [el("div", {className:"jaxon-markdown thinking-markdown"})]));
        if (node) node.replaceWith(replacement); else host.append(replacement);
        node = replacement;
      }
      node.dataset.watermark = JSON.stringify(block.watermark);
      node.dataset.finalized = String(block.finalized);
      if (node.tagName === "DETAILS") node.open = manual.get(k) ?? !block.finalized;
      const count = block.chars.toLocaleString("en-US") + (block.chars === 1 ? " char" : " chars");
      node.querySelector(".tool-summary").textContent = block.redacted ? "· redacted by provider" : block.omitted ? "· omitted (" + count + ")" : "· " + count + (block.truncated ? " · truncated" : "");
      const body = node.querySelector(".thinking-markdown");
      if (body && body._source !== block.text) { body._source = block.text; body.replaceChildren(renderMarkdown(block.text)); }
    }
    for (const node of old.values()) node.remove();
    for (const [owner, host] of hosts) {
      if (!used.has(owner)) { host.remove(); hosts.delete(owner); }
    }
    if (bottom) scroll.scrollTop = scroll.scrollHeight;
    else if (anchor?.isConnected) scroll.scrollTop += anchor.getBoundingClientRect().top - top;
    onPaint?.();
  }
  return {
    decorate, paint, all,
    setActive(active) {
      if (active && !detach) detach = subscribeThinking(id, blocks => { latest = blocks; paint(); });
      else if (!active && detach) {
        detach(); detach = undefined;
        latest = [];
        for (const host of hosts.values()) host.remove();
        hosts.clear();
      }
    },
    toggleAll(open) { for (const block of all()) { remember(block, open); block.open = open; } save(); },
  };
}
`;
