import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Input, matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import { readSettings, validName, validateBrokerUrl, verifyAndSaveSettings } from "./config/extension.js";
import { probeConnection } from "./services/agents.js";

function promptPassword(ctx: ExtensionCommandContext, canReuse: boolean) {
  return ctx.ui.custom<string | undefined>((tui, _theme, _keys, done) => {
    const input = new Input();
    function finish(value?: string) {
      input.setValue("");
      done(value);
    }
    input.onSubmit = finish;
    input.onEscape = () => finish();
    return {
      render: width => [
        truncateToWidth(`MQTT password (hidden). ${canReuse ? "Enter on empty input keeps the saved password. " : ""}Esc cancels.`, width),
        truncateToWidth(`> ${"*".repeat(Math.min(input.getValue().length, 32))}`, width),
      ],
      handleInput(data) {
        if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) finish();
        else input.handleInput(data);
        tui.requestRender();
      },
      invalidate() {},
    };
  });
}

export async function setupMqtt(path: string, ctx: ExtensionCommandContext, env = process.env) {
  if (ctx.mode !== "tui") throw new Error("Run /mqtt setup in Pi's interactive terminal to enter credentials privately.");
  const file = await readSettings(path);
  const savedUrl = typeof file.brokerUrl === "string" ? file.brokerUrl : undefined;
  const savedUsername = validName(file.username) ? file.username : undefined;
  let brokerUrl = env.PI_MQTT_BROKER_URL;
  if (brokerUrl === undefined) {
    let suggested = savedUrl ?? "";
    try { validateBrokerUrl(suggested); } catch { suggested = ""; }
    const input = await ctx.ui.input(suggested
      ? `MQTT broker URL (Enter keeps ${suggested})`
      : "MQTT broker URL (mqtts://… or wss://…)");
    if (input === undefined) return;
    brokerUrl = input.trim() || suggested;
  }
  validateBrokerUrl(brokerUrl);

  let username = env.PI_MQTT_USERNAME;
  if (username === undefined) {
    const input = await ctx.ui.input(savedUsername
      ? `MQTT username (Enter keeps ${savedUsername}; - for anonymous)`
      : "MQTT username (blank for anonymous)");
    if (input === undefined) return;
    username = input.trim() === "-" ? "" : input.trim() || savedUsername || "";
  }
  const draft: Record<string, unknown> = { ...file, brokerUrl, username };
  delete draft.password;
  if (username && env.PI_MQTT_PASSWORD === undefined) {
    const savedPassword = savedUrl === brokerUrl && savedUsername === username && typeof file.password === "string" ? file.password : undefined;
    const input = await promptPassword(ctx, savedPassword !== undefined);
    if (input === undefined) return;
    const password = input || savedPassword;
    if (password !== undefined) draft.password = password;
  }
  ctx.ui.notify("Checking the MQTT connection and subscriptions…", "info");
  return verifyAndSaveSettings(path, draft, env, ctx.sessionManager.getSessionName(), settings =>
    probeConnection(settings, ctx.sessionManager.getSessionId()));
}
