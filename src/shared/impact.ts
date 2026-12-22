import type { NodeKind } from './graph.ts';

/** `doc` means the description changed: the types still fit, but the meaning may not. */
export type SymbolChange = {
  id: string; name: string; kind: NodeKind; file: string; line: number;
  change: 'added' | 'removed' | 'signature' | 'doc' | 'body';
  /** Its signature and description, before and after. */
  before: string; after: string;
};

/** Code that depends on something that changed. `steps` is 1 for a direct use. `edited` is code the same change already touches. */
export type Affected = { id: string; name: string; kind: NodeKind; file: string; line: number; steps: number; via: string; edited: boolean };

/** A prediction from the code graph. It can miss what the compiler cannot follow, so it never decides anything. */
export type Impact = {
  /** The landed commit it was worked out against. */
  target: string;
  changes: SymbolChange[];
  affected: Affected[];
  tests: Affected[];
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
