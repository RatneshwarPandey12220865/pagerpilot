import { Fragment, type ReactNode } from "react";

/** Inline: **bold** and `code`. */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**")) return <strong key={i} className="text-ink-100">{part.slice(2, -2)}</strong>;
    if (part.startsWith("`") && part.endsWith("`")) return <code key={i} className="rounded bg-ink-800 px-1 font-mono text-[12px]">{part.slice(1, -1)}</code>;
    return <Fragment key={i}>{part}</Fragment>;
  });
}

/**
 * Small renderer for the postmortem documents the agent writes: headings, lists,
 * tables and paragraphs. Content is rendered as text nodes, never as HTML.
 */
export function Markdown({ source }: { source: string }) {
  const lines = source.split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.startsWith("# ")) out.push(<h1 key={i} className="mb-4 text-xl font-semibold text-ink-100">{inline(line.slice(2))}</h1>);
    else if (line.startsWith("## ")) out.push(<h2 key={i} className="mb-2 mt-6 text-sm font-semibold uppercase tracking-wide text-signal-400">{inline(line.slice(3))}</h2>);
    else if (line.startsWith("- ")) {
      const items: string[] = [];
      while (i < lines.length && lines[i]!.startsWith("- ")) items.push(lines[i++]!.slice(2));
      out.push(
        <ul key={`ul${i}`} className="mb-2 list-disc space-y-1 pl-5 text-sm text-ink-300">
          {items.map((it, j) => (
            <li key={j}>{inline(it)}</li>
          ))}
        </ul>,
      );
      continue;
    } else if (line.startsWith("|")) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.startsWith("|")) {
        const cells = lines[i++]!.split("|").slice(1, -1).map((c) => c.trim());
        if (!cells.every((c) => /^-+$/.test(c))) rows.push(cells);
      }
      const [head, ...body] = rows;
      out.push(
        <table key={`t${i}`} className="mb-2 w-full text-left text-sm">
          <thead className="text-xs uppercase text-ink-400">
            <tr>{head?.map((h, j) => <th key={j} className="border-b border-ink-800 py-1.5 pr-4 font-medium">{h}</th>)}</tr>
          </thead>
          <tbody className="text-ink-300">
            {body.map((r, j) => (
              <tr key={j}>{r.map((c, k) => <td key={k} className="border-b border-ink-800/60 py-1.5 pr-4">{inline(c)}</td>)}</tr>
            ))}
          </tbody>
        </table>,
      );
      continue;
    } else if (line.trim()) out.push(<p key={i} className="mb-2 text-sm leading-relaxed text-ink-300">{inline(line)}</p>);
    i++;
  }
  return <article>{out}</article>;
}
