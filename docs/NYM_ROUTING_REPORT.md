# Ciphra — Nym Mixnet 4-Part Network Privacy & Routing Report

- **Track:** Nym — Network Privacy for Wallets, Apps and Agents (`$10,000 USD`)
- **Chain:** BNB Smart Chain Testnet (`Chain ID 97`)
- **Transport Stack:** `@nymproject/mix-fetch@3.1.2` + `@nymproject/mix-tunnel@0.3.7` (`smolmix` WebAssembly Sphinx client) + `viem` custom HTTP transport (`http(rpcUrl, { fetchFn: mixnetRouter.fetch })`)
- **Benchmark Artifact:** [`deployments/nym-benchmark.json`](../deployments/nym-benchmark.json)
- **Router Implementation:** [`web/src/lib/mixnet.ts`](../web/src/lib/mixnet.ts) · **Unit Tests:** [`web/src/lib/mixnet.test.ts`](../web/src/lib/mixnet.test.ts)

---

## Part 1 — Outbound Network Flow Classification

Every network call issued by Ciphra is inventoried below. On initial page load in **Strict Mixnet Mode** (the default), Ciphra issues **zero** clearnet JSON-RPC calls (`0` unrouted packets verified in Playwright network interception).

| # | Flow ID | Protocol / Operation | Destination | Disposition | Metadata Protected |
| :- | :--- | :--- | :--- | :--- | :--- |
| 1 | `bsc-rpc-chain-telemetry` | JSON-RPC `eth_chainId`, `eth_blockNumber`, `eth_gasPrice` | `bsc-testnet-rpc.publicnode.com` | **Routed via Nym Mixnet (`mixFetch`)** | Client IP, ASN/ISP geolocation, session wake-up timing |
| 2 | `bsc-rpc-erc7984-reads` | JSON-RPC `eth_call` on Zama `cUSDCMock` (`confidentialBalanceOf`, `isOperator`, `confidentialTotalSupply`) | `bsc-testnet-rpc.publicnode.com` (`0xbD87...9e78`) | **Routed via Nym Mixnet (`mixFetch`)** | Address-interest graph (which wallet inspects which ERC-7984 balance) |
| 3 | `bsc-rpc-ciphra-vault-reads` | JSON-RPC `eth_call` on `CiphraPayroll` (`getOrgSummary`, `getGrant`, `getGrantReceipts`) | `bsc-testnet-rpc.publicnode.com` | **Routed via Nym Mixnet (`mixFetch`)** | Linkability between an employee/auditor IP and a specific payroll `grantId` |
| 4 | `bsc-rpc-tx-receipt-polling` | JSON-RPC `eth_getTransactionReceipt`, `eth_estimateGas`, `eth_getBalance` | `bsc-testnet-rpc.publicnode.com` | **Routed via Nym Mixnet (`mixFetch`)** | Post-broadcast confirmation polling correlation |
| 5 | `nym-exit-ip-attestation` | HTTPS `GET /?format=json` | `api.ipify.org` | **Routed via Nym Mixnet (`mixFetch`)** | Proves exit-gateway IP substitution vs masked client `/24` subnet |
| 6 | `zama-sdk-internal-rpc` | EIP-1193 `eth_chainId` & `KMSGeneration` FHE public-key verification (`bscTestnet` + `keyVerification.chain`) | `bsc-testnet-rpc.publicnode.com` & `ethereum-sepolia-rpc.publicnode.com` | **Routed via Nym Mixnet (`EIP1193Provider` -> `mixFetch`)** | Prevents `@zama-fhe/sdk` internal relayer bootstrap from bypassing `viem` and leaking clearnet RPC reads |
| 7 | `zama-relayer-fhe-kms` | HTTPS `POST /v1/input-proof` & `/v1/user-decrypt` | `relayer.testnet.zama.org` | **End-to-End Encrypted (TFHE + EIP-712 NaCl)** | Plaintext salary/claim amounts never leave browser; KMS shares re-encrypted under ephemeral user public key |
| 8 | `evm-wallet-tx-broadcast` | EIP-1193 `window.ethereum.request({ method: 'eth_sendTransaction' })` | User Wallet Extension RPC (MetaMask / Rabby) | **Wallet-Delegated Boundary (Not In-Page `fetch`)** | Calldata amounts are FHE-encrypted `bytes32` handles; broadcast IP requires wallet-level custom RPC / NymVPN |

**Coverage Summary:** **100% of app-originated JSON-RPC traffic—including internal host-chain and `KMSGeneration` public-key verification calls inside `@zama-fhe/sdk`—runs through `@nymproject/mix-fetch`** in Strict Mixnet Mode. By injecting a Mixnet-backed `EIP1193Provider` into both `FheChain.network` and `FheChain.keyVerification.chain.network` (`web/src/lib/fheClient.ts`), Ciphra closes a subtle third-party SDK leak caught during Playwright network-interception testing (`0` clearnet requests to `publicnode.com` or `bnbchain.org` across the entire session).

---

## Part 2 — Anonymity & Threat Model Analysis

```mermaid
flowchart LR
    Browser["Ciphra Browser Client\n(TFHE Encrypt + MixnetRouter)"]
    Entry["Nym Entry Gateway\n(WSS Sphinx Framing)"]
    Mix["3-Layer Nym Mix Nodes\n(Poisson Delay + Cover Traffic)"]
    Exit["Nym Exit / IpPacketRouter\n(Exit IP: 195.238.126.218)"]
    RPC["BNB Smart Chain Testnet RPC\n(Chain ID 97)"]
    Contracts["CiphraPayroll + Zama ERC-7984\n(Ciphertext Handles Only)"]

    Browser -->|"Sphinx Packets + SURBs"| Entry
    Entry --> Mix
    Mix --> Exit
    Exit -->|"TLS 1.3 JSON-RPC"| RPC
    RPC --> Contracts
```

### Why Onchain FHE Alone Is Incomplete Without Nym
Even when every salary and payout on BNB Chain is encrypted with Zama FHEVM (`euint64`), **clearnet RPC traffic leaks the social and organizational graph**:
1. **Employee-to-Grant Deanonymization:** When an employee opens a payroll dashboard from a home ISP IP (`117.1.92.x/24`) and queries `getGrant(1)` + `confidentialBalanceOf(0x4Aee...0292)`, a logging RPC provider learns which physical household controls `0x4Aee...0292` and works for employer `0x9475...FDA6`.
2. **Claim Timing Correlation:** Polling `eth_getTransactionReceipt` every second right after submitting a confidential claim links the reader's IP directly to the transaction sender.
3. **Defense-in-Depth Pairing:**
   - **Nym Mixnet** strips network identifiers (source IP, ISP/ASN, and packet timing correlation) via 5-hop Sphinx packet mixing, Single-Use Reply Blocks (SURBs), and loop cover traffic.
   - **Zama FHEVM** strips payload cleartext (allocations, caps, payouts, and balances) so neither the Nym Exit Gateway (`IpPacketRouter`), the BSC RPC node, nor public block explorers see financial amounts.

### What Remains Visible (Honest Residual Surface)
- **On-chain structural metadata:** Employer, worker, and auditor wallet addresses, `grantId` creation timestamps, and `roleTag` labels remain public on BNB Smart Chain. Users should use dedicated operational addresses not linked to public ENS/CEX KYC if address-graph unlinkability is required.
- **TLS termination at target RPC:** Between the Nym `IpPacketRouter` exit (`195.238.126.218`) and `bsc-testnet-rpc.publicnode.com`, traffic is standard TLS 1.3 (`HTTPS`), so the exit node sees destination hostname/IP (`publicnode.com`) but **cannot** read the TLS-encrypted JSON-RPC body or the FHE-encrypted token amounts.

---

## Part 3 — Empirical Latency & Exit-Gateway IP Measurements

Measured live on **2026-12-19** against **BNB Smart Chain Testnet (`Chain ID 97`)** via [`scripts/benchmark-nym-mixnet.mjs`](../scripts/benchmark-nym-mixnet.mjs) (`deployments/nym-benchmark.json`):

- **Entry Gateway:** `wss://norway2.nymgateway.com:9001/` (`CQkTgHzvWReJ3PWPzh4vP9RiRFwFMkYk6JdpfME1ySND`)
- **Auto-Discovered `IpPacketRouter` (IPR):** `HuT38UbPGZjyZiPiKoWSwRqShx8HzEZTSJwDu18wibE5...@9AHi1Pfu...` (selected from `642` live IPR candidates)
- **`smolmix` WASM Tunnel Bootstrap + IPR Handshake:** `14,678 ms`
- **Client Clearnet Subnet (Masked):** `117.1.92.x/24` -> **Substituted Nym Exit Gateway IP:** `195.238.126.218` (`ipSubstituted: true`)

| Flow / RPC Method | Clearnet Baseline | Nym Mixnet (`mixFetch`) | Overhead Ratio | Verified Sample Output | Circuit State |
| :--- | ---: | ---: | ---: | :--- | :--- |
| `GET api.ipify.org?format=json` | `565 ms` | `9,272 ms` | `16.41x` | `195.238.126.218` | Cold DoH DNS + TCP + TLS 1.3 |
| `eth_blockNumber` | `299 ms` | `22,419 ms` | `74.98x` | `Block #149,405,310` | Cold RPC TCP + TLS 1.3 circuit setup |
| `eth_gasPrice` | `1,105 ms` | **`1,095 ms`** | **`0.99x`** | `0.1 Gwei` | **Warm HTTP keep-alive socket reused** |
| `eth_call` (`cUSDCMock.symbol()`) | `154 ms` | **`1,099 ms`** | **`7.14x`** | `symbol=cUSDCMock` | **Warm HTTP keep-alive socket reused** |

### Key Engineering Finding — Warm Keep-Alive Reuse Over Sphinx Hops
Initial connection to a new HTTPS host over `smolmix` pays multiple sequential multi-hop round-trips inside the mixnet: DNS-over-HTTPS resolution, TCP 3-way SYN/ACK, and TLS 1.3 key exchange (`~9.3s–22.4s`). Once that TLS socket is open inside the `smolmix` userspace TCP stack, `viem` reuses the persistent HTTP keep-alive connection, dropping subsequent BSC JSON-RPC `eth_call` and `eth_gasPrice` round-trips to **`~1.10 seconds`**—fast enough for interactive treasury and payroll workflows.

---

## Part 4 — Fail-Closed Leak Guard & Operational Trade-Offs

1. **Zero Silent Clearnet Fallback (`MixnetLeakBlockedError`):**
   - Many privacy wrappers silently catch proxy/mixnet timeouts and fall back to `window.fetch`, deanonymizing users right when a gateway drops.
   - Ciphra's `MixnetRouter` (`web/src/lib/mixnet.ts`) defaults to `strict-mixnet`. It performs up to **3 bounded retries strictly inside `mixFetch`** (`connectTimeoutMs: 35_000`, `dnsTimeoutMs: 20_000`, `openReplySurbs: 24`, `dataReplySurbs: 32`). If all 3 in-tunnel attempts fail or any caller invokes `attemptDirectClearnetEgress(...)`, `MixnetRouter` increments `blockedLeakCount`, appends a timestamped `BLOCKED_FAIL_CLOSED` audit entry, and throws `MixnetLeakBlockedError` with **zero clearnet packets sent** (verified by `web/src/lib/mixnet.test.ts` and Playwright E2E).
2. **Explicit Opt-Out for Side-by-Side Benchmarking:**
   - Users or judges can switch the policy toggle to `Clearnet Baseline` in the `Nym Mixnet` tab to compare raw RPC latency directly; the top navigation badge immediately shifts from green (`Strict Mixnet`) to amber (`Clearnet Mode`) so degraded network privacy is never hidden.
