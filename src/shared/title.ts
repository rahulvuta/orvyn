/** Text a program put in the user's place: reminders, reports between agents, what a compacted chat starts with. */
const MACHINE = /^(This session is being continued|The following is the Codex agent history|\[Request interrupted|Caveat: The messages below)/;
const FILLER = /^(ok(ay)?|so|hey|hi|hello|yo|bro|dude|also|al(r|right)|yea+h?|yes|pls|please|now|and|but|um|well|actually|just|go ahead and|let'?s|i'?d like you to|i (want|need) (yo)?u to|can (yo)?u|could (yo)?u|would (yo)?u)(?![\w'-])[\s,:.!-]*/i;

/** What the user themself wrote in a message, or nothing if a program wrote it. */
export function asked(text: string): string {
  if (MACHINE.test(text.trim())) return '';
  const own = text
    .replace(/<([a-z][\w-]*)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/^[\s\S]*^## My request for Codex:/m, '')
    .trim();
  return MACHINE.test(own) || /^<[a-z][\w-]*[ >]/i.test(own) || /^# Files mentioned by the user/.test(own) ? '' : own;
}

/** A short title from what someone typed: its first point, without the small talk. */
export function headline(text: string, max = 64): string {
  let line = asked(text).replace(/@"[^"]*"|https?:\/\/\S+/g, ' ').split('\n').map((l) => l.replace(/^[#>*\s-]+/, '').replace(/\s+/g, ' ').trim()).find(Boolean) ?? '';
  for (let old = ''; old !== line; ) { old = line; line = line.replace(FILLER, ''); }
  line = line.split(/(?<=\w{2})[.!?;](?=\s|$)|,? (?=(and )?also )/)[0].replace(/[\s,:;.]+$/, '');
  if (line.length > max) line = line.slice(0, max + 1).replace(/[\s,]+\S*$/, '') + '…';
  return line && line[0].toUpperCase() + line.slice(1);
}
