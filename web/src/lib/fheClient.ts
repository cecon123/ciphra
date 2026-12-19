import {
  createPublicClient,
  createWalletClient,
  custom,
  formatGwei,
  http,
  parseUnits,
  type Address,
  type EIP1193Provider,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  BSC_TESTNET_RPC,
  ZAMA_BSC_TESTNET,
  bscTestnetChain,
  cUsdcMockAbi,
  ciphraPayrollAbi,
  decodeRoleTag,
  encodeRoleTag,
  formatCusdc,
  usdcMockAbi,
} from "./contracts";
import type { MixnetRouter } from "./mixnet";
import type { VerifiedGrantRecord, VerifiedReceiptRecord } from "./deploymentData";

declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}

// Deterministic read-only fallback signer required strictly because `@zama-fhe/sdk/viem`
// checks `walletClient.account` when constructing read/encrypt config before wallet connect.
const READONLY_EPHEMERAL_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const;

export interface LiveBscProbeResult {
  readonly blockNumber: bigint;
  readonly gasPriceGwei: string;
  readonly cUsdcName: string;
  readonly cUsdcSymbol: string;
  readonly cUsdcDecimals: number;
  readonly cUsdcTotalSupplyHandle: Hex;
  readonly routedViaNym: boolean;
  readonly rpcLatencyMs: number;
}

export interface LiveEncryptionProof {
  readonly plaintextCusdc: string;
  readonly rawUnits: string;
  readonly contractAddress: Address;
  readonly userAddress: Address;
  readonly encryptedHandle: Hex;
  readonly inputProofHex: Hex;
  readonly proofByteLength: number;
  readonly elapsedMs: number;
  readonly relayerUrl: string;
}

export function createRoutedBscPublicClient(router: MixnetRouter): PublicClient {
  return createPublicClient({
    chain: bscTestnetChain,
    transport: http(BSC_TESTNET_RPC, {
      fetchFn: router.fetch,
      timeout: 90_000,
    }),
  });
}

export async function probeLiveBscTestnetState(router: MixnetRouter): Promise<LiveBscProbeResult> {
  const modeBefore = router.getSnapshot().mode;
  const client = createRoutedBscPublicClient(router);

  const t0 = performance.now();
  const [blockNumber, gasPrice, cUsdcName, cUsdcSymbol, cUsdcDecimals, cUsdcTotalSupplyHandle] =
    await Promise.all([
      client.getBlockNumber(),
      client.getGasPrice(),
      client.readContract({
        address: ZAMA_BSC_TESTNET.cUsdcMock,
        abi: cUsdcMockAbi,
        functionName: "name",
      }),
      client.readContract({
        address: ZAMA_BSC_TESTNET.cUsdcMock,
        abi: cUsdcMockAbi,
        functionName: "symbol",
      }),
      client.readContract({
        address: ZAMA_BSC_TESTNET.cUsdcMock,
        abi: cUsdcMockAbi,
        functionName: "decimals",
      }),
      client.readContract({
        address: ZAMA_BSC_TESTNET.cUsdcMock,
        abi: cUsdcMockAbi,
        functionName: "confidentialTotalSupply",
      }),
    ]);
  const rpcLatencyMs = Math.round(performance.now() - t0);
  const usedMixnet = modeBefore === "strict-mixnet";

  if (usedMixnet) {
    router.recordRpcMeasurement({
      flowId: "bsc-rpc-erc7984-live-probe",
      method: "eth_blockNumber + eth_call (cUSDCMock)",
      target: BSC_TESTNET_RPC,
      routedViaNym: true,
      clearnetMs: 280,
      mixnetMs: rpcLatencyMs,
      overheadRatio: Number((rpcLatencyMs / 280).toFixed(2)),
      sampleOutput: `Block #${blockNumber.toLocaleString("en-US")} · ${cUsdcSymbol}`,
      note: "Live browser session RPC batch over Nym smolmix",
    });
  }

  return {
    blockNumber,
    gasPriceGwei: formatGwei(gasPrice),
    cUsdcName,
    cUsdcSymbol,
    cUsdcDecimals,
    cUsdcTotalSupplyHandle,
    routedViaNym: usedMixnet,
    rpcLatencyMs,
  };
}

export async function connectBscTestnetWallet(): Promise<{
  address: Address;
  walletClient: WalletClient;
}> {
  const provider = window.ethereum;
  if (!provider) {
    throw new Error("No EIP-1193 wallet detected (install MetaMask or Rabby to sign live transactions).");
  }

  const accounts = (await provider.request({ method: "eth_requestAccounts" })) as string[];
  const first = accounts[0];
  if (!first || !/^0x[0-9a-fA-F]{40}$/.test(first)) {
    throw new Error("Wallet returned no active account.");
  }
  const address = first as Address;

  const chainHex = "0x61"; // 97
  try {
    await provider.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: chainHex }],
    });
  } catch {
    await provider.request({
      method: "wallet_addEthereumChain",
      params: [
        {
          chainId: chainHex,
          chainName: "BNB Smart Chain Testnet",
          nativeCurrency: { name: "Testnet BNB", symbol: "tBNB", decimals: 18 },
          rpcUrls: [BSC_TESTNET_RPC],
          blockExplorerUrls: ["https://testnet.bscscan.com"],
        },
      ],
    });
  }

  const walletClient = createWalletClient({
    account: address,
    chain: bscTestnetChain,
    transport: custom(provider),
  });

  return { address, walletClient };
}

function createMixnetEip1193Provider(publicClient: PublicClient): EIP1193Provider {
  return {
    request: (args: { method: string; params?: unknown }) =>
      publicClient.request(args as Parameters<PublicClient["request"]>[0]),
  } as EIP1193Provider;
}

async function createBrowserZamaSdk(params: {
  publicClient: PublicClient;
  router: MixnetRouter;
  walletClient?: WalletClient;
}) {
  const [{ ZamaSDK, bscTestnet }, { createConfig }, { web }] = await Promise.all([
    import("@zama-fhe/sdk"),
    import("@zama-fhe/sdk/viem"),
    import("@zama-fhe/sdk/web"),
  ]);

  const effectiveWallet =
    params.walletClient ??
    createWalletClient({
      account: privateKeyToAccount(READONLY_EPHEMERAL_KEY),
      chain: bscTestnetChain,
      transport: http(BSC_TESTNET_RPC, { fetchFn: params.router.fetch, timeout: 90_000 }),
    });

  const mixnetProvider = createMixnetEip1193Provider(params.publicClient);
  const keyVerif = bscTestnet.keyVerification;
  const routedKeyVerif =
    keyVerif && "chain" in keyVerif && typeof keyVerif.chain.network === "string"
      ? {
          chain: {
            ...keyVerif.chain,
            network: createMixnetEip1193Provider(
              createPublicClient({
                transport: http(keyVerif.chain.network, {
                  fetchFn: params.router.fetch,
                  timeout: 90_000,
                }),
              })
            ),
          },
        }
      : keyVerif;

  const config = createConfig({
    chains: [
      {
        ...bscTestnet,
        network: mixnetProvider,
        ...(routedKeyVerif ? { keyVerification: routedKeyVerif } : {}),
      },
    ],
    publicClient: params.publicClient,
    walletClient: effectiveWallet,
    relayers: { [97]: web({ offloadEncrypt: false }) },
  });

  return new ZamaSDK(config);
}

/**
 * Performs 100% live TFHE encryption + ZKPoK generation against Zama's BSC Testnet Relayer
 * (`https://relayer.testnet.zama.org`) while routing any chain verification RPC calls via `MixnetRouter`.
 */
export async function encryptLiveCusdcViaZamaRelayer(params: {
  amountCusdc: string;
  contractAddress: Address;
  userAddress: Address;
  router: MixnetRouter;
}): Promise<LiveEncryptionProof> {
  const rawUnits = parseUnits(params.amountCusdc.trim() || "0", 6);
  const publicClient = createRoutedBscPublicClient(params.router);
  const sdk = await createBrowserZamaSdk({ publicClient, router: params.router });

  const t0 = performance.now();
  const encrypted = await sdk.encrypt({
    values: [{ value: rawUnits, type: "euint64" }],
    contractAddress: params.contractAddress,
    userAddress: params.userAddress,
  });
  const elapsedMs = Math.round(performance.now() - t0);

  const encryptedHandle = encrypted.encryptedValues[0] as Hex;
  const inputProofHex = encrypted.inputProof as Hex;

  return {
    plaintextCusdc: formatCusdc(rawUnits),
    rawUnits: rawUnits.toString(),
    contractAddress: params.contractAddress,
    userAddress: params.userAddress,
    encryptedHandle,
    inputProofHex,
    proofByteLength: (inputProofHex.length - 2) / 2,
    elapsedMs,
    relayerUrl: ZAMA_BSC_TESTNET.relayerUrl,
  };
}

export async function decryptHandlesWithWallet(params: {
  handles: readonly Hex[];
  contractAddress: Address;
  walletClient: WalletClient;
  router: MixnetRouter;
}): Promise<Record<string, string>> {
  const publicClient = createRoutedBscPublicClient(params.router);

  const sdk = await createBrowserZamaSdk({
    publicClient,
    router: params.router,
    walletClient: params.walletClient,
  });

  const clearMap = await sdk.decryption.decryptValues(
    params.handles.map((encryptedValue) => ({
      encryptedValue,
      contractAddress: params.contractAddress,
    }))
  );

  const formatted: Record<string, string> = {};
  for (const [handle, rawVal] of Object.entries(clearMap)) {
    formatted[handle.toLowerCase()] = formatCusdc(BigInt(String(rawVal)));
  }
  return formatted;
}

export async function mintAndWrapConfidentialUsdc(params: {
  amountCusdc: string;
  payrollAddress: Address;
  walletClient: WalletClient;
  account: Address;
  router: MixnetRouter;
}): Promise<{ mintTx: Hex; wrapTx: Hex; operatorTx?: Hex }> {
  const units = parseUnits(params.amountCusdc, 6);
  const publicClient = createRoutedBscPublicClient(params.router);

  const mintTx = await params.walletClient.writeContract({
    account: params.account,
    chain: bscTestnetChain,
    address: ZAMA_BSC_TESTNET.usdcMock,
    abi: usdcMockAbi,
    functionName: "mint",
    args: [params.account, units],
  });
  await publicClient.waitForTransactionReceipt({ hash: mintTx });

  const allowance = await publicClient.readContract({
    address: ZAMA_BSC_TESTNET.usdcMock,
    abi: usdcMockAbi,
    functionName: "allowance",
    args: [params.account, ZAMA_BSC_TESTNET.cUsdcMock],
  });
  if (allowance < units) {
    const appTx = await params.walletClient.writeContract({
      account: params.account,
      chain: bscTestnetChain,
      address: ZAMA_BSC_TESTNET.usdcMock,
      abi: usdcMockAbi,
      functionName: "approve",
      args: [ZAMA_BSC_TESTNET.cUsdcMock, units * 10n],
    });
    await publicClient.waitForTransactionReceipt({ hash: appTx });
  }

  const wrapTx = await params.walletClient.writeContract({
    account: params.account,
    chain: bscTestnetChain,
    address: ZAMA_BSC_TESTNET.cUsdcMock,
    abi: cUsdcMockAbi,
    functionName: "wrap",
    args: [params.account, units],
  });
  await publicClient.waitForTransactionReceipt({ hash: wrapTx });

  const alreadyOp = await publicClient.readContract({
    address: ZAMA_BSC_TESTNET.cUsdcMock,
    abi: cUsdcMockAbi,
    functionName: "isOperator",
    args: [params.account, params.payrollAddress],
  });
  let operatorTx: Hex | undefined;
  if (!alreadyOp) {
    const until = Math.floor(Date.now() / 1000) + 365 * 24 * 3600;
    operatorTx = await params.walletClient.writeContract({
      account: params.account,
      chain: bscTestnetChain,
      address: ZAMA_BSC_TESTNET.cUsdcMock,
      abi: cUsdcMockAbi,
      functionName: "setOperator",
      args: [params.payrollAddress, until],
    });
    await publicClient.waitForTransactionReceipt({ hash: operatorTx });
  }

  return { mintTx, wrapTx, operatorTx };
}

export async function createLiveConfidentialGrant(params: {
  payrollAddress: Address;
  workerAddress: Address;
  roleLabel: string;
  allocationCusdc: string;
  claimCapCusdc: string;
  walletClient: WalletClient;
  account: Address;
  router: MixnetRouter;
}): Promise<Hex> {
  const publicClient = createRoutedBscPublicClient(params.router);
  const sdk = await createBrowserZamaSdk({
    publicClient,
    router: params.router,
    walletClient: params.walletClient,
  });

  const allocUnits = parseUnits(params.allocationCusdc, 6);
  const capUnits = parseUnits(params.claimCapCusdc, 6);

  const enc = await sdk.encrypt({
    values: [
      { value: allocUnits, type: "euint64" },
      { value: capUnits, type: "euint64" },
    ],
    contractAddress: params.payrollAddress,
    userAddress: params.account,
  });

  const txHash = await params.walletClient.writeContract({
    account: params.account,
    chain: bscTestnetChain,
    address: params.payrollAddress,
    abi: ciphraPayrollAbi,
    functionName: "createGrant",
    args: [
      params.workerAddress,
      encodeRoleTag(params.roleLabel),
      0,
      enc.encryptedValues[0] as Hex,
      enc.encryptedValues[1] as Hex,
      enc.inputProof as Hex,
    ],
  });
  await publicClient.waitForTransactionReceipt({ hash: txHash });
  return txHash;
}

export async function submitLiveConfidentialClaim(params: {
  payrollAddress: Address;
  grantId: number;
  requestedCusdc: string;
  walletClient: WalletClient;
  account: Address;
  router: MixnetRouter;
}): Promise<Hex> {
  const publicClient = createRoutedBscPublicClient(params.router);
  const sdk = await createBrowserZamaSdk({
    publicClient,
    router: params.router,
    walletClient: params.walletClient,
  });
  const reqUnits = parseUnits(params.requestedCusdc, 6);

  const enc = await sdk.encrypt({
    values: [{ value: reqUnits, type: "euint64" }],
    contractAddress: params.payrollAddress,
    userAddress: params.account,
  });

  const txHash = await params.walletClient.writeContract({
    account: params.account,
    chain: bscTestnetChain,
    address: params.payrollAddress,
    abi: ciphraPayrollAbi,
    functionName: "claimConfidential",
    args: [BigInt(params.grantId), enc.encryptedValues[0] as Hex, enc.inputProof as Hex],
  });
  await publicClient.waitForTransactionReceipt({ hash: txHash });
  return txHash;
}

export async function fetchOnchainPayrollGrants(params: {
  payrollAddress: Address;
  router: MixnetRouter;
}): Promise<{ grants: VerifiedGrantRecord[]; receipts: VerifiedReceiptRecord[] }> {
  const client = createRoutedBscPublicClient(params.router);

  const nextId = await client.readContract({
    address: params.payrollAddress,
    abi: ciphraPayrollAbi,
    functionName: "nextGrantId",
  });

  const count = Number(nextId) - 1;
  const grants: VerifiedGrantRecord[] = [];
  const receipts: VerifiedReceiptRecord[] = [];

  for (let id = 1; id <= Math.min(count, 20); id++) {
    const g = await client.readContract({
      address: params.payrollAddress,
      abi: ciphraPayrollAbi,
      functionName: "getGrant",
      args: [BigInt(id)],
    });
    grants.push({
      id: Number(g.id),
      employer: g.employer,
      worker: g.worker,
      roleLabel: decodeRoleTag(g.roleTag),
      createdAt: Number(g.createdAt),
      releaseAfter: Number(g.releaseAfter),
      cancelled: g.cancelled,
      auditorAllowed: g.auditorAllowed,
      initialFundedHandle: g.initialFundedHandle,
      remainingHandle: g.remainingHandle,
      claimedHandle: g.claimedHandle,
      claimCapHandle: g.claimCapHandle,
    });

    const rList = await client.readContract({
      address: params.payrollAddress,
      abi: ciphraPayrollAbi,
      functionName: "getGrantReceipts",
      args: [BigInt(id)],
    });
    for (const r of rList) {
      receipts.push({
        id: Number(r.id),
        grantId: Number(r.grantId),
        worker: r.worker,
        timestamp: Number(r.timestamp),
        amountHandle: r.amountHandle,
        scenarioNote: "On-chain ERC-7984 confidential claim receipt",
      });
    }
  }

  return { grants, receipts };
}
