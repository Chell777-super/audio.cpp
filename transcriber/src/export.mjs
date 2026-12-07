export function timecode(seconds, separator = ',') {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const pad = (value, width = 2) => String(value).padStart(width, '0');
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}${separator}${pad(ms % 1000, 3)}`;
}

export const formats = {
  txt: { mime: 'text/plain', encode: rows => rows.map(row => row.text).join('\n\n') + '\n' },
  srt: { mime: 'application/x-subrip', encode: rows => rows.map((row, i) =>
    `${i + 1}\n${timecode(row.start)} --> ${timecode(row.end)}\n${row.text}\n`).join('\n') },
  vtt: { mime: 'text/vtt', encode: rows => 'WEBVTT\n\n' + rows.map(row =>
    `${timecode(row.start, '.')} --> ${timecode(row.end, '.')}\n${row.text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}\n`).join('\n') },
  csv: { mime: 'text/csv', encode: rows => '\ufeff№,Начало,Конец,Текст\r\n' + rows.map((row, i) => {
    const text = /^\s*[=+\-@]/.test(row.text) ? "'" + row.text : row.text;
    return `${i + 1},"${timecode(row.start)}","${timecode(row.end)}","${text.replaceAll('"', '""')}"`;
  }).join('\r\n') + '\r\n' },
  json: { mime: 'application/json', encode: (rows, project) => JSON.stringify({
    source: project.name, duration: project.duration, ...project.recognition, segments: rows
  }, null, 2) + '\n' }
};
