/**
 * CLI Live Verification & On-Chain Proof Demo
 * 1. Connects to live MultiHopper Hosted MCP (`https://multihopper.com/api/mcp`) via JSON-RPC 2.0
 * 2. Executes Steve Capital Guardrail mandate checks (single route, 3-way multi-destination payroll, and policy violation block)
 * 3. Attempts a real Solana Devnet Memo anchor transaction for verifiable Solscan evidence
 */

import { SolRouteOrchestrator } from "./server.js";

async function runDemo() {
  const orchestrator = new SolRouteOrchestrator({ env: "devnet" });
  console.log("=== SOLROUTE SENTINEL: LIVE AUTONOMOUS AGENT VERIFICATION ===");
  console.log("Agent Non-Custodial Signer Pubkey:", orchestrator.signer.getPublicKey());

  // 1. Live MultiHopper MCP Discovery
  console.log("\n[1] Probing Live MultiHopper Hosted MCP Server (https://multihopper.com/api/mcp)...");
  try {
    const mcp = await orchestrator.mh.listMcpTools();
    console.log(`    HTTP ${mcp.httpStatus} | Discovered ${mcp.toolCount} live MCP tools:`);
    console.log("   ", mcp.tools.slice(0, 10).map((t) => t.name).join(", "));
  } catch (e) {
    console.log("    MCP probe warning:", e.message);
  }

  // 2. Custom Bundle Treasury Route + Devnet On-Chain Proof Anchor
  console.log("\n[2] Executing Custom Hop-Bundle Treasury Route (cex -> kol -> cex)...");
  const res1 = await orchestrator.executeAutonomousRoute({
    subAgentId: "treasury-rebalancer",
    amountRaw: "1200000000",
    tokenDecimals: 9,
    tokenSymbol: "SOL",
    recipientWallet: "DQTf1yf1YM4B48PqJyQ53SEWGDM6ib4YBV7P3wm2MCxj",
    route: {
      hops: [
        { bundle: "cex", waitSeconds: 60 },
        { bundle: "kol", waitSeconds: 90 },
        { bundle: "cex", waitSeconds: 90 },
      ],
    },
    anchorOnDevnet: true,
  });
  console.log("    Result:", res1.ok ? "APPROVED & EXECUTED" : "REJECTED", "| TransferID:", res1.transferId);
  if (res1.onChainAnchor?.solscanUrl) {
    console.log("    Live Solscan Proof:", res1.onChainAnchor.solscanUrl);
  } else if (res1.onChainAnchor?.reason) {
    console.log("    Devnet Airdrop/Anchor Note:", res1.onChainAnchor.reason);
  }

  // 3. Multi-Destination Contributor Payroll Dispersion (3 Wallets)
  console.log("\n[3] Executing 3-Destination Payroll Dispersion Route...");
  const res2 = await orchestrator.executeAutonomousRoute({
    subAgentId: "payroll-disperser",
    amountRaw: "1500000000",
    tokenDecimals: 9,
    tokenSymbol: "SOL",
    hops: 5,
    arrivalSeconds: 300,
    destinations: [
      { wallet: "DQTf1yf1YM4B48PqJyQ53SEWGDM6ib4YBV7P3wm2MCxj", amountRaw: "750000000" },
      { wallet: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", amountRaw: "450000000" },
      { wallet: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM", amountRaw: "300000000" },
    ],
  });
  console.log("    Result:", res2.ok ? "APPROVED & DISPERSED" : "REJECTED", "| Destinations:", res2.transfer.destinations.length);

  // 4. Steve Capital Guardrail Denial Test
  console.log("\n[4] Testing Steve Capital Guardrail Breach Interception (50 SOL unauthorized spend)...");
  const res3 = await orchestrator.executeAutonomousRoute({
    subAgentId: "yield-scout",
    amountRaw: "50000000000",
    tokenDecimals: 9,
    recipientWallet: "DQTf1yf1YM4B48PqJyQ53SEWGDM6ib4YBV7P3wm2MCxj",
    hops: 4,
    arrivalSeconds: 200,
  });
  console.log("    Intercepted:", !res3.ok, "| Code:", res3.verdict.code, "| Reason:", res3.verdict.reason);
}

runDemo();
