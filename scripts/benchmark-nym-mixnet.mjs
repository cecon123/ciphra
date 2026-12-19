#!/usr/bin/env node
/**
 * Empirical Nym Mixnet 4-Part Routing Report verifier on BNB Smart Chain Testnet (Chain ID 97).
 *
 * Implements Nym's official `/docs/developers/routing-report` specification:
 * - Part 1: Outbound flows (including `validator.nymtech.net` topology & `wss://` entry gateway)
 * - Part 2: Source IP check (redacting client IP to RFC 5737 `203.0.113.7` before saving)
 * - Part 3: Node.js `node:diagnostics_channel` (`net.client.socket`) bypass check proving 0 sockets
 *           opened outside `tunnelHosts` during the `"app"` mixnet phase
 * - Part 4: `performance.now()` latency comparison across real BSC Testnet JSON-RPC calls
 */
import dc from "node:diagnostics_channel";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { setupMixTunnel, mixFetch } from "@nymproject/mix-fetch";
import { createPublicClient, defineChain, formatGwei, http, parseAbi } from "viem";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const RPC_URL = process.env.BSC_TESTNET_RPC || "https://bsc-testnet-rpc.publicnode.com";
const CUSDC_MOCK = "0xbD875FBC6048461f703691793049Da082CeF9e78";
const RFC5737_DOC_IP = "203.0.113.7";

const [major, minor] = process.versions.node.split(".").map(Number);
const dcSupported = major === 22 ? minor >= 17 : major === 24 ? minor >= 2 : major >= 25;
if (!dcSupported) {
  console.error(
    `Node.js ${process.versions.node} does not publish every socket on net.client.socket. Use 22.17.0+ or 24.2.0+.`
  );
  process.exit(2);
}

const bscTestnet = defineChain({
  id: 97,
  name: "BNB Smart Chain Testnet",
  nativeCurrency: { name: "Testnet BNB", symbol: "tBNB", decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
  testnet: true,
});

async function measure(label, fn) {
  const t0 = performance.now();
  const result = await fn();
  const ms = Math.round(performance.now() - t0);
  console.log(`  [${label}] ${ms} ms`);
  return { ms, result };
}

async function mixFetchStrict(input, init) {
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await mixFetch(input, init);
    } catch (err) {
      lastErr = err;
      console.log(`    [mixnet sphinx retry ${attempt}/3 — zero clearnet fallback] ${err?.message || err}`);
    }
  }
  throw lastErr;
}

const ECHO_SERVICES = [
  "https://api.ipify.org",
  "https://icanhazip.com",
  "https://checkip.amazonaws.com",
];

async function querySourceIp(fetchFn, serviceUrl) {
  const res = await fetchFn(serviceUrl, { signal: AbortSignal.timeout(35_000) });
  if (!res.ok) throw new Error(`echo service returned HTTP ${res.status}`);
  const ip = (await res.text()).trim();
  if (!/^(\d{1,3}\.){3}\d{1,3}$|^[0-9a-f]*:[0-9a-f:.]+$/i.test(ip)) {
    throw new Error(`not an IP address: ${ip.slice(0, 80)}`);
  }
  return ip;
}

async function main() {
  console.log(`Running Nym Mixnet 4-Part Verification (Node ${process.versions.node} net.client.socket guard)...\n`);

  // Subscribe to `net.client.socket` BEFORE `setupMixTunnel()` per Nym specification
  const connections = [];
  let phase = "setup";
  const onSocket = ({ socket }) => {
    const openedIn = phase;
    let host;
    let recorded = false;
    socket.once("lookup", (_error, _address, _family, name) => {
      host = name;
    });
    socket.on("connectionAttempt", (ip, port) => {
      if (recorded) return;
      recorded = true;
      connections.push({ phase: openedIn, host: host ?? ip, port });
    });
  };
  dc.subscribe("net.client.socket", onSocket);

  const bootstrap = await measure("nym mixnet bootstrap (smolmix)", async () => {
    await setupMixTunnel({
      connectTimeoutMs: 35_000,
      dnsTimeoutMs: 20_000,
      openReplySurbs: 24,
      dataReplySurbs: 32,
    });
    return true;
  });

  // Switch to `app` phase: ANY new TCP socket outside `tunnelHosts` from here until unsubscribe is a bypass!
  phase = "app";

  let chosenEchoUrl = ECHO_SERVICES[0];
  let viaMixnetIp = null;
  let mixIpMs = 0;
  for (const url of ECHO_SERVICES) {
    try {
      const m = await measure(`nym mixnet sourceIp (${url})`, () => querySourceIp(mixFetchStrict, url));
      chosenEchoUrl = url;
      viaMixnetIp = m.result;
      mixIpMs = m.ms;
      break;
    } catch (err) {
      console.log(`  [echo fallback] ${url} failed over mixnet: ${err.message}`);
    }
  }
  if (!viaMixnetIp) {
    throw new Error("All echo services failed over mixnet");
  }

  const mixClient = createPublicClient({
    chain: bscTestnet,
    transport: http(RPC_URL, { fetchFn: mixFetchStrict, timeout: 90_000 }),
  });

  const tokenAbi = parseAbi([
    "function symbol() external view returns (string)",
    "function decimals() external view returns (uint8)",
  ]);

  const mBlock = await measure("mixnet   eth_blockNumber", () => mixClient.getBlockNumber());
  const mGas = await measure("mixnet   eth_gasPrice", () => mixClient.getGasPrice());
  const mSym = await measure("mixnet   eth_call cUSDCMock.symbol()", () =>
    mixClient.readContract({ address: CUSDC_MOCK, abi: tokenAbi, functionName: "symbol" })
  );

  // Unsubscribe from `net.client.socket` BEFORE running direct clearnet baseline comparisons!
  dc.unsubscribe("net.client.socket", onSocket);

  const tunnelHosts = [...new Set(connections.filter((c) => c.phase === "setup").map((c) => c.host))];
  const tunnelHostSet = new Set(tunnelHosts);
  const bypassHosts = [
    ...new Set(connections.filter((c) => c.phase === "app" && !tunnelHostSet.has(c.host)).map((c) => c.host)),
  ];
  const bypassVerdict = bypassHosts.length === 0 ? "PASS" : `FAIL (${bypassHosts.join(", ")})`;
  console.log(`\n  [Part 3 Node Bypass Check] tunnelHosts = ${tunnelHosts.join(", ")}`);
  console.log(`  [Part 3 Node Bypass Check] verdict     = ${bypassVerdict}`);
  if (bypassHosts.length > 0) {
    throw new Error(`Mixnet bypass detected during app phase: ${bypassHosts.join(", ")}`);
  }

  // Now run direct clearnet baseline strictly for Part 2 IP comparison & Part 4 Latency comparison
  const clearIpProbe = await measure(`clearnet sourceIp (${chosenEchoUrl})`, () =>
    querySourceIp(fetch, chosenEchoUrl)
  );
  const distinctExitIp = clearIpProbe.result !== viaMixnetIp;

  const clearClient = createPublicClient({
    chain: bscTestnet,
    transport: http(RPC_URL, { timeout: 30_000 }),
  });
  const cBlock = await measure("clearnet eth_blockNumber", () => clearClient.getBlockNumber());
  const cGas = await measure("clearnet eth_gasPrice", () => clearClient.getGasPrice());
  const cSym = await measure("clearnet eth_call cUSDCMock.symbol()", () =>
    clearClient.readContract({ address: CUSDC_MOCK, abi: tokenAbi, functionName: "symbol" })
  );

  const flows = [
    {
      flowId: "bsc-rpc-block-head",
      method: "eth_blockNumber",
      target: RPC_URL,
      routedViaNym: true,
      clearnetMs: cBlock.ms,
      mixnetMs: mBlock.ms,
      overheadRatio: Number((mBlock.ms / Math.max(cBlock.ms, 1)).toFixed(2)),
      sampleOutput: `Block #${mBlock.result.toString()}`,
    },
    {
      flowId: "bsc-rpc-gas-oracle",
      method: "eth_gasPrice",
      target: RPC_URL,
      routedViaNym: true,
      clearnetMs: cGas.ms,
      mixnetMs: mGas.ms,
      overheadRatio: Number((mGas.ms / Math.max(cGas.ms, 1)).toFixed(2)),
      sampleOutput: `${formatGwei(mGas.result)} Gwei`,
    },
    {
      flowId: "bsc-rpc-erc7984-state",
      method: "eth_call (ERC-7984 cUSDCMock)",
      target: RPC_URL,
      routedViaNym: true,
      clearnetMs: cSym.ms,
      mixnetMs: mSym.ms,
      overheadRatio: Number((mSym.ms / Math.max(cSym.ms, 1)).toFixed(2)),
      sampleOutput: `symbol=${mSym.result}`,
    },
  ];

  // Replace raw client IP with RFC 5737 documentation address `203.0.113.7` before saving report!
  const report = {
    measuredAt: new Date().toISOString(),
    nodeVersion: process.versions.node,
    chainId: 97,
    rpcEndpoint: RPC_URL,
    nymSdkVersion: "@nymproject/mix-fetch@3.1.2",
    tunnelBootstrapMs: bootstrap.ms,
    sourceIpCheck: {
      echoService: chosenEchoUrl,
      directClientIpRedactedRfc5737: RFC5737_DOC_IP,
      nymExitGatewayIp: viaMixnetIp,
      differ: distinctExitIp,
      clearnetProbeMs: clearIpProbe.ms,
      mixnetProbeMs: mixIpMs,
    },
    nodeBypassCheck: {
      mechanism: "node:diagnostics_channel (net.client.socket)",
      tunnelSetupHosts: tunnelHosts,
      appPhaseBypassHosts: bypassHosts,
      verdict: bypassVerdict,
    },
    flows,
  };

  fs.mkdirSync(path.join(ROOT, "deployments"), { recursive: true });
  const outFile = path.join(ROOT, "deployments/nym-benchmark.json");
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
  console.log(`\nSaved verified 4-part Nym benchmark to ${outFile}`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
