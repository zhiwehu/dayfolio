<img src="public/seaside.webp" width="30%" align="right" alt="A little cat watching a train by the sea">

# Dayfolio

**Your personal AI health assistant and illustrated life journal.**

Record your day by talking to the AI assistant you already use. Dayfolio turns what you share into a private journal of health records, photos, goals, trends, and illustrated memories. No daily forms and no separate AI subscription required by Dayfolio itself.

**English** · [简体中文](README.zh-CN.md) · [Releases](https://github.com/zhiwehu/dayfolio/releases) · [Report an issue](https://github.com/zhiwehu/dayfolio/issues)

<br clear="right">

## A little conversation, a lasting record

> **You:** I drank 300 ml of water and went for a 25-minute walk.
>
> **Assistant:** Recorded! You're 5 minutes away from your 30-minute activity goal.

Once connected, your assistant can record actual events, attach the screenshots and photos you share, and summarize progress. Plans are not counted as completed activities.

- **Health journal** — Sleep, weight, drinking water, meals, aerobic and strength exercise, and meditation.
- **Goals and trends** — Set your own goals, then view progress across days, weeks, and months. Missing records remain unknown, not zero. The owner journal gently flags possible duplicate measurements from different assistants within one minute; repeated actual records still count, and no record is automatically merged or removed.
- **Illustrated daily journal** — Real photos, screenshots, daily notes and comics live together on a single timeline. After daily reflection, a capable assistant can automatically generate a comic when you have authorized it. Dayfolio itself does not call an image model.
- **Your data, your choice** — Run it on your own computer without cloud accounts, or self-host an HTTPS instance for remote access.
- **Portable records** — Download a full ZIP backup including original media; export selected dates or a daily PDF.

Dayfolio is designed for personal tracking and reflection, not medical diagnosis. The current interface is primarily Simplified Chinese; this README provides an English guide.

## Choose how to run it

| Edition | Best for | Requirements |
| --- | --- | --- |
| **macOS desktop** | Personal use without installing Docker or Node.js | Apple Silicon, macOS 13+; [1.0.1 notarized](https://github.com/zhiwehu/dayfolio/releases/download/v1.0.1/Dayfolio-1.0.1-macos-arm64-build3-notarized.zip) |
| **Docker** | Local browser-based use and self-hosting on a computer | Docker Desktop or Docker Engine with Compose |
| **Hosted HTTPS** | Mobile access and remote assistants, even when your computer is asleep | Your own Vercel, Supabase and private Cloudflare R2 services |

All three editions use the same logical journal format but have separate data stores. They do not sync automatically.

### 1. macOS desktop

1. [Download Dayfolio 1.0.1 for Apple Silicon (notarized)](https://github.com/zhiwehu/dayfolio/releases/download/v1.0.1/Dayfolio-1.0.1-macos-arm64-build3-notarized.zip) from GitHub Releases.
2. Unzip the Apple-notarized package, drag Dayfolio.app into Applications, and open it. The journal opens in your browser automatically.
3. Set a personal password (at least 12 characters) on first launch. Connect your assistant. Use the menu-bar icon, Dock menu, or ⌘Q in Dayfolio to quit safely.

**Upgrade safely:** download a full backup from Settings → Data & backup, quit the existing app, download the new signed/notarized stable package from [GitHub Releases](https://github.com/zhiwehu/dayfolio/releases), then replace only Dayfolio.app in Applications. Reopen and verify your existing journal. Keep its separate Application Support data directory; never delete it when replacing the app. Newer source builds include a release-page menu shortcut (older packages use the link above). Dayfolio does not automatically download or install updates. Do not bypass macOS security warnings.

The app uses its own private data directory in Application Support, separate from Docker and the Node.js installation. It does not automatically import an existing journal. Use a full backup to migrate into a fresh journal. Intel Mac desktop builds are not released.

**Windows x64 desktop:** Windows 11 is the initial target; Windows 10 compatibility requires testing on a still-supported installation. A native Windows launcher is available for development and CI validation (see [Windows desktop build and test notes](desktop/windows/README.md)). A signed, portable Windows ZIP (not an installer) is planned after Windows tests and publisher signing. Do not bypass SmartScreen or install unsigned CI artifacts.

### 2. Docker

Install and start Docker Desktop or Docker Engine with Compose, then run:

```sh
git clone https://github.com/zhiwehu/dayfolio.git
cd dayfolio
docker compose up --build -d --wait
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). On a fresh installation, choose your own password (at least 12 characters). No cloud account or terminal-generated password is needed for ordinary first-time setup. Optionally save a one-time recovery code at setup or in Settings → Account & Security. Keep it privately; it is not part of a backup. If you forget the local password, use the saved code to reset it. Existing sessions and assistant connections are revoked, journal records remain. Without a saved recovery code, there is no in-app local password reset.

To update:

```sh
git pull --ff-only
docker compose up --build -d --wait
```

Your journal and pictures are stored in a named Docker volume. A normal restart or update retains the volume. **Do not run `docker compose down -v` unless you intend to delete the local data.**

<details>
<summary>Port already in use, or prefer Node.js?</summary>

Use a different local port:

```sh
DAYFOLIO_PORT=3100 docker compose up --build -d --wait
```

Alternatively, install Node.js 22.22 and npm:

```sh
git clone https://github.com/zhiwehu/dayfolio.git
cd dayfolio
npm run quickstart
```

Open the displayed local address. Later, run `npm run local`. This installation stores its data under `~/.dayfolio` by default. A restored legacy non-empty journal without a password file may require the terminal bootstrap command documented in the [hosting guide](docs/self-hosting.md).

</details>

### 3. Hosted HTTPS

For access away from your computer, deploy your own private hosted instance. The current supported deployment uses:

- Vercel for the Next.js application.
- Supabase for owner authentication and PostgreSQL.
- A private Cloudflare R2 bucket for photos and other media.

Follow the [5-step hosted setup guide](docs/cloud-setup.md), including an application-only Vercel deploy button and an optional offline configuration check. It still requires your own service accounts, owner identity, database initialization and private storage. Providers may charge for usage. The [advanced self-hosting guide](docs/self-hosting.md) covers administration.

Do not expose the local loopback service or its data directly to the internet.

## Connect an AI assistant

1. In Settings (**个人设置**), open **连接智能体** (Connect AI assistant).
2. Select **连接新助手** (Connect a new assistant), give it a name, and copy the connection instructions to your assistant's chat.
3. Follow the authorization request:
   - **Local:** An assistant with trusted local execution starts a pairing request. Compare its eight-character identifier in Dayfolio and approve it yourself. The same instructions complete or check the connection.
   - **Hosted:** The assistant starts a five-minute request using its own securely stored credential. Compare its name and eight-character identifier in Dayfolio and approve it yourself. No Mac or copied secret is needed. If secure automatic pairing is unsupported, the explicitly selected manual credential field remains a compatibility option.
4. After the assistant verifies the connection, decide whether to enable automatic recording in that conversation.

For future checks or updates, copy the same connection instructions from the corresponding assistant card. Do not create another grant unnecessarily. You can disconnect an assistant at any time without deleting your journal.

**Assistant compatibility matters.** Dayfolio does not embed a model or automatically read your chat history. The assistant must be able to securely invoke the service. Local assistants need authorized local execution or safe loopback access; remote assistants require HTTPS access and secure persistent credential storage, or an authorized local bridge. A reset may require explicit reauthorization: for a hosted recorder, select **重新连接** on its existing assistant card and approve replacement after comparing both identifiers. The old grant stays active until approval; the new grant does not inherit access to old records. Chat-only assistants cannot write to Dayfolio. Local devices must be awake to receive local requests.

| Tested connection route | Status |
| --- | --- |
| Dot (ChatGPT personal assistant) → hosted HTTPS | Manual and hosted pairing verified in a live session; retaining credentials across fresh workers remains conditional on supported secure storage |
| Muse → hosted HTTPS | Verified by the project owner |
| Grok Bot → local Docker via an authorized Mac bridge | Verified with the manual local credential route |
| Local quick pairing via the bundled connection tool | Tested by CI and on macOS |

These observations are not a guarantee for every client version. Muse's tested Mac bridge did not have the required local execution/safe HTTP capability, so use an HTTPS instance with that client rather than exposing local ports.

Developers can connect through an OpenAI-independent [agent skill](skills/dayfolio/SKILL.md), [HTTP/MCP integration guide](docs/agent.md), and [OpenAPI contract](docs/openapi.yaml).

## Backup, restore, and privacy

In Settings, choose **数据与备份** (Data & backup), then **下载手账** (Download journal):

- **Full backup:** A checksummed ZIP contains journal data, revisions, goals, original media, thumbnails and comics. Local desktop/Docker downloads use verified, disk-staged native browser transfers (under 2 GiB, subject to free space and metadata limits). Hosted browser downloads remain limited to 128 MiB. Local browser ZIP imports under 2 GiB can restore a completely empty journal; replacement of an existing local journal remains limited to 128 MiB. Larger archives can use the documented directory snapshot tools.
- **Restore a complete backup:** In a local desktop or Docker journal, choose **导入完整手账** and select a ZIP for automatic validation. Choose Restore for an empty journal, or Replace current journal for a non-empty local journal. Review the confirmation dialog and enter the current password only at that final step. The entire target journal is replaced, not merged; existing assistant grants are revoked and must reconnect. A verified private recovery ZIP of the old journal is saved locally before replacement (each archive must fit the 128 MiB limit). Download it from the import panel; retain it securely. Login passwords and source grants are never imported. A completely empty hosted destination can restore a complete ZIP up to 3 MiB and 64 attachment files (including thumbnails), after current-password confirmation. Hosted replacement or merging and larger hosted imports are not supported; use the local desktop or Docker recovery path. Keep the original archive until a verified restore receipt is available.
- **Read or share a date:** Export a selected date range as JSON, or download a day's PDF. A PDF or date export is not a complete restore archive.

See [backup and recovery](docs/self-hosting.md) for more. Local data stays in the selected installation; it is not end-to-end encrypted, so use disk encryption and keep private backups safe. Remote assistants may process the content you share with them. Dayfolio does not send your journal to an AI model on its own.

## Development

```sh
npm ci
npm run check
npm run lint
npm run build
npx playwright install chromium
npm test
```

Use an isolated `DAYFOLIO_HOME` outside the repository for development and testing. Tests use synthetic data. Please never commit passwords, real journal entries, photos, connection codes or temporary download links.

The main branch contains the shared local/hosted web application and [macOS desktop packaging source](desktop/macos/README.md).

## License

The source is publicly available. A reuse license has not yet been declared in this repository.
