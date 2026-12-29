# MediQ.UI browser testing

The Pi kit includes Playwright and its bundled Chromium. `PLAYWRIGHT_BROWSERS_PATH` is
`/opt/ms-playwright` and `CHROME_BIN` is `/usr/local/bin/chromium`. The launcher
runs `/opt/ms-playwright/chromium-bin`, a symlink to the architecture-specific
browser. It trusts the sandbox's runtime HTTPS proxy CA when present, without
turning off TLS verification.

In the sandbox, run `npm test` from `Src/MediQ.UI` to use Karma's `ChromeHeadless`
launcher. For a separate headless check:

```sh
chromium --headless --dump-dom https://example.com | head
```

If the sandbox requests network approval, approve the exact test, app, or SSO
hostname on the host. Chromium runs as `agent` with its sandbox enabled. Only
if Chromium explicitly reports that sandboxing is unavailable, use
`--no-sandbox` on an isolated dev sandbox you trust (Karma needs a custom
launcher to pass this flag).

## Sign in with noVNC and attach Playwright

From a host terminal, start the headed browser and leave the command running:

```sh
sbx exec --tty --user agent pi-local -- sandbox-browser start
```

These commands use the `pi-local` sandbox from the [README](README.md).
If you started a sandbox with a different name, use that name in both commands.

In another host terminal with `socat` installed (`brew install socat` on macOS),
forward host loopback to sandbox loopback. Don't allocate a TTY for this tunnel:

```sh
socat TCP4-LISTEN:6080,bind=127.0.0.1,reuseaddr,fork \
  'EXEC:sbx exec --no-progress --interactive --user agent pi-local -- sandbox-browser tunnel'
```

Open <http://127.0.0.1:6080/vnc.html>, click **Connect**, and sign in manually
in the displayed Chromium window. Stop the host tunnel when finished with the
UI; the headed browser can stay running so Playwright can attach. No VNC or CDP
port needs to be published. To stop the headed browser, close Chromium or
interrupt the command that started it.

Run this **inside the sandbox** to confirm Playwright can attach to the same browser:

```sh
NODE_PATH="$(npm root -g)" node <<'JS'
const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
  console.log(browser.contexts()[0].pages().map(page => page.url()));
  await browser.close(); // Disconnect; the separately started Chromium keeps running.
})().catch(error => { console.error(error); process.exitCode = 1; });
JS
```

The Pi kit keeps the browser profile at `/home/agent/.chrome-profile` on a
retained volume. The profile contains the signed-in session: only
use it with trusted agents and sandbox processes, and don't copy it into the
workspace or share it across operators. Anyone who can reach noVNC or CDP can control
that session. CDP stays on sandbox loopback; the noVNC tunnel listens only on
host loopback while you run it.
