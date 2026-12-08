import { Env, publishOrQueue } from "./mqtt";

export type { Env };

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (request.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405 });
    }

    try {
      const rawBody = await request.text();
      const bodyJson = JSON.parse(rawBody);

      // 1. Входящий Webhook от Telegram Bot
      if (bodyJson.message && bodyJson.message.chat) {
        const chatId = String(bodyJson.message.chat.id);
        const text = (bodyJson.message.text || "").trim();
        const parts = text.split(/\s+/);
        const cmd = parts[0].toLowerCase();

        const adminPass = env.ADMIN_PASSWORD || "";
        const operatorPass = env.OPERATOR_PASSWORD || "";

        if (cmd === "/login") {
          const roleArg = (parts[1] || "").toLowerCase();
          const passArg = parts[2] || "";

          if (roleArg === "admin" && adminPass && passArg === adminPass) {
            await env.BILLIARDS_KV.put(`role:${chatId}`, "ADMIN");
            ctx.waitUntil(sendTelegramMessage(env, chatId, "✅ <b>Успешно!</b> Вам предоставлены права <b>Администратора</b>."));
            return new Response("OK", { status: 200 });
          } else if (roleArg === "operator" && operatorPass && passArg === operatorPass) {
            await env.BILLIARDS_KV.put(`role:${chatId}`, "OPERATOR");
            ctx.waitUntil(sendTelegramMessage(env, chatId, "✅ <b>Успешно!</b> Вам предоставлены права <b>Оператора</b>."));
            return new Response("OK", { status: 200 });
          } else {
            ctx.waitUntil(sendTelegramMessage(env, chatId, "❌ <b>Ошибка!</b> Неверная роль или пароль."));
            return new Response("OK", { status: 200 });
          }
        }

        const userRole = await env.BILLIARDS_KV.get(`role:${chatId}`);
        if (!userRole) {
          ctx.waitUntil(sendTelegramMessage(env, chatId, "🔒 <b>Доступ ограничен.</b> Авторизуйтесь у администратора."));
          return new Response("OK", { status: 200 });
        }

        const targetTableNum = parts[1];
        const argValue = parts[2] ? Number(parts[2]) : null;

        if (text.includes("Получить информацию") || cmd === "/status" || cmd === "/start") {
          const topic =
            cmd === "/status" && parts[1]
              ? `billiards/${env.CLUB_PREFIX}_table${parts[1]}/cmd`
              : "billiards/all/cmd";
          ctx.waitUntil(publishOrQueue(env, ctx, topic, { event: "REQUEST_STATUS", requestedBy: chatId }, `cmd_${Date.now()}`));
          return new Response("OK", { status: 200 });
        }

        const managementCommands = ["/reset_time", "/test_light", "/reset_cash", "/set_price", "/set_min", "/ota"];
        if (managementCommands.includes(cmd)) {
          if (userRole !== "ADMIN") {
            ctx.waitUntil(sendTelegramMessage(env, chatId, "⛔ <b>Отказано в доступе.</b>"));
            return new Response("OK", { status: 200 });
          }

          if (!targetTableNum) {
            ctx.waitUntil(sendTelegramMessage(env, chatId, `❌ <b>Ошибка:</b> Не указан номер стола!`));
            return new Response("OK", { status: 200 });
          }

          const targetTopic = `billiards/${env.CLUB_PREFIX}_table${targetTableNum}/cmd`;
          const actionId = `mgmt_${cmd}_${Date.now()}`;

          if (cmd === "/ota") {
            const customUrl = (parts[2] || "").trim();
            if (customUrl && !customUrl.startsWith("https://")) {
              ctx.waitUntil(sendTelegramMessage(env, chatId, "❌ <b>Ошибка:</b> Ссылка на прошивку должна начинаться с <code>https://</code>"));
              return new Response("OK", { status: 200 });
            }

            const otaPayload: Record<string, string> = {
              event: "OTA_UPDATE",
              requestedBy: chatId,
            };
            if (customUrl) {
              otaPayload.url = customUrl;
            }

            ctx.waitUntil(publishOrQueue(env, ctx, targetTopic, otaPayload, actionId));
            ctx.waitUntil(
              sendTelegramMessage(
                env,
                chatId,
                customUrl
                  ? `🚀 <b>OTA-обновление отправлено для стола №${targetTableNum}!</b>\nФайл: <code>${customUrl}</code>`
                  : `🚀 <b>OTA-обновление отправлено для стола №${targetTableNum}!</b>\nПлата возьмёт URL из <code>secrets.h</code>.`
              )
            );
          } else if (cmd === "/reset_time") {
            ctx.waitUntil(publishOrQueue(env, ctx, targetTopic, { event: "RESET_SESSION", requestedBy: chatId }, actionId));
          } else if (cmd === "/test_light") {
            const rawMinutes = parts[2];
            const minutes = rawMinutes !== undefined ? Number(rawMinutes) : null;

            if (rawMinutes !== undefined && (minutes === null || !Number.isFinite(minutes) || minutes <= 0)) {
              ctx.waitUntil(
                sendTelegramMessage(
                  env,
                  chatId,
                  "❌ <b>Ошибка:</b> Укажите корректное время в минутах (например: <code>/test_light 2 10</code>)."
                )
              );
              return new Response("OK", { status: 200 });
            }

            const payload: { event: string; requestedBy: string; minutes?: number } = {
              event: "TEST_LIGHT",
              requestedBy: chatId,
            };
            if (minutes !== null) {
              payload.minutes = minutes;
            }

            ctx.waitUntil(publishOrQueue(env, ctx, targetTopic, payload, actionId));
            ctx.waitUntil(
              sendTelegramMessage(
                env,
                chatId,
                minutes !== null
                  ? `💡 <b>Команда теста света отправлена для стола №${targetTableNum}</b> на <b>${minutes} мин</b>.`
                  : `💡 <b>Команда теста света отправлена для стола №${targetTableNum}</b>.`
              )
            );
          } else if (cmd === "/reset_cash") {
            ctx.waitUntil(publishOrQueue(env, ctx, targetTopic, { event: "RESET_CASH", requestedBy: chatId }, actionId));
          } else if (cmd === "/set_price" && argValue !== null && Number.isFinite(argValue) && argValue > 0) {
            ctx.waitUntil(publishOrQueue(env, ctx, targetTopic, { event: "SET_PRICE_1H", value: argValue, requestedBy: chatId }, actionId));
          } else if (cmd === "/set_min" && argValue !== null && Number.isFinite(argValue) && argValue >= 1) {
            ctx.waitUntil(publishOrQueue(env, ctx, targetTopic, { event: "SET_MIN_THRESHOLD", value: argValue, requestedBy: chatId }, actionId));
          }
        }
      }

      // 2. Входящий Webhook от Finik (Платежи) с защитой от дублей
      const { status, amount, transactionId, transactionType, fields } = bodyJson;
      if (status === "SUCCEEDED" && transactionType === "DEBIT") {
        if (!transactionId) {
          console.warn("⚠️ Получен платёж без transactionId, пропускаем для безопасности");
          return new Response(JSON.stringify({ status: "ignored_no_tx_id" }), { status: 200 });
        }

        const uniqueTxKey = `pay_tx_${transactionId}`;
        const alreadyProcessed = await env.BILLIARDS_KV.get(uniqueTxKey);
        if (alreadyProcessed) {
          console.log(`🔁 Дубликат платежа TX: ${transactionId} проигнорирован (уже обработан: ${alreadyProcessed})`);
          return new Response(JSON.stringify({ status: "duplicate_ignored" }), { status: 200 });
        }

        const numericAmount = Number(amount);
        if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
          console.warn(`⚠️ Некорректная сумма платежа для TX ${transactionId}: ${amount}`);
          return new Response(JSON.stringify({ status: "invalid_amount" }), { status: 200 });
        }

        const payerName = fields?.qrComment || "Неизвестный";
        const tableName = fields?.name || "Стол №1";

        let deviceId = fields?.qrId;
        let tableNum = "1";
        if (!deviceId) {
          const tableMatch = tableName.match(/(?:стол|№)\s*(\d+)/i) || tableName.match(/(\d+)(?!.*\d)/);
          tableNum = tableMatch ? tableMatch[1] : "1";
          deviceId = `${env.CLUB_PREFIX}_table${tableNum}`;
        } else {
          const match = String(deviceId).match(/(\d+)/);
          if (match) tableNum = match[1];
        }

        const targetTopic = `billiards/${deviceId}/cmd`;
        const payload = {
          event: "PAYMENT_SUCCESS",
          amount: numericAmount,
          txId: transactionId,
          payer: payerName,
          deviceId,
          tableName,
          timestamp: Math.floor(Date.now() / 1000)
        };

        ctx.waitUntil(
          (async () => {
            const queuedOrSent = await publishOrQueue(env, ctx, targetTopic, payload, uniqueTxKey);
            if (queuedOrSent) {
              await env.BILLIARDS_KV.put(
                uniqueTxKey,
                JSON.stringify({ processedAt: new Date().toISOString(), deviceId, amount: numericAmount }),
                { expirationTtl: 172800 }
              );
              console.log(`🚀 Payment processed for TX: ${transactionId}. Amount: ${numericAmount}. Topic: [${targetTopic}]`);
            }
          })()
        );
      }

      return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    } catch (err: any) {
      console.error("Webhook error:", err);
      return new Response(`Server Error: ${err.message}`, { status: 500 });
    }
  }
};

async function sendTelegramMessage(env: Env, chatId: string, text: string): Promise<void> {
  try {
    const url = `https://api.telegram.org/bot${env.TG_BOT_TOKEN}/sendMessage`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: "HTML" })
    });
    if (!res.ok) {
      console.warn(`⚠️ Telegram sendMessage HTTP ${res.status}`);
    }
  } catch (err) {
    console.warn("⚠️ Ошибка отправки сообщения в Telegram:", err);
  }
}
