import { journalView } from "../../lib/journal-view";
import { today, date } from "../../lib/model";
import Journal from "../journal";
import {
  local,
  localSetupAvailable,
  cookieName,
  transaction,
  session,
} from "../../lib/store";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
export const dynamic = "force-dynamic";
export default async function Page({
  params,
}: {
  params: Promise<{ path?: string[] }>;
}) {
  const path = (await params).path || [];
  const key = (await cookies()).get(cookieName)?.value;
  let firstDay;
  const ok =
    key &&
    (await transaction(false, async (b) => {
      if (!(await session(b, key))) return new Response(null, { status: 401 });
      if (path[0] === "journal") {
        const { dates, dayView } = journalView(b, Date.now());
        const current = today();
        const selected = path[1]
          ? (date.safeParse(path[1]).data ?? current)
          : (dates.filter((d) => d <= current).at(-1) ?? current);
        firstDay = dayView(selected);
      }
      return new Response(null);
    })
      .then((r) => r.ok)
      .catch(() => false));
  if (!ok && path[0] !== "login")
    redirect("/login?next=" + encodeURIComponent("/" + path.join("/")));
  if (ok && (!path.length || path[0] === "login")) redirect("/journal");
  return (
    <Journal
      demo={local && process.env.DAYFOLIO_DEMO === "1"}
      local={local}
      login={!ok}
      needsSetup={!ok && (await localSetupAvailable())}
      route={path}
      firstDay={firstDay}
    />
  );
}
