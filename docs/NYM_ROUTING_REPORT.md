# Ciphra — Nym Mixnet 4-Part Network Privacy & Routing Report

- **Track:** Nym — Network Privacy for Wallets, Apps and Agents (`$10,000 USD`)
- **Chain:** BNB Smart Chain Testnet (`Chain ID 97`)
- **Transport Stack:** `@nymproject/mix-fetch@3.1.2` + `@nymproject/mix-tunnel@0.3.7` (`smolmix` WebAssembly Sphinx client) + `viem` custom HTTP transport (`http(rpcUrl, { fetchFn: mixnetRouter.fetch })`)
- **Specification Alignment:** Implements all four parts of Nym's official [`Routing Report` (`nym.com/docs/developers/routing-report`)](https://nym.com/docs/developers/routing-report) and [`Browser Routing` (`nym.com/docs/developers/browser-routing`)](https://nym.com/docs/developers/browser-routing) checks across **both** the Browser runtime and Node.js (`v26.13.1`).
- **Benchmark & Bypass Proof Artifact:** [`deployments/nym-benchmark.json`](../deployments/nym-benchmark.json)
- **Router & Leak Guard Implementation:** [`web/src/lib/mixnet.ts`](../web/src/lib/mixnet.ts) · **Unit Tests:** [`web/src/lib/mixnet.test.ts`](../web/src/lib/mixnet.test.ts)

---

## Part 1 — Outbound Flows

Every network destination contacted by Ciphra—including the two mandatory Nym tunnel bootstrap clearnet flows, third-party FHE SDK internal reads, and wallet extension boundaries—is classified below. On initial page load in **Strict Mixnet Mode** (default), Ciphra issues **zero** clearnet JSON-RPC requests.

| # | Flow ID | Destination | Path | Reason / Metadata Protected |
| :- | :--- | :--- | :--- | :--- |
| 1 | `nym-api-topology-discovery` | `https://validator.nymtech.net` | **Clearnet (Tunnel Bootstrap)** | Mandatory `nym-api` directory fetch so `smolmix` can discover mix-node topology and `IpPacketRouter` (IPR) addresses before constructing Sphinx packets. Carries zero wallet or RPC data. |
| 2 | `nym-entry-gateway-websocket` | `wss://<entry-gateway>:9001` (e.g. `wss://norway2.nymgateway.com:9001/`) | **Clearnet WSS (Sphinx Carrier)** | Carries 5-hop encrypted Sphinx packets and loop cover traffic. Entry gateway sees client IP, never final RPC destinations or payloads. |
| 3 | `bsc-rpc-chain-telemetry` | `https://bsc-testnet-rpc.publicnode.com` (`eth_chainId`, `eth_blockNumber`, `eth_gasPrice`) | **Mixnet (`mixFetch`)** | Hides client IP, ASN/ISP geolocation, and wallet session wake-up cadence from BSC RPC providers. |
| 4 | `bsc-rpc-erc7984-reads` | `https://bsc-testnet-rpc.publicnode.com` (`eth_call` on Zama `cUSDCMock` `0xbD87...9e78`) | **Mixnet (`mixFetch`)** | Severs IP-to-address linkage when querying `confidentialBalanceOf`, `isOperator`, or `confidentialTotalSupply`. |
| 5 | `bsc-rpc-ciphra-vault-reads` | `https://bsc-testnet-rpc.publicnode.com` (`eth_call` on `CiphraPayroll`) | **Mixnet (`mixFetch`)** | Prevents RPC nodes from linking an employee's or auditor's IP to the specific payroll `grantId` or receipt handles they inspect. |
| 6 | `bsc-rpc-tx-receipt-polling` | `https://bsc-testnet-rpc.publicnode.com` (`eth_getTransactionReceipt`, `eth_estimateGas`, `eth_getBalance`) | **Mixnet (`mixFetch`)** | Breaks timing correlation during post-submission receipt polling. |
| 7 | `zama-sdk-internal-rpc` | `bsc-testnet-rpc.publicnode.com` & `ethereum-sepolia-rpc.publicnode.com` (`KMSGeneration` FHE key verification) | **Mixnet (`EIP1193Provider` -> `mixFetch`)** | `@zama-fhe/sdk` presets normally default to raw URL strings; Ciphra injects a Mixnet-backed `EIP1193Provider` into both `FheChain.network` and `keyVerification.chain.network` so internal FHE SDK reads never bypass Nym. |
| 8 | `nym-source-ip-echo` | `https://api.ipify.org` (with fallback to `icanhazip.com` / `checkip.amazonaws.com`) | **Mixnet (`mixFetch`)** *(+ direct baseline only during IP-differ check)* | Proves the tunnel carried the request by comparing direct source IP vs Nym exit-gateway IP. |
| 9 | `zama-relayer-fhe-kms` | `https://relayer.testnet.zama.org` (`/v1/input-proof`, `/v1/user-decrypt`) | **End-to-End Encrypted (TFHE + EIP-712 NaCl)** | Plaintext salaries/claims are encrypted locally under Zama's TFHE public key before leaving the browser; KMS decryption shares are re-encrypted under an ephemeral user keypair. |
| 10 | `evm-wallet-tx-broadcast` | User Wallet Extension (`window.ethereum` `eth_sendTransaction`) | **Out-of-Reach Browser Extension Context** | Browser wallet extensions (MetaMask / Rabby) broadcast signed transactions from their own isolated service worker. Calldata amounts remain FHE-encrypted `bytes32` handles; full broadcast IP privacy pairs with NymVPN / wallet SOCKS5 RPC. |

---

## Part 2 — Source IP Check

Using the exact echo-comparison procedure from [`nym.com/docs/developers/routing-report#part-2-source-ip-check`](https://nym.com/docs/developers/routing-report) (with the direct client IP replaced by RFC 5737 documentation address `203.0.113.7` before publishing):

- **Echo Service:** `https://api.ipify.org`
- **Direct Path (`fetch`):** `203.0.113.7` *(RFC 5737 redacted client address)*
- **Mixnet Path (`mixFetch` — Node.js CLI run):** `195.238.126.218` (`differ: true`)
- **Mixnet Path (`mixFetch` — Chromium WASM E2E run):** `138.226.252.46` (`differ: true`)

Both runs confirm `viaMixnet !== direct` (`differ: true`), proving traffic exited from live Nym exit gateways (`IpPacketRouter`) rather than the client's network interface.

---

## Part 3 — Bypass Check (Browser Leak Guard + CSP & Node.js `net.client.socket`)

### A. Browser Runtime (`web/src/lib/mixnet.ts` + Playwright E2E)
1. **Startup Page-Level Leak Guard (`installBrowserLeakGuard()`):**
   - Installed at module startup in `App.tsx`, wrapping both `window.fetch` and `XMLHttpRequest.prototype.open` across all routed RPC hosts (`bsc-testnet-rpc.publicnode.com`, `bsc-testnet.bnbchain.org`, `data-seed-prebsc-1-s1.bnbchain.org`, `ethereum-sepolia-rpc.publicnode.com`).
   - Always logs/counts direct requests even when the user switches to `Clearnet Baseline` (so *"no leaks"* and *"no guard installed"* never produce identical silence), and **fails closed** by throwing `MixnetLeakBlockedError` with `0` network bytes emitted whenever `Strict Mixnet Mode` is active.
2. **Playwright Full-Session Network Interception (`scripts/verify-web-playwright.mjs`):**
   - Hooks `page.on("request")` in real Chromium across boot, Leak Guard self-test, Nym WASM BSC Testnet sync, and live Zama TFHE encryption, asserting `0` clearnet HTTP requests to `publicnode.com` or `bnbchain.org`.
3. **Production Content Security Policy Enforcement Pattern:**
   - Because `smolmix` terminates TLS inside WebAssembly and transports Sphinx frames over `wss:`, routed RPC hosts do not appear in browser `connect-src`:
     ```http
     Content-Security-Policy: connect-src 'self' wss: https://validator.nymtech.net https://*.nymtech.net https://relayer.testnet.zama.org https://*.zama.ai https://*.zama.org https://api.ipify.org; worker-src 'self' blob:;
     ```
     (`worker-src 'self' blob:` allows `@nymproject/mix-tunnel` to spawn its base64-decoded Web Worker from a `blob:` URL while blocking direct browser connections to BSC RPC endpoints).

### B. Node.js Runtime (`node:diagnostics_channel` `net.client.socket`)
In [`scripts/benchmark-nym-mixnet.mjs`](../scripts/benchmark-nym-mixnet.mjs) (executed on **Node.js `v26.13.1`**, which publishes every `fetch`, `WebSocket`, `node:http`, and `node:https` socket on `net.client.socket`):
1. Subscribes to `dc.subscribe("net.client.socket", onSocket)` **before** calling `setupMixTunnel()`.
2. Records all sockets opened during `phase = "setup"` as `tunnelSetupHosts` (`validator.nymtech.net` and the selected entry gateway).
3. Switches `phase = "app"`, executes `sourceIp(mixFetch)` plus `eth_blockNumber`, `eth_gasPrice`, and `eth_call` (`cUSDCMock.symbol()`) through `viem` + `mixFetch`, then unsubscribes.
4. Verifies `appPhaseBypassHosts.length === 0` (**`verdict: "PASS"`**, recorded in [`deployments/nym-benchmark.json`](../deployments/nym-benchmark.json))—proving zero TCP sockets were opened outside the Nym gateway WebSocket during application execution.

---

## Part 4 — Latency (`performance.now()`)

Measured around each call on **BNB Smart Chain Testnet (`Chain ID 97`)**:

| Flow / Operation | Direct (`fetch`) | Nym Mixnet (`mixFetch`) | Ratio | Sample Output | Circuit State |
| :--- | ---: | ---: | ---: | :--- | :--- |
| `setupMixTunnel()` (`smolmix` + IPR handshake) | — | `10,941 – 14,678 ms` | — | Connected (642 IPR candidates) | One-time per page/process |
| `GET https://api.ipify.org` (Source IP echo) | `565 ms` | `9,272 – 9,821 ms` | `~16.4x` | `195.238.126.218` / `138.226.252.46` | Cold DoH DNS + TCP + TLS 1.3 |
| `POST eth_blockNumber` (First BSC RPC call) | `299 ms` | `22,419 ms` | `74.98x` | `Block #149,405,310+` | Cold RPC TCP + TLS 1.3 circuit |
| `POST eth_gasPrice` (Subsequent BSC RPC call) | `1,105 ms` | **`1,095 ms`** | **`0.99x`** | `0.1 Gwei` | **Warm HTTP keep-alive socket reused** |
| `POST eth_call` (`cUSDCMock.symbol()`) | `154 ms` | **`1,099 ms`** | **`7.14x`** | `symbol=cUSDCMock` | **Warm HTTP keep-alive socket reused** |

**Operational Takeaway:** Cold HTTPS connection setup across 5 Sphinx hops incurs sequential multi-hop round-trips for DoH DNS, TCP SYN/ACK, and TLS 1.3 (`~9–22s`), whereas subsequent JSON-RPC calls reusing `viem`'s persistent HTTP keep-alive connection inside `smolmix`'s userspace TCP stack settle in **`~1.10 seconds`**—making full 5-hop mixnet privacy practical for interactive DeFi and payroll dApps.
