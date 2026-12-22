import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, SystemProgram, Transaction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { GuardrailEngine } from "../src/guardrails.js";
import { SolanaAgentSigner } from "../src/solana-signer.js";
import { SolRouteOrchestrator } from "../src/server.js";

test("GuardrailEngine enforces mutual exclusion between recipientWallet and destinations", () => {
  const engine = new GuardrailEngine();
  const both = engine.evaluateIntent({
    subAgentId: "payroll-disperser",
    amountRaw: "1000000000",
    recipientWallet: "DQTf1yf1YM4B48PqJyQ53SEWGDM6ib4YBV7P3wm2MCxj",
    destinations: [{ wallet: "DQTf1yf1YM4B48PqJyQ53SEWGDM6ib4YBV7P3wm2MCxj", amountRaw: "1000000000" }],
    hops: 4,
    arrivalSeconds: 240,
  });
  assert.equal(both.approved, false);
  assert.equal(both.code, "MH_DEST_EXCLUSION");
});

test("GuardrailEngine blocks transfers exceeding sub-agent spending cap or short timelocks", () => {
  const engine = new GuardrailEngine();
  const overCap = engine.evaluateIntent({
    subAgentId: "yield-scout",
    amountRaw: "9000000000", // 9 SOL > yield-scout 3 SOL single cap
    recipientWallet: "DQTf1yf1YM4B48PqJyQ53SEWGDM6ib4YBV7P3wm2MCxj",
    hops: 4,
    arrivalSeconds: 240,
  });
  assert.equal(overCap.approved, false);
  assert.equal(overCap.code, "GUARD_SINGLE_CAP_EXCEEDED");

  const fastTimelock = engine.evaluateIntent({
    subAgentId: "yield-scout",
    amountRaw: "1000000000",
    recipientWallet: "DQTf1yf1YM4B48PqJyQ53SEWGDM6ib4YBV7P3wm2MCxj",
    hops: 4,
    arrivalSeconds: 30, // < 120s minimum
  });
  assert.equal(fastTimelock.approved, false);
  assert.equal(fastTimelock.code, "GUARD_TIMELOCK_TOO_SHORT");
});

test("SolanaAgentSigner preserves ephemeral server signatures on VersionedTransaction v0", () => {
  const ephemeralServerKp = Keypair.generate();
  const signer = new SolanaAgentSigner();
  const agentPubkey = new Keypair().publicKey; // dummy recipient

  const ix = SystemProgram.transfer({
    fromPubkey: signer.keypair.publicKey,
    toPubkey: agentPubkey,
    lamports: 5000,
  });
  // Require both signer.keypair and ephemeralServerKp to sign
  const ix2 = SystemProgram.transfer({
    fromPubkey: ephemeralServerKp.publicKey,
    toPubkey: agentPubkey,
    lamports: 1000,
  });

  const msgV0 = new TransactionMessage({
    payerKey: signer.keypair.publicKey,
    recentBlockhash: "11111111111111111111111111111111",
    instructions: [ix, ix2],
  }).compileToV0Message();

  const vtx = new VersionedTransaction(msgV0);
  // Server partially pre-signs with ephemeral key
  vtx.sign([ephemeralServerKp]);
  const preSignedB64 = Buffer.from(vtx.serialize()).toString("base64");

  // Client signs preserving existing partial signature
  const fullySignedB64 = signer.signVersionedPreserving(preSignedB64);
  const decoded = VersionedTransaction.deserialize(Buffer.from(fullySignedB64, "base64"));

  // Both signature slots must be non-zero
  assert.equal(decoded.signatures.length, 2);
  for (const sig of decoded.signatures) {
    assert.equal(sig.every((b) => b === 0), false, "Expected non-empty signature slot");
  }
});

test("SolRouteOrchestrator executes multi-destination route and updates rolling spend", async () => {
  const orch = new SolRouteOrchestrator();
  const res = await orch.executeAutonomousRoute({
    subAgentId: "payroll-disperser",
    amountRaw: "2000000000",
    tokenDecimals: 9,
    hops: 5,
    arrivalSeconds: 300,
    destinations: [
      { wallet: "DQTf1yf1YM4B48PqJyQ53SEWGDM6ib4YBV7P3wm2MCxj", amountRaw: "1000000000" },
      { wallet: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", amountRaw: "1000000000" },
    ],
  });
  assert.equal(res.ok, true);
  assert.equal(orch.guardrails.getSnapshot().dailyTotalSpentSol, 2.0);
});
