/q# Docker Sandbox Kit for Pi

The kit image provides Pi and its bundled extensions: Ponytail, Pi Subagents,
Pi Web Access, Pi Intercom, Pi oMLX, and Pi MQTT Agents. Each sandbox keeps its own Pi
settings, credentials, and sessions. Run the commands below from this
repository's root. The kit has its own release version, independent of the Pi
version selected by `args.version` in [`pi.yaml`](pi.yaml). Use a new kit version
tag when publishing a release.

## Build and publish the kit

### GitHub Actions

The [Build and publish Pi kit workflow](.github/workflows/publish.yml) builds
for `linux/amd64` and `linux/arm64`. To enable publishing, add these repository
secrets under **Settings → Secrets and variables → Actions**:

- `DOCKERHUB_USERNAME`: a Docker Hub account with push access to `dblock247/sbx-pi`.
- `DOCKERHUB_TOKEN`: a Docker Hub access token with Read & Write access.

Once the workflow is on the default branch, choose **Run workflow** in GitHub
Actions to test the build without signing in to Docker Hub or publishing. To
publish, push a new Git tag on a commit containing the workflow, or create a
new tag when publishing a GitHub release. For example:

- `v0.1.1` publishes `docker.io/dblock247/sbx-pi:v0.1.1` and updates `:latest`.
- `v0.1.2-alpha`, `v0.1.2-beta.1`, `v0.1.2-preview.1`, and `v0.1.2-RC.1`
  publish only their exact version tags. Prereleases leave `:latest` unchanged.

The `alpha`, `beta`, `preview`, `rc`, and `RC` suffixes can stand alone or
include a number, such as `-preview1` or `-preview.1`. Publishing a GitHub release for an
already-pushed tag does not trigger the workflow.

### Local Docker Buildx

The root [`pi.yaml`](pi.yaml) manifest uses the companion
[`pi.dockerfile`](pi.dockerfile). To check the build locally without publishing:

```bash
docker buildx build -f pi.yaml -t sbx-pi:local .
```

To publish, replace `vX.Y.Z` with the kit release version. For a prerelease,
omit the `-t dblock247/sbx-pi:latest` line:

```bash
docker buildx build \
    --platform linux/amd64,linux/arm64 \
    -f pi.yaml \
    -t dblock247/sbx-pi:vX.Y.Z \
    -t dblock247/sbx-pi:latest \
    --no-cache \
    --pull \
    --push .
```

## Run the sandbox

To build and run the local workload kit from this checkout:

```bash
sbx run . . --name pi-local
```

To pull and run the published workload kit from Docker Hub:

```bash
sbx run docker.io/dblock247/sbx-pi:latest . --name pi-remote
```

To run the published workload with the repository's environment settings, set
`agent: docker.io/dblock247/sbx-pi:latest` in `sbxenv.yaml` and remove the same
image from `kits` (remove the `kits` field if it is empty). Then run:

```bash
sbx env run
```

To keep Pi logged in across sandbox recreation, configure a writable mount
under `additionalWorkspaces` in `sbxenv.yaml` from your host's `~/.pi/agent`
(use its absolute path) to `/home/agent/.pi/agent`.

Use a kit build that includes the profile seed hook. On creation, it copies
only missing `models.json` and `settings.json`, using the files from
`files/agent/`. Your credentials and sessions are shared with the host;
run `/login` only if the profile doesn't already have a working login.
The mount hides the kit's other bundled Pi packages; the hook does not copy
those. MQTT still loads from the kit image. Host-installed packages with
native dependencies may not work inside the Linux sandbox.

Put shared defaults such as `settings.json`, `models.json`, and `prompts/`
under `files/agent/`. The Dockerfile copies that folder's contents into
`/home/agent/.pi/agent/` before `pi install` adds the bundled package entries.
Do not include credentials, sessions, caches, or installed dependencies.

Verify the bundled packages with `sbx exec pi-local -- pi list`.
For a published kit, use `pi-remote` or the name configured in `sbxenv.yaml`.

## Use Rex from Pi

The image runs `rex skill setup --agent pi`. Start a new Pi session in a Rex
terminal and use `/skill:rex` to load the guide explicitly. Pi has no Rex
startup hook. From inside the sandbox, `rex skill status` checks installation
and `rex --autostart=false whoami --json` checks access to the active Rex session.

## Find the bundled UI SDK source

Inside the sandbox, print the path to the Vercel Labs UI SDK checkout:

```bash
OPENSRC_HOME="$HOME/.local/share/opensrc-bundled" opensrc path https://github.com/vercel-labs/ui
```

## Test MediQ.UI in Chromium

See [browser testing and manual sign-in](browser.md) for Karma, noVNC, and
Playwright CDP instructions.

## Test agent messaging over MQTT

`files/mqtt/` is a snapshot of the standalone Pi MQTT Agents
project. The kit copies it into the image and loads it with Pi's `--extension`
flag, so it works with a mounted profile without changing host settings. No
npm publication or runtime source mount is needed. To update the snapshot, copy the package
manifest, lockfile, and extension source from the standalone project again,
keeping the kit's `wake` default in `src/config/extension.ts`. Do not copy its
local settings, `.env`, or `node_modules`.

Before starting Pi, the kit entrypoint appends its MQTT reply policy once to
`${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/APPEND_SYSTEM.md`, preserving other
instructions. The profile must be writable when the policy is first installed.
If Pi selects a trusted project appendix or an explicit CLI appendix instead,
the bundled policy extension adds the policy to that turn's system prompt
without editing the project or changing its trust decision.

In each Pi sandbox, run `/mqtt setup` and enter the SSL or WSS listener URL
for `emqx.elbee.dev` and the broker credentials. The command masks the password,
checks the connection and subscriptions, then saves private settings in the
sandbox and connects without a restart. No password belongs in the kit or
`sbxenv.yaml`.

For unattended launches, use `PI_MQTT_BROKER_URL`, `PI_MQTT_USERNAME`, and
`PI_MQTT_PASSWORD` at runtime. Environment variables override the private
`~/.pi/agent/mqtt/settings.json`. Keep the same `PI_MQTT_NAMESPACE` (default:
`pi/agents`) and use a different `PI_MQTT_AGENT_NAME` for each session.

In Pi, run `/mqtt status`, then `/mqtt list`. In one session, use
`/mqtt send <other-agent-id> What can you help with?`, then use `/mqtt inbox`
in that same session to check for a reply. The kit defaults to `wake`: a peer
message can start a turn when the receiver is idle and outside its wake
cooldown. Set `PI_MQTT_INBOUND_MODE=notify` (or save `inboundMode: "notify"` in
MQTT settings) for notification only. Peer messages remain untrusted. Shared
credentials route messages by inbox but do not provide privacy between peers.
