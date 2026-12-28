import Journal from "../journal";
import { local, cookieName, transaction, session } from "../../lib/store";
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
  const ok =
    key &&
    (await transaction(
      false,
      async (b) =>
        new Response(null, { status: (await session(b, key)) ? 200 : 401 }),
    )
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
      route={path}
    />
  );
}
