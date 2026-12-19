# Ciphra — Confidential FHEVM Payroll & Nym Mixnet Vault on BNB Chain

**Ciphra** is an institutional confidential payroll and milestone escrow protocol built on **BNB Smart Chain Testnet (Chain ID `97`)** that pairs **Zama FHEVM (`ERC-7984`)** payload encryption with **Nym Mixnet (`@nymproject/mix-fetch`)** fail-closed network anonymity.

- **Live Web Workbench:** `https://cecon123.github.io/ciphra/` *(Zero API keys required; live browser TFHE encryption & live browser Nym Mixnet WASM tunnel)*
- **Nym 4-Part Network Routing Report:** [`docs/NYM_ROUTING_REPORT.md`](docs/NYM_ROUTING_REPORT.md)
- **Zama FHEVM Confidentiality & ACL Model:** [`docs/CONFIDENTIALITY_MODEL.md`](docs/CONFIDENTIALITY_MODEL.md)
- **Empirical Mixnet Benchmark Data:** [`deployments/nym-benchmark.json`](deployments/nym-benchmark.json)

---

## Why Both Layers Are Required

Confidential onchain finance fails if you solve only half of the leak surface:

1. **Without Zama FHEVM (Payload Leak):** Standard ERC-20 payroll contracts broadcast every contributor's salary, vesting cap, and treasury runway in plaintext on BscScan, enabling competitor poaching, co-worker salary comparison, and front-running.
2. **Without Nym Mixnet (Metadata Leak):** Even when token balances are encrypted with ERC-7984 (`euint64`), querying `getGrant(grantId)` or `confidentialBalanceOf(worker)` over clearnet JSON-RPC reveals the caller's residential or corporate IP, ISP/ASN, and polling timestamps to RPC providers—linking real-world identities directly to specific confidential payroll grants.

Ciphra closes both layers simultaneously:

```mermaid
flowchart TB
    subgraph Client["Browser Client (Zero Clearnet RPC Egress in Strict Mode)"]
        UI["Ciphra Editorial Workbench"]
        ZSDK["@zama-fhe/sdk@3.9.2\n(Client TFHE Encrypt + EIP-712 KMS Decrypt)"]
        MR["MixnetRouter (Fail-Closed Leak Guard)\n@nymproject/mix-fetch@3.1.2 (smolmix WASM)"]
        UI --> ZSDK
        UI --> MR
        ZSDK -->|"Injected Mixnet EIP-1193 Provider"| MR
    end

    subgraph Nym["Nym 5-Hop Sphinx Mixnet"]
        GW["Entry Gateway -> 3 Mix Layers -> IpPacketRouter\n(Substituted Exit IP: 195.238.126.218)"]
    end

    subgraph BNB["BNB Smart Chain Testnet (Chain ID 97)"]
        CP["CiphraPayroll.sol\n(@fhevm/solidity@0.14.9 ZamaBscConfig)"]
        CUSDC["Zama Official cUSDCMock\n(ERC7984ERC20Wrapper: 0xbD87...9e78)"]
        ACL["Zama FHEVM ACL & Coprocessor\n(0x9Ada...ac36 / 0x24f6...ce08)"]
        CP <--> CUSDC
        CP --> ACL
    end

    MR -->|"Sphinx Packets + SURBs"| GW
    GW -->|"Warm Keep-Alive TLS JSON-RPC (~1.10s)"| BNB
```

---

## Key Engineering Highlights

### 1. Zama FHEVM Confidential Payroll & Milestone Escrow (`contracts/src/CiphraPayroll.sol`)
- **1:1 ERC-7984 Confidential Backing:** Integrates directly with Zama's official BSC Testnet `cUSDCMock` (`0xbD875FBC6048461f703691793049Da082CeF9e78`) and `USDCMock` (`0xf468c93b4f9c5fc72698d0674b7c5c61ced124dc`) using `@fhevm/solidity@0.14.9` (`ZamaBscConfig`) and `@openzeppelin/confidential-contracts@0.5.3`.
- **Zero-Leak Out-of-Bounds Claims (`FHE.select`):** When a contributor requests an encrypted payout, `claimConfidential` evaluates `FHE.and(FHE.le(requested, g.claimCap), FHE.le(requested, g.remaining))` homomorphically and transfers `FHE.select(approved, requested, FHE.asEuint64(0))`. Over-cap claims settle for an encrypted `0` **without reverting**, eliminating binary-search revert side-channels.
- **Underfunded Treasury Protection:** `createGrant` records the actual `euint64` handle returned by `ERC7984.confidentialTransferFrom` and clamps `effectiveCap = FHE.select(FHE.le(rawCap, funded), rawCap, funded)`, preventing unbacked grant accounting if an employer's encrypted balance is insufficient.
- **Two-Tier Compliance ACL:** Organization auditors receive `FHE.allow` **only** on aggregate treasury metrics (`totalCommitted`, `totalDisbursed`). Individual contributor grants and historical receipts remain `ACL_DENIED` to the auditor unless the employer or worker explicitly opts that grant in via `allowGrantAuditor(grantId)`.

### 2. Nym Mixnet Fail-Closed Transport (`web/src/lib/mixnet.ts`)
- **100% App-Originated RPC Coverage (Including FHE SDK Internals):** Both `viem`'s `PublicClient` and `@zama-fhe/sdk`'s internal `FheChain.network` / `keyVerification.chain.network` providers are wired through `MixnetRouter.fetch` (`@nymproject/mix-fetch`). Playwright network-interception E2E verifies **`0` clearnet HTTP packets** to `publicnode.com` or `bnbchain.org` in Strict Mixnet Mode.
- **Fail-Closed Leak Guard (`MixnetLeakBlockedError`):** Never silently falls back to `window.fetch` if a mixnet gateway times out; retries up to 3 times strictly inside the Sphinx tunnel and blocks unrouted egress with a runtime audit log.
- **Warm Keep-Alive Sphinx Performance & `net.client.socket` Bypass Proof:** Empirical benchmarks on BSC Testnet (`deployments/nym-benchmark.json`) pass Nym's Node.js `node:diagnostics_channel` (`net.client.socket`) bypass check (`verdict: "PASS"`, `appPhaseBypassHosts: []`), confirm IP substitution (`203.0.113.7 (RFC 5737) -> 195.238.126.218 / 138.226.252.46`), and demonstrate **`~1,061–1,095 ms`** warm HTTP keep-alive JSON-RPC round-trips across 5 Sphinx hops.

---

## Verified BNB Smart Chain Testnet Addresses (Chain ID `97`)

| Contract | Address | Role |
| :--- | :--- | :--- |
| **Zama `cUSDCMock`** | [`0xbD875FBC6048461f703691793049Da082CeF9e78`](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78) | Official ERC-7984 Confidential USDC Wrapper |
| **Zama `USDCMock`** | [`0xf468c93b4f9c5fc72698d0674b7c5c61ced124dc`](https://testnet.bscscan.com/address/0xf468c93b4f9c5fc72698d0674b7c5c61ced124dc) | Underlying 6-decimal ERC-20 (`mint` + `wrap`) |
| **Zama `ConfidentialTokenRegistry`** | [`0x84c5B9669b1BA109D31096c64AFEF1473Ac4Db43`](https://testnet.bscscan.com/address/0x84c5B9669b1BA109D31096c64AFEF1473Ac4Db43) | Official Zama BSC Testnet Wrapper Registry |
| **Zama `ACL`** | [`0x9Adac873Ae2f737AF011f0778305Cff0B220ac36`](https://testnet.bscscan.com/address/0x9Adac873Ae2f737AF011f0778305Cff0B220ac36) | On-chain FHE Ciphertext Access Control List |
| **Zama `Coprocessor`** | [`0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08`](https://testnet.bscscan.com/address/0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08) | Symbolic Homomorphic Execution Coprocessor |
| **Zama `KMSVerifier`** | [`0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB`](https://testnet.bscscan.com/address/0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB) | Threshold Decryption Signature Verifier |

---

## Quick Start & Verification

### Prerequisites
- Node.js `>= 22`
- Foundry (`forge >= 1.0`)

### 1. Run Smart Contract Tests (Foundry — 8/8 Passing)
```bash
npm install --legacy-peer-deps
forge test -vv
```

### 2. Run Web Workbench Unit Tests & Production Build (Vitest — 5/5 Passing)
```bash
cd web
npm install
npm test
npm run build
npm run dev
```

### 3. Run Live Nym Mixnet Benchmark on BSC Testnet
```bash
npm run benchmark:nym
```

### 4. Deploy `CiphraPayroll` & Run Live FHE + KMS Flows on BSC Testnet
Fund the deployer address in `.local-keys.json` with `>= 0.001 tBNB` on Chain ID `97`, then execute:
```bash
npm run deploy:bsctestnet
```
This script deploys `CiphraPayroll`, mints and wraps `10,000 cUSDCMock`, creates 2 FHE-encrypted grants via Zama's BSC Testnet Relayer, executes both a valid confidential claim and an over-cap zero-leak claim (`0` encrypted payout without revert), enables selective auditor disclosure on Grant #1, verifies EIP-712 KMS user decryption across roles, and syncs `deployments/bsc-testnet.json` + `web/src/lib/deploymentData.ts`.

---

## Repository Structure

```text
ciphra/
├── contracts/
│   ├── src/CiphraPayroll.sol          # Zama FHEVM + ERC-7984 confidential payroll & escrow vault
│   └── test/
│       ├── CiphraPayroll.t.sol        # 8 Foundry FHEVM unit & ACL boundary tests
│       └── mocks/MockFhevmBsc.sol     # Local deterministic Zama ACL & 64-bit modular Coprocessor
├── docs/
│   ├── CONFIDENTIALITY_MODEL.md       # Zama encrypted-vs-public matrix & side-channel invariants
│   └── NYM_ROUTING_REPORT.md          # Mandatory 4-part Nym Mixnet routing & latency report
├── deployments/
│   └── nym-benchmark.json             # Live measured Clearnet vs Nym Exit IP & BSC RPC latencies
├── scripts/
│   ├── benchmark-nym-mixnet.mjs       # Empirical BSC Testnet RPC benchmark over Nym smolmix
│   ├── deploy-and-verify-bsctestnet.mjs # Idempotent Chain 97 deployer + live Zama KMS verifier
│   └── verify-web-playwright.mjs      # Chromium E2E: 0-leak RPC guard, FHE encryption & 5 viewports
└── web/                               # React 19 + TypeScript + Vite + @zama-fhe/sdk + @nymproject/mix-fetch
```

## License

MIT — see [`LICENSE`](LICENSE).
