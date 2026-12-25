import type { EdgeKind, NodeKind } from './graph.ts';

/** `doc` means the description changed: the types still fit, but the meaning may not. */
export type SymbolChange = {
  id: string; name: string; kind: NodeKind; file: string; line: number;
  change: 'added' | 'removed' | 'signature' | 'doc' | 'body';
  /** Its signature and description, before and after. */
  before: string; after: string;
  /** Its first and last line in each version. Missing for a side it is not in. */
  oldLines?: [number, number]; newLines?: [number, number];
  /** How many places that the change does not edit use it directly, tests included. All three are missing in predictions stored by an earlier version. */
  used?: number;
};

/**
 * `break`: it directly uses something removed or whose signature changed, so it may not work at all.
 * `behavior`: it still fits, but what it relies on may act or mean something else.
 */
export type Risk = 'break' | 'behavior';

/** Code that depends on something that changed. `steps` is 1 for a direct use. `edited` is code the same change already touches. */
export type Affected = {
  id: string; name: string; kind: NodeKind; file: string; line: number; steps: number; via: string; edited: boolean;
  /** Missing in predictions stored by an earlier version. */
  risk?: Risk;
  /** Set if the way to it goes over a link that only a shared name makes. */
  link?: EdgeKind;
  /** Where it uses `via`, in its own file. Only for a direct use. */
  usedAt?: number;
  /** A test file that ran `via` in the last check that passed, though the compiler sees no link. */
  ran?: boolean;
  /** It landed, or landed differently, since the change was started, so whoever made the change may not know it. */
  arrived?: boolean;
};

/** A type error that the change causes. `id` is the code it is in. */
export type Break = { id: string; file: string; line: number; message: string };

/** A prediction from the code graph. It can miss what the compiler cannot follow, so it never decides anything. */
export type Impact = {
  /** The landed commit it was worked out against. */
  target: string;
  changes: SymbolChange[];
  affected: Affected[];
  tests: Affected[];
  /** What the compiler rejects with this change and accepted before. Missing when it was not checked. */
  breaks?: Break[];
  /** Calls the compiler could not follow that have the name of something that changed. */
  uncertain: { text: string; file: string; line: number }[];
  /** What landed since this change was started and is used by its own code. */
  relies: { changes: SymbolChange[]; affected: Affected[] };
  /** Why there is no prediction. */
  problem: string;
};

/** An agent's own edit that touches the symbol `id`. `may use`: the compiler cannot follow `text`, but the name fits. */
export type Use = { id: string; how: 'uses' | 'may use' | 'edits'; text: string; file: string; line: number; /** Set if only a shared name makes the link. */ link?: EdgeKind };

/**
 * Where the unlanded work of two agents meets. `edit`: both change the symbol `id`. `lines`: Git cannot join their edits of the file `id`.
 * `uses`: edits of the first use what the second changes for others. `at` is where each of them does it.
 */
export type Overlap = { agents: [string, string]; how: 'edit' | 'lines' | 'uses'; id: string; name: string; at: [string, string]; change?: SymbolChange['change'] };

/** What overlaps and why, for the user and for both agents. */
export function overlapText({ agents, how, name, at: [a, b], change }: Overlap, nameOf: (id: string) => string) {
  const [one, two] = agents.map(nameOf);
  if (how === 'lines') return `${one} and ${two} edit the same part of ${a}`;
  if (how === 'edit') return `${one} and ${two} both change ${name} (${a}${a === b ? '' : ` and ${b}`})`;
  return `${one} uses ${name} at ${a}, and ${two} ${change === 'removed' ? 'removes it' : `changes its ${change === 'doc' ? 'description' : 'signature'}`} at ${b}`;
}

/** What came out when the unlanded work of two agents was combined and tested, before either handed in. It decides nothing. */
export type Preview = {
  agents: [string, string];            // sorted
  state: 'waiting' | 'passes' | 'breaks' | 'conflicts' | 'none';
  /** It is being tested right now; `state` is then still the last verdict. */
  testing: boolean;
  /** `breaks`: names of the failing tests. `conflicts`: files. */
  names: string[];
  /** Why there is no verdict (`none`), in a sentence for the user. */
  why: string;
};

/** The verdict for the user. Empty while there is nothing to say yet. */
export function previewText({ agents, state, testing, names, why }: Preview, nameOf: (id: string) => string) {
  const [one, two] = agents.map(nameOf), list = `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`;
  if (state === 'passes') return `Together, the work of ${one} and ${two} passes the tests that cover it`;
  if (state === 'breaks') return `Together, the work of ${one} and ${two} fails ${names.length === 1 ? 'this test' : 'these tests'}: ${list}`;
  if (state === 'conflicts') return `The work of ${one} and ${two} conflicts in ${list}`;
  if (state === 'none') return `The work of ${one} and ${two} together has no verdict. ${why}`;
  return testing ? `Testing the work of ${one} and ${two} together` : '';
}

/**
 * What the code of one agent needs from a symbol that another is changing, as one tiny test the first wrote.
 * `broken`: it passes on the landed code and fails with the other's work. `discarded`: it cannot be used. It decides nothing.
 */
export type Assumption = {
  /** The agent that relies and the one that changes. */
  by: string; of: string;
  /** The symbol. */
  id: string; name: string;
  state: 'waiting' | 'holds' | 'broken' | 'discarded' | 'none';
  /** It is being tested right now; `state` is then still the last verdict. */
  testing: boolean;
  /** `broken`: names of the failing tests, or the test file if the runner cannot name them. */
  names: string[];
  /** Why it is `discarded` or has no verdict, in a sentence for the user. */
  why: string;
  path: string;
  test: string;
};

/** The verdict for the user. Empty while there is nothing to say yet. */
export function assumptionText({ by, of, name, state, testing, names, why }: Assumption, nameOf: (id: string) => string) {
  const [one, two] = [nameOf(by), nameOf(of)];
  if (state === 'broken') return `${one} expects something of ${name} that ${two} changes: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`;
  if (state === 'holds') return `What ${one} expects of ${name} still holds with the work of ${two}`;
  if (state === 'discarded') return `What ${one} expects of ${name} cannot be tested. ${why}`;
  if (state === 'none') return `What ${one} expects of ${name} has no verdict. ${why}`;
  return testing ? `Testing what ${one} expects of ${name} with the work of ${two}` : '';
}

/** Who was told about a landed change, and why. */
export type Alert = { agentId: string; reason: string };

/** What others may rely on: everything but the inside of a function. */
export const isContract = (c: SymbolChange) => c.change === 'removed' || c.change === 'signature' || c.change === 'doc';
