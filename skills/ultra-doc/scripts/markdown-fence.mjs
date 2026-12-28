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

export function* markdownLines(lines) {
  let fence = null;
  for (const [index, line] of lines.entries()) {
    const before = fence;
    fence = nextFence(line, fence);
    yield {
      index, line, fenced: Boolean(before || fence),
      unlabeledBackticks: !before && fence?.[0] === '`' && line.trim() === fence,
      closesFence: Boolean(before) && !fence
    };
  }
}
