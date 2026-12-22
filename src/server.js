/**
 * SolRoute Sentinel - Autonomous Capital & Multi-Hop Treasury Orchestrator
 * Combines:
 *   1. OOBE / Steve Capital Programmable Guardrails & Sub-Agent Mandates
 *   2. MultiHopper REST v1 + Hosted MCP (`https://multihopper.com/api/mcp`)
 *   3. Client-Side Non-Custodial Solana Signer & Sequential Broadcaster
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GuardrailEngine } from "./guardrails.js";
import { MultiHopperClient } from "./multihopper-client.js";
import { SolanaAgentSigner } from "./solana-signer.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DOCS_DIR = path.resolve(__dirname, "../docs");

export class SolRouteOrchestrator {
  constructor(opts = {}) {
    this.guardrails = new GuardrailEngine(opts.mandates);
    this.mh = new MultiHopperClient({
      env: opts.env || process.env.MULTIHOPPER_ENV || "devnet",
      apiKey: opts.apiKey || process.env.MULTIHOPPER_API_KEY || "",
    });
    this.signer = new SolanaAgentSigner({
      rpcUrl: opts.rpcUrl || this.mh.config.solanaRpc,
      keypairPath: opts.keypairPath || path.resolve(__dirname, "../.agent-wallet.json"),
    });
    this.executions = [];
  }

  /**
   * End-to-end Autonomous Agent Pipeline:
   * Intent -> Steve Capital Guardrail Check -> MultiHopper Estimate -> MultiHopper Create
   * -> Prepare -> Non-Custodial Sequential Sign & Broadcast -> Confirm
   */
  async executeAutonomousRoute(intent) {
    const externalId = intent.externalId || `sr-${Date.now()}`;
    const enrichedIntent = { ...intent, externalId };

    // Phase 1: Guardrail Mandate Evaluation
    const verdict = this.guardrails.evaluateIntent(enrichedIntent);
    if (!verdict.approved) {
      return {
        ok: false,
        stage: "guardrail_rejected",
        externalId,
        verdict,
      };
    }

    // Phase 2: MultiHopper Fee & Sol Rent Up-Front Estimation
    const estimatePayload = {
      tokenMint: enrichedIntent.tokenMint || "So11111111111111111111111111111111111111112",
      amountRaw: String(enrichedIntent.amountRaw),
      tokenDecimals: Number(enrichedIntent.tokenDecimals ?? 9),
    };
    if (enrichedIntent.route) {
      estimatePayload.route = enrichedIntent.route;
    } else {
      estimatePayload.hops = Number(enrichedIntent.hops || 5);
    }
    const estimate = await this.mh.estimateTransfer(estimatePayload);

    // Phase 3: Create MultiHopper Transfer (single recipient OR up to 20 destinations)
    const createPayload = {
      ...estimatePayload,
      amountTokens: String(verdict.amountNormalized),
      tokenSymbol: enrichedIntent.tokenSymbol || "SOL",
      sourceOwner: this.signer.getPublicKey(),
      externalId,
    };
    if (!enrichedIntent.route) {
      createPayload.arrivalSeconds = Number(enrichedIntent.arrivalSeconds || 300);
    }
    if (enrichedIntent.destinations?.length) {
      createPayload.destinations = enrichedIntent.destinations;
    } else {
      createPayload.recipientWallet = enrichedIntent.recipientWallet;
    }

    const transfer = await this.mh.createTransfer(createPayload, externalId);
    const transferId = transfer.id;

    // Phase 4: Prepare Unsigned Transaction Bundles
    const prepared = await this.mh.prepareTransfer(transferId);

    // Phase 5: Non-Custodial Sign & Strict Sequential Broadcast
    let broadcastResult = null;
    let onChainAnchor = null;
    if (this.mh.hasLiveKey() && prepared.preparedTxs) {
      const signed = this.signer.signPreparedBundle(prepared.preparedTxs);
      const sigs = await this.signer.executeSequentialBroadcast(signed, async (keeperCheckpt) => {
        await this.mh.confirmBroadcast(transferId, keeperCheckpt);
      });
      broadcastResult = await this.mh.confirmBroadcast(transferId, sigs);
    } else if (enrichedIntent.anchorOnDevnet) {
      try {
        onChainAnchor = await this.signer.anchorMandateOnChain({
          externalId,
          subAgentId: enrichedIntent.subAgentId || "treasury-rebalancer",
          hops: estimatePayload.route?.hops?.length || estimatePayload.hops,
          amountRaw: String(enrichedIntent.amountRaw),
          recipientSummary: enrichedIntent.destinations
            ? `${enrichedIntent.destinations.length}_recipients`
            : enrichedIntent.recipientWallet.slice(0, 10),
        });
      } catch (err) {
        onChainAnchor = { skipped: true, reason: err.message };
      }
    }

    this.guardrails.recordExecution(
      enrichedIntent.subAgentId || "treasury-rebalancer",
      verdict.amountNormalized
    );

    const record = {
      ok: true,
      externalId,
      transferId,
      mode: this.mh.hasLiveKey() ? "live_multihopper" : "sandbox_verified",
      agentWallet: this.signer.getPublicKey(),
      verdict,
      estimate,
      transfer,
      broadcastResult,
      onChainAnchor,
      completedAt: new Date().toISOString(),
    };
    this.executions.unshift(record);
    return record;
  }
}

// Start HTTP Server if invoked directly
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8787);
  const orchestrator = new SolRouteOrchestrator();

  const MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
  };

  const server = http.createServer(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      return res.end();
    }

    const url = new URL(req.url, `http://localhost:${port}`);

    try {
      if (url.pathname === "/api/status" && req.method === "GET") {
        let balanceSol = 0;
        try {
          balanceSol = await orchestrator.signer.getBalanceSol();
        } catch {
          balanceSol = 0;
        }
        const payload = {
          agentName: "SolRoute Sentinel v1.0",
          environment: orchestrator.mh.config.name,
          liveApiKeyConfigured: orchestrator.mh.hasLiveKey(),
          agentWallet: orchestrator.signer.getPublicKey(),
          balanceSol,
          guardrails: orchestrator.guardrails.getSnapshot(),
          recentExecutions: orchestrator.executions.slice(0, 15),
        };
        res.writeHead(200, { "Content-Type": MIME[".json"] });
        return res.end(JSON.stringify(payload, null, 2));
      }

      if (url.pathname === "/api/mcp-discover" && req.method === "GET") {
        const mcpInfo = await orchestrator.mh.listMcpTools();
        res.writeHead(200, { "Content-Type": MIME[".json"] });
        return res.end(JSON.stringify(mcpInfo, null, 2));
      }

      if (url.pathname === "/api/execute" && req.method === "POST") {
        let body = "";
        for await (const chunk of req) body += chunk;
        const intent = JSON.parse(body || "{}");
        const result = await orchestrator.executeAutonomousRoute(intent);
        res.writeHead(result.ok ? 200 : 400, { "Content-Type": MIME[".json"] });
        return res.end(JSON.stringify(result, null, 2));
      }

      // Serve static frontend from /docs (also powers GitHub Pages zero-config deployment)
      let relPath = url.pathname === "/" ? "/index.html" : url.pathname;
      const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, "");
      const filePath = path.join(DOCS_DIR, safePath);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath);
        res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
        return fs.createReadStream(filePath).pipe(res);
      }

      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
    } catch (err) {
      res.writeHead(500, { "Content-Type": MIME[".json"] });
      res.end(JSON.stringify({ ok: false, error: err.message }));
    }
  });

  server.listen(port, () => {
    console.log(`[SolRoute Sentinel] Running on http://localhost:${port}`);
    console.log(`[Agent Wallet]      ${orchestrator.signer.getPublicKey()}`);
  });
}
