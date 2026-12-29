import type { Accent } from "../content";

// A guide is one detailed page per feature area, at /help/<id>/. Text fields
// accept the inline markup in html.ts: **bold**, `code`, [label](href) and
// [[Key]].

export type Block =
  | { type: "p"; text: string }
  // An id makes the heading a link target, like a section id.
  | { type: "h3"; text: string; id?: string }
  | { type: "list"; items: string[] }
  | { type: "steps"; items: string[] }
  | { type: "note"; text: string; tone?: "tip" | "note" }
  | {
      type: "table";
      head: string[];
      rows: string[][];
      // Narrow first column, like a parameter or key name.
      compact?: boolean;
    }
  | {
      type: "figure";
      // A file in public/shots, without the extension.
      shot: string;
      alt: string;
      caption?: string;
      // Shown at this CSS width at most; shots are captured at 2x.
      width?: number;
    }
  | { type: "video"; id: string; caption?: string }
  | { type: "keys"; rows: { keys: string[]; action: string }[] }
  | {
      // The ZVID Capture download button, as the app's Install Capture
      // Plugin dialog shows it: the visitor's platform first.
      type: "installer";
      items: { platform: "macos" | "windows"; label: string; file: string }[];
    };

export type Section = {
  id: string;
  title: string;
  blocks: Block[];
};

export type Guide = {
  id: string;
  title: string;
  accent: Accent;
  summary: string;
  sections: Section[];
};

// A table with a narrow first column, like a key, control or option name.
export function compactTable(head: string[], rows: string[][]): Block {
  return { type: "table", compact: true, head, rows };
}
