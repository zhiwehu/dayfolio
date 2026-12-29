import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

// Real Supabase SDK with an isolated fake Auth transport, no network or cloud data.
test("cloud account changes reauthenticate the owner and keep email confirmation pending", async (t) => {
  const id = randomUUID(),
    email = "owner@example.org",
    current = randomUUID(),
    newEmail = "new@example.org";
  Object.assign(process.env, {
    DAYFOLIO_LOCAL: "0",
    NODE_ENV: "test",
    APP_ORIGIN: "https://example.org",
    OWNER_AUTH_USER_ID: id,
    NEXT_PUBLIC_SUPABASE_URL: "https://example.invalid",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "synthetic",
  });
  let user = { id, email },
    updates = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const target = new URL(url);
    assert.equal(target.hostname, "example.invalid");
    const body = JSON.parse(opts.body);
    if (target.pathname === "/auth/v1/token") {
      assert.deepEqual(body, {
        email,
        password: current,
        gotrue_meta_security: {},
      });
      return Response.json({
        user,
        access_token: "synthetic",
        refresh_token: "unused",
        expires_in: 3600,
        token_type: "bearer",
      });
    }
    assert.equal(target.pathname, "/auth/v1/user");
    assert.equal(opts.method, "PUT");
    assert.equal(
      new Headers(opts.headers).get("authorization"),
      "Bearer synthetic",
    );
    if (body.email)
      assert.equal(
        target.searchParams.get("redirect_to"),
        "https://example.org/login",
      );
    updates.push(
      Object.fromEntries(Object.entries(body).filter(([, v]) => v != null)),
    );
    return Response.json({ ...user, new_email: body.email });
  });
  const { changeAccount } = await import("../lib/store.ts");
  assert.equal(await changeAccount(email, current, { email: newEmail }), true);
  const password = randomUUID();
  assert.equal(await changeAccount(email, current, { password }), false);
  user = { ...user, id: randomUUID() };
  await assert.rejects(
    changeAccount(email, current, { email: newEmail }),
    /login_failed/,
  );
  assert.deepEqual(updates, [
    { email: newEmail },
    { password, current_password: current },
  ]);
});
