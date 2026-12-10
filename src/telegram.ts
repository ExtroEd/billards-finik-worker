import { Env, publishOrQueue } from "./mqtt";

type Role = "ADMIN" | "OPERATOR";

interface CommandContext {
  env: Env;
  ctx: ExecutionContext;
  chatId: string;
  userRole: Role;
  parts: string[];
}

interface ManagementCommandSpec {
  event: string;
  usage: string;
  requiresTable: boolean;
  numberArg?: {
    label: string;
    min: number;
    required: boolean;
  };
  buildPayload?: (
    ctx: CommandContext,
    tableNum: string,
    numArg: number | null,
    rawArg2?: string
  ) =>
    | {
        payload: Record<string, unknown>;
        replyHtml: string;
      }
    | { errorHtml: string };
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

const MANAGEMENT_COMMANDS: Record<string, ManagementCommandSpec> = {
  "/reset_time": {
    event: "RESET_SESSION",
    usage: "<code>/reset_time 2</code>",
    requiresTable: true,
  },
  "/test_light": {
    event: "TEST_LIGHT",
    usage: "<code>/test_light 2</code> или <code>/test_light 2 10</code>",
    requiresTable: true,
    numberArg: { label: "время в минутах", min: 0.01, required: false },
    buildPayload: ({ chatId }, tableNum, minutes) => {
      const payload: Record<string, unknown> = { event: "TEST_LIGHT", requestedBy: chatId };
      if (minutes !== null) payload.minutes = minutes;
      const replyHtml =
        minutes !== null
          ? `💡 Команда теста света отправлена для стола №${escapeHtml(tableNum)} на <b>${minutes} мин</b>.`
          : `💡 Команда теста света отправлена для стола №${escapeHtml(tableNum)}.`;
      return { payload, replyHtml };
    },
  },
  "/reset_cash": {
    event: "RESET_CASH",
    usage: "<code>/reset_cash 2</code>",
    requiresTable: true,
  },
  "/set_price": {
    event: "SET_PRICE_1H",
    usage: "<code>/set_price 2 300</code>",
    requiresTable: true,
    numberArg: { label: "цену за час (> 0)", min: 0.01, required: true },
  },
  "/set_min": {
    event: "SET_MIN_THRESHOLD",
    usage: "<code>/set_min 2 15</code>",
    requiresTable: true,
    numberArg: { label: "порог (>= 1)", min: 1, required: true },
  },
  "/ota": {
    event: "OTA_UPDATE",
    usage: "<code>/ota 2</code> или <code>/ota 2 https://example.com/fw.bin</code>",
    requiresTable: true,
    buildPayload: ({ chatId }, tableNum, _num, rawArg2) => {
      const customUrl = (rawArg2 || "").trim();
      if (customUrl && !customUrl.startsWith("https://")) {
        return { errorHtml: "❌ Ссылка на прошивку должна начинаться с <code>https://</code>" };
      }
      const payload: Record<string, unknown> = { event: "OTA_UPDATE", requestedBy: chatId };
      if (customUrl) payload.url = customUrl;
      const safeUrl = escapeHtml(customUrl);
      const replyHtml = customUrl
        ? `🚀 OTA-обновление отправлено для стола №${escapeHtml(tableNum)}.\nФайл: <code>${safeUrl}</code>`
        : `🚀 OTA-обновление отправлено для стола №${escapeHtml(tableNum)}. Плата возьмёт URL из <code>secrets.h</code>.`;
      return { payload, replyHtml };
    },
  },
};

function parsePositiveNumber(raw: string | undefined, min: number): number | null {
  if (raw === undefined || raw.trim() === "") return null;
  const normalized = raw.trim().replace(",", ".");
  const num = Number(normalized);
  if (!Number.isFinite(num) || num < min) return null;
  return num;
}

function reply(env: Env, ctx: ExecutionContext, chatId: string, html: string): Response {
  ctx.waitUntil(sendTelegramMessage(env, chatId, html));
  return new Response("OK", { status: 200 });
}

async function handleLogin(env: Env, ctx: ExecutionContext, chatId: string, parts: string[]): Promise<Response> {
  const roleArg = (parts[1] || "").toLowerCase();
  const passArg = parts[2] || "";

  if (roleArg === "admin" && env.ADMIN_PASSWORD && passArg === env.ADMIN_PASSWORD) {
    await env.BILLIARDS_KV.put(`role:${chatId}`, "ADMIN");
    return reply(env, ctx, chatId, "✅ <b>Успешно!</b> Права <b>Администратора</b> выданы.");
  }
  if (roleArg === "operator" && env.OPERATOR_PASSWORD && passArg === env.OPERATOR_PASSWORD) {
    await env.BILLIARDS_KV.put(`role:${chatId}`, "OPERATOR");
    return reply(env, ctx, chatId, "✅ <b>Успешно!</b> Права <b>Оператора</b> выданы.");
  }
  return reply(env, ctx, chatId, "❌ Неверная роль или пароль. Формат: <code>/login admin|operator пароль</code>");
}

function handleStatusCommand(c: CommandContext, cmd: string, text: string): Response {
  const { env, ctx, chatId, parts } = c;
  const hasTableArg = cmd === "/status" && parts[1] !== undefined;

  if (hasTableArg && !/^\d+$/.test(parts[1])) {
    return reply(
      env,
      ctx,
      chatId,
      "❌ Укажите корректный номер стола. Пример: <code>/status 2</code> или <code>/status</code>"
    );
  }

  const topic = hasTableArg ? `billiards/${env.CLUB_PREFIX}_table${parts[1]}/cmd` : "billiards/all/cmd";
  ctx.waitUntil(
    publishOrQueue(env, ctx, topic, { event: "REQUEST_STATUS", requestedBy: chatId }, `cmd_${Date.now()}`)
  );

  const replyText =
    text.includes("Получить информацию") || !hasTableArg
      ? "📡 Запрос статуса всех столов отправлен."
      : `📡 Запрос статуса стола №${escapeHtml(parts[1])} отправлен.`;

  return reply(env, ctx, chatId, replyText);
}

function handleManagementCommand(
  cmd: string,
  spec: ManagementCommandSpec,
  c: CommandContext
): Response {
  const { env, ctx, chatId, userRole, parts } = c;

  if (userRole !== "ADMIN") {
    return reply(env, ctx, chatId, "⛔ Недостаточно прав. Команда доступна только администратору.");
  }

  const tableNum = parts[1];
  if (spec.requiresTable && (!tableNum || !/^\d+$/.test(tableNum))) {
    return reply(env, ctx, chatId, `❌ Укажите корректный номер стола. Пример: ${spec.usage}`);
  }

  let numArg: number | null = null;
  if (spec.numberArg) {
    const rawNum = parts[2];
    const hasNumArg = rawNum !== undefined && rawNum.trim() !== "";

    if (!hasNumArg) {
      if (spec.numberArg.required) {
        return reply(env, ctx, chatId, `❌ Укажите ${escapeHtml(spec.numberArg.label)}. Пример: ${spec.usage}`);
      }
    } else {
      numArg = parsePositiveNumber(rawNum, spec.numberArg.min);
      if (numArg === null) {
        return reply(
          env,
          ctx,
          chatId,
          `❌ Некорректное значение «<code>${escapeHtml(rawNum)}</code>» (${escapeHtml(spec.numberArg.label)}). Пример: ${spec.usage}`
        );
      }
    }
  }

  const safeCmd = escapeHtml(cmd);
  const safeTable = escapeHtml(tableNum);
  let payload: Record<string, unknown> = { event: spec.event, requestedBy: chatId };
  let replyHtml = `✅ Команда <code>${safeCmd}</code> отправлена для стола №${safeTable}.`;

  if (spec.buildPayload) {
    const built = spec.buildPayload(c, tableNum, numArg, parts[2]);
    if ("errorHtml" in built) {
      return reply(env, ctx, chatId, built.errorHtml);
    }
    payload = built.payload;
    replyHtml = built.replyHtml;
  } else if (numArg !== null) {
    payload.value = numArg;
    replyHtml = `✅ Значение <b>${numArg}</b> установлено для стола №${safeTable} (<code>${safeCmd}</code>).`;
  }

  const targetTopic = `billiards/${env.CLUB_PREFIX}_table${tableNum}/cmd`;
  const actionId = `mgmt_${cmd.slice(1)}_${Date.now()}`;
  ctx.waitUntil(publishOrQueue(env, ctx, targetTopic, payload, actionId));
  return reply(env, ctx, chatId, replyHtml);
}

export async function handleTelegramMessage(env: Env, ctx: ExecutionContext, message: any): Promise<Response> {
  const chatId = String(message.chat.id);
  const text = (message.text || "").trim();
  if (!text) {
    return reply(env, ctx, chatId, "❓ Отправьте текстовую команду.");
  }

  const parts = text.split(/\s+/);
  const cmd = parts[0].toLowerCase().split("@")[0];

  if (cmd === "/login") {
    return handleLogin(env, ctx, chatId, parts);
  }

  const userRole = (await env.BILLIARDS_KV.get(`role:${chatId}`)) as Role | null;
  if (!userRole) {
    return reply(env, ctx, chatId, "🔒 Доступ ограничен. Авторизуйтесь через <code>/login</code>.");
  }

  const commandCtx: CommandContext = { env, ctx, chatId, userRole, parts };

  if (text.includes("Получить информацию") || cmd === "/status" || cmd === "/start") {
    return handleStatusCommand(commandCtx, cmd, text);
  }

  const spec = MANAGEMENT_COMMANDS[cmd];
  if (spec) {
    return handleManagementCommand(cmd, spec, commandCtx);
  }

  return reply(env, ctx, chatId, `❓ Неизвестная команда «<code>${escapeHtml(parts[0])}</code>».`);
}

export async function sendTelegramMessage(env: Env, chatId: string, text: string): Promise<void> {
  try {
    const url = `https://api.telegram.org/bot${env.TG_BOT_TOKEN}/sendMessage`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: "HTML" }),
    });
    if (!res.ok) {
      const errBody = await res.text();
      console.warn(`⚠️ Telegram sendMessage HTTP ${res.status}: ${errBody}`);
      if (res.status === 400) {
        const plainText = text.replace(/<[^>]+>/g, "");
        await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, text: plainText }),
        });
      }
    }
  } catch (err) {
    console.warn("⚠️ Ошибка отправки сообщения в Telegram:", err);
  }
}
