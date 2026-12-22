/** `git diff` text as files with numbered lines. */
export type DiffLine = { kind: '+' | '-' | ' ' | '@' | 'note'; old: number | null; new: number | null; text: string };
export type DiffFile = { path: string; added: number; removed: number; lines: DiffLine[] };

export function parseDiff(diff: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | undefined;
  // How many lines the current hunk still holds on each side. A removed "-- comment" must not read as a header.
  let before = 0, after = 0, a = 0, b = 0;
  for (const line of diff.replace(/\n$/, '').split('\n')) {
    const inside = before > 0 || after > 0;
    if (line.startsWith('diff --git ')) {
      before = after = 0;
      file = { path: line.slice(line.indexOf(' b/') + 3), added: 0, removed: 0, lines: [] };
      files.push(file);
      continue;
    }
    if (!line && !inside && !file) continue;
    if (!file) files.push((file = { path: 'Changes', added: 0, removed: 0, lines: [] }));
    const hunk = !inside && /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)/.exec(line);
    if (hunk) {
      a = +hunk[1];
      before = +(hunk[2] ?? 1);
      b = +hunk[3];
      after = +(hunk[4] ?? 1);
      file.lines.push({ kind: '@', old: null, new: null, text: hunk[5].trim() });
    } else if (inside && line[0] !== '\\') {
      const kind = line[0] === '+' || line[0] === '-' ? line[0] : ' ';
      file.lines.push({ kind, old: kind === '+' ? null : a, new: kind === '-' ? null : b, text: line.slice(1) });
      if (kind !== '+') (a++, before--);
      if (kind !== '-') (b++, after--);
      if (kind === '+') file.added++;
      if (kind === '-') file.removed++;
    } else if (!/^(index |--- |\+\+\+ )/.test(line)) {
      file.lines.push({ kind: 'note', old: null, new: null, text: line });
    }
  }
  return files;
}
