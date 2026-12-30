import { mkdir, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import sharp from "sharp";

const TEST_ID = "Dayfolio.DisposableCI";
const TEST_PUBLISHER = "CN=Dayfolio Disposable CI";
const TEST_DISPLAY = "Dayfolio CI Test";
const xml = (value) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");

export function storeIdentity({
  name,
  publisher,
  publisherDisplayName,
  version,
  test = false,
  upgrade = false,
}) {
  if (
    !/^\d+\.\d+\.\d+$/.test(version) ||
    version
      .split(".")
      .some((v) => String(Number(v)) !== v || Number(v) > 65535) ||
    version.startsWith("0.")
  )
    throw Error(
      "Store requires a canonical release version with nonzero major",
    );
  if (upgrade && !test)
    throw Error(
      "Synthetic upgrade version cannot be used for Store submission",
    );
  if (test) {
    if (
      name !== TEST_ID ||
      publisher !== TEST_PUBLISHER ||
      publisherDisplayName !== TEST_DISPLAY
    )
      throw Error("CI must use the disposable identity");
  } else {
    if (
      [name, publisher, publisherDisplayName].some(
        (v) =>
          !v ||
          /disposableci|disposable ci|placeholder|replace.me|test publisher/i.test(
            v,
          ),
      )
    )
      throw Error(
        "Use the exact reserved Partner Center product identity, not a sample",
      );
  }
  if (
    !/^[A-Za-z0-9.-]{3,50}$/.test(name) ||
    !/^CN=\S/.test(publisher) ||
    publisher.length > 8192 ||
    !publisherDisplayName.trim() ||
    publisherDisplayName.length > 256 ||
    [publisher, publisherDisplayName].some((v) =>
      /[\u0000-\u001F\u007F]/.test(v),
    )
  )
    throw Error("Invalid identity attributes");
  const parts = version.split(".").map(Number);
  if (upgrade && ++parts[2] > 65535) throw Error("Synthetic upgrade overflow");
  return {
    name,
    publisher,
    publisherDisplayName,
    version: parts.join(".") + ".0",
    test,
  };
}
export function manifest(identity) {
  const { name, publisher, publisherDisplayName, version, test } = identity;
  const app = test ? "Dayfolio CI Test" : "Dayfolio";
  return `<?xml version="1.0" encoding="utf-8"?>
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
 xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
 xmlns:uap5="http://schemas.microsoft.com/appx/manifest/uap/windows10/5"
 xmlns:desktop4="http://schemas.microsoft.com/appx/manifest/desktop/windows10/4"
 xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
 IgnorableNamespaces="uap uap5 desktop4 rescap">
 <Identity Name="${xml(name)}" Publisher="${xml(publisher)}" Version="${version}" ProcessorArchitecture="x64"/>
 <Properties>
  <DisplayName>${app}</DisplayName>
  <PublisherDisplayName>${xml(publisherDisplayName)}</PublisherDisplayName>
  <Logo>Assets\\StoreLogo.png</Logo>
 </Properties>
 <Dependencies><TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.19041.0" MaxVersionTested="10.0.26100.0"/></Dependencies>
 <Resources><Resource Language="en-US"/><Resource Language="zh-CN"/></Resources>
 <Applications>
  <Application Id="Dayfolio" Executable="Dayfolio.exe" EntryPoint="Windows.FullTrustApplication">
   <uap:VisualElements DisplayName="${app}" Description="Private illustrated life diary" Square150x150Logo="Assets\\Square150x150Logo.png" Square44x44Logo="Assets\\Square44x44Logo.png" BackgroundColor="transparent"/>
   <Extensions><uap5:Extension Category="windows.appExecutionAlias">
    <uap5:AppExecutionAlias desktop4:Subsystem="windows"><uap5:ExecutionAlias Alias="dayfolio-journal.exe"/></uap5:AppExecutionAlias>
   </uap5:Extension></Extensions>
  </Application>
  <Application Id="Connection" Executable="connect\\dayfolio-connect.exe" EntryPoint="Windows.FullTrustApplication" desktop4:Subsystem="console" desktop4:SupportsMultipleInstances="true">
   <uap:VisualElements DisplayName="Dayfolio connection helper" Description="Owner-approved local assistant connection" Square150x150Logo="Assets\\Square150x150Logo.png" Square44x44Logo="Assets\\Square44x44Logo.png" BackgroundColor="transparent" AppListEntry="none"/>
   <Extensions><uap5:Extension Category="windows.appExecutionAlias">
    <uap5:AppExecutionAlias desktop4:Subsystem="console"><uap5:ExecutionAlias Alias="dayfolio-journal-connect.exe"/></uap5:AppExecutionAlias>
   </uap5:Extension></Extensions>
  </Application>
 </Applications>
 <Capabilities><rescap:Capability Name="runFullTrust"/></Capabilities>
</Package>
`;
}
export async function prepareStoreManifest(directory, options) {
  const identity = storeIdentity(options);
  const root = join(directory, "Assets");
  await mkdir(root, { recursive: false });
  // Real brand artwork from the exact candidate's own packaged resources.
  const source = await readFile(
    join(directory, "app", "public", "dayfolio.png"),
  );
  for (const [filename, size] of [
    ["StoreLogo.png", 50],
    ["Square150x150Logo.png", 150],
    ["Square44x44Logo.png", 44],
  ]) {
    await sharp(source)
      .resize(size, size, { fit: "contain", background: "#00000000" })
      .png()
      .toFile(join(root, filename));
  }
  await writeFile(join(directory, "AppxManifest.xml"), manifest(identity), {
    flag: "wx",
  });
  return identity;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [directory, mode, name, publisher, publisherDisplayName] =
    process.argv.slice(2);
  if (
    !directory ||
    !["store", "ci", "ci-upgrade"].includes(mode) ||
    process.argv.length !== 7
  )
    throw Error(
      "Specify exact directory, mode, name, publisher and publisher display name",
    );
  const { version } = JSON.parse(
    await readFile(join(directory, "app", "package.json"), "utf8"),
  );
  if (mode !== "store" && process.env.GITHUB_ACTIONS !== "true")
    throw Error("Disposable MSIX mode is only for hosted CI");
  console.log(
    JSON.stringify(
      await prepareStoreManifest(directory, {
        name,
        publisher,
        publisherDisplayName,
        version,
        test: mode !== "store",
        upgrade: mode === "ci-upgrade",
      }),
    ),
  );
}
