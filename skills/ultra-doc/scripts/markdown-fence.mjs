function nextFence(line, fence) {
  const match = line.match(/^ {0,3}(`{3,}|~{3,})/);
  if (!match) return fence;

  const marker = match[1];
  const rest = line.slice(match[0].length);
  if (fence) {
    return marker.startsWith(fence) && /^[ \t]*\r?$/.test(rest) ? null : fence;
  }
  return marker[0] === '`' && rest.includes('`') ? null : marker;
}

function expandTabs(line) {
  if (!line.includes('\t')) return line;
  return line.split('\t').reduce((prefix, part) =>
    prefix + ' '.repeat(4 - prefix.length % 4) + part);
}

export function* markdownLines(lines) {
  let fence = null;
  const indents = [0];
  for (const [index, line] of lines.entries()) {
    const source = expandTabs(index === 0 ? line.replace(/^\uFEFF/, '') : line);
    if (source.trim()) {
      const spaces = source.match(/^ */)[0].length;
      while (spaces < indents[indents.length - 1]) {
        indents.pop();
        fence = null;
      }
    }
    let text = source.slice(indents[indents.length - 1]);
    while (!fence) {
      const item = text.match(/^ {0,3}(?:[-+*]|\d{1,9}[.)]) {1,4}(?=\S)/);
      if (!item) break;
      text = text.slice(item[0].length);
      indents.push(source.length - text.length);
    }
    const before = fence;
    fence = nextFence(text, fence);
    yield {
      index, line, fenced: Boolean(before || fence),
      openingMarker: !before ? fence : null,
      unlabeledBackticks: !before && fence?.[0] === '`' && text.trim() === fence,
      closesFence: Boolean(before) && !fence
    };
  }
}
