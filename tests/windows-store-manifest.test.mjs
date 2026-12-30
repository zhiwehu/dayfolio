import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, copyFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import {
  manifest,
  storeIdentity,
  prepareStoreManifest,
} from "../desktop/windows/store-manifest.mjs";

const ci = {
  name: "Dayfolio.DisposableCI",
  publisher: "CN=Dayfolio Disposable CI",
  publisherDisplayName: "Dayfolio CI Test",
  version: "1.0.1",
  test: true,
};
const illustrative = {
  name: "Illustrative.ReservedIdentity",
  publisher: "CN=12345678-0000-0000-0000-000000000000",
  publisherDisplayName: "Imaginary & Co.",
  version: "1.0.1",
};
test("Store identity has four numeric parts and reserved revision zero", () => {
  const i = storeIdentity(illustrative);
  assert.equal(i.version, "1.0.1.0");
  const m = manifest(i);
  assert.match(m, /ProcessorArchitecture="x64"/);
  assert.match(
    m,
    /PublisherDisplayName>Imaginary &amp; Co\.<\/PublisherDisplayName>/,
  );
  assert.equal((m.match(/<rescap:Capability /g) || []).length, 1);
  assert.match(m, /Name="runFullTrust"/);
  assert.doesNotMatch(
    m,
    /internetClient|privateNetworkClientServer|broadFileSystemAccess|firewall|startupTask/,
  );
  assert.match(m, /Language="en-US"/);
  assert.match(m, /Language="zh-CN"/);
  assert.match(m, /AppListEntry="none"/);
  assert.match(
    m,
    /<Application Id="Connection"[^>]*desktop4:Subsystem="console"[^>]*desktop4:SupportsMultipleInstances="true"/,
  );
  assert.match(m, /<uap5:AppExecutionAlias desktop4:Subsystem="console"/);
  assert.doesNotMatch(
    m,
    /<Application Id="Dayfolio"[^>]*SupportsMultipleInstances/,
  );
  assert.match(m, /Alias="dayfolio-journal-connect.exe"/);
});
test("test identity, version override, and malformed values fail closed", () => {
  assert.equal(storeIdentity(ci).version, "1.0.1.0");
  assert.equal(storeIdentity({ ...ci, upgrade: true }).version, "1.0.2.0");
  assert.throws(() => storeIdentity({ ...ci, test: false }));
  assert.throws(() => storeIdentity({ ...ci, publisher: "CN=Someone else" }));
  assert.throws(() => storeIdentity({ ...illustrative, upgrade: true }));
  for (const version of [
    "1.0.1.3",
    "0.0.1",
    "01.0.1",
    "1.65536.0",
    "1.0.1-preview",
    "1.0.65536",
  ])
    assert.throws(() => storeIdentity({ ...illustrative, version }));
  for (const bad of [
    { name: "" },
    { name: "../portable" },
    { publisher: "" },
    { publisher: "CN=bad\n" },
    { publisherDisplayName: "" },
  ])
    assert.throws(() => storeIdentity({ ...illustrative, ...bad }));
});
test("asset generation uses original cat image, exact sizes and cannot overwrite package", async () => {
  const dir = await mkdtemp(join(tmpdir(), "dayfolio-msix-test-"));
  try {
    const pub = join(dir, "app", "public");
    await mkdir(pub, { recursive: true });
    const source = join(pub, "dayfolio.png");
    await copyFile(new URL("../public/dayfolio.png", import.meta.url), source);
    const before = await readFile(source);
    await prepareStoreManifest(dir, ci);
    const m = await readFile(join(dir, "AppxManifest.xml"), "utf8");
    assert.match(m, /Name="Dayfolio.DisposableCI"/);
    for (const [file, size] of [
      ["StoreLogo.png", 50],
      ["Square150x150Logo.png", 150],
      ["Square44x44Logo.png", 44],
    ]) {
      const info = await sharp(join(dir, "Assets", file)).metadata();
      assert.equal(info.width, size);
      assert.equal(info.height, size);
    }
    assert.deepEqual(await readFile(source), before);
    await assert.rejects(() => prepareStoreManifest(dir, ci), {
      code: "EEXIST",
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
