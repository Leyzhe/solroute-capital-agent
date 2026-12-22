/**
 * Steve Capital / OOBE Protocol Programmable Guardrails & Sub-Agent Mandate Engine
 * Enforces spending limits, daily rolling caps, hop/timing bounds, destination rules,
 * and sub-agent vault isolation before any MultiHopper route is prepared or signed.
 */

export const DEFAULT_MANDATES = {
  masterVaultCapSol: 50.0,
  maxSingleTransferSol: 10.0,
  dailyRollingLimitSol: 25.0,
  minHops: 3,
  maxHops: 15,
  minArrivalSeconds: 120,
  maxDestinations: 20,
  requireIdempotencyKey: true,
  requireTrmComplianceFlag: true,
  blockedWallets: new Set([
    "11111111111111111111111111111111",
  ]),
  subAgents: {
    "treasury-rebalancer": {
      role: "Autonomous Treasury Rebalancing Sub-Agent",
      maxSingleSol: 10.0,
      dailyCapSol: 20.0,
      allowedBundles: ["cex", "defi", "institutional"],
      spentTodaySol: 0.0,
      active: true,
    },
    "payroll-disperser": {
      role: "Multi-Destination Contributor Payroll Sub-Agent",
      maxSingleSol: 5.0,
      dailyCapSol: 15.0,
      allowedBundles: ["cex", "kol"],
      spentTodaySol: 0.0,
      active: true,
    },
    "yield-scout": {
      role: "Yield & Arbitrage Settlement Sub-Agent",
      maxSingleSol: 3.0,
      dailyCapSol: 8.0,
      allowedBundles: ["cex", "kol", "defi"],
      spentTodaySol: 0.0,
      active: true,
    },
  },
};

export class GuardrailEngine {
  constructor(customMandates = {}) {
    this.mandates = {
      ...DEFAULT_MANDATES,
      ...customMandates,
      blockedWallets: new Set(customMandates.blockedWallets || DEFAULT_MANDATES.blockedWallets),
      subAgents: structuredClone(customMandates.subAgents || DEFAULT_MANDATES.subAgents),
    };
    this.dailyTotalSpentSol = 0;
    this.auditLog = [];
  }

  /**
   * Validate an autonomous transfer intent against active mandates.
   * Strictly enforces MultiHopper's mutual exclusion between recipientWallet and destinations.
   */
  evaluateIntent(intent) {
    const checks = [];
    const reject = (code, reason) => {
      const entry = {
        timestamp: new Date().toISOString(),
        decision: "DENIED",
        code,
        reason,
        subAgentId: intent.subAgentId || "master",
        externalId: intent.externalId || null,
      };
      this.auditLog.unshift(entry);
      return { approved: false, code, reason, checks, auditEntry: entry };
    };

    const subId = intent.subAgentId || "treasury-rebalancer";
    const sub = this.mandates.subAgents[subId];
    if (!sub || !sub.active) {
      return reject("GUARD_SUBAGENT_INACTIVE", `Sub-agent '${subId}' is not registered or paused.`);
    }
    checks.push({ rule: "sub_agent_active", passed: true, detail: sub.role });

    // Mutual exclusion rule from MultiHopper multi-destination spec
    const hasSingle = Boolean(intent.recipientWallet);
    const hasMulti = Array.isArray(intent.destinations) && intent.destinations.length > 0;
    if (hasSingle === hasMulti) {
      return reject(
        "MH_DEST_EXCLUSION",
        "Must provide exactly one of 'recipientWallet' or non-empty 'destinations[]', never both or neither."
      );
    }
    if (hasMulti && intent.destinations.length > this.mandates.maxDestinations) {
      return reject(
        "MH_MAX_DESTINATIONS",
        `MultiHopper supports up to ${this.mandates.maxDestinations} destinations per route; received ${intent.destinations.length}.`
      );
    }
    checks.push({
      rule: "destination_schema",
      passed: true,
      detail: hasMulti ? `${intent.destinations.length} multi-send targets` : `single target ${intent.recipientWallet.slice(0, 8)}...`,
    });

    // Blocked destination screening
    const allTargets = hasMulti
      ? intent.destinations.map((d) => d.wallet)
      : [intent.recipientWallet];
    for (const w of allTargets) {
      if (!w || typeof w !== "string" || w.length < 32 || w.length > 44) {
        return reject("GUARD_INVALID_PUBKEY", `Malformed Solana address detected: ${w}`);
      }
      if (this.mandates.blockedWallets.has(w)) {
        return reject("GUARD_SANCTION_BLOCK", `Target ${w} blocked by guardrail screening policy.`);
      }
    }
    checks.push({ rule: "trm_pre_screening", passed: true, detail: `${allTargets.length} address(es) passed pre-screen` });

    // Amount limits
    const decimals = Number(intent.tokenDecimals ?? 9);
    const amountSolEquiv = Number(intent.amountRaw) / Math.pow(10, decimals);
    if (!Number.isFinite(amountSolEquiv) || amountSolEquiv <= 0) {
      return reject("GUARD_INVALID_AMOUNT", "Transfer amountRaw must be a positive integer string.");
    }
    if (amountSolEquiv > this.mandates.maxSingleTransferSol || amountSolEquiv > sub.maxSingleSol) {
      return reject(
        "GUARD_SINGLE_CAP_EXCEEDED",
        `Amount ${amountSolEquiv.toFixed(4)} exceeds single-tx mandate (${Math.min(this.mandates.maxSingleTransferSol, sub.maxSingleSol)} max).`
      );
    }
    if (this.dailyTotalSpentSol + amountSolEquiv > this.mandates.dailyRollingLimitSol) {
      return reject(
        "GUARD_GLOBAL_DAILY_CAP",
        `Projected daily spend ${(this.dailyTotalSpentSol + amountSolEquiv).toFixed(4)} exceeds vault 24h cap (${this.mandates.dailyRollingLimitSol}).`
      );
    }
    if (sub.spentTodaySol + amountSolEquiv > sub.dailyCapSol) {
      return reject(
        "GUARD_SUBAGENT_DAILY_CAP",
        `Projected sub-agent spend ${(sub.spentTodaySol + amountSolEquiv).toFixed(4)} exceeds '${subId}' 24h cap (${sub.dailyCapSol}).`
      );
    }
    checks.push({
      rule: "spending_mandate",
      passed: true,
      detail: `${amountSolEquiv.toFixed(4)} ${intent.tokenSymbol || "SOL"} within sub-agent cap (${sub.dailyCapSol})`,
    });

    // Hop & timing guardrails
    const hopCount = intent.route?.hops?.length || Number(intent.hops || 0);
    if (hopCount < this.mandates.minHops || hopCount > this.mandates.maxHops) {
      return reject(
        "GUARD_HOP_BOUNDS",
        `Hop count ${hopCount} outside mandated privacy/cost window [${this.mandates.minHops}, ${this.mandates.maxHops}].`
      );
    }
    const arrivalSec = intent.route?.hops
      ? intent.route.hops.reduce((acc, h) => acc + Number(h.waitSeconds || 0), 0)
      : Number(intent.arrivalSeconds || 0);
    if (arrivalSec < this.mandates.minArrivalSeconds) {
      return reject(
        "GUARD_TIMELOCK_TOO_SHORT",
        `Total arrival window ${arrivalSec}s is below minimum temporal unlinking threshold (${this.mandates.minArrivalSeconds}s).`
      );
    }
    checks.push({
      rule: "temporal_routing_policy",
      passed: true,
      detail: `${hopCount} hops over ${arrivalSec}s timelock window`,
    });

    const entry = {
      timestamp: new Date().toISOString(),
      decision: "APPROVED",
      code: "MANDATE_OK",
      subAgentId: subId,
      amount: amountSolEquiv,
      tokenSymbol: intent.tokenSymbol || "SOL",
      hops: hopCount,
      arrivalSeconds: arrivalSec,
      externalId: intent.externalId || null,
    };
    this.auditLog.unshift(entry);
    return { approved: true, code: "MANDATE_OK", checks, auditEntry: entry, amountNormalized: amountSolEquiv };
  }

  recordExecution(subAgentId, amountNormalized) {
    this.dailyTotalSpentSol += amountNormalized;
    if (this.mandates.subAgents[subAgentId]) {
      this.mandates.subAgents[subAgentId].spentTodaySol += amountNormalized;
    }
  }

  getSnapshot() {
    return {
      masterVaultCapSol: this.mandates.masterVaultCapSol,
      maxSingleTransferSol: this.mandates.maxSingleTransferSol,
      dailyRollingLimitSol: this.mandates.dailyRollingLimitSol,
      dailyTotalSpentSol: Number(this.dailyTotalSpentSol.toFixed(4)),
      minHops: this.mandates.minHops,
      maxHops: this.mandates.maxHops,
      minArrivalSeconds: this.mandates.minArrivalSeconds,
      subAgents: this.mandates.subAgents,
      recentAudit: this.auditLog.slice(0, 20),
    };
  }
}
