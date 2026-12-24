/** e.g. "Dec 23, 2026, 9:37 PM MST", in the time zone set by TZ (or the one given). */
export function formatDate(date, timeZone) {
  return date.toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
    timeZone,
  });
}

export function elapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const pad = (n) => String(n).padStart(2, '0');
  return `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
}

export function formatTranscript(lines, startedAt) {
  return lines.map((l) => `[${elapsed(l.at - startedAt)}] ${l.speaker}: ${l.text}`).join('\n');
}

/** Split text into messages, preferring line breaks, then spaces. */
export function splitMessage(text, limit = 1900) {
  const parts = [];
  let rest = text.trim();
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n', limit);
    if (cut < limit / 2) cut = rest.lastIndexOf(' ', limit);
    if (cut < limit / 2) cut = limit;
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}
