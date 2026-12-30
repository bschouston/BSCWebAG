"use client";

import { useMemo, useState, type ReactNode } from "react";
import { ChevronDown, Trophy } from "lucide-react";
import {
  formatArchiveDates,
  formatArchiveValue,
  type ArchiveColumn,
  type ArchivePlayer,
  type TournamentArchive,
} from "@bsc/shared/archive";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export type ArchiveTab = "overview" | "standings" | "bracket" | "matches" | "teams" | "leaderboard" | "fantasy";

const ACCENT = "text-[#8a6d00] dark:text-[#ffd700]";
const TH = "px-3 py-2 font-medium whitespace-nowrap";
const TD = "px-3 py-2 whitespace-nowrap";
const SELECTED = "bg-[#1a3556] text-white hover:bg-[#1a3556] dark:bg-[#ffd700] dark:text-[#122540] dark:hover:bg-[#ffd700]";

function Swatch({ color }: { color?: string | null }) {
  if (!color) return null;
  return <span aria-hidden className="mr-2 inline-block h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-foreground/20" style={{ backgroundColor: color }} />;
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-md border px-4 py-8 text-center text-sm text-muted-foreground">{children}</p>;
}

function Table({ head, children }: { head: ReactNode; children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-md border bg-card text-card-foreground">
      <table className="w-full text-sm">
        <thead className="border-b text-left text-muted-foreground"><tr>{head}</tr></thead>
        <tbody className="[&>tr:not(:last-child)]:border-b">{children}</tbody>
      </table>
    </div>
  );
}

function ColumnHead({ c }: { c: ArchiveColumn }) {
  return <th className={`${TH} text-center`} title={c.description}><Swatch color={c.color} />{c.label}</th>;
}

function Picker({ options, value, onChange }: { options: { id: string; label: string }[]; value: string; onChange: (id: string) => void }) {
  if (options.length < 2) return null;
  return (
    <div className="mb-3 flex flex-wrap gap-1.5">
      {options.map((o) => (
        <Button key={o.id} size="sm" variant={o.id === value ? "default" : "outline"} aria-pressed={o.id === value}
          className={o.id === value ? SELECTED : undefined} onClick={() => onChange(o.id)}>
          {o.label}
        </Button>
      ))}
    </div>
  );
}

export function ArchiveViewer({ archive, initialTab = "overview", badge }: { archive: TournamentArchive; initialTab?: ArchiveTab; badge?: ReactNode }) {
  const a = archive;
  const colors = useMemo(() => new Map(a.teams.map((t) => [t.id, t.color])), [a.teams]);
  const tabs: { id: ArchiveTab; label: string; show: boolean }[] = [
    { id: "overview", label: "Overview", show: true },
    { id: "standings", label: "Standings", show: true },
    { id: "bracket", label: "Bracket", show: !!a.bracket },
    { id: "matches", label: "Matches", show: true },
    { id: "teams", label: "Teams", show: true },
    { id: "leaderboard", label: "Leaderboard", show: true },
    { id: "fantasy", label: "Fantasy", show: a.fantasy.length > 0 },
  ];
  const visible = tabs.filter((t) => t.show);
  const [tab, setTab] = useState<string>(visible.some((t) => t.id === initialTab) ? initialTab : "overview");
  const subtitle = [a.sport, formatArchiveDates(a.startDate, a.endDate, a.timeZone)].filter(Boolean).join(" · ");

  return (
    <div className="min-w-0 space-y-5 text-foreground">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-bold tracking-tight md:text-3xl">{a.title}</h1>
          {badge}
        </div>
        {subtitle ? <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p> : null}
      </div>
      <Tabs value={tab} onValueChange={setTab} className="gap-4">
        <TabsList className="flex flex-wrap justify-start group-data-[orientation=horizontal]/tabs:h-auto">
          {visible.map((t) => <TabsTrigger key={t.id} value={t.id} className="flex-none px-3">{t.label}</TabsTrigger>)}
        </TabsList>
        <TabsContent value="overview"><Overview a={a} /></TabsContent>
        <TabsContent value="standings"><Standings a={a} colors={colors} /></TabsContent>
        <TabsContent value="bracket"><Bracket a={a} colors={colors} /></TabsContent>
        <TabsContent value="matches"><Matches a={a} colors={colors} /></TabsContent>
        <TabsContent value="teams"><Teams a={a} /></TabsContent>
        <TabsContent value="leaderboard"><Leaderboard a={a} colors={colors} /></TabsContent>
        <TabsContent value="fantasy">
          <Table head={<><th className={TH}>#</th><th className={TH}>Team</th><th className={TH}>Owner</th><th className={`${TH} text-right`}>Points</th></>}>
            {a.fantasy.map((f) => (
              <tr key={f.id}>
                <td className={`${TD} tabular-nums text-muted-foreground`}>{f.rank}</td>
                <td className={`${TD} font-medium`}>{f.teamName}</td>
                <td className={TD}>{f.ownerName}</td>
                <td className={`${TD} text-right font-semibold tabular-nums`}>{f.points}</td>
              </tr>
            ))}
          </Table>
        </TabsContent>
      </Tabs>
    </div>
  );
}

type Colors = Map<string, string | null>;

function Overview({ a }: { a: TournamentArchive }) {
  const groups = [...new Set(a.settings.map((s) => s.group))];
  const stats = [["Teams", a.teams.length], ["Players", a.players.length], ["Matches", a.matches.length]] as const;
  const leaders = a.leaderboard.rows.slice(0, 5);
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="border-t-4 border-t-[#c9a227] sm:col-span-2 lg:col-span-1">
          <CardContent className="space-y-1">
            <p className={`flex items-center gap-1.5 text-sm font-semibold ${ACCENT}`}><Trophy className="h-4 w-4" />Champion</p>
            <p className="text-xl font-bold text-[#1a3556] dark:text-white">{a.champion?.teamName ?? "Not recorded"}</p>
            {a.champion?.runnerUpName ? <p className="text-sm text-muted-foreground">Runner-up: {a.champion.runnerUpName}</p> : null}
          </CardContent>
        </Card>
        <div className="grid grid-cols-3 gap-2 sm:col-span-2 sm:gap-4 lg:col-span-3">
          {stats.map(([label, n]) => (
            <Card key={label} className="border-t-4 border-t-[#c9a227]">
              <CardContent className="space-y-1 px-3 sm:px-6">
                <p className={`text-sm font-semibold ${ACCENT}`}>{label}</p>
                <p className="text-2xl font-bold tabular-nums text-[#1a3556] dark:text-white">{n}</p>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>
      {a.notes ? (
        <Card><CardHeader><CardTitle>Notes</CardTitle></CardHeader><CardContent><p className="whitespace-pre-wrap text-sm">{a.notes}</p></CardContent></Card>
      ) : null}
      {leaders.length ? (
        <Card>
          <CardHeader><CardTitle>Top players</CardTitle><CardDescription>{a.labels.leaderboardPoints}</CardDescription></CardHeader>
          <CardContent>
            <ol className="space-y-2 text-sm">
              {leaders.map((r) => (
                <li key={r.playerId} className="flex items-baseline gap-3">
                  <span className="w-5 tabular-nums text-muted-foreground">{r.rank}</span>
                  <span className="min-w-0 flex-1"><span className="font-medium">{r.name}</span>{r.teamName ? <span className="text-muted-foreground"> · {r.teamName}</span> : null}</span>
                  <span className="font-semibold tabular-nums">{r.points}</span>
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>
      ) : null}
      {groups.length ? (
        <details className="rounded-lg border bg-card p-4 text-card-foreground">
          <summary className="cursor-pointer text-sm font-semibold">Rules and settings used</summary>
          <div className="mt-4 grid gap-6 md:grid-cols-2">
            {groups.map((g) => (
              <div key={g}>
                <h3 className="mb-2 text-sm font-semibold">{g}</h3>
                <dl className="space-y-1 text-sm">
                  {a.settings.filter((s) => s.group === g).map((s, i) => (
                    <div key={i} className="flex justify-between gap-4"><dt className="text-muted-foreground">{s.label}</dt><dd className="text-right">{s.value}</dd></div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
        </details>
      ) : null}
    </div>
  );
}

function Standings({ a, colors }: { a: TournamentArchive; colors: Colors }) {
  const [id, setId] = useState(a.standings.tables[0]?.id ?? "");
  const t = a.standings.tables.find((x) => x.id === id);
  if (!t) return <Empty>No standings were recorded.</Empty>;
  return (
    <>
      <Picker options={a.standings.tables.map((x) => ({ id: x.id, label: x.title }))} value={id} onChange={setId} />
      <Table head={<><th className={TH}>#</th><th className={TH}>Team</th>{a.standings.columns.map((c) => <ColumnHead key={c.key} c={c} />)}</>}>
        {t.rows.map((r) => (
          <tr key={r.teamId}>
            <td className={`${TD} tabular-nums text-muted-foreground`}>{r.rank}</td>
            <td className={`${TD} font-medium`}><Swatch color={colors.get(r.teamId)} />{r.teamName}</td>
            {a.standings.columns.map((c) => <td key={c.key} className={`${TD} text-center tabular-nums ${c.emphasis ? "font-semibold" : ""}`}>{formatArchiveValue(r.values[c.key], c)}</td>)}
          </tr>
        ))}
      </Table>
    </>
  );
}

function Bracket({ a, colors }: { a: TournamentArchive; colors: Colors }) {
  if (!a.bracket) return null;
  const sections = [...new Set(a.bracket.rounds.map((r) => r.section))];
  return (
    <div className="space-y-6">
      {sections.map((s) => (
        <section key={s}>
          <h2 className="mb-2 font-semibold">{s}</h2>
          <div className="flex gap-4 overflow-x-auto pb-3">
            {a.bracket!.rounds.filter((r) => r.section === s).map((r) => (
              <div key={r.id} className="flex w-60 shrink-0 flex-col">
                <h3 className="mb-2 text-sm font-medium text-muted-foreground">{r.title}</h3>
                <div className="flex flex-1 flex-col justify-around gap-3">
                  {r.matches.map((m) => (
                    <div key={m.id} className="overflow-hidden rounded-md border bg-card text-sm text-card-foreground">
                      {m.slots.map((slot, i) => (
                        <div key={i} className={`flex items-center gap-2 px-3 py-1.5 ${i ? "border-t" : ""} ${slot.winner ? "bg-muted font-semibold" : ""}`}>
                          {slot.seed ? <span className="w-5 text-xs tabular-nums text-muted-foreground">{slot.seed}</span> : null}
                          <span className="min-w-0 flex-1 truncate"><Swatch color={slot.teamId ? colors.get(slot.teamId) : null} />{slot.label}</span>
                          <span className="tabular-nums">{slot.score ?? ""}</span>
                        </div>
                      ))}
                      {m.detail ? <p className="border-t px-3 py-1 text-xs text-muted-foreground">{m.detail}</p> : null}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function Matches({ a, colors }: { a: TournamentArchive; colors: Colors }) {
  const [stage, setStage] = useState("all");
  const [team, setTeam] = useState("");
  if (!a.matches.length) return <Empty>No matches were recorded.</Empty>;
  const stages = [...new Set(a.matches.map((m) => m.stage))];
  const shown = a.matches.filter((m) => (stage === "all" || m.stage === stage) && (!team || m.teamAId === team || m.teamBId === team));
  const when = (iso: string | null) =>
    iso ? new Date(iso).toLocaleString("en-US", { timeZone: a.timeZone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <select aria-label="Filter by stage" className="h-9 rounded-md border bg-background px-2 text-sm text-foreground" value={stage} onChange={(e) => setStage(e.target.value)}>
          <option value="all">All stages</option>
          {stages.map((s) => <option key={s}>{s}</option>)}
        </select>
        <select aria-label="Filter by team" className="h-9 rounded-md border bg-background px-2 text-sm text-foreground" value={team} onChange={(e) => setTeam(e.target.value)}>
          <option value="">All teams</option>
          {a.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </div>
      {!shown.length ? <Empty>No matches fit these filters.</Empty> : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {shown.map((m) => (
            <div key={m.id} className="rounded-lg border bg-card p-3 text-sm text-card-foreground">
              <div className="mb-2 flex flex-wrap justify-between gap-1 text-xs text-muted-foreground">
                <span>{[m.stage, m.group].filter(Boolean).join(" · ")}</span>
                <span>{[when(m.scheduledAt), m.location].filter(Boolean).join(" · ")}</span>
              </div>
              {([[m.teamAId, m.teamAName, m.scoreA], [m.teamBId, m.teamBName, m.scoreB]] as const).map(([id, name, score], i) => (
                <div key={i} className={`flex justify-between gap-2 py-0.5 ${id && id === m.winnerTeamId ? "font-semibold" : ""}`}>
                  <span className="truncate"><Swatch color={id ? colors.get(id) : null} />{name}</span>
                  <span className="tabular-nums">{score}</span>
                </div>
              ))}
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                {!m.completed ? <Badge variant="outline">{m.status}</Badge> : null}
                {m.periods.map((p) => <span key={p.label} className="tabular-nums">{p.label}: {p.a}–{p.b}</span>)}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function PlayerRow({ p }: { p: ArchivePlayer }) {
  const facts = [p.age != null ? `Age ${p.age}` : null, p.height].filter(Boolean).join(" · ");
  const details = [...p.skills.map((s) => ({ label: s.label, value: String(s.rating) })), ...p.extra];
  const head = (
    <span className="flex flex-1 items-baseline gap-2">
      <span className="w-6 tabular-nums text-muted-foreground">{p.number ?? ""}</span>
      <span className="flex-1 font-medium">{p.name}</span>
      <span className="text-xs text-muted-foreground">{facts}</span>
    </span>
  );
  if (!details.length) return <li className="flex py-2 text-sm">{head}</li>;
  return (
    <li className="text-sm">
      <details className="group">
        <summary className="flex cursor-pointer list-none items-center gap-2 py-2 hover:bg-muted/50 [&::-webkit-details-marker]:hidden" title="Show details">
          {head}
          <ChevronDown aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
        </summary>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 pb-3 pl-8 text-xs">
          {details.map((d, i) => <div key={i} className="flex justify-between gap-2"><dt className="text-muted-foreground">{d.label}</dt><dd className="text-right">{d.value}</dd></div>)}
        </dl>
      </details>
    </li>
  );
}

function Teams({ a }: { a: TournamentArchive }) {
  if (!a.teams.length && !a.players.length) return <Empty>No teams were recorded.</Empty>;
  const ids = new Set(a.teams.map((t) => t.id));
  const groups = a.teams.map((t) => ({
    id: t.id, name: t.name, color: t.color,
    division: a.divisions.find((d) => d.id === t.divisionId)?.name,
    players: a.players.filter((p) => p.teamId === t.id),
  }));
  const rest = a.players.filter((p) => !p.teamId || !ids.has(p.teamId));
  if (rest.length) groups.push({ id: "none", name: "No team", color: null, division: undefined, players: rest });
  return (
    <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
      {groups.map((g) => (
        <Card key={g.id} className="gap-3">
          <CardHeader>
            <CardTitle><Swatch color={g.color} />{g.name}</CardTitle>
            <CardDescription>{[g.division, `${g.players.length} ${g.players.length === 1 ? "player" : "players"}`].filter(Boolean).join(" · ")}</CardDescription>
          </CardHeader>
          <CardContent><ul className="divide-y">{g.players.map((p) => <PlayerRow key={p.id} p={p} />)}</ul></CardContent>
        </Card>
      ))}
    </div>
  );
}

function Leaderboard({ a, colors }: { a: TournamentArchive; colors: Colors }) {
  const [q, setQ] = useState("");
  const { columns, rows } = a.leaderboard;
  if (!rows.length) return <Empty>No player stats were recorded.</Empty>;
  const needle = q.trim().toLowerCase();
  const shown = needle ? rows.filter((r) => `${r.name} ${r.teamName ?? ""}`.toLowerCase().includes(needle)) : rows;
  return (
    <div className="space-y-3">
      <Input className="max-w-xs" placeholder="Search player or team" aria-label="Search player or team" value={q} onChange={(e) => setQ(e.target.value)} />
      {!shown.length ? <Empty>No players match your search.</Empty> : (
        <Table head={<><th className={TH}>#</th><th className={TH}>Player</th><th className={`${TH} text-center`}>{a.labels.leaderboardPoints}</th><th className={TH}>Team</th>{columns.map((c) => <ColumnHead key={c.key} c={c} />)}</>}>
          {shown.map((r) => (
            <tr key={r.playerId}>
              <td className={`${TD} tabular-nums text-muted-foreground`}>{r.rank}</td>
              <td className={`${TD} font-medium`}>{r.name}</td>
              <td className={`${TD} text-center font-bold tabular-nums`}>{r.points}</td>
              <td className={`${TD} text-muted-foreground`}><Swatch color={r.teamId ? colors.get(r.teamId) : null} />{r.teamName ?? "—"}</td>
              {columns.map((c) => <td key={c.key} className={`${TD} text-center tabular-nums`}>{formatArchiveValue(r.values[c.key], c)}</td>)}
            </tr>
          ))}
        </Table>
      )}
    </div>
  );
}
