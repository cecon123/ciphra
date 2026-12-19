import { describe, expect, it, vi } from "vitest";
import { decodeRoleTag, encodeRoleTag, formatCusdc, isHexAddress } from "./contracts";
import {
  MixnetLeakBlockedError,
  MixnetRouter,
  OUTBOUND_FLOW_CLASSIFICATION,
  generateNymRoutingReportMarkdown,
  maskClientIp,
  type MixTransportDriver,
} from "./mixnet";

function makeMockDriver(overrides?: Partial<MixTransportDriver>): {
  driver: MixTransportDriver;
  calls: { setup: number; mix: number; clear: number };
} {
  const calls = { setup: 0, mix: 0, clear: 0 };
  const driver: MixTransportDriver = {
    async setupTunnel() {
      calls.setup += 1;
      if (overrides?.setupTunnel) return overrides.setupTunnel();
    },
    async mixFetch(input, init) {
      calls.mix += 1;
      if (overrides?.mixFetch) return overrides.mixFetch(input, init);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x61" }), { status: 200 });
    },
    async clearFetch(input, init) {
      calls.clear += 1;
      if (overrides?.clearFetch) return overrides.clearFetch(input, init);
      return new Response(JSON.stringify({ ip: "203.0.113.42" }), { status: 200 });
    },
  };
  return { driver, calls };
}

describe("MixnetRouter fail-closed privacy guarantees", () => {
  it("routes RPC calls through Nym mixFetch in strict-mixnet mode with zero clearnet calls", async () => {
    const { driver, calls } = makeMockDriver();
    const router = new MixnetRouter({ initialMode: "strict-mixnet", driver });

    const res = await router.fetch("https://bsc-testnet-rpc.publicnode.com", { method: "POST" });
    expect(res.status).toBe(200);
    expect(calls.setup).toBe(1);
    expect(calls.mix).toBe(1);
    expect(calls.clear).toBe(0);

    const snap = router.getSnapshot();
    expect(snap.status.kind).toBe("connected");
    expect(snap.mixnetRequestsCompleted).toBe(1);
    expect(snap.blockedLeakCount).toBe(0);
  });

  it("fails closed without falling back to clearnet when mixnet transport errors", async () => {
    const { driver, calls } = makeMockDriver({
      mixFetch: vi.fn(async () => {
        throw new Error("IPR gateway unreachable");
      }),
    });
    const router = new MixnetRouter({ initialMode: "strict-mixnet", driver });

    await expect(router.fetch("https://bsc-testnet-rpc.publicnode.com")).rejects.toBeInstanceOf(
      MixnetLeakBlockedError
    );
    expect(calls.clear).toBe(0);

    const snap = router.getSnapshot();
    expect(snap.blockedLeakCount).toBe(1);
    expect(snap.leakAuditLog[0]?.actionTaken).toBe("BLOCKED_FAIL_CLOSED");
    expect(snap.leakAuditLog[0]?.attemptedUrl).toBe("https://bsc-testnet-rpc.publicnode.com");
  });

  it("blocks direct clearnet egress attempts while strict-mixnet mode is active", async () => {
    const { driver, calls } = makeMockDriver();
    const router = new MixnetRouter({ initialMode: "strict-mixnet", driver });

    await expect(router.attemptDirectClearnetEgress("https://bsc-testnet-rpc.publicnode.com")).rejects.toThrow(
      MixnetLeakBlockedError
    );
    expect(calls.clear).toBe(0);
    expect(router.getSnapshot().blockedLeakCount).toBe(1);

    router.setMode("clearnet-baseline");
    const allowed = await router.attemptDirectClearnetEgress("https://bsc-testnet-rpc.publicnode.com");
    expect(allowed.status).toBe(200);
    expect(calls.clear).toBe(1);
  });

  it("masks client IPs to /24 or /48 and generates the complete 4-part Nym routing report", () => {
    expect(maskClientIp("117.1.92.59")).toBe("117.1.92.x/24");
    expect(maskClientIp("2001:db8:85a3:0:0:8a2e:370:7334")).toBe("2001:db8:85a3::/48");
    expect(OUTBOUND_FLOW_CLASSIFICATION.length).toBeGreaterThanOrEqual(7);

    const { driver } = makeMockDriver();
    const router = new MixnetRouter({ driver });
    const md = generateNymRoutingReportMarkdown(
      router.getSnapshot(),
      "0x0000000000000000000000000000000000000097"
    );
    expect(md).toContain("## 1. Outbound Network Flow Classification");
    expect(md).toContain("## 2. Anonymity & Threat Model Analysis");
    expect(md).toContain("## 3. Empirical Latency & Exit-Gateway IP Substitution");
    expect(md).toContain("## 4. Fail-Closed Leak Guard & Operational Boundaries");
    expect(md).toContain("195.238.126.218");
  });

  it("encodes role tags and formats 6-decimal confidential USDC amounts accurately", () => {
    const tag = encodeRoleTag("CORE_FHE_ENGINEER");
    expect(decodeRoleTag(tag)).toBe("CORE_FHE_ENGINEER");
    expect(formatCusdc(4_000_000_000n)).toBe("4,000.00");
    expect(formatCusdc(1_250_500_000n)).toBe("1,250.50");
    expect(isHexAddress("0xbD875FBC6048461f703691793049Da082CeF9e78")).toBe(true);
    expect(isHexAddress("not-an-address")).toBe(false);
  });
});
