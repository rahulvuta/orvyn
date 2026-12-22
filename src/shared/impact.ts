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
export type Use = { id: string; how: 'uses' | 'may use' | 'edits'; text: string; file: string; line: number };

/** Who was told about a landed change, and why. */
export type Alert = { agentId: string; reason: string };

/** What others may rely on: everything but the inside of a function. */
export const isContract = (c: SymbolChange) => c.change === 'removed' || c.change === 'signature' || c.change === 'doc';
