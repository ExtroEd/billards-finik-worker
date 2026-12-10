import { Env, publishOrQueue } from "./mqtt";
import { handleTelegramMessage } from "./telegram";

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
        return await handleTelegramMessage(env, ctx, bodyJson.message);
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
          timestamp: Math.floor(Date.now() / 1000),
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
  },
};
