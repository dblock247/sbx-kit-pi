import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const overrides = {
  brokerUrl: "PI_MQTT_BROKER_URL",
  namespace: "PI_MQTT_NAMESPACE",
  agentName: "PI_MQTT_AGENT_NAME",
  inboundMode: "PI_MQTT_INBOUND_MODE",
  username: "PI_MQTT_USERNAME",
  password: "PI_MQTT_PASSWORD",
} as const;

export interface Settings {
  brokerUrl: string;
  namespace: string;
  agentName: string;
  inboundMode: "notify" | "wake";
  username?: string;
  password?: string;
}

export const validName = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 80 &&
  value === value.trim() && !/[\u0000-\u001f\u007f-\u009f]/u.test(value);

export async function readSettings(path: string): Promise<Record<string, unknown>> {
  let file: unknown = {};
  try {
    file = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new Error("Cannot read MQTT settings as JSON.");
    }
  }
  if (!file || typeof file !== "object" || Array.isArray(file)) throw new Error("MQTT settings must be a JSON object.");
  const record = file as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!Object.hasOwn(overrides, key)) throw new Error("Unknown field in MQTT settings; check the README.");
  }
  return record;
}

export function validateBrokerUrl(brokerUrl: string): void {
  let url: URL;
  try {
    if (/[\u0000-\u0020\u007f-\u009f]/u.test(brokerUrl)) throw new Error();
    url = new URL(brokerUrl);
  } catch {
    throw new Error("brokerUrl must be a valid mqtts:// or wss:// URL.");
  }
  if (!["mqtts:", "wss:"].includes(url.protocol) || !url.hostname || url.username || url.password || url.hash || url.search) {
    throw new Error("brokerUrl must use mqtts:// or wss://, without embedded credentials, query, or fragment.");
  }
}

export function resolveSettings(record: Record<string, unknown>, env = process.env, fallbackName = "Pi"): Settings | undefined {
  function get(key: keyof typeof overrides) {
    const value = env[overrides[key]] ?? record[key];
    if (value !== undefined && typeof value !== "string") throw new Error(`${key} must be a string.`);
    return value;
  }
  const brokerUrl = get("brokerUrl");
  if (brokerUrl === undefined) return undefined;
  validateBrokerUrl(brokerUrl);
  const namespace = get("namespace") ?? "pi/agents";
  if (namespace.length > 128 || !/^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/i.test(namespace)) {
    throw new Error("namespace must contain only letters, digits, underscores, hyphens, and separating slashes.");
  }
  const agentName = get("agentName") ?? (validName(fallbackName) ? fallbackName : "Pi");
  if (!validName(agentName)) throw new Error("agentName must be 1–80 printable characters without surrounding whitespace.");
  const inboundMode = get("inboundMode") ?? "wake";
  if (inboundMode !== "notify" && inboundMode !== "wake") throw new Error("inboundMode must be notify or wake.");
  const username = get("username");
  const password = get("password");
  if (password !== undefined && !username) throw new Error("MQTT username is required when a password is set.");
  return { brokerUrl, namespace, agentName, inboundMode,
    ...(username ? { username } : {}), ...(password !== undefined ? { password } : {}) };
}

export async function loadSettings(path: string, env = process.env, fallbackName = "Pi"): Promise<Settings | undefined> {
  return resolveSettings(await readSettings(path), env, fallbackName);
}

export async function verifyAndSaveSettings(path: string, draft: Record<string, unknown>, env: NodeJS.ProcessEnv,
  fallbackName: string | undefined, verify: (settings: Settings) => Promise<void>): Promise<Settings> {
  const settings = resolveSettings(draft, env, fallbackName);
  if (!settings) throw new Error("A broker URL is required.");
  await verify(settings);

  const saved = { ...draft };
  if (env.PI_MQTT_PASSWORD !== undefined) delete saved.password;
  const dir = dirname(path);
  let temp: string | undefined;
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    temp = await mkdtemp(join(dir, ".mqtt-setup-"));
    const file = join(temp, "settings.json");
    await writeFile(file, `${JSON.stringify(saved, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    await rename(file, path);
  } catch {
    throw new Error("Could not save MQTT settings. Check that the MQTT settings directory is writable.");
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true }).catch(() => {});
  }
  return settings;
}
