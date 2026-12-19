# Ciphra — Zama FHEVM Confidentiality & Access Control Model

- **Track:** Zama — Confidential Onchain Finance (`$10,000 cUSDT`)
- **Chain:** BNB Smart Chain Testnet (`Chain ID 97`)
- **Smart Contract:** [`contracts/src/CiphraPayroll.sol`](../contracts/src/CiphraPayroll.sol) (`@fhevm/solidity@0.14.9` `ZamaBscConfig` + `@openzeppelin/confidential-contracts@0.5.3` `IERC7984`)
- **Foundry Test Suite:** [`contracts/test/CiphraPayroll.t.sol`](../contracts/test/CiphraPayroll.t.sol) (`8/8` passing)

---

## 1. Encrypted vs. Public State Matrix

| Data Element | On-Chain Type | Public Visibility (BscScan / Validators) | Who Holds `FHE.allow` Decrypt Permission |
| :--- | :--- | :--- | :--- |
| Token Wallet Balance (`cUSDCMock`) | `euint64` (`bytes32` handle) | Opaque handle only | Token holder + `cUSDCMock` contract |
| Org `totalCommitted` | `euint64` (`bytes32` handle) | Opaque handle only | `CiphraPayroll` + **Employer** + **Configured Auditor** |
| Org `totalDisbursed` | `euint64` (`bytes32` handle) | Opaque handle only | `CiphraPayroll` + **Employer** + **Configured Auditor** |
| Grant `initialFunded` | `euint64` (`bytes32` handle) | Opaque handle only | `CiphraPayroll` + **Employer** + **Worker** (+ Auditor *only if opted in*) |
| Grant `claimCap` | `euint64` (`bytes32` handle) | Opaque handle only | `CiphraPayroll` + **Employer** + **Worker** (+ Auditor *only if opted in*) |
| Grant `remaining` & `claimed` | `euint64` (`bytes32` handle) | Opaque handle only | `CiphraPayroll` + **Employer** + **Worker** (+ Auditor *only if opted in*) |
| Payout Receipt `amount` | `euint64` (`bytes32` handle) | Opaque handle only | `CiphraPayroll` + **Employer** + **Worker** (+ Auditor *only if opted in*) |
| Employer / Worker / Auditor Addresses | `address` | Public | Public (mitigated at RPC read layer via Nym Mixnet) |
| Grant `roleTag` & `releaseAfter` Cliff | `bytes32` / `uint48` | Public | Public |

---

## 2. Three Critical FHEVM Engineering Invariants

### Invariant A — Zero-Leak Out-of-Bounds Claims (`FHE.select` vs Revert Side-Channels)
If a confidential payroll contract branched or reverted when `requested > claimCap` or `requested > remaining`, any observer or co-worker could binary-search reverted transactions (or gas differences) to infer exact salary caps and remaining balances.

`CiphraPayroll.claimConfidential` evaluates both bounds homomorphically and settles an encrypted `0` on violation:

```solidity
ebool withinCap = FHE.le(requested, g.claimCap);
ebool withinRemaining = FHE.le(requested, g.remaining);
ebool approved = FHE.and(withinCap, withinRemaining);
euint64 candidate = FHE.select(approved, requested, FHE.asEuint64(0));

FHE.allowThis(candidate);
FHE.allowTransient(candidate, address(confidentialToken));
paid = confidentialToken.confidentialTransfer(g.worker, candidate);
```

Whether a claim pays `1,250.00 cUSDC` or `0.00 cUSDC` (over-cap), the transaction succeeds with identical control flow, emits a fresh `bytes32` ciphertext handle, and updates `g.remaining` and `g.claimed` homomorphically.

### Invariant B — Underfunded Employer Safety via Actual Transferred `euint64`
OpenZeppelin's `ERC7984._update` uses `FHESafeMath.tryDecrease`, which transfers an encrypted `0` rather than reverting if an employer attempts to fund a grant larger than their `cUSDCMock` balance. `CiphraPayroll.createGrant` captures the **returned** `euint64 funded` handle from `confidentialTransferFrom` (never trusting the caller's `encAllocation` input!) and clamps the grant's per-claim cap homomorphically:

```solidity
euint64 funded = _pullConfidential(msg.sender, FHE.fromExternal(encAllocation, inputProof));
euint64 rawCap = FHE.fromExternal(encClaimCap, inputProof);
euint64 effectiveCap = FHE.select(FHE.le(rawCap, funded), rawCap, funded);
```

An underfunded `createGrant` therefore records `0` funded escrow and `0` claim cap (`test_UnderfundedEmployerGrantRecordsZeroNotUnbackedAllocation`), preventing unbacked grant accounting or drainage of other grants' pooled ERC-7984 escrow.

### Invariant C — Dual-Tier Selective Compliance Disclosure
Enterprises need solvency/runway audits without exposing every contributor's individual compensation to auditors or co-workers:
1. **Default Aggregate Solvency:** Calling `configureOrg(name, auditor)` grants `FHE.allow` to `auditor` **only** on `org.totalCommitted` and `org.totalDisbursed`. Co-workers (`WORKER_B`) and `auditor` are strictly denied decryption on individual grants (`test_CreateGrantEscrowsEncryptedFundsAndEnforcesStrictACL`).
2. **Per-Grant Opt-In:** Either the `employer` or `worker` on a specific `grantId` can invoke `allowGrantAuditor(grantId)` to grant `FHE.allow` on that grant's 4 handles plus all historical and future `PayoutReceipt` handles (`test_SelectiveAuditorDisclosureOptIn`).

---

## 3. Client-Side Encryption & Threshold Re-Encryption Flow (`@zama-fhe/sdk@3.9.2`)

1. **Client Input Encryption + ZKPoK:**
   - The browser loads Zama's BSC Testnet TFHE public parameters (`@zama-fhe/sdk/web` WebWorker) and encrypts `uint64` micro-USDC amounts locally before any network egress.
   - `https://relayer.testnet.zama.org` verifies the Zero-Knowledge Proof of Knowledge binding `(ciphertext, contractAddress, userAddress)` and returns the signed `inputProof` + `externalEuint64` handle.
2. **Threshold KMS User Decryption (EIP-712):**
   - To view decrypted figures, the authorized wallet generates an ephemeral keypair in browser memory and signs an EIP-712 delegation permit (`sdk.decryption.decryptValues`).
   - Zama's KMS nodes verify `ACL.persistAllowed(handle, signer)` on BSC Testnet (`0x9Adac873Ae2f737AF011f0778305Cff0B220ac36`) and return threshold shares re-encrypted under the browser's ephemeral public key—meaning neither the Zama Relayer nor the Nym Exit Gateway ever sees decrypted plaintext.
