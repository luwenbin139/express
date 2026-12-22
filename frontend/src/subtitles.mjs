function timestamp(seconds) {
  const ms = Math.round(seconds * 1000);
  const digits = (value, length = 2) => String(Math.floor(value)).padStart(length, '0');
  return (
    digits(ms / 3600000) +
    ':' +
    digits((ms / 60000) % 60) +
    ':' +
    digits((ms / 1000) % 60) +
    ',' +
    digits(ms % 1000, 3)
  );
}

function estimate(text, duration) {
  if (!Number.isFinite(duration) || duration <= 0) return [];
  const lines = text
    .split(/(?<=[。！？!?；])|(?<=\.)\s+|\n/u)
    .flatMap((s) => s.trim().match(/.{1,38}/gu) || []);
  const total = lines.reduce((sum, line) => sum + line.length, 0);
  let offset = 0;
  return lines.map((line) => {
    const start = (duration * offset) / total;
    offset += line.length;
    return { start, end: (duration * offset) / total, text: line };
  });
}

/** @param {string} text @param {{start:number,end:number,text:string}[]} segments @param {number} duration */
export function makeSrt(text, segments, duration) {
  return (segments.length ? segments : estimate(text, duration))
    .map(({ start, end, text }, i) =>
      [i + 1, timestamp(start) + ' --> ' + timestamp(end), text.trim().replace(/\s*\n\s*/g, ' '), ''].join(
        '\n',
      ),
    )
    .join('\n');
}
