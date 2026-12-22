import type { NodeKind } from './graph.ts';

/** `doc` means the description changed: the types still fit, but the meaning may not. */
export type SymbolChange = {
  id: string; name: string; kind: NodeKind; file: string; line: number;
  change: 'added' | 'removed' | 'signature' | 'doc' | 'body';
  /** Its signature and description, before and after. */
  before: string; after: string;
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
  /** Where it uses `via`, in its own file. */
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

/** Who was told about a landed change, and why. */
export type Alert = { agentId: string; reason: string };

/** What others may rely on: everything but the inside of a function. */
export const isContract = (c: SymbolChange) => c.change === 'removed' || c.change === 'signature' || c.change === 'doc';
