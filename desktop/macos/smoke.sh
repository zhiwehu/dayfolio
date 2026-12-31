#!/bin/bash
# Exercise the exact bundled runtime, app-owned helper and private fixture store.
# No real local account, photos or production services are read.
set -euo pipefail
app="${1:?Dayfolio.app path required}"
app="$(cd "$app" && pwd)"
resources="$app/Contents/Resources"
node="$resources/bin/node"
helper="$resources/bin/dayfolio-connect"
# Exercise the same NSImage loader as the status-bar button on the signed app.
"$app/Contents/MacOS/Dayfolio" --check-menu-icon
"$app/Contents/MacOS/Dayfolio" --check-release-menu
# Check the actual bundled package/lock and generated plist, not just
# the source commit metadata; exact version/build must survive packaging.
metadata="$("$node" --input-type=module - "$resources/app" <<'JS'
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const root=process.argv[2];
const {validateManifest}=await import(pathToFileURL(join(root,"scripts/release-version.mjs")));
const pkg=JSON.parse(await readFile(join(root,"package.json"),"utf8"));
const lock=JSON.parse(await readFile(join(root,"package-lock.json"),"utf8"));
console.log(JSON.stringify(validateManifest(pkg,lock)));
JS
)"
[[ "$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$app/Contents/Info.plist")" == "$("$node" -p 'JSON.parse(process.argv[1]).version' "$metadata")" ]]
[[ "$(/usr/libexec/PlistBuddy -c 'Print CFBundleVersion' "$app/Contents/Info.plist")" == "$("$node" -p 'JSON.parse(process.argv[1]).build' "$metadata")" ]]
fixture="$(mktemp -d)"
fixture="$(cd "$fixture" && pwd -P)"
server_pid=""
cleanup() {
  if [[ -n "$server_pid" ]]; then kill -TERM "$server_pid" 2>/dev/null || true; wait "$server_pid" || true; fi
  rm -rf "$fixture"
}
trap cleanup EXIT
HOME="$fixture" DAYFOLIO_DESKTOP_HELPER="$helper" "$node" "$resources/app/scripts/desktop-local.mjs" > "$fixture/launcher.log" 2>&1 &
server_pid=$!
base=""
for n in $(seq 1 120); do
  base="$(sed -n 's/^DAYFOLIO_READY //p' "$fixture/launcher.log" | head -1)"
  [[ -z "$base" ]] || break
  kill -0 "$server_pid" 2>/dev/null || { cat "$fixture/launcher.log"; exit 1; }
  sleep 0.25
done
[[ "$base" =~ ^http://127\.0\.0\.1:[0-9]+$ ]]
HOME="$fixture" DAYFOLIO_URL="$base" "$node" --input-type=module - "$base" "$helper" <<'JS'
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
const [base, helper] = process.argv.slice(2);
let cookie = "";
const url = base + "/api/v1/";
async function request(path, body, method=body ? "POST" : "GET") {
  const r = await fetch(url+path,{method,redirect:"error",headers:{Origin:base,"Content-Type":"application/json",Cookie:cookie}, body:body?JSON.stringify(body):undefined});
  assert.equal(r.status,200,path);
  if(r.headers.get("set-cookie"))cookie=r.headers.get("set-cookie").split(";")[0];
  return r.json();
}
assert.equal((await request("health")).status,"ok");
// Browser requests for metadata and the skill used to mutate the signed .app.
for (let i=0;i<2;i++) {
  for (const path of ["/manifest.webmanifest", "/skill.md", "/openapi.yaml", "/login", "/settings"]) {
    const response=await fetch(base+path);
    assert.equal(response.ok,true,path);
    await response.arrayBuffer();
  }
}
assert.equal((await fetch(url+"settings")).status,401);
const password="prototype-fixture-only-2026";
await request("setup",{password});
await request("login",{password});
assert.equal((await request("settings")).agentConnectTool, helper);
const run = () => JSON.parse(execFileSync(helper,["connect","Demo assistant"],{encoding:"utf8",env:process.env}));
const initial = run();
assert.equal(initial.status,"pending");
const pairing = (await request("settings")).pairings.find(p=>p.name==="Demo assistant");
assert.equal(pairing.id.slice(0,8),initial.pairing_id);
await request("pairing/approve",{id:pairing.id});
const finished=run();
assert.equal(finished.status,"connected");
assert.equal(run().grant_id,finished.grant_id);
const queueRun=(args,input)=>JSON.parse(execFileSync(helper,args,{encoding:"utf8",input,env:process.env}));
const event={journal_date:"2026-01-12",kind:"water",source_system:"mac-smoke",source_type:"test",external_event_id:"mac-fixture-one",raw_text:"synthetic private water",precision:"reported",payload:{volume_ml:123}};
assert.equal(queueRun(["queue","Demo assistant","mac-fixture-one"],JSON.stringify(event)).status,"queued");
assert.equal(queueRun(["pending","Demo assistant"]).pending,1);
assert.equal((await request("days/2026-01-12")).events.length,0);
assert.equal(queueRun(["flush","Demo assistant"]).confirmed,1);
assert.equal((await request("days/2026-01-12")).events.length,1);
assert.equal(queueRun(["queue","Demo assistant","mac-fixture-two"],JSON.stringify({...event,external_event_id:"mac-fixture-two"})).status,"queued");
const grant=(await request("settings")).tokens.find(t=>t.name==="Demo assistant");
await request("tokens/"+grant.id,{},"DELETE");
try { queueRun(["flush","Demo assistant"]); assert.fail("Revoked queue should stop"); } catch (error) {
  assert.equal(JSON.parse(error.stdout).stop_sync,true);
}
assert.equal((await request("days/2026-01-12")).events.length,1);

try { run(); assert.fail("Revoked connection should stop"); } catch (error) {
  assert.equal(JSON.parse(error.stdout).stop_sync,true);
}
console.log("PASS: bundled runtime, owner setup, app-owned assistant helper, repeat connect, revoke");
JS
# Stop the isolated runtime and verify no browser request invalidated the sealed bundle.
kill -TERM "$server_pid"
wait "$server_pid" || true
server_pid=""
codesign --verify --deep --strict --verbose=2 "$app"
[[ "$(/usr/libexec/PlistBuddy -c 'Print LSUIElement' "$app/Contents/Info.plist")" == false ]]
echo "PASS: sealed bundle remains valid after browsing; Dock app enabled; package and plist versions agree"
