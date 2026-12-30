import type { Book } from "./store";
import { blank, fragmentCount, reviewVersion } from "./model";

// Only call after authentication. Serialize a single day, never the entire book.
export function journalView(b: Book, now: number) {
  const sync = (d: string) => {
    const events = (b.days[d]?.events || []).filter(
      (e: any) => e.actor && e.actor !== "owner",
    );
    const pending = b.media.filter(
      (m) =>
        m.journal_date === d &&
        !m.ready &&
        !m.alias &&
        m.expires < now &&
        !b.media.some(
          (x) => x.ready && x.sha256 === m.sha256 && x.dates.includes(d),
        ),
    ).length;
    return {
      count: fragmentCount(events),
      pending,
      lastReceived: events
        .flatMap((e) => (e.received_at ? [e.received_at] : []))
        .sort((a, b) => Date.parse(a) - Date.parse(b))
        .at(-1),
    };
  };
  let dateCache: string[] | undefined;
  const getDates = () => {
    if (dateCache) return dateCache;
    const mediaDates = new Set<string>();
    for (const m of b.media)
      if (m.ready && m.kind !== "avatar_reference")
        for (const d of m.dates) mediaDates.add(d);
    dateCache = Object.keys(b.days)
      .filter((d) => {
        const a = b.days[d];
        return (
          a.events.length || a.review || a.comics.length || mediaDates.has(d)
        );
      })
      .sort();
    return dateCache;
  };
  const info = (m: any) => ({
    id: m.id,
    kind: m.kind,
    filename: m.filename,
    mime_type: m.mime_type,
    size: m.size,
    sha256: m.sha256,
    source: m.source,
    captured_at: m.captured_at,
    received_at: m.received_at,
  });
  const goals = (d: string) =>
    Object.fromEntries(
      b.goals
        .filter(
          (g) =>
            !["walk", "walking", "reading"].includes(g.kind) &&
            g.date <= d &&
            (!g.until || d <= g.until),
        )
        .sort((a, c) => a.date.localeCompare(c.date))
        .map((g) => [g.kind, g.value]),
    );

  const dayView = (selected: string) => {
    const a = b.days[selected] || blank();
    return {
      ...a,
      review_revision: reviewVersion(a),
      dates: getDates(),
      journal_date: selected,
      sync: sync(selected),
      agentActive: b.tokens.some(
        (t) =>
          !t.revoked && t.expires > now && t.scopes.includes("journal:write"),
      ),
      goals: goals(selected),
      media: b.media
        .filter(
          (m) =>
            m.ready &&
            m.dates.includes(selected) &&
            m.kind !== "avatar_reference",
        )
        .map(info),
    };
  };
  return {
    sync,
    get dates() {
      return getDates();
    },
    info,
    goals,
    dayView,
  };
}
