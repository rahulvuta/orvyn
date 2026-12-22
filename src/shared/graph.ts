export type NodeKind = 'file' | 'function' | 'class' | 'interface' | 'type' | 'constant' | 'test';

/** `calls` includes `new` and JSX. `uses` reads a value or passes a function on. `tests` is what a test reaches directly.
 * `requests` leads from code that calls a route to the code that answers it, `listens` from code that handles an event to the code that sends it. Both are matched by name, not by the compiler.
 * `by-hand` is one the user added in `.orvyn/links.json`. */
export type EdgeKind = 'imports' | 'calls' | 'uses' | 'uses-type' | 'extends' | 'implements' | 'tests' | 'requests' | 'listens' | 'by-hand';

/** One end of a link that only a shared name makes. `name` is `GET /users/:param` for a route or a request, and the event's name for the others. */
export type Wire = { role: 'route' | 'request' | 'emit' | 'listen'; name: string; /** The node it is in. */ from: string; line: number;
  /** What tells two of the same name apart. For an event, what it is sent or heard on. For a route, where it is written and then each place that mounts it. */
  on?: string[] };

/** Said wherever such a link is listed, since the compiler did not find it. */
export const byName = (kind: EdgeKind | undefined) => (kind === 'requests' ? ' (by route name)' : kind === 'listens' ? ' (by event name)' : kind === 'by-hand' ? ' (added by the user)' : '');

/** `total` for the method `Cart.total`. A route such as `GET /v1.0/x` has no shorter name. */
export const shortName = (name: string) => (/[\s/]/.test(name) ? name : name.split('.').at(-1)!);

export type GraphNode = {
  /** `path` for a file, `path#name` for what it declares. Methods are functions named `Class.method`, and handlers written in place are named by their route, `GET /users/:param`. */
  id: string;
  file: string;
  kind: NodeKind;
  name: string;
  line: number;
  endLine: number;
  signature: string;
  doc: string;
  exported: boolean;
};

export type GraphEdge = {
  from: string;
  /** Null when the compiler could not tell where it leads. `text` then holds the code as written, and the shared name for `requests` and `listens`. */
  to: string | null;
  toFile: string | null;
  kind: EdgeKind;
  text: string;
  file: string;
  line: number;
};

export type GraphStatus = {
  /** `none`: no repository. `unsupported`: no code in it that the graph can read. While `indexing`, an earlier revision may still be readable. */
  state: 'none' | 'indexing' | 'ready' | 'unsupported' | 'failed';
  /** The commit the stored graph describes. Null until there is one. */
  revision: string | null;
  files: number;
  unresolved: number;
  /** What it is reading now, or what went wrong. */
  detail: string;
};

/** One end of an edge, seen from a node. */
export type Link = { direction: 'in' | 'out'; kind: EdgeKind; resolved: boolean; node: GraphNode | null; text: string; file: string; line: number };

/** `declares` lists a file's own nodes. `more` counts links beyond those returned. */
export type NodeDetails = { revision: string; node: GraphNode; links: Link[]; more: number; declares: GraphNode[]; source: string };
/** Which of some files the graph knows, and the other files whose code reaches into them, most ties first. */
export type FileUsers = { known: string[]; users: { file: string; ties: number }[] };
export type Found = { revision: string; nodes: GraphNode[] };

/** A box in the graph view: a folder, a file, a symbol, or a target the compiler could not resolve. */
export type ViewNode = { id: string; kind: NodeKind | 'folder' | 'unresolved'; name: string; path: string; line: number; files: number; unresolved: number };
export type ViewEdge = { from: string; to: string; kinds: EdgeKind[]; count: number };
export type View = { revision: string; nodes: ViewNode[]; edges: ViewEdge[]; total: number };

export type PackItem = {
  kind: NodeKind | 'rule' | 'note';
  name: string;
  file: string;
  line: number;
  endLine: number;
  /** Why it was chosen. */
  reason: string;
  text: string;
  tokens: number;
};

/** What a new agent was given. `left` counts pieces that did not fit. */
export type Pack = { revision: string; budget: number; tokens: number; items: PackItem[]; left: number; text: string };

/** Null pack: the agent started without one, and `problem` says why. */
export type AgentPack = { pack: Pack | null; problem: string; /** Pieces that a landed change made out of date. */ stale?: { name: string; change: number }[] };
