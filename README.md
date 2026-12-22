# SolRoute Sentinel

**Autonomous Multi-Hop Capital Routing & Treasury Guardrail OS on Solana**  
*Built for the MultiHopper Build & Route Challenge & OOBE Protocol / Steve Capital Agent Challenge*

## Problem & Solution

Autonomous AI agents and on-chain treasuries on Solana suffer from two critical operational vulnerabilities:
1. **Unprotected Execution Risk**: Giving an LLM agent raw signing authority without deterministic pre-sign mandates risks catastrophic wallet drain.
2. **Public Treasury Graph Linkage**: Standard one-shot SPL/SOL transfers expose treasury reserves, payroll schedules, and OTC counterparty relationships instantaneously on public block explorers.

**SolRoute Sentinel** combines **OOBE Steve Capital-style Programmable Guardrails** (sub-agent vaults, per-transaction caps, 24h rolling limits, timelock minimums, and destination pre-screening) with **MultiHopper's Non-Custodial Programmable Routing Infrastructure** (REST v1 + Streamable HTTP MCP, TRM Labs smart-contract compliance screening, custom `cex`/`kol` hop bundles, and up to 20-wallet multi-destination payroll dispersion).

---

## Core Architecture

```text
[AI Agent / Treasury Trigger / Web Console]
                    |
                    v
  +-----------------------------------+
  |  Steve Capital Guardrail Engine   |  -> Sub-Agent Caps, 24h Rolling Limits,
  |  (src/guardrails.js)              |     Destination Mutual-Exclusion, Timelocks
  +-----------------------------------+
                    | (APPROVED)
                    v
  +-----------------------------------+
  |  MultiHopper REST v1 & MCP Client |  -> POST /api/v1/transfers/estimate
  |  (src/multihopper-client.js)      |  -> POST /api/v1/transfers (1 or <=20 dests)
  |  + https://multihopper.com/api/mcp|  -> POST /api/v1/transfers/:id/prepare
  +-----------------------------------+
                    | (Unsigned Prepared Bundle)
                    v
  +-----------------------------------+
  |  Non-Custodial Sequential Signer  |  1. Sign & confirm keeperFundingTx FIRST
  |  (src/solana-signer.js)           |  2. Immediate confirm-broadcast checkpoint
  |  Preserves v0 ephemeral sigs      |  3. routeInitTxs[0..N] (3s propagation gap)
  +-----------------------------------+  4. orchestratorInitTx -> sessionInitTxs
                                         5. dispersionInitTxs (multi-destination)
```

---

## Key Technical Highlights

- **Exact MultiHopper Agentic Broadcast State Machine**: Strictly preserves MultiHopper's server-side ephemeral keypair partial signatures on `VersionedTransaction (v0)` (`keeperFundingTx`, `routeInitTxs`, `sessionInitTxs`, `dispersionInitTxs`) and partial-signs legacy `orchestratorInitTx`. Checkpoints `keeperFundingSignature` immediately via `confirm-broadcast` with `Idempotency-Key` to prevent double-funding on RPC interruption, and automatically skips `null` groups on 60s blockhash resume.
- **Native MultiHopper Hosted MCP Integration**: Connects directly to `https://multihopper.com/api/mcp` over stateless Streamable HTTP JSON-RPC 2.0 (`tools/list` & `tools/call`).
- **Multi-Destination Treasury & Payroll Dispersion**: Supports single `recipientWallet` or up to 20 commitment-paid `destinations` per route while enforcing strict schema mutual exclusion.
- **0.25% Partner Revenue Share Economics**: Built-in fee & volume tracker modeling MultiHopper's 50 bps full-rate fee (25 bps / $2,500 per $1M routed directly to the integrating product).

---

## Quickstart

```bash
npm install
npm test
npm run agent:demo
npm start
```

Open `http://localhost:8787` to launch the interactive **SolRoute Sentinel Institutional Console**.

### Environment Variables (Optional for Live Mainnet / Devnet Execution)

```bash
# Devnet testing (mh_test_...) or Mainnet production (mh_live_...)
export MULTIHOPPER_ENV="devnet"
export MULTIHOPPER_API_KEY="mh_test_your_key_here"
export SOLANA_RPC_URL="https://api.devnet.solana.com"
```

### Connect to Steve Capital MCP Workspace / Claude / Cursor

```json
{
  "mcpServers": {
    "multihopper": {
      "url": "https://multihopper.com/api/mcp",
      "headers": {
        "x-api-key": "${MULTIHOPPER_API_KEY}"
      }
    },
    "multihopper-docs": {
      "url": "https://dev-docs.multihopper.com/mcp"
    }
  }
}
```

## License

MIT
