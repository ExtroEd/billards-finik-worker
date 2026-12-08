import mqtt from "mqtt";

export interface Env {
  MQTT_BROKER_URL: string;
  MQTT_USER: string;
  MQTT_PASS: string;
  TG_BOT_TOKEN: string;
  ADMIN_PASSWORD?: string;
  OPERATOR_PASSWORD?: string;
  CLUB_PREFIX: string;
  OTA_FIRMWARE_URL?: string;
  BILLIARDS_KV: KVNamespace;
}

export async function publishOrQueue(
  env: Env,
  ctx: ExecutionContext,
  topic: string,
  payload: unknown,
  uniqueId: string
): Promise<boolean> {
  try {
    await sendMqttWebSocket(env, topic, payload);
    ctx.waitUntil(processKvQueue(env));
    return true;
  } catch (err) {
    console.warn(`⚠️ MQTT недоступен для [${uniqueId}], сохраняем в KV очередь:`, err);
    try {
      await env.BILLIARDS_KV.put(`queue:${uniqueId}`, JSON.stringify({ topic, payload }), {
        expirationTtl: 86400
      });
      return true;
    } catch (kvErr) {
      console.error(`❌ Не удалось сохранить [${uniqueId}] в KV очередь:`, kvErr);
      return false;
    }
  }
}

export async function processKvQueue(env: Env): Promise<void> {
  const list = await env.BILLIARDS_KV.list({ prefix: "queue:" });
  if (!list || list.keys.length === 0) return;

  for (const keyInfo of list.keys) {
    const dataStr = await env.BILLIARDS_KV.get(keyInfo.name);
    if (!dataStr) {
      await env.BILLIARDS_KV.delete(keyInfo.name);
      continue;
    }

    try {
      const { topic, payload } = JSON.parse(dataStr);
      await sendMqttWebSocket(env, topic, payload);
      await env.BILLIARDS_KV.delete(keyInfo.name);
      console.log(`✅ Восстановлено из очереди KV: ${keyInfo.name}`);
    } catch {
      break;
    }
  }
}

export async function sendMqttWebSocket(env: Env, topic: string, payload: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const host = (env.MQTT_BROKER_URL || "")
      .replace(/^wss:\/\//, "")
      .replace(/^mqtts:\/\//, "")
      .replace(/^https:\/\//, "")
      .replace(/:8883$/, "")
      .replace(/:8084$/, "")
      .replace(/\/mqtt$/, "")
      .trim();

    const username = env.MQTT_USER?.trim() || "";
    const password = env.MQTT_PASS?.trim() || "";
    const clientId = `cf_worker_${Math.random().toString(16).substring(2, 8)}`;
    const wsUrl = `wss://${host}:8084/mqtt`;

    const client = mqtt.connect(wsUrl, {
      clientId,
      username,
      password,
      connectTimeout: 6000,
      reconnectPeriod: 0,
      clean: true,
      rejectUnauthorized: false
    });

    const timeout = setTimeout(() => {
      client.end(true);
      reject(new Error("MQTT WebSocket Connection Timeout"));
    }, 7000);

    client.on("connect", () => {
      client.publish(topic, JSON.stringify(payload), { qos: 1 }, (err) => {
        clearTimeout(timeout);
        client.end(true);
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      });
    });

    client.on("error", (err) => {
      clearTimeout(timeout);
      client.end(true);
      reject(err);
    });
  });
}
