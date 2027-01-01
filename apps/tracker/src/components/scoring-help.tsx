import { SCORING_HELP, type EngineSummary } from "@bsc/shared";

/** Pass `engine` as null when a tracker or tournament has no usable engine. */
export function ScoringEngineInfo({ engine, error }: { engine: EngineSummary | null | undefined; error?: string | null }) {
  if (engine === undefined) return null;
  if (!engine) {
    return (
      <p className="text-sm font-semibold text-red-200" role="alert">
        {error ?? "This tracker has no scoring engine, so it can't be used."}
      </p>
    );
  }
  return (
    <p className="text-sm text-muted-foreground">
      <span className="font-medium text-foreground">{engine.name}.</span> {engine.description}
    </p>
  );
}

export function ScoringHelp({ engine, error }: { engine?: EngineSummary | null; error?: string | null }) {
  return (
    <div className="space-y-1.5 pt-1">
      <ScoringEngineInfo engine={engine} error={error} />
      <details className="max-w-xl text-sm">
        <summary className="w-fit cursor-pointer font-medium text-foreground underline underline-offset-2">{SCORING_HELP.title}</summary>
        <ul className="mt-2 list-disc space-y-1 rounded-md border bg-muted/40 py-2 pl-7 pr-3 text-foreground">
          {SCORING_HELP.points.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      </details>
    </div>
  );
}
