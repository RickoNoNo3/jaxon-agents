export const CONVERSATION_HISTORY_JS = String.raw`
const conversationHistory = (list, cursor = null, before = null) => {
  let generation = 0;
  const ticket = () => ({ generation, cursor, before });
  const current = request => request.generation === generation;
  const pageCurrent = request => current(request) && request.before === before;
  function merge(content, prepend) {
    // Deltas and older pages can complete in either order. Entry IDs are stable
    // on a branch; keep the existing node (and its local expansion state).
    const known = new Set(Array.from(list.children, node => node.dataset.entryId).filter(Boolean));
    for (const node of Array.from(content.children)) {
      const id = node.dataset.entryId;
      if (!id) continue;
      if (known.has(id)) node.remove();
      else known.add(id);
    }
    if (prepend) list.prepend(content);
    else list.append(content);
  }
  return {
    ticket, current, pageCurrent,
    beginReset() { generation++; cursor = null; },
    replace(read, content, anchor) {
      generation++;
      cursor = read.cursor || null;
      before = anchor || read.history_before || null;
      list.replaceChildren(content);
    },
    append(read, content) {
      cursor = read.cursor || cursor;
      if (content) merge(content, false);
    },
    prepend(page, content) {
      before = page.before || null;
      merge(content, true);
    }
  };
};

const updatesConversation = operation =>
  ["session_send", "session_reply", "session_interrupt", "ask_jaxon"].includes(operation);
`;
