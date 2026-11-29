function balanced(text: string): string | null {
  const curly = text.indexOf('{'), square = text.indexOf('[');
  const pair = square >= 0 && (curly < 0 || square < curly) ? ['[', ']'] : ['{', '}'];
  for (const [open, close] of [pair]) {
    const start = text.indexOf(open);
    if (start < 0) continue;
    let depth = 0, quoted = false, escaped = false;
    for (let i = start; i < text.length; i++) {
      const char = text[i]!;
      if (escaped) { escaped = false; continue; }
      if (char === '\\') { escaped = true; continue; }
      if (char === '"') { quoted = !quoted; continue; }
      if (quoted) continue;
      if (char === open) depth++;
      if (char === close && --depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

export function parseJsonCandidates(text: string): any[] {
  const candidates = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/gi)].map((match) => match[1]!.trim());
  candidates.push(text.replace(/^\uFEFF/, '').trim());
  const values: any[] = [];
  for (const candidate of candidates) {
    try { values.push(JSON.parse(candidate)); continue; } catch {}
    const lines = candidate.split(/\r?\n/).flatMap((line) => {
      if (!line.trim()) return [];
      try { return [JSON.parse(line)]; } catch { return []; }
    });
    const inner = balanced(candidate);
    if (lines.length > 1) { values.push(lines); continue; }
    if (inner) { try { values.push(JSON.parse(inner)); } catch {} }
    if (lines.length) values.push(lines);
  }
  return values;
}
