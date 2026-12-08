# ⚡ Billiards Club Cloudflare Worker (Backend & Bot)

<div align="center">

  <p><b>Serverless backend, payment webhook processor, and Telegram bot router for automated billiard clubs.</b></p>
  
  <p>
    <img src="https://img.shields.io/badge/Runtime-Cloudflare%20Workers-f38020?style=for-the-badge&logo=cloudflare" alt="Cloudflare Workers">
    <img src="https://img.shields.io/badge/Language-TypeScript-3178c6?style=for-the-badge&logo=typescript" alt="TypeScript">
    <img src="https://img.shields.io/badge/Protocol-MQTT%20over%20WSS-0066cc?style=for-the-badge&logo=mqtt" alt="MQTT">
    <img src="https://img.shields.io/badge/Interface-Telegram%20Bot-2ca5e0?style=for-the-badge&logo=telegram" alt="Telegram">
    <img src="https://img.shields.io/badge/License-GNU%20GPLv3-blue.svg?style=for-the-badge" alt="License">
  </p>
</div>

---

## 🌟 Overview

This repository contains the cloud backend service for the **IoT Billiards Club Management System**. Built on **Cloudflare Workers** using **TypeScript**, it acts as the secure bridge between external payment gateways (Finik), administrators and operators via Telegram, and the physical ESP32/ESP32-S3 table hardware connected through an **EMQX MQTT broker**.

---

## 🔄 Core Features & Workflow

1. **Resilient Payment Processing (Finik Webhooks):**
   - Receives real-time debit transaction webhooks (`status: "SUCCEEDED"`, `transactionType: "DEBIT"`).
   - **Idempotency & Deduplication:** Tracks processed `transactionId` keys in **Cloudflare KV** (`pay_tx_*`, 48h TTL) to prevent duplicate session credits on webhook retries.
   - Automatically resolves target table IDs from `fields.qrId` or `fields.name` with dynamic club prefixes (`${CLUB_PREFIX}_table<N>`).
   - Publishes a `PAYMENT_SUCCESS` payload (amount, transaction ID, payer comment, timestamp) via MQTT (`QoS 1`).

2. **Fault-Tolerant MQTT Delivery & KV Queue (`src/mqtt.ts`):**
   - Connects to the EMQX broker over Secure WebSockets (`wss://<host>:8084/mqtt`) with strict connection and publish timeouts.
   - **Automatic Fallback Queue:** If the MQTT broker is temporarily unreachable, outgoing commands are persisted in **Cloudflare KV** (`queue:*`, 24h TTL) and automatically flushed in order once connectivity recovers.

3. **Telegram Bot Integration & Command Router (`src/index.ts`):**
   - Handles incoming updates from the club's Telegram bot webhook.
   - Supports role-based authentication (`/login admin <password>` / `/login operator <password>`) stored in **Cloudflare KV** (`role:<chatId>`).
   - **Operator & Admin Commands:**
     - `/start`, `/status [table_num]`, or `"Получить информацию"` — requests live telemetry/status from all tables (`billiards/all/cmd`) or a specific table.
   - **Admin-Only Management Commands:**
     - `/reset_time <table_num>` — resets the active game session (`RESET_SESSION`).
     - `/test_light <table_num>` — triggers a table relay/light test (`TEST_LIGHT`).
     - `/reset_cash <table_num>` — clears accumulated cash counters (`RESET_CASH`).
     - `/set_price <table_num> <amount>` — updates the hourly rate (`SET_PRICE_1H`).
     - `/set_min <table_num> <minutes>` — updates the minimum session threshold (`SET_MIN_THRESHOLD`).
     - `/ota <table_num> [https_url]` — triggers Over-The-Air firmware updates (`OTA_UPDATE`) using either a custom HTTPS binary URL or the device's default firmware URL.

---

## 🛠️ Tech Stack

* **Core Runtime:** Cloudflare Workers (V8 Serverless TypeScript environment)
* **Storage & State:** Cloudflare KV (`BILLIARDS_KV` for RBAC roles, payment deduplication, and offline MQTT message queuing)
* **Messaging:** `mqtt` npm package over Secure WebSockets (`WSS` on port `8084`, `QoS 1`)
* **Tooling:** Wrangler CLI, Vitest, Prettier

---

## 📂 Project Structure

```text
├── src/
│   ├── index.ts            # Main Worker entrypoint (Telegram router & Finik payment webhook)
│   └── mqtt.ts             # MQTT over WSS publisher & KV fallback queue processor
├── .editorconfig           # Coding style configurations
├── .prettierrc             # Code formatter rules
├── package.json            # Dependencies & scripts
├── tsconfig.json           # TypeScript configuration
├── vitest.config.mts       # Unit testing configuration
├── wrangler.jsonc          # Cloudflare Worker configuration & environment bindings
└── wrangler.jsonc.example  # Template for environment configuration

```

---

## 🚀 Getting Started & Deployment

### Prerequisites

* Node.js & npm installed
* [Wrangler CLI](https://developers.cloudflare.com/workers/wrangler/install-and-update/) authenticated with your Cloudflare account

### 1. Installation

Clone the repository and install dependencies:

```bash
git clone [https://github.com/your-username/billiards-finik-worker.git](https://github.com/your-username/billiards-finik-worker.git)
cd billiards-finik-worker
npm install

```

### 2. Configuration

Copy the configuration template and fill in your secrets, broker URLs, and Telegram tokens:

```bash
cp wrangler.jsonc.example wrangler.jsonc

```

*(Make sure to configure your `MQTT_BROKER_URL`, `TG_BOT_TOKEN`, passwords, and KV namespace ID inside `wrangler.jsonc`)*

### 3. Local Development

Run the worker locally for testing:

```bash
npx wrangler dev

```

### 4. Deployment to Cloudflare

Deploy your worker to the edge network:

```bash
npx wrangler deploy

```

---

## 📄 License

This project is open-source and available under the terms of the [GNU General Public License v3.0](https://www.google.com/search?q=LICENSE).
