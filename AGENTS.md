# Ciphra — Agent & Contributor Guide

## Architecture Overview
- `contracts/src/CiphraPayroll.sol`: Zama FHEVM (`@fhevm/solidity@0.14.9` `ZamaBscConfig`) + OpenZeppelin `IERC7984` confidential payroll and milestone escrow vault for **BNB Smart Chain Testnet (Chain ID `97`)**.
- `contracts/test/CiphraPayroll.t.sol` & `contracts/test/mocks/MockFhevmBsc.sol`: Deterministic Foundry FHEVM test suite (`8/8` passing) using 64-bit modular homomorphic arithmetic and real `ERC7984ERC20Wrapper` (`MockConfidentialUSDC`).
- `web/src/lib/mixnet.ts`: Fail-closed `MixnetRouter` wrapping `@nymproject/mix-fetch@3.1.2` (`smolmix` WASM), runtime clearnet leak guard (`MixnetLeakBlockedError`), 7-flow outbound classification, and 4-part Markdown routing report generator.
- `web/src/lib/fheClient.ts`: Browser Zama FHEVM client (`@zama-fhe/sdk@3.9.2`) with Mixnet-routed `EIP1193Provider` injected into `FheChain.network` and `keyVerification.chain.network` (`web({ offloadEncrypt: false })`) so zero clearnet RPC calls escape in Strict Mixnet Mode.

## Verification Commands
```bash
# 1. Solidity FHEVM tests (8/8)
~/.foundry/bin/forge test -vv

# 2. Web TypeScript + Vitest + Vite production build (5/5)
npm --prefix web test
npm --prefix web run build

# 3. Chromium E2E (zero-leak RPC guard, 5 viewports, live Zama Relayer & Nym WASM tunnel)
node scripts/verify-web-playwright.mjs
```

## Security Rules
- Never commit `.local-keys.json` or `.env*` files.
- Never add a silent `window.fetch` fallback inside `MixnetRouter` when `mode === "strict-mixnet"`.
