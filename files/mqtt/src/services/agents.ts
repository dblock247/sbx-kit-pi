import { randomUUID } from "node:crypto";
import { connect, type IClientOptions, type MqttClient } from "mqtt";
import { validName, type Settings } from "../config/extension.js";

const ID = /^[a-z0-9_-]{1,80}$/i;
const MAX_TEXT_BYTES = 4096;
const EXPIRY = 90;
const TIMEOUT = 5000;

export interface Peer { id: string; name: string }
export interface DirectMessage { id: string; from: string; to: string; text: string }

function bounded<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([promise, new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("MQTT acknowledgment timed out; outcome unknown.")), TIMEOUT);
  })]).finally(() => clearTimeout(timer));
}

function validText(value: unknown): value is string {
  return typeof value === "string" && Boolean(value.trim()) && Buffer.byteLength(value) <= MAX_TEXT_BYTES &&
    !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/u.test(value);
}

function decode(payload: Buffer): Record<string, unknown> | undefined {
  if (!payload.length || payload.length > 16 * 1024) return;
  try {
    const decoded: unknown = JSON.parse(payload.toString("utf8"));
    if (decoded && typeof decoded === "object" && !Array.isArray(decoded)) return decoded as Record<string, unknown>;
  } catch { /* A peer can publish non-JSON; drop it without affecting the session. */ }
}

export function resolvePeer(peers: Peer[], target: string): Peer {
  const exact = peers.find(peer => peer.id === target);
  if (exact) return exact;
  const matches = peers.filter(peer => peer.name === target);
  if (matches.length > 1) throw new Error("That name is ambiguous; use the full agent ID from the roster.");
  if (!matches[0]) throw new Error("No online agent with that ID or name. Check the roster.");
  return matches[0];
}

function connectionOptions(settings: Settings): IClientOptions {
  return {
    protocolVersion: 5, clean: true, clientId: `pi-${randomUUID()}`,
    reconnectPeriod: TIMEOUT, connectTimeout: TIMEOUT, resubscribe: false, queueQoSZero: false,
    rejectUnauthorized: true,
    ...(settings.username !== undefined ? { username: settings.username } : {}),
    ...(settings.password !== undefined ? { password: settings.password } : {}),
  };
}

async function subscribeToAgentTopics(client: MqttClient, namespace: string, id: string) {
  const grants = await bounded(client.subscribeAsync({
    [`${namespace}/presence/+`]: { qos: 1 },
    [`${namespace}/inbox/${id}`]: { qos: 1, rh: 2, rap: true },
  }));
  if (grants.length !== 2 || grants.some(grant => grant.qos !== 1)) throw new Error("MQTT subscriptions not granted at QoS 1.");
}

export async function probeConnection(settings: Settings, id: string, connectClient = connect): Promise<void> {
  if (!ID.test(id)) throw new Error("Invalid Pi session ID for MQTT.");
  let client: MqttClient | undefined;
  try {
    const probe = connectClient(settings.brokerUrl, { ...connectionOptions(settings), reconnectPeriod: 0 });
    client = probe;
    probe.on("error", () => {});
    await bounded(new Promise<void>((resolve, reject) => {
      probe.once("connect", () => resolve());
      probe.once("error", reject);
      probe.once("close", () => reject(new Error("MQTT connection closed.")));
    }));
  } catch (error) {
    if (client) await client.endAsync(true).catch(() => {});
    const { code, reasonCode } = (error ?? {}) as { code?: unknown; reasonCode?: unknown };
    if ([code, reasonCode].some(value => value === 134 || value === 135)) {
      throw new Error("MQTT login was rejected. Check the username, password, and broker authentication settings.");
    }
    throw new Error("Could not connect to MQTT. Check the listener URL, TLS certificate, and sandbox network access.");
  }
  try {
    await subscribeToAgentTopics(client, settings.namespace, id);
  } catch {
    throw new Error("MQTT connected, but the required subscriptions were not granted at QoS 1. Check the broker topic rules.");
  } finally {
    await client.endAsync(true).catch(() => {});
  }
}

export function openAgents(settings: Settings, id: string, callbacks: {
  status: (status: string) => void;
  received: (message: DirectMessage) => void;
}, connectClient = connect) {
  if (!ID.test(id)) throw new Error("Invalid Pi session ID for MQTT.");
  const presencePrefix = `${settings.namespace}/presence/`;
  const presence = `${presencePrefix}${id}`;
  const inboxPrefix = `${settings.namespace}/inbox/`;
  const inboxTopic = `${inboxPrefix}${id}`;
  const peers = new Map<string, Peer & { expires: number }>();
  const seen = new Map<string, number>();
  const inbox: DirectMessage[] = [];
  let ready = false;
  let closed = false;
  let generation = 0;
  let sending = 0;
  let refresh: ReturnType<typeof setInterval> | undefined;
  const client = connectClient(settings.brokerUrl, {
    ...connectionOptions(settings),
    will: { topic: presence, payload: Buffer.alloc(0), qos: 1, retain: true },
  });

  function reset() {
    ready = false;
    generation++;
    clearInterval(refresh);
    peers.clear();
  }
  const announce = () => client.publishAsync(presence, JSON.stringify({ v: 1, name: settings.agentName }), {
    qos: 1, retain: true, properties: { messageExpiryInterval: EXPIRY },
  });

  client.on("connect", async () => {
    reset();
    const current = generation;
    try {
      await subscribeToAgentTopics(client, settings.namespace, id);
      if (closed || current !== generation) return;
      await bounded(announce());
      if (closed || current !== generation) return;
      ready = true;
      callbacks.status("online");
      refresh = setInterval(() => {
        if (ready && client.connected) void bounded(announce()).catch(() => callbacks.status("presence refresh failed"));
      }, 30_000);
    } catch {
      if (!closed && current === generation) callbacks.status("broker setup failed (check QoS and topic permissions)");
    }
  });
  client.on("close", () => { reset(); if (!closed) callbacks.status("offline; reconnecting"); });
  client.on("error", () => { if (!closed) callbacks.status("connection error (check broker URL, TLS, and credentials)"); });

  client.on("message", (topic, payload, packet) => {
    if (closed) return;
    if (topic.startsWith(presencePrefix)) {
      const peerId = topic.slice(presencePrefix.length);
      if (!ID.test(peerId) || peerId === id) return;
      if (!payload.length) { peers.delete(peerId); return; }
      const record = decode(payload);
      if (record?.v !== 1 || !validName(record.name)) return;
      if (peers.size >= 256 && !peers.has(peerId)) peers.delete(peers.keys().next().value!);
      const ttl = Math.min(EXPIRY, packet.properties?.messageExpiryInterval ?? EXPIRY);
      peers.set(peerId, { id: peerId, name: record.name, expires: Date.now() + 1000 * ttl });
      return;
    }
    if (topic !== inboxTopic || packet.retain) return;
    const record = decode(payload);
    if (record?.v !== 1 || record.to !== id || typeof record.id !== "string" || !ID.test(record.id) ||
      typeof record.from !== "string" || !ID.test(record.from) || record.from === id || !validText(record.text)) return;
    const key = `${record.from}/${record.id}`;
    if ((seen.get(key) ?? 0) > Date.now()) return;
    if (seen.size >= 512) seen.delete(seen.keys().next().value!);
    seen.set(key, Date.now() + EXPIRY * 1000);
    const message = { id: record.id, from: record.from, to: id, text: record.text };
    if (inbox.length === 50) inbox.shift();
    inbox.push(message);
    callbacks.received(message);
  });

  function list(): Peer[] {
    for (const [peerId, peer] of peers) if (peer.expires <= Date.now()) peers.delete(peerId);
    return [...peers.values()].map(({ id, name }) => ({ id, name }));
  }

  return {
    list,
    inbox: () => inbox.slice(),
    async send(target: string, text: string) {
      if (!ready || !client.connected) throw new Error("MQTT is not online.");
      if (!validText(text)) throw new Error("Message must be 1–4096 bytes of text without terminal control characters.");
      const peer = resolvePeer(list(), target);
      const message = { v: 1, id: randomUUID(), from: id, to: peer.id, text };
      if (sending >= 4) throw new Error("Too many sends awaiting acknowledgment.");
      sending++;
      const publish = client.publishAsync(`${inboxPrefix}${peer.id}`, JSON.stringify(message), {
        qos: 1, retain: false, properties: { messageExpiryInterval: EXPIRY },
      }).finally(() => { sending--; });
      const ack = await bounded(publish);
      if (ack?.cmd === "puback" && ack.reasonCode === 16) throw new Error("The broker reports no matching subscriber; the recipient may have disconnected.");
      return { id: message.id, to: peer.id, delivery: "broker-accepted" as const };
    },
    async close() {
      if (closed) return;
      closed = true;
      reset();
      try {
        if (!client.connected) { await client.endAsync(true); return; }
        await bounded(client.publishAsync(presence, "", { qos: 1, retain: true }));
        await bounded(client.endAsync());
      } catch { await client.endAsync(true); }
    },
  };
}
