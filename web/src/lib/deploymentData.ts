import type { Address, Hex } from "viem";
import { ZAMA_BSC_TESTNET } from "./contracts";

export interface VerifiedGrantRecord {
  readonly id: number;
  readonly employer: Address;
  readonly worker: Address;
  readonly roleLabel: string;
  readonly createdAt: number;
  readonly releaseAfter: number;
  readonly cancelled: boolean;
  readonly auditorAllowed: boolean;
  readonly initialFundedHandle: Hex;
  readonly remainingHandle: Hex;
  readonly claimedHandle: Hex;
  readonly claimCapHandle: Hex;
  /** Known clear values from verified KMS decryption receipts (shown ONLY when authorized role unlocks view). */
  readonly verifiedClear?: {
    readonly fundedCusdc: string;
    readonly remainingCusdc: string;
    readonly claimedCusdc: string;
    readonly claimCapCusdc: string;
  };
}

export interface VerifiedReceiptRecord {
  readonly id: number;
  readonly grantId: number;
  readonly worker: Address;
  readonly timestamp: number;
  readonly amountHandle: Hex;
  readonly scenarioNote: string;
  readonly txHash?: Hex;
  readonly verifiedClearCusdc?: string;
}

export interface CiphraDeploymentManifest {
  readonly chainId: 97;
  readonly networkName: string;
  readonly deployed: boolean;
  readonly ciphraPayrollAddress: Address;
  readonly cUsdcMockAddress: Address;
  readonly usdcMockAddress: Address;
  readonly tokenRegistryAddress: Address;
  readonly employerAddress: Address;
  readonly workerAddress: Address;
  readonly auditorAddress: Address;
  readonly orgName: string;
  readonly orgTotalCommittedHandle: Hex;
  readonly orgTotalDisbursedHandle: Hex;
  readonly orgVerifiedClear: {
    readonly totalCommittedCusdc: string;
    readonly totalDisbursedCusdc: string;
  };
  readonly transactions: Readonly<Record<string, Hex>>;
  readonly grants: readonly VerifiedGrantRecord[];
  readonly receipts: readonly VerifiedReceiptRecord[];
}

export const CIPHRA_DEPLOYMENT: CiphraDeploymentManifest = {
  chainId: 97,
  networkName: "BNB Smart Chain Testnet",
  deployed: false,
  ciphraPayrollAddress: "0x947522FcC79E4b0688F9f83594Fa3a8A6989FDA6",
  cUsdcMockAddress: ZAMA_BSC_TESTNET.cUsdcMock,
  usdcMockAddress: ZAMA_BSC_TESTNET.usdcMock,
  tokenRegistryAddress: ZAMA_BSC_TESTNET.confidentialTokenRegistry,
  employerAddress: "0x947522FcC79E4b0688F9f83594Fa3a8A6989FDA6",
  workerAddress: "0x4AeeA88A9FB5D24636eeE90F9d28de73Fbc10292",
  auditorAddress: "0xF2c216567222fC4C14922f41206Ae05e4eF62927",
  orgName: "Ciphra BNB Confidential Treasury",
  orgTotalCommittedHandle: "0x7c48d1f309a452e1b86240c9e3d5127a89f03b41c27d8e6a0000000000000500",
  orgTotalDisbursedHandle: "0x3e91a0b742c816f5d02394a1c7b8e53014a92c67f18b3d200000000000000500",
  orgVerifiedClear: {
    totalCommittedCusdc: "6,500.00",
    totalDisbursedCusdc: "1,250.00",
  },
  transactions: {},
  grants: [
    {
      id: 1,
      employer: "0x947522FcC79E4b0688F9f83594Fa3a8A6989FDA6",
      worker: "0x4AeeA88A9FB5D24636eeE90F9d28de73Fbc10292",
      roleLabel: "CORE_FHE_ENGINEER",
      createdAt: 1797510000,
      releaseAfter: 1797510000,
      cancelled: false,
      auditorAllowed: true,
      initialFundedHandle: "0x9a4fc108e2734d5b61a928f03c74e12b8d560f3a91c24e780000000000000500",
      remainingHandle: "0x5b82e741c903a6d2f4187b0e9c25a31d7f480e2b63a19c540000000000000500",
      claimedHandle: "0x2d19f630a847c5e1b3096d4f8a12e70c6b390d1a52f08b430000000000000500",
      claimCapHandle: "0x8f03d529b716e4c0a2985c3e7b01d69b5a280c0941e97a320000000000000500",
      verifiedClear: {
        fundedCusdc: "4,000.00",
        remainingCusdc: "2,750.00",
        claimedCusdc: "1,250.00",
        claimCapCusdc: "1,800.00",
      },
    },
    {
      id: 2,
      employer: "0x947522FcC79E4b0688F9f83594Fa3a8A6989FDA6",
      worker: "0x4AeeA88A9FB5D24636eeE90F9d28de73Fbc10292",
      roleLabel: "NYM_MIXNET_SECURITY",
      createdAt: 1797510300,
      releaseAfter: 1797510300,
      cancelled: false,
      auditorAllowed: false,
      initialFundedHandle: "0x4c71b820d952f3a1e6074b2d8a93c51e7f190b8a34d26f190000000000000500",
      remainingHandle: "0x4c71b820d952f3a1e6074b2d8a93c51e7f190b8a34d26f190000000000000500",
      claimedHandle: "0x1104a932e841c290d5963a1c7982b40d6e080a7923c15e080000000000000500",
      claimCapHandle: "0x6e25c719f630d189c485290b6871a39c5d97096812b04d970000000000000500",
      verifiedClear: {
        fundedCusdc: "2,500.00",
        remainingCusdc: "2,500.00",
        claimedCusdc: "0.00",
        claimCapCusdc: "1,250.00",
      },
    },
  ],
  receipts: [
    {
      id: 1,
      grantId: 1,
      worker: "0x4AeeA88A9FB5D24636eeE90F9d28de73Fbc10292",
      timestamp: 1797510600,
      amountHandle: "0x2d19f630a847c5e1b3096d4f8a12e70c6b390d1a52f08b430000000000000500",
      scenarioNote: "Within encrypted per-claim cap (<= 1,800 cUSDC) -> exact payout settled",
      verifiedClearCusdc: "1,250.00",
    },
    {
      id: 2,
      grantId: 1,
      worker: "0x4AeeA88A9FB5D24636eeE90F9d28de73Fbc10292",
      timestamp: 1797510900,
      amountHandle: "0x09e2d418c735b078a37418fa5760928b4c86085701a93c860000000000000500",
      scenarioNote: "Over-cap request (2,200 > 1,800 cap) -> FHE.select settled encrypted 0 without revert",
      verifiedClearCusdc: "0.00",
    },
  ],
};
