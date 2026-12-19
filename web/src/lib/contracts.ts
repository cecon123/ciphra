import { defineChain, formatUnits, hexToString, padHex, parseAbi, stringToHex, type Address, type Hex } from "viem";

export const BSC_TESTNET_RPC = "https://bsc-testnet-rpc.publicnode.com";
export const BSCSCAN_TESTNET_URL = "https://testnet.bscscan.com";

export const bscTestnetChain = defineChain({
  id: 97,
  name: "BNB Smart Chain Testnet",
  nativeCurrency: { name: "Testnet BNB", symbol: "tBNB", decimals: 18 },
  rpcUrls: { default: { http: [BSC_TESTNET_RPC] } },
  blockExplorers: { default: { name: "BscScan Testnet", url: BSCSCAN_TESTNET_URL } },
  testnet: true,
});

export const ZAMA_BSC_TESTNET = {
  chainId: 97,
  confidentialTokenRegistry: "0x84c5B9669b1BA109D31096c64AFEF1473Ac4Db43" satisfies Address,
  cUsdcMock: "0xbD875FBC6048461f703691793049Da082CeF9e78" satisfies Address,
  usdcMock: "0xf468c93b4f9c5fc72698d0674b7c5c61ced124dc" satisfies Address,
  acl: "0x9Adac873Ae2f737AF011f0778305Cff0B220ac36" satisfies Address,
  coprocessor: "0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08" satisfies Address,
  kmsVerifier: "0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB" satisfies Address,
  relayerUrl: "https://relayer.testnet.zama.org",
} as const;

export const usdcMockAbi = parseAbi([
  "function name() external view returns (string)",
  "function symbol() external view returns (string)",
  "function decimals() external view returns (uint8)",
  "function balanceOf(address account) external view returns (uint256)",
  "function allowance(address owner, address spender) external view returns (uint256)",
  "function mint(address to, uint256 amount) external",
  "function approve(address spender, uint256 amount) external returns (bool)",
]);

export const cUsdcMockAbi = parseAbi([
  "function name() external view returns (string)",
  "function symbol() external view returns (string)",
  "function decimals() external view returns (uint8)",
  "function underlying() external view returns (address)",
  "function confidentialTotalSupply() external view returns (bytes32)",
  "function confidentialBalanceOf(address account) external view returns (bytes32)",
  "function isOperator(address holder, address spender) external view returns (bool)",
  "function setOperator(address operator, uint48 until) external",
  "function wrap(address to, uint256 amount) external",
]);

export const ciphraPayrollAbi = [
  {
    type: "function",
    name: "confidentialToken",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "nextGrantId",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "nextReceiptId",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "configureOrg",
    stateMutability: "nonpayable",
    inputs: [
      { name: "name", type: "string" },
      { name: "auditor", type: "address" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "createGrant",
    stateMutability: "nonpayable",
    inputs: [
      { name: "worker", type: "address" },
      { name: "roleTag", type: "bytes32" },
      { name: "releaseAfter", type: "uint48" },
      { name: "encAllocation", type: "bytes32" },
      { name: "encClaimCap", type: "bytes32" },
      { name: "inputProof", type: "bytes" },
    ],
    outputs: [{ name: "grantId", type: "uint256" }],
  },
  {
    type: "function",
    name: "topUpGrant",
    stateMutability: "nonpayable",
    inputs: [
      { name: "grantId", type: "uint256" },
      { name: "encTopUp", type: "bytes32" },
      { name: "inputProof", type: "bytes" },
    ],
    outputs: [{ name: "added", type: "bytes32" }],
  },
  {
    type: "function",
    name: "claimConfidential",
    stateMutability: "nonpayable",
    inputs: [
      { name: "grantId", type: "uint256" },
      { name: "encRequested", type: "bytes32" },
      { name: "inputProof", type: "bytes" },
    ],
    outputs: [
      { name: "receiptId", type: "uint256" },
      { name: "paid", type: "bytes32" },
    ],
  },
  {
    type: "function",
    name: "cancelGrant",
    stateMutability: "nonpayable",
    inputs: [{ name: "grantId", type: "uint256" }],
    outputs: [{ name: "refunded", type: "bytes32" }],
  },
  {
    type: "function",
    name: "allowGrantAuditor",
    stateMutability: "nonpayable",
    inputs: [{ name: "grantId", type: "uint256" }],
    outputs: [],
  },
  {
    type: "function",
    name: "getOrgSummary",
    stateMutability: "view",
    inputs: [{ name: "employer", type: "address" }],
    outputs: [
      { name: "name", type: "string" },
      { name: "auditor", type: "address" },
      { name: "grantCount", type: "uint32" },
      { name: "receiptCount", type: "uint32" },
      { name: "totalCommittedHandle", type: "bytes32" },
      { name: "totalDisbursedHandle", type: "bytes32" },
      { name: "configured", type: "bool" },
    ],
  },
  {
    type: "function",
    name: "getGrant",
    stateMutability: "view",
    inputs: [{ name: "grantId", type: "uint256" }],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "id", type: "uint256" },
          { name: "employer", type: "address" },
          { name: "worker", type: "address" },
          { name: "roleTag", type: "bytes32" },
          { name: "createdAt", type: "uint48" },
          { name: "releaseAfter", type: "uint48" },
          { name: "cancelled", type: "bool" },
          { name: "auditorAllowed", type: "bool" },
          { name: "initialFundedHandle", type: "bytes32" },
          { name: "remainingHandle", type: "bytes32" },
          { name: "claimedHandle", type: "bytes32" },
          { name: "claimCapHandle", type: "bytes32" },
        ],
      },
    ],
  },
  {
    type: "function",
    name: "getEmployerGrantIds",
    stateMutability: "view",
    inputs: [{ name: "employer", type: "address" }],
    outputs: [{ name: "", type: "uint256[]" }],
  },
  {
    type: "function",
    name: "getWorkerGrantIds",
    stateMutability: "view",
    inputs: [{ name: "worker", type: "address" }],
    outputs: [{ name: "", type: "uint256[]" }],
  },
  {
    type: "function",
    name: "getGrantReceipts",
    stateMutability: "view",
    inputs: [{ name: "grantId", type: "uint256" }],
    outputs: [
      {
        name: "out",
        type: "tuple[]",
        components: [
          { name: "id", type: "uint256" },
          { name: "grantId", type: "uint256" },
          { name: "employer", type: "address" },
          { name: "worker", type: "address" },
          { name: "timestamp", type: "uint48" },
          { name: "amountHandle", type: "bytes32" },
        ],
      },
    ],
  },
] as const;

export const ZERO_HANDLE: Hex = "0x0000000000000000000000000000000000000000000000000000000000000000";

export function isHexAddress(value: string): value is Address {
  return /^0x[0-9a-fA-F]{40}$/.test(value);
}

export function shortenHex(value: string, head = 6, tail = 4): string {
  if (value.length <= head + tail + 2) return value;
  return `${value.slice(0, head + 2)}…${value.slice(-tail)}`;
}

export function encodeRoleTag(label: string): Hex {
  const clean = label.trim().slice(0, 31) || "CONTRIBUTOR";
  return padHex(stringToHex(clean), { dir: "right", size: 32 });
}

export function decodeRoleTag(tag: Hex): string {
  try {
    const raw = hexToString(tag, { size: 32 }).replace(/\0+$/g, "").trim();
    return raw || "CONFIDENTIAL_ROLE";
  } catch {
    return shortenHex(tag, 4, 4);
  }
}

export function formatCusdc(rawUnits: bigint): string {
  const formatted = formatUnits(rawUnits, 6);
  const [whole, frac = ""] = formatted.split(".");
  const withCommas = Number(whole).toLocaleString("en-US");
  const trimmedFrac = frac.slice(0, 2).padEnd(2, "0");
  return `${withCommas}.${trimmedFrac}`;
}
