const paths = {
  spark: '<path fill="currentColor" stroke="none" d="M12 2c1.2 6.3 3.7 8.8 10 10-6.3 1.2-8.8 3.7-10 10C10.8 15.7 8.3 13.2 2 12c6.3-1.2 8.8-3.7 10-10Z"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="m10 3-.6 2.4-2 .9L5 5.6l-2 3.5 1.8 1.7v2.4L3 14.9l2 3.5 2.4-.7 2 .9.6 2.4h4l.6-2.4 2-.9 2.4.7 2-3.5-1.8-1.7v-2.4L21 9.1l-2-3.5-2.4.7-2-.9L14 3z"/>',
  cue: '<path d="m13 2-8 11h6l-1 9 9-11h-6l1-9Z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  external: '<path d="M13 5h6v6m0-6-8 8m5 0v5H6V8h5"/>',
  chat: '<path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H4l1.7-3.8A7.5 7.5 0 1 1 20 11.5Z"/><path d="M9 11.5h7"/>',
  minimize: '<path d="M6 12h12"/>',
  restore: '<path d="m7 14.5 5-5 5 5"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
} as const;

export function consoleIcon(name: keyof typeof paths): string {
  return `<svg class="ui-icon" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paths[name]}</svg>`;
}
