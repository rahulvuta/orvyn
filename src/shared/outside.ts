/** A tool server from outside Orvyn, added by the user. Has either a command or a URL. */
export type OutsideServer = {
  id: string;
  /** Part of every tool's name, so agents and approvals show it. */
  name: string;
  command: string;
  args: string[];
  url: string;
  /** The name of one environment variable that holds its key. The value is never stored. Empty if it needs none. */
  key: string;
};

/** `keyMissing` is about the environment Orvyn was started in. */
export type ListedServer = OutsideServer & { keyMissing: boolean };

export type OutsideTool = { name: string; description: string };
