import { diffLines } from "diff";

/** Differenze riga per riga; le parti invariate lunghe mostrano solo il contesto. */
export function Diff({ before, after }: { before: string | null; after: string | null }) {
  const parts = diffLines(before ?? "", after ?? "");
  return (
    <pre className="diff">
      {parts.map((p, i) => {
        const cls = p.added ? "diff-add" : p.removed ? "diff-del" : "diff-same";
        const sign = p.added ? "+" : p.removed ? "-" : " ";
        const lines = p.value.replace(/\n$/, "").split("\n");
        const shown = !p.added && !p.removed && lines.length > 8
          ? [...lines.slice(0, 3), `… ${lines.length - 6} righe invariate …`, ...lines.slice(-3)]
          : lines;
        return shown.map((line, j) => (
          <div key={`${i}-${j}`} className={cls}>
            {sign} {line}
          </div>
        ));
      })}
    </pre>
  );
}
