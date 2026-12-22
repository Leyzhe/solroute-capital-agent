/**
 * MultiHopper Dual-Transport Client (REST v1 + Streamable HTTP MCP JSON-RPC 2.0)
 * Official Endpoints:
 *   - Devnet REST : https://devnet.multihopper.com/api/v1
 *   - Mainnet REST: https://multihopper.com/api/v1
 *   - Hosted MCP  : https://multihopper.com/api/mcp (Protocol 2025-06-18 / 2025-03-26)
 */

import crypto from "node:crypto";

export const ENVIRONMENTS = {
  devnet: {
    name: "devnet",
    restBase: "https://devnet.multihopper.com/api/v1",
    mcpUrl: "https://multihopper.com/api/mcp",
    solanaRpc: "https://api.devnet.solana.com",
    keyPrefix: "mh_test_",
  },
  mainnet: {
    name: "mainnet",
    restBase: "https://multihopper.com/api/v1",
    mcpUrl: "https://multihopper.com/api/mcp",
    solanaRpc: "https://api.mainnet-beta.solana.com",
    keyPrefix: "mh_live_",
  },
};

export class MultiHopperClient {
  constructor({ env = "devnet", apiKey = process.env.MULTIHOPPER_API_KEY || "" } = {}) {
    this.config = ENVIRONMENTS[env] || ENVIRONMENTS.devnet;
    this.apiKey = apiKey.trim();
  }

  hasLiveKey() {
    return Boolean(this.apiKey && (this.apiKey.startsWith("mh_test_") || this.apiKey.startsWith("mh_live_")));
  }

  buildHeaders(idempotencyKey = null) {
    const h = {
      "Content-Type": "application/json",
      "Accept": "application/json, text/event-stream",
    };
    if (this.apiKey) {
      h["x-api-key"] = this.apiKey;
    }
    if (idempotencyKey) {
      h["Idempotency-Key"] = idempotencyKey;
    }
    return h;
  }

  /**
   * Live MCP JSON-RPC 2.0 Discovery (`initialize` and `tools/list` work without an API key per MultiHopper docs)
   */
  async listMcpTools() {
    const payload = {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    };
    const res = await fetch(this.config.mcpUrl, {
      method: "POST",
      headers: this.buildHeaders(),
      body: JSON.stringify(payload),
    });
    const raw = await res.text();
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      const dataLine = raw.split("\n").find((ln) => ln.startsWith("data:"));
      parsed = dataLine ? JSON.parse(dataLine.slice(5).trim()) : { raw };
    }
    const tools = parsed?.result?.tools || [];
    return {
      endpoint: this.config.mcpUrl,
      httpStatus: res.status,
      toolCount: tools.length,
      tools: tools.map((t) => ({
        name: t.name,
        description: (t.description || "").slice(0, 140),
      })),
    };
  }

  /**
   * Call any MultiHopper MCP tool over Streamable HTTP JSON-RPC 2.0
   */
  async callMcpTool(name, args = {}) {
    const payload = {
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method: "tools/call",
      params: { name, arguments: args },
    };
    const res = await fetch(this.config.mcpUrl, {
      method: "POST",
      headers: this.buildHeaders(),
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      const dataLine = text.split("\n").find((ln) => ln.startsWith("data:"));
      return dataLine ? JSON.parse(dataLine.slice(5).trim()) : { raw: text };
    }
  }

  /**
   * Step 1: POST /transfers/estimate
   * Supports standard hop count or custom route dry-run validation.
   */
  async estimateTransfer(params) {
    if (!this.hasLiveKey()) {
      return this._simulateEstimate(params);
    }
    const res = await fetch(`${this.config.restBase}/transfers/estimate`, {
      method: "POST",
      headers: this.buildHeaders(),
      body: JSON.stringify(params),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(`MultiHopper estimate error (${res.status}): ${JSON.stringify(data)}`);
    }
    return { mode: "live", ...data };
  }

  /**
   * Step 2: POST /transfers
   * Supports single `recipientWallet`, multi-destination `destinations` (up to 20), and `route.hops` custom bundles.
   */
  async createTransfer(params, idempotencyKey = crypto.randomUUID()) {
    if (!this.hasLiveKey()) {
      return this._simulateCreate(params);
    }
    const res = await fetch(`${this.config.restBase}/transfers`, {
      method: "POST",
      headers: this.buildHeaders(idempotencyKey),
      body: JSON.stringify(params),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(`MultiHopper create error (${res.status}): ${JSON.stringify(data)}`);
    }
    return { mode: "live", ...data };
  }

  /**
   * Step 3: POST /transfers/:id/prepare
   * Always sends a fresh Idempotency-Key so expired blockhashes (>60s) can cleanly resume.
   */
  async prepareTransfer(transferId) {
    if (!this.hasLiveKey()) {
      return this._simulatePrepare(transferId);
    }
    const res = await fetch(`${this.config.restBase}/transfers/${transferId}/prepare`, {
      method: "POST",
      headers: this.buildHeaders(crypto.randomUUID()),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(`MultiHopper prepare error (${res.status}): ${JSON.stringify(data)}`);
    }
    return { mode: "live", ...data };
  }

  /**
   * Step 4: POST /transfers/:id/confirm-broadcast
   * Invoked twice per transfer:
   *   1) Immediately after keeperFundingTx confirms (prevents double-funding on interruption)
   *   2) After routeInitTxs, orchestratorInitTx, sessionInitTxs, and dispersionInitTxs confirm
   */
  async confirmBroadcast(transferId, signaturesPayload) {
    if (!this.hasLiveKey()) {
      return {
        mode: "simulation",
        transferId,
        status: signaturesPayload.orchestratorInitSignature ? "processing" : "keeper_funded",
        recordedSignatures: signaturesPayload,
        updatedAt: new Date().toISOString(),
      };
    }
    const res = await fetch(`${this.config.restBase}/transfers/${transferId}/confirm-broadcast`, {
      method: "POST",
      headers: this.buildHeaders(crypto.randomUUID()),
      body: JSON.stringify(signaturesPayload),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(`MultiHopper confirm-broadcast error (${res.status}): ${JSON.stringify(data)}`);
    }
    return { mode: "live", ...data };
  }

  /**
   * Step 5: GET /transfers/:id & GET /usage (tracks qualifying volume & 0.25% partner revenue share)
   */
  async getTransfer(transferId) {
    if (!this.hasLiveKey()) {
      return {
        mode: "simulation",
        id: transferId,
        status: "completed",
        complianceScreening: "TRM_LABS_CLEARED",
      };
    }
    const res = await fetch(`${this.config.restBase}/transfers/${transferId}`, {
      method: "GET",
      headers: this.buildHeaders(),
    });
    return await res.json();
  }

  async getPartnerUsage() {
    if (!this.hasLiveKey()) {
      return {
        mode: "simulation",
        partnerFeeShareBps: 25,
        protocolFeeBps: 50,
        note: "Set MULTIHOPPER_API_KEY (mh_test_... or mh_live_...) to pull live integration volume.",
      };
    }
    const res = await fetch(`${this.config.restBase}/usage`, {
      method: "GET",
      headers: this.buildHeaders(),
    });
    return await res.json();
  }

  _simulateEstimate(params) {
    const hops = params.route?.hops?.length || Number(params.hops || 7);
    const destCount = Array.isArray(params.destinations) ? params.destinations.length : 1;
    const raw = BigInt(params.amountRaw || "1000000000");
    const decimals = Number(params.tokenDecimals ?? 9);
    const tokens = Number(raw) / Math.pow(10, decimals);
    const flatLamports = hops * 6000 + (destCount > 1 ? destCount * 5000 : 0);
    const requiredUpFrontLamports = flatLamports + hops * 2039280;
    return {
      mode: "simulation",
      tier: "standard",
      percentFeeBps: 50,
      partnerRevenueShareBps: 25,
      totalFlatFeeLamports: flatLamports,
      sol: {
        requiredSolUpFrontLamports: requiredUpFrontLamports,
        refundableRentLamports: hops * 2039280,
      },
      estimatedAmountTokens: tokens,
      hops,
      destinationsCount: destCount,
      trmComplianceReady: true,
    };
  }

  _simulateCreate(params) {
    const hops = params.route?.hops?.length || Number(params.hops || 5);
    const hopNodes = params.route?.hops
      ? params.route.hops.map((h, i) => ({
          index: i + 1,
          type: h.bundle ? `bundle:${h.bundle}` : "custom_wallet",
          node: h.wallet || `HopPool_${h.bundle.toUpperCase()}_${crypto.randomBytes(3).toString("hex")}`,
          waitSeconds: h.waitSeconds,
        }))
      : Array.from({ length: hops }, (_, i) => ({
          index: i + 1,
          type: "auto_ephemeral",
          node: `VaultHop_${i + 1}_${crypto.randomBytes(3).toString("hex")}`,
          waitSeconds: Math.floor(Number(params.arrivalSeconds || 300) / hops),
        }));

    return {
      mode: "simulation",
      id: Math.floor(10000 + Math.random() * 90000),
      externalId: params.externalId || `sr-${Date.now()}`,
      status: "awaiting_signature",
      tokenSymbol: params.tokenSymbol || "SOL",
      amountRaw: params.amountRaw,
      hops: hopNodes.length,
      routeTopology: hopNodes,
      destinations: params.destinations || [{ wallet: params.recipientWallet, amountRaw: params.amountRaw }],
      createdAt: new Date().toISOString(),
    };
  }

  _simulatePrepare(transferId) {
    return {
      mode: "simulation",
      transfer: { id: transferId, status: "prepared" },
      preparedTxs: {
        keeperFundingTx: null,
        routeInitTxs: null,
        orchestratorInitTx: null,
        sessionInitTxs: null,
        dispersionInitTxs: null,
        note: "Dry-run mode: supply mh_test_ / mh_live_ key for live MultiHopper unsigned bundles, or execute Devnet On-Chain Proof anchor.",
      },
    };
  }
}
