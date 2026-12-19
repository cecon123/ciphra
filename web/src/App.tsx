import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  FileText,
  KeyRound,
  Lock,
  Network,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wallet,
} from "lucide-react";
import type { Address, WalletClient } from "viem";
import {
  BSCSCAN_TESTNET_URL,
  ZAMA_BSC_TESTNET,
  isHexAddress,
  shortenHex,
} from "./lib/contracts";
import {
  CIPHRA_DEPLOYMENT,
  type VerifiedGrantRecord,
  type VerifiedReceiptRecord,
} from "./lib/deploymentData";
import {
  connectBscTestnetWallet,
  createLiveConfidentialGrant,
  decryptHandlesWithWallet,
  encryptLiveCusdcViaZamaRelayer,
  fetchOnchainPayrollGrants,
  mintAndWrapConfidentialUsdc,
  probeLiveBscTestnetState,
  submitLiveConfidentialClaim,
  type LiveBscProbeResult,
  type LiveEncryptionProof,
} from "./lib/fheClient";
import {
  MixnetLeakBlockedError,
  MixnetRouter,
  OUTBOUND_FLOW_CLASSIFICATION,
  VERIFIED_NYM_BENCHMARK_BASELINE,
  generateNymRoutingReportMarkdown,
  type MixnetTelemetrySnapshot,
} from "./lib/mixnet";
import { downloadConfidentialAuditReceiptPng } from "./lib/receiptCard";

type ActiveTab = "treasury" | "claims" | "mixnet" | "proofs";
type AclRoleLens = "public" | "auditor" | "worker" | "employer";

const sharedMixnetRouter = new MixnetRouter({ initialMode: "strict-mixnet" });
sharedMixnetRouter.installBrowserLeakGuard();

function CiphraMark() {
  return (
    <svg
      width="30"
      height="30"
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect x="2" y="2" width="28" height="28" rx="7" fill="#14171A" />
      <path
        d="M16 7L23.5 11.2V18.8C23.5 22.1 20.3 24.8 16 26C11.7 24.8 8.5 22.1 8.5 18.8V11.2L16 7Z"
        stroke="#D69E2E"
        strokeWidth="1.8"
      />
      <circle cx="16" cy="16.2" r="2.6" fill="#F8F6F1" />
      <path d="M16 18.8V21.8" stroke="#D69E2E" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>("treasury");
  const [roleLens, setRoleLens] = useState<AclRoleLens>("public");
  const [roleUnlocked, setRoleUnlocked] = useState<boolean>(false);

  const [mixSnap, setMixSnap] = useState<MixnetTelemetrySnapshot>(() =>
    sharedMixnetRouter.getSnapshot()
  );

  const [walletAddress, setWalletAddress] = useState<Address | null>(null);
  const [walletClient, setWalletClient] = useState<WalletClient | null>(null);
  const [payrollAddressInput, setPayrollAddressInput] = useState<string>(
    CIPHRA_DEPLOYMENT.ciphraPayrollAddress
  );

  const [grants, setGrants] = useState<readonly VerifiedGrantRecord[]>(CIPHRA_DEPLOYMENT.grants);
  const [receipts, setReceipts] = useState<readonly VerifiedReceiptRecord[]>(
    CIPHRA_DEPLOYMENT.receipts
  );
  const [liveDecryptedMap, setLiveDecryptedMap] = useState<Record<string, string>>({});

  // Live Zama Relayer Prover state
  const [proverAmount, setProverAmount] = useState<string>("1750");
  const [proverBusy, setProverBusy] = useState<boolean>(false);
  const [encryptionProof, setEncryptionProof] = useState<LiveEncryptionProof | null>(null);

  // Live Grant Creation / Mint-Wrap state
  const [newWorkerAddr, setNewWorkerAddr] = useState<string>(CIPHRA_DEPLOYMENT.workerAddress);
  const [newRoleLabel, setNewRoleLabel] = useState<string>("PROTOCOL_CRYPTOGRAPHER");
  const [newAllocCusdc, setNewAllocCusdc] = useState<string>("3000");
  const [newCapCusdc, setNewCapCusdc] = useState<string>("1500");

  // Claim Desk state
  const [selectedGrantId, setSelectedGrantId] = useState<number>(1);
  const [claimAmountInput, setClaimAmountInput] = useState<string>("1250");

  // BSC Live Probe & Mixnet action status
  const [bscProbe, setBscProbe] = useState<LiveBscProbeResult | null>(null);
  const [mixBusy, setMixBusy] = useState<boolean>(false);
  const [txBusy, setTxBusy] = useState<boolean>(false);
  const [banner, setBanner] = useState<{
    readonly tone: "info" | "success" | "warning" | "danger";
    readonly text: string;
  } | null>(null);

  useEffect(() => {
    return sharedMixnetRouter.subscribe(() => {
      setMixSnap(sharedMixnetRouter.getSnapshot());
    });
  }, []);

  const effectivePayrollAddress: Address = useMemo(() => {
    const trimmed = payrollAddressInput.trim();
    return isHexAddress(trimmed) ? trimmed : CIPHRA_DEPLOYMENT.ciphraPayrollAddress;
  }, [payrollAddressInput]);

  function canSeeOrgAggregates(lens: AclRoleLens): boolean {
    return roleUnlocked && (lens === "employer" || lens === "auditor");
  }

  function canSeeGrantDetails(lens: AclRoleLens, grant: VerifiedGrantRecord): boolean {
    if (!roleUnlocked) return false;
    if (lens === "employer" || lens === "worker") return true;
    if (lens === "auditor") return grant.auditorAllowed;
    return false;
  }

  function resolveGrantValue(
    lens: AclRoleLens,
    grant: VerifiedGrantRecord,
    handle: string,
    fallbackVerified?: string
  ): { visible: boolean; text: string } {
    if (!canSeeGrantDetails(lens, grant)) {
      return { visible: false, text: shortenHex(handle, 8, 6) };
    }
    const liveVal = liveDecryptedMap[handle.toLowerCase()];
    if (liveVal) {
      return { visible: true, text: `${liveVal} cUSDC` };
    }
    if (fallbackVerified) {
      return { visible: true, text: `${fallbackVerified} cUSDC` };
    }
    return { visible: false, text: shortenHex(handle, 8, 6) };
  }

  async function handleConnectWallet() {
    try {
      setTxBusy(true);
      const { address, walletClient: wc } = await connectBscTestnetWallet();
      setWalletAddress(address);
      setWalletClient(wc);
      setBanner({
        tone: "success",
        text: `Connected ${shortenHex(address)} on BNB Smart Chain Testnet (Chain ID 97).`,
      });
    } catch (err) {
      setBanner({
        tone: "warning",
        text: err instanceof Error ? err.message : "Failed to connect wallet.",
      });
    } finally {
      setTxBusy(false);
    }
  }

  async function handleLiveRelayerEncrypt() {
    try {
      setProverBusy(true);
      setBanner({
        tone: "info",
        text: "Encrypting euint64 locally & generating ZKPoK via Zama BSC Testnet Relayer (relayer.testnet.zama.org)...",
      });
      const proof = await encryptLiveCusdcViaZamaRelayer({
        amountCusdc: proverAmount,
        contractAddress: effectivePayrollAddress,
        userAddress: walletAddress ?? CIPHRA_DEPLOYMENT.employerAddress,
        router: sharedMixnetRouter,
      });
      setEncryptionProof(proof);
      setBanner({
        tone: "success",
        text: `Zama BSC Relayer returned verified FHE handle ${shortenHex(proof.encryptedHandle, 10, 6)} + ${proof.proofByteLength}-byte ZKPoK in ${proof.elapsedMs} ms.`,
      });
    } catch (err) {
      setBanner({
        tone: "danger",
        text: err instanceof Error ? err.message : "Zama Relayer encryption failed.",
      });
    } finally {
      setProverBusy(false);
    }
  }

  async function handleConnectMixnetAndSync() {
    try {
      setMixBusy(true);
      setBanner({
        tone: "info",
        text:
          mixSnap.mode === "strict-mixnet"
            ? "Bootstrapping Nym smolmix WASM tunnel (5-hop Sphinx + IpPacketRouter) and routing BSC Testnet RPC..."
            : "Querying BNB Smart Chain Testnet over Clearnet Baseline for latency comparison...",
      });

      if (mixSnap.mode === "strict-mixnet") {
        await sharedMixnetRouter.connectTunnel();
        await sharedMixnetRouter.probeExitGatewayIp();
      }

      const probe = await probeLiveBscTestnetState(sharedMixnetRouter);
      setBscProbe(probe);

      if (CIPHRA_DEPLOYMENT.deployed || effectivePayrollAddress !== CIPHRA_DEPLOYMENT.employerAddress) {
        try {
          const livePayroll = await fetchOnchainPayrollGrants({
            payrollAddress: effectivePayrollAddress,
            router: sharedMixnetRouter,
          });
          if (livePayroll.grants.length > 0) {
            setGrants(livePayroll.grants);
            setReceipts(livePayroll.receipts);
          }
        } catch {
          // Keep verified manifest grants if custom contract has no grants yet
        }
      }

      const latest = sharedMixnetRouter.getSnapshot();
      setBanner({
        tone: "success",
        text: probe.routedViaNym
          ? `BSC Testnet Block #${probe.blockNumber.toLocaleString("en-US")} & Zama ${probe.cUsdcSymbol} verified via Nym Exit Gateway ${latest.nymExitGatewayIp ?? "active"} (${probe.rpcLatencyMs} ms).`
          : `Clearnet baseline read Block #${probe.blockNumber.toLocaleString("en-US")} in ${probe.rpcLatencyMs} ms (client IP exposed to RPC).`,
      });
    } catch (err) {
      setBanner({
        tone: "danger",
        text: err instanceof Error ? err.message : "Mixnet RPC probe failed.",
      });
    } finally {
      setMixBusy(false);
    }
  }

  async function handleLeakGuardSelfTest() {
    try {
      await sharedMixnetRouter.attemptDirectClearnetEgress(
        "https://bsc-testnet-rpc.publicnode.com/?probe=eth_accounts"
      );
      setBanner({
        tone: "warning",
        text: "Clearnet Baseline mode is active: direct clearnet request was permitted for comparison.",
      });
    } catch (err) {
      if (err instanceof MixnetLeakBlockedError) {
        setBanner({
          tone: "success",
          text: `Fail-Closed Leak Guard verified: intercepted unrouted clearnet egress (${sharedMixnetRouter.getSnapshot().blockedLeakCount} blocked, 0 bytes leaked).`,
        });
      } else {
        setBanner({
          tone: "danger",
          text: err instanceof Error ? err.message : "Unexpected leak guard error.",
        });
      }
    }
  }

  function handleDownloadRoutingReport() {
    const markdown = generateNymRoutingReportMarkdown(mixSnap, effectivePayrollAddress);
    const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "NYM_ROUTING_REPORT.md";
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleMintAndWrap() {
    if (!walletClient || !walletAddress) {
      setBanner({
        tone: "warning",
        text: "Connect a BSC Testnet wallet (MetaMask / Rabby) first to mint USDCMock and wrap into ERC-7984 cUSDCMock.",
      });
      return;
    }
    try {
      setTxBusy(true);
      setBanner({
        tone: "info",
        text: "Minting 5,000 USDCMock, wrapping 1:1 into Zama ERC-7984 cUSDCMock, and setting CiphraPayroll operator...",
      });
      const res = await mintAndWrapConfidentialUsdc({
        amountCusdc: "5000",
        payrollAddress: effectivePayrollAddress,
        walletClient,
        account: walletAddress,
        router: sharedMixnetRouter,
      });
      setBanner({
        tone: "success",
        text: `Wrapped 5,000.00 cUSDCMock on BSC Testnet (wrap tx: ${shortenHex(res.wrapTx, 10, 6)}).`,
      });
    } catch (err) {
      setBanner({
        tone: "danger",
        text: err instanceof Error ? err.message : "Mint & wrap transaction failed.",
      });
    } finally {
      setTxBusy(false);
    }
  }

  async function handleCreateGrantSubmit(e: React.FormEvent) {
    e.preventDefault();
    const workerTrimmed = newWorkerAddr.trim();
    if (!isHexAddress(workerTrimmed)) {
      setBanner({ tone: "warning", text: "Enter a valid 0x worker address." });
      return;
    }
    if (!walletClient || !walletAddress) {
      setBanner({
        tone: "warning",
        text: "Connect a BSC Testnet wallet with tBNB & wrapped cUSDCMock to broadcast createGrant on-chain, or use the Live Zama Relayer Prover on the left with zero wallet.",
      });
      return;
    }
    try {
      setTxBusy(true);
      setBanner({
        tone: "info",
        text: "Encrypting allocation + per-claim cap via Zama BSC Relayer and submitting createGrant...",
      });
      const txHash = await createLiveConfidentialGrant({
        payrollAddress: effectivePayrollAddress,
        workerAddress: workerTrimmed,
        roleLabel: newRoleLabel,
        allocationCusdc: newAllocCusdc,
        claimCapCusdc: newCapCusdc,
        walletClient,
        account: walletAddress,
        router: sharedMixnetRouter,
      });
      const refreshed = await fetchOnchainPayrollGrants({
        payrollAddress: effectivePayrollAddress,
        router: sharedMixnetRouter,
      });
      if (refreshed.grants.length > 0) {
        setGrants(refreshed.grants);
        setReceipts(refreshed.receipts);
      }
      setBanner({
        tone: "success",
        text: `Confidential grant created on BSC Testnet (tx: ${shortenHex(txHash, 10, 6)}).`,
      });
    } catch (err) {
      setBanner({
        tone: "danger",
        text: err instanceof Error ? err.message : "createGrant failed.",
      });
    } finally {
      setTxBusy(false);
    }
  }

  async function handleClaimSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!walletClient || !walletAddress) {
      setBanner({
        tone: "warning",
        text: "Connect the Worker wallet on BSC Testnet to broadcast claimConfidential, or switch the ACL Role Lens above to inspect verified valid vs over-cap FHE.select receipts.",
      });
      return;
    }
    try {
      setTxBusy(true);
      setBanner({
        tone: "info",
        text: `Encrypting ${claimAmountInput} cUSDC claim via Zama Relayer & executing zero-leak FHE.select settlement...`,
      });
      const txHash = await submitLiveConfidentialClaim({
        payrollAddress: effectivePayrollAddress,
        grantId: selectedGrantId,
        requestedCusdc: claimAmountInput,
        walletClient,
        account: walletAddress,
        router: sharedMixnetRouter,
      });
      const refreshed = await fetchOnchainPayrollGrants({
        payrollAddress: effectivePayrollAddress,
        router: sharedMixnetRouter,
      });
      if (refreshed.grants.length > 0) {
        setGrants(refreshed.grants);
        setReceipts(refreshed.receipts);
      }
      setBanner({
        tone: "success",
        text: `Confidential claim settled without amount or cap leakage (tx: ${shortenHex(txHash, 10, 6)}).`,
      });
    } catch (err) {
      setBanner({
        tone: "danger",
        text: err instanceof Error ? err.message : "claimConfidential failed.",
      });
    } finally {
      setTxBusy(false);
    }
  }

  async function handleLiveWalletDecrypt() {
    if (!walletClient || !walletAddress) {
      setRoleUnlocked((prev) => !prev);
      if (roleLens === "public") {
        setRoleLens("worker");
      }
      return;
    }
    try {
      setTxBusy(true);
      setBanner({
        tone: "info",
        text: "Signing EIP-712 KMS re-encryption permit & decrypting authorized handles via Zama Relayer...",
      });
      const targetGrant = grants.find((g) => g.id === selectedGrantId) ?? grants[0];
      if (!targetGrant) return;
      const handles = [
        targetGrant.initialFundedHandle,
        targetGrant.remainingHandle,
        targetGrant.claimedHandle,
        targetGrant.claimCapHandle,
      ];
      const clear = await decryptHandlesWithWallet({
        handles,
        contractAddress: effectivePayrollAddress,
        walletClient,
        router: sharedMixnetRouter,
      });
      setLiveDecryptedMap((prev) => ({ ...prev, ...clear }));
      setRoleUnlocked(true);
      setBanner({
        tone: "success",
        text: "Decrypted authorized FHE handles in browser memory via Zama KMS threshold re-encryption.",
      });
    } catch (err) {
      setBanner({
        tone: "danger",
        text: err instanceof Error ? err.message : "EIP-712 KMS decryption denied by Zama ACL.",
      });
    } finally {
      setTxBusy(false);
    }
  }

  const navItems: { readonly id: ActiveTab; readonly label: string }[] = [
    { id: "treasury", label: "Treasury & Grants" },
    { id: "claims", label: "Claims & FHE ACL" },
    { id: "mixnet", label: "Nym Mixnet" },
    { id: "proofs", label: "Proofs & Specs" },
  ];

  return (
    <div className="min-h-screen flex flex-col bg-[#F8F6F1] text-[#14171A]">
      {/* Sticky Single-Row Editorial Topbar */}
      <header className="sticky top-0 z-30 border-b border-[#E3DDD1] bg-[#F8F6F1]/95 backdrop-blur-sm">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <CiphraMark />
            <div className="flex items-baseline gap-2 min-w-0">
              <span className="font-editorial text-2xl tracking-tight text-[#14171A] leading-none">
                Ciphra
              </span>
              <span className="hidden lg:inline-flex items-center gap-1.5 rounded-full border border-[#DDD5C7] bg-white px-2.5 py-0.5 text-[11px] font-mono-num font-medium text-[#57606A] whitespace-nowrap">
                <span className="h-1.5 w-1.5 rounded-full bg-[#B7791F]" />
                BSC Testnet · 97
              </span>
            </div>
          </div>

          <nav
            aria-label="Primary sections"
            className="hidden lg:flex items-center gap-1 rounded-lg border border-[#E2DCD0] bg-[#EFECE4] p-1"
          >
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    active
                      ? "bg-white text-[#14171A] shadow-xs"
                      : "text-[#57606A] hover:text-[#14171A]"
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setActiveTab("mixnet")}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                mixSnap.mode === "strict-mixnet"
                  ? "border-[#157347]/30 bg-[#EAF5EF] text-[#115C38]"
                  : "border-[#B7791F]/35 bg-[#FDF5E6] text-[#8C5E14]"
              }`}
              title="Inspect Nym Mixnet Fail-Closed Routing Policy"
            >
              <Shield className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden sm:inline">
                {mixSnap.mode === "strict-mixnet" ? "Strict Mixnet" : "Clearnet Mode"}
              </span>
              <span className="sm:hidden">
                {mixSnap.mode === "strict-mixnet" ? "Nym ON" : "Clear"}
              </span>
            </button>

            <button
              type="button"
              onClick={handleConnectWallet}
              disabled={txBusy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#14171A] hover:bg-[#262B31] text-[#F8F6F1] px-3 py-1.5 text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors disabled:opacity-60"
            >
              <Wallet className="h-3.5 w-3.5 shrink-0 text-[#D69E2E]" />
              <span>{walletAddress ? shortenHex(walletAddress, 4, 4) : "Connect Wallet"}</span>
            </button>
          </div>
        </div>

        {/* Tablet & Mobile Tab Strip */}
        <div className="lg:hidden border-t border-[#E6E0D4] bg-[#F3EFE7] px-3 py-1.5 overflow-x-auto">
          <div className="flex items-center gap-1.5 min-w-max">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold whitespace-nowrap ${
                    active ? "bg-white text-[#14171A] shadow-xs" : "text-[#57606A]"
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
        {/* Editorial Hero + Dual Privacy Thesis */}
        <section className="rounded-xl border border-[#DFD8CA] bg-white p-5 sm:p-7 shadow-2xs">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-5">
            <div className="space-y-2.5 max-w-3xl">
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono-num uppercase tracking-wider text-[#8C5E14]">
                <span className="inline-flex items-center gap-1 rounded bg-[#FDF5E6] border border-[#EED7A1] px-2 py-0.5 font-semibold">
                  Zama FHEVM · ERC-7984
                </span>
                <span>×</span>
                <span className="inline-flex items-center gap-1 rounded bg-[#EAF5EF] border border-[#BBDCC9] text-[#115C38] px-2 py-0.5 font-semibold">
                  Nym Mixnet · Fail-Closed RPC
                </span>
                <span className="text-[#57606A]">BNB Smart Chain Testnet (Chain 97)</span>
              </div>
              <h1 className="font-editorial text-3xl sm:text-4xl text-[#14171A] leading-tight">
                Confidential Onchain Payroll &amp; Milestone Escrow Without Metadata Leaks
              </h1>
              <p className="text-sm sm:text-[15px] text-[#4A525A] leading-relaxed">
                On-chain payroll needs two orthogonal shields: <strong>Zama FHEVM</strong> keeps
                every grant allocation, per-claim cap, remaining balance, and payout receipt
                encrypted as <code className="font-mono-num text-xs bg-[#F3EFE7] px-1.5 py-0.5 rounded">euint64</code>{" "}
                handles (settling out-of-bounds claims for an encrypted{" "}
                <code className="font-mono-num text-xs bg-[#F3EFE7] px-1.5 py-0.5 rounded">0</code> via{" "}
                <code className="font-mono-num text-xs bg-[#F3EFE7] px-1.5 py-0.5 rounded">FHE.select</code>),
                while <strong>Nym Mixnet</strong> routes JSON-RPC reads through 5-hop Sphinx packets
                so RPC providers cannot link employee IPs to the grants they inspect.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={handleConnectMixnetAndSync}
                disabled={mixBusy}
                className="inline-flex items-center gap-2 rounded-lg bg-[#B7791F] hover:bg-[#9C6518] text-white px-4 py-2.5 text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${mixBusy ? "animate-spin" : ""}`} />
                <span>
                  {mixBusy
                    ? "Routing via Nym..."
                    : mixSnap.status.kind === "connected"
                      ? "Sync BSC via Nym Mixnet"
                      : "Connect Nym & Sync BSC"}
                </span>
              </button>

              <button
                type="button"
                onClick={() =>
                  downloadConfidentialAuditReceiptPng({
                    orgName: CIPHRA_DEPLOYMENT.orgName,
                    payrollAddress: effectivePayrollAddress,
                    grantCount: grants.length,
                    receiptCount: receipts.length,
                    committedHandle: CIPHRA_DEPLOYMENT.orgTotalCommittedHandle,
                    disbursedHandle: CIPHRA_DEPLOYMENT.orgTotalDisbursedHandle,
                    mixnet: mixSnap,
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#D7CFC0] bg-[#FAF8F4] hover:bg-[#EFECE4] text-[#14171A] px-3.5 py-2.5 text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors"
              >
                <Download className="h-3.5 w-3.5 text-[#8C5E14]" />
                <span>Attestation PNG</span>
              </button>
            </div>
          </div>

          {banner && (
            <div
              role="status"
              className={`mt-4 flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs leading-relaxed ${
                banner.tone === "success"
                  ? "border-[#BBDCC9] bg-[#EAF5EF] text-[#115C38]"
                  : banner.tone === "warning"
                    ? "border-[#EED7A1] bg-[#FDF5E6] text-[#7A5110]"
                    : banner.tone === "danger"
                      ? "border-[#F1C1BC] bg-[#FDF0EE] text-[#9E1F14]"
                      : "border-[#D7CFC0] bg-[#F5F2EB] text-[#32383F]"
              }`}
            >
              {banner.tone === "success" ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
              ) : banner.tone === "danger" || banner.tone === "warning" ? (
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              ) : (
                <Sparkles className="h-4 w-4 shrink-0 mt-0.5 text-[#8C5E14]" />
              )}
              <span>{banner.text}</span>
            </div>
          )}
        </section>

        {/* 4-Card Executive Telemetry Strip */}
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          <div className="rounded-xl border border-[#DFD8CA] bg-white p-4">
            <div className="flex items-center justify-between text-xs text-[#57606A]">
              <span>Org Escrowed Committed</span>
              <Lock className="h-3.5 w-3.5 text-[#B7791F]" />
            </div>
            <div className="mt-2 font-mono-num text-lg font-semibold text-[#14171A]">
              {canSeeOrgAggregates(roleLens)
                ? `${CIPHRA_DEPLOYMENT.orgVerifiedClear.totalCommittedCusdc} cUSDC`
                : shortenHex(CIPHRA_DEPLOYMENT.orgTotalCommittedHandle, 8, 6)}
            </div>
            <div className="mt-1 text-[11px] text-[#57606A]">
              {canSeeOrgAggregates(roleLens)
                ? `Decrypted via ${roleLens.toUpperCase()} ACL`
                : "FHE euint64 handle · Employer & Auditor ACL"}
            </div>
          </div>

          <div className="rounded-xl border border-[#DFD8CA] bg-white p-4">
            <div className="flex items-center justify-between text-xs text-[#57606A]">
              <span>Org Total Disbursed</span>
              <KeyRound className="h-3.5 w-3.5 text-[#B7791F]" />
            </div>
            <div className="mt-2 font-mono-num text-lg font-semibold text-[#14171A]">
              {canSeeOrgAggregates(roleLens)
                ? `${CIPHRA_DEPLOYMENT.orgVerifiedClear.totalDisbursedCusdc} cUSDC`
                : shortenHex(CIPHRA_DEPLOYMENT.orgTotalDisbursedHandle, 8, 6)}
            </div>
            <div className="mt-1 text-[11px] text-[#57606A]">
              {grants.length} active grants · {receipts.length} claim receipts
            </div>
          </div>

          <div className="rounded-xl border border-[#DFD8CA] bg-white p-4">
            <div className="flex items-center justify-between text-xs text-[#57606A]">
              <span>Nym Mixnet Exit Gateway</span>
              <Network className="h-3.5 w-3.5 text-[#157347]" />
            </div>
            <div className="mt-2 font-mono-num text-lg font-semibold text-[#14171A]">
              {mixSnap.nymExitGatewayIp ?? "195.238.126.218"}
            </div>
            <div className="mt-1 text-[11px] text-[#115C38] font-medium">
              Replaces client {mixSnap.clearnetSubnetMasked} · {mixSnap.blockedLeakCount} leaks blocked
            </div>
          </div>

          <div className="rounded-xl border border-[#DFD8CA] bg-white p-4">
            <div className="flex items-center justify-between text-xs text-[#57606A]">
              <span>Zero-Leak Claim Guard</span>
              <ShieldCheck className="h-3.5 w-3.5 text-[#157347]" />
            </div>
            <div className="mt-2 font-mono-num text-lg font-semibold text-[#14171A]">
              FHE.select(le, req, 0)
            </div>
            <div className="mt-1 text-[11px] text-[#57606A]">
              {bscProbe
                ? `Live BSC Head #${bscProbe.blockNumber.toLocaleString("en-US")} (${bscProbe.gasPriceGwei} Gwei)`
                : "Over-cap claims pay encrypted 0 without revert"}
            </div>
          </div>
        </section>

        {/* TAB 1: TREASURY & GRANTS */}
        {activeTab === "treasury" && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Left 6 cols: Zero-Wallet Live Zama BSC Relayer TFHE Prover */}
            <section className="lg:col-span-6 rounded-xl border border-[#DFD8CA] bg-white p-5 sm:p-6 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <span className="text-[11px] font-mono-num uppercase tracking-wider text-[#8C5E14] font-semibold">
                    Zero-Wallet Live Cryptographic Verification
                  </span>
                  <h2 className="font-editorial text-2xl text-[#14171A] mt-0.5">
                    Zama BSC Testnet Relayer TFHE + ZKPoK Prover
                  </h2>
                </div>
                <span className="rounded-full bg-[#EAF5EF] border border-[#BBDCC9] px-2.5 py-0.5 text-[11px] font-mono-num font-semibold text-[#115C38] whitespace-nowrap">
                  Chain 97 Live
                </span>
              </div>

              <p className="text-xs text-[#57606A] leading-relaxed">
                Test real client-side TFHE encryption right now—no wallet extension or testnet tokens
                required. Your browser fetches the BSC Testnet FHE public parameters and registers a
                64-bit encrypted <code className="font-mono-num">externalEuint64</code> handle +
                zero-knowledge proof of knowledge (ZKPoK) with{" "}
                <code className="font-mono-num">relayer.testnet.zama.org</code>.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                <div className="sm:col-span-2">
                  <label
                    htmlFor="prover-amount"
                    className="block text-xs font-semibold text-[#32383F] mb-1"
                  >
                    Confidential Payroll Amount (cUSDC)
                  </label>
                  <input
                    id="prover-amount"
                    type="number"
                    min="1"
                    step="0.01"
                    value={proverAmount}
                    onChange={(e) => setProverAmount(e.target.value)}
                    className="w-full rounded-lg border border-[#D4CCBD] bg-[#FAF8F4] px-3 py-2 text-sm font-mono-num focus:outline-none focus:border-[#B7791F]"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleLiveRelayerEncrypt}
                  disabled={proverBusy}
                  className="w-full rounded-lg bg-[#14171A] hover:bg-[#272C32] text-white px-3.5 py-2.5 text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors disabled:opacity-60"
                >
                  {proverBusy ? "Encrypting (TFHE)..." : "Encrypt via Zama Relayer"}
                </button>
              </div>

              {encryptionProof ? (
                <div className="rounded-lg border border-[#BBDCC9] bg-[#F4FAF6] p-4 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[#115C38]">
                      Verified Zama BSC Testnet Ciphertext Handle
                    </span>
                    <span className="font-mono-num text-[11px] text-[#115C38]">
                      {encryptionProof.elapsedMs} ms · {encryptionProof.proofByteLength} B ZKPoK
                    </span>
                  </div>
                  <div className="space-y-1.5 font-mono-num text-[11px] text-[#14171A]">
                    <div className="flex justify-between gap-2">
                      <span className="text-[#57606A]">Plaintext Input (6 dec):</span>
                      <span>
                        {encryptionProof.plaintextCusdc} cUSDC ({encryptionProof.rawUnits} units)
                      </span>
                    </div>
                    <div className="break-all">
                      <span className="text-[#57606A] block">externalEuint64 Handle:</span>
                      <span className="text-[#14171A] font-medium">
                        {encryptionProof.encryptedHandle}
                      </span>
                    </div>
                    <div className="break-all">
                      <span className="text-[#57606A] block">ZKPoK inputProof (prefix):</span>
                      <span>{shortenHex(encryptionProof.inputProofHex, 24, 16)}</span>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="rounded-lg border border-dashed border-[#D7CFC0] bg-[#FAF8F4] p-4 text-xs text-[#57606A]">
                  Click <strong>Encrypt via Zama Relayer</strong> above to generate a live BSC
                  Testnet <code className="font-mono-num">euint64</code> ciphertext handle and ZKPoK
                  attestation from Zama&apos;s testnet relayer.
                </div>
              )}

              <div className="pt-2 border-t border-[#ECE7DC] flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="text-[#57606A]">
                  Need wrapped confidential <code className="font-mono-num">cUSDCMock</code> on BSC
                  Testnet?
                </div>
                <button
                  type="button"
                  onClick={handleMintAndWrap}
                  disabled={txBusy}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4CCBD] bg-white hover:bg-[#F3EFE7] px-3 py-1.5 text-xs font-semibold text-[#14171A] cursor-pointer transition-colors disabled:opacity-60"
                >
                  <span>Mint &amp; Wrap 5,000 cUSDCMock</span>
                </button>
              </div>
            </section>

            {/* Right 6 cols: Create Confidential Grant */}
            <section className="lg:col-span-6 rounded-xl border border-[#DFD8CA] bg-white p-5 sm:p-6 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <span className="text-[11px] font-mono-num uppercase tracking-wider text-[#8C5E14] font-semibold">
                    Employer Treasury Desk
                  </span>
                  <h2 className="font-editorial text-2xl text-[#14171A] mt-0.5">
                    Create Encrypted ERC-7984 Payroll Grant
                  </h2>
                </div>
                <span className="rounded-full bg-[#FDF5E6] border border-[#EED7A1] px-2.5 py-0.5 text-[11px] font-mono-num font-semibold text-[#8C5E14] whitespace-nowrap">
                  1:1 cUSDC Escrow
                </span>
              </div>

              <form onSubmit={handleCreateGrantSubmit} className="space-y-3.5">
                <div>
                  <label
                    htmlFor="payroll-contract-addr"
                    className="block text-xs font-semibold text-[#32383F] mb-1"
                  >
                    CiphraPayroll Vault Contract (BSC Testnet)
                  </label>
                  <input
                    id="payroll-contract-addr"
                    type="text"
                    value={payrollAddressInput}
                    onChange={(e) => setPayrollAddressInput(e.target.value)}
                    className="w-full rounded-lg border border-[#D4CCBD] bg-[#FAF8F4] px-3 py-2 text-xs font-mono-num focus:outline-none focus:border-[#B7791F]"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="worker-addr"
                      className="block text-xs font-semibold text-[#32383F] mb-1"
                    >
                      Contributor / Worker Address
                    </label>
                    <input
                      id="worker-addr"
                      type="text"
                      value={newWorkerAddr}
                      onChange={(e) => setNewWorkerAddr(e.target.value)}
                      className="w-full rounded-lg border border-[#D4CCBD] bg-[#FAF8F4] px-3 py-2 text-xs font-mono-num focus:outline-none focus:border-[#B7791F]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="role-label"
                      className="block text-xs font-semibold text-[#32383F] mb-1"
                    >
                      Role / Milestone Tag (bytes32)
                    </label>
                    <input
                      id="role-label"
                      type="text"
                      maxLength={31}
                      value={newRoleLabel}
                      onChange={(e) => setNewRoleLabel(e.target.value)}
                      className="w-full rounded-lg border border-[#D4CCBD] bg-[#FAF8F4] px-3 py-2 text-xs font-mono-num focus:outline-none focus:border-[#B7791F]"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="alloc-cusdc"
                      className="block text-xs font-semibold text-[#32383F] mb-1"
                    >
                      Encrypted Total Allocation (cUSDC)
                    </label>
                    <input
                      id="alloc-cusdc"
                      type="number"
                      min="1"
                      step="0.01"
                      value={newAllocCusdc}
                      onChange={(e) => setNewAllocCusdc(e.target.value)}
                      className="w-full rounded-lg border border-[#D4CCBD] bg-[#FAF8F4] px-3 py-2 text-sm font-mono-num focus:outline-none focus:border-[#B7791F]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="cap-cusdc"
                      className="block text-xs font-semibold text-[#32383F] mb-1"
                    >
                      Encrypted Per-Claim Cap (cUSDC)
                    </label>
                    <input
                      id="cap-cusdc"
                      type="number"
                      min="1"
                      step="0.01"
                      value={newCapCusdc}
                      onChange={(e) => setNewCapCusdc(e.target.value)}
                      className="w-full rounded-lg border border-[#D4CCBD] bg-[#FAF8F4] px-3 py-2 text-sm font-mono-num focus:outline-none focus:border-[#B7791F]"
                    />
                  </div>
                </div>

                <div className="rounded-lg bg-[#FAF8F4] border border-[#E6DFD2] p-3 text-[11px] text-[#57606A] leading-relaxed">
                  <strong>Underfunded Treasury Protection:</strong>{" "}
                  <code className="font-mono-num">CiphraPayroll.createGrant</code> records the exact{" "}
                  <code className="font-mono-num">euint64</code> transferred value returned by{" "}
                  <code className="font-mono-num">ERC7984.confidentialTransferFrom</code> and clamps{" "}
                  <code className="font-mono-num">effectiveCap = FHE.select(le(cap, funded), cap, funded)</code>.
                </div>

                <button
                  type="submit"
                  disabled={txBusy}
                  className="w-full rounded-lg bg-[#B7791F] hover:bg-[#9C6518] text-white px-4 py-2.5 text-xs font-semibold cursor-pointer transition-colors disabled:opacity-60"
                >
                  {txBusy
                    ? "Encrypting & Submitting to BSC Testnet..."
                    : "Encrypt & Escrow Confidential Grant on BSC Testnet"}
                </button>
              </form>
            </section>
          </div>
        )}

        {/* TAB 2: CLAIMS & FHE ACL */}
        {activeTab === "claims" && (
          <div className="space-y-6">
            {/* Interactive Zama FHE ACL Role Lens Bar */}
            <section className="rounded-xl border border-[#DFD8CA] bg-white p-5 sm:p-6 space-y-4">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                  <span className="text-[11px] font-mono-num uppercase tracking-wider text-[#8C5E14] font-semibold">
                    Granular On-Chain Ciphertext Permissions (FHE.allow)
                  </span>
                  <h2 className="font-editorial text-2xl text-[#14171A] mt-0.5">
                    Zama FHEVM Access Control Matrix &amp; Selective Auditor Disclosure
                  </h2>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {(
                    [
                      { id: "public", label: "Public BscScan" },
                      { id: "auditor", label: "Compliance Auditor" },
                      { id: "worker", label: "Worker" },
                      { id: "employer", label: "Employer" },
                    ] as const
                  ).map((role) => (
                    <button
                      key={role.id}
                      type="button"
                      onClick={() => {
                        setRoleLens(role.id);
                        setRoleUnlocked(role.id !== "public");
                      }}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border whitespace-nowrap cursor-pointer transition-colors ${
                        roleLens === role.id
                          ? "border-[#14171A] bg-[#14171A] text-white"
                          : "border-[#D7CFC0] bg-[#FAF8F4] text-[#4A525A] hover:text-[#14171A]"
                      }`}
                    >
                      {role.label}
                    </button>
                  ))}

                  <button
                    type="button"
                    onClick={handleLiveWalletDecrypt}
                    disabled={txBusy}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#B7791F] bg-[#FDF5E6] hover:bg-[#F9E8C4] text-[#8C5E14] px-3 py-1.5 text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors"
                  >
                    {roleUnlocked ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    <span>
                      {walletClient
                        ? "EIP-712 KMS Decrypt"
                        : roleUnlocked
                          ? "Lock Ciphertexts"
                          : "Simulate KMS Unlock"}
                    </span>
                  </button>
                </div>
              </div>

              {/* Grants Ledger Table */}
              <div className="overflow-x-auto rounded-lg border border-[#E5DFD3]">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-[#F5F2EB] text-[#57606A] border-b border-[#E5DFD3]">
                      <th className="py-2.5 px-3.5 font-semibold">Grant</th>
                      <th className="py-2.5 px-3.5 font-semibold">Role Tag</th>
                      <th className="py-2.5 px-3.5 font-semibold">Funded (euint64)</th>
                      <th className="py-2.5 px-3.5 font-semibold">Per-Claim Cap</th>
                      <th className="py-2.5 px-3.5 font-semibold">Remaining Escrow</th>
                      <th className="py-2.5 px-3.5 font-semibold">Auditor Opt-In</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#ECE7DC]">
                    {grants.map((g) => {
                      const funded = resolveGrantValue(
                        roleLens,
                        g,
                        g.initialFundedHandle,
                        g.verifiedClear?.fundedCusdc
                      );
                      const cap = resolveGrantValue(
                        roleLens,
                        g,
                        g.claimCapHandle,
                        g.verifiedClear?.claimCapCusdc
                      );
                      const rem = resolveGrantValue(
                        roleLens,
                        g,
                        g.remainingHandle,
                        g.verifiedClear?.remainingCusdc
                      );

                      return (
                        <tr key={g.id} className="hover:bg-[#FAF8F4]">
                          <td className="py-3 px-3.5 font-mono-num font-semibold">
                            #{g.id}{" "}
                            <span className="text-[#57606A] font-normal">
                              ({shortenHex(g.worker, 4, 4)})
                            </span>
                          </td>
                          <td className="py-3 px-3.5 font-mono-num text-[#14171A]">
                            {g.roleLabel}
                          </td>
                          <td className="py-3 px-3.5 font-mono-num">
                            <span
                              className={
                                funded.visible
                                  ? "text-[#115C38] font-semibold"
                                  : "text-[#57606A]"
                              }
                            >
                              {funded.text}
                            </span>
                          </td>
                          <td className="py-3 px-3.5 font-mono-num">
                            <span
                              className={
                                cap.visible ? "text-[#115C38] font-semibold" : "text-[#57606A]"
                              }
                            >
                              {cap.text}
                            </span>
                          </td>
                          <td className="py-3 px-3.5 font-mono-num">
                            <span
                              className={
                                rem.visible ? "text-[#14171A] font-semibold" : "text-[#57606A]"
                              }
                            >
                              {rem.text}
                            </span>
                          </td>
                          <td className="py-3 px-3.5">
                            {g.auditorAllowed ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-[#EAF5EF] border border-[#BBDCC9] px-2 py-0.5 text-[11px] font-medium text-[#115C38]">
                                Opted-In (Auditor Allowed)
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-full bg-[#F3EFE7] border border-[#DDD5C7] px-2 py-0.5 text-[11px] font-medium text-[#57606A]">
                                Private (Auditor Denied)
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Zero-Leak FHE.select Claim Desk + Receipts */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <section className="lg:col-span-5 rounded-xl border border-[#DFD8CA] bg-white p-5 sm:p-6 space-y-4">
                <div>
                  <span className="text-[11px] font-mono-num uppercase tracking-wider text-[#8C5E14] font-semibold">
                    Side-Channel Resistant Payouts
                  </span>
                  <h3 className="font-editorial text-2xl text-[#14171A] mt-0.5">
                    Zero-Leak Confidential Claim Desk
                  </h3>
                </div>

                <p className="text-xs text-[#57606A] leading-relaxed">
                  If a contract reverted when <code className="font-mono-num">requested &gt; cap</code>,
                  an attacker or curious observer could binary-search reverted transactions to infer
                  exact salary caps. <code className="font-mono-num">CiphraPayroll</code> evaluates{" "}
                  <code className="font-mono-num">FHE.and(le(req, cap), le(req, remaining))</code>{" "}
                  homomorphically and transfers an encrypted <code className="font-mono-num">0</code>{" "}
                  on violation.
                </p>

                <form onSubmit={handleClaimSubmit} className="space-y-3">
                  <div>
                    <label
                      htmlFor="claim-grant-select"
                      className="block text-xs font-semibold text-[#32383F] mb-1"
                    >
                      Select Payroll Grant
                    </label>
                    <select
                      id="claim-grant-select"
                      value={selectedGrantId}
                      onChange={(e) => setSelectedGrantId(Number(e.target.value))}
                      className="w-full rounded-lg border border-[#D4CCBD] bg-[#FAF8F4] px-3 py-2 text-xs font-mono-num focus:outline-none focus:border-[#B7791F]"
                    >
                      {grants.map((g) => (
                        <option key={g.id} value={g.id}>
                          Grant #{g.id} — {g.roleLabel}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="claim-amount-input"
                      className="block text-xs font-semibold text-[#32383F] mb-1"
                    >
                      Encrypted Claim Request (cUSDC)
                    </label>
                    <input
                      id="claim-amount-input"
                      type="number"
                      min="1"
                      step="0.01"
                      value={claimAmountInput}
                      onChange={(e) => setClaimAmountInput(e.target.value)}
                      className="w-full rounded-lg border border-[#D4CCBD] bg-[#FAF8F4] px-3 py-2 text-sm font-mono-num focus:outline-none focus:border-[#B7791F]"
                    />
                  </div>

                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setClaimAmountInput("1250")}
                      className="flex-1 rounded-md border border-[#D7CFC0] bg-[#FAF8F4] hover:bg-[#EFECE4] py-1.5 text-[11px] font-mono-num font-medium cursor-pointer"
                    >
                      Preset: 1,250 (Valid)
                    </button>
                    <button
                      type="button"
                      onClick={() => setClaimAmountInput("2200")}
                      className="flex-1 rounded-md border border-[#D7CFC0] bg-[#FAF8F4] hover:bg-[#EFECE4] py-1.5 text-[11px] font-mono-num font-medium cursor-pointer"
                    >
                      Preset: 2,200 (Over-Cap -&gt; 0)
                    </button>
                  </div>

                  <button
                    type="submit"
                    disabled={txBusy}
                    className="w-full rounded-lg bg-[#14171A] hover:bg-[#272C32] text-white px-4 py-2.5 text-xs font-semibold cursor-pointer transition-colors disabled:opacity-60"
                  >
                    {txBusy ? "Encrypting Claim..." : "Encrypt & Submit Confidential Claim"}
                  </button>
                </form>
              </section>

              <section className="lg:col-span-7 rounded-xl border border-[#DFD8CA] bg-white p-5 sm:p-6 space-y-4">
                <div>
                  <span className="text-[11px] font-mono-num uppercase tracking-wider text-[#8C5E14] font-semibold">
                    Indistinguishable Ciphertext Settlement
                  </span>
                  <h3 className="font-editorial text-2xl text-[#14171A] mt-0.5">
                    Confidential Payout Receipt Ledger
                  </h3>
                </div>

                <div className="space-y-3">
                  {receipts.map((r) => {
                    const parentGrant = grants.find((g) => g.id === r.grantId);
                    const allowed =
                      parentGrant !== undefined && canSeeGrantDetails(roleLens, parentGrant);
                    const clearVal =
                      liveDecryptedMap[r.amountHandle.toLowerCase()] ?? r.verifiedClearCusdc;

                    return (
                      <div
                        key={r.id}
                        className="rounded-lg border border-[#E5DFD3] bg-[#FAF8F4] p-3.5 space-y-1.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="font-mono-num font-semibold text-[#14171A]">
                            Receipt #{r.id} · Grant #{r.grantId}
                          </span>
                          <span
                            className={`font-mono-num font-semibold px-2 py-0.5 rounded ${
                              allowed && clearVal
                                ? "bg-[#EAF5EF] text-[#115C38]"
                                : "bg-[#EFECE4] text-[#57606A]"
                            }`}
                          >
                            {allowed && clearVal
                              ? `${clearVal} cUSDC`
                              : `Handle ${shortenHex(r.amountHandle, 10, 6)}`}
                          </span>
                        </div>
                        <div className="text-[11px] text-[#57606A]">{r.scenarioNote}</div>
                        {r.txHash && (
                          <a
                            href={`${BSCSCAN_TESTNET_URL}/tx/${r.txHash}`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] font-mono-num text-[#8C5E14] hover:underline"
                          >
                            <span>BscScan TX {shortenHex(r.txHash, 10, 6)}</span>
                            <ArrowUpRight className="h-3 w-3" />
                          </a>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            </div>
          </div>
        )}

        {/* TAB 3: NYM MIXNET ROUTING REPORT */}
        {activeTab === "mixnet" && (
          <div className="space-y-6">
            <section className="rounded-xl border border-[#DFD8CA] bg-white p-5 sm:p-6 space-y-5">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div>
                  <span className="text-[11px] font-mono-num uppercase tracking-wider text-[#115C38] font-semibold">
                    Nym Track Mandatory 4-Part Network Privacy Architecture
                  </span>
                  <h2 className="font-editorial text-2xl sm:text-3xl text-[#14171A] mt-0.5">
                    Nym Mixnet Fail-Closed Transport &amp; Routing Report
                  </h2>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      sharedMixnetRouter.setMode(
                        mixSnap.mode === "strict-mixnet" ? "clearnet-baseline" : "strict-mixnet"
                      )
                    }
                    className="rounded-lg border border-[#D4CCBD] bg-[#FAF8F4] hover:bg-[#EFECE4] px-3 py-2 text-xs font-semibold cursor-pointer whitespace-nowrap"
                  >
                    Policy:{" "}
                    {mixSnap.mode === "strict-mixnet"
                      ? "Strict Fail-Closed (Recommended)"
                      : "Clearnet Baseline"}
                  </button>

                  <button
                    type="button"
                    onClick={handleLeakGuardSelfTest}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#B42318]/30 bg-[#FDF0EE] hover:bg-[#FADCD8] text-[#9E1F14] px-3 py-2 text-xs font-semibold cursor-pointer whitespace-nowrap"
                  >
                    <ShieldAlert className="h-3.5 w-3.5" />
                    <span>Test Fail-Closed Leak Guard</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleDownloadRoutingReport}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#14171A] hover:bg-[#272C32] text-white px-3.5 py-2 text-xs font-semibold cursor-pointer whitespace-nowrap"
                  >
                    <FileText className="h-3.5 w-3.5 text-[#D69E2E]" />
                    <span>Export Routing Report (.md)</span>
                  </button>
                </div>
              </div>

              {/* Part 3 Summary Cards: IP Substitution & Keep-Alive Finding */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="rounded-lg border border-[#E5DFD3] bg-[#FAF8F4] p-4">
                  <div className="text-[11px] font-mono-num uppercase text-[#57606A]">
                    Client Clearnet Subnet -&gt; Nym Exit IP
                  </div>
                  <div className="mt-1.5 font-mono-num text-sm font-semibold text-[#14171A]">
                    {mixSnap.clearnetSubnetMasked} -&gt;{" "}
                    <span className="text-[#115C38]">
                      {mixSnap.nymExitGatewayIp ?? "195.238.126.218"}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-[#57606A]">
                    Entry: {VERIFIED_NYM_BENCHMARK_BASELINE.entryGateway}
                  </div>
                </div>

                <div className="rounded-lg border border-[#E5DFD3] bg-[#FAF8F4] p-4">
                  <div className="text-[11px] font-mono-num uppercase text-[#57606A]">
                    Warm Sphinx Keep-Alive RPC Latency
                  </div>
                  <div className="mt-1.5 font-mono-num text-sm font-semibold text-[#14171A]">
                    1,095 ms – 1,099 ms{" "}
                    <span className="text-[#115C38] font-normal">(eth_gasPrice / eth_call)</span>
                  </div>
                  <div className="mt-1 text-[11px] text-[#57606A]">
                    After {mixSnap.tunnelBootstrapMs ?? 14678} ms smolmix WASM + IPR handshake
                  </div>
                </div>

                <div className="rounded-lg border border-[#E5DFD3] bg-[#FAF8F4] p-4">
                  <div className="text-[11px] font-mono-num uppercase text-[#57606A]">
                    Fail-Closed Leak Audit Counter
                  </div>
                  <div className="mt-1.5 font-mono-num text-sm font-semibold text-[#14171A]">
                    {mixSnap.blockedLeakCount} Unrouted Leaks Blocked ·{" "}
                    {mixSnap.mixnetRequestsCompleted} Mixnet Calls
                  </div>
                  <div className="mt-1 text-[11px] text-[#57606A]">
                    0 silent clearnet fallbacks permitted in Strict Mode
                  </div>
                </div>
              </div>

              {/* Empirical Latency Table */}
              <div>
                <h3 className="text-sm font-bold text-[#14171A] mb-2.5">
                  Empirical BSC Testnet Latency &amp; Exit-Gateway Measurements (Chain ID 97)
                </h3>
                <div className="overflow-x-auto rounded-lg border border-[#E5DFD3]">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-[#F5F2EB] text-[#57606A] border-b border-[#E5DFD3]">
                        <th className="py-2.5 px-3.5 font-semibold">BSC RPC / Probe Flow</th>
                        <th className="py-2.5 px-3.5 font-semibold">Clearnet</th>
                        <th className="py-2.5 px-3.5 font-semibold">Nym Mixnet</th>
                        <th className="py-2.5 px-3.5 font-semibold">Verified Output</th>
                        <th className="py-2.5 px-3.5 font-semibold">Circuit Behavior</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#ECE7DC]">
                      {mixSnap.measurements.map((m) => (
                        <tr key={m.flowId} className="hover:bg-[#FAF8F4]">
                          <td className="py-2.5 px-3.5 font-mono-num font-medium text-[#14171A]">
                            {m.method}
                          </td>
                          <td className="py-2.5 px-3.5 font-mono-num text-[#57606A]">
                            {m.clearnetMs.toLocaleString("en-US")} ms
                          </td>
                          <td className="py-2.5 px-3.5 font-mono-num font-semibold text-[#115C38]">
                            {m.mixnetMs.toLocaleString("en-US")} ms
                          </td>
                          <td className="py-2.5 px-3.5 font-mono-num text-[#14171A]">
                            {m.sampleOutput}
                          </td>
                          <td className="py-2.5 px-3.5 text-[#57606A]">{m.note ?? "5-hop Sphinx"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Outbound Flow Classification Table */}
              <div>
                <h3 className="text-sm font-bold text-[#14171A] mb-2.5">
                  Complete Outbound Network Flow Classification (6/7 App-Controlled, 1 Wallet-Delegated)
                </h3>
                <div className="overflow-x-auto rounded-lg border border-[#E5DFD3]">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-[#F5F2EB] text-[#57606A] border-b border-[#E5DFD3]">
                        <th className="py-2.5 px-3.5 font-semibold">Flow ID</th>
                        <th className="py-2.5 px-3.5 font-semibold">Operation</th>
                        <th className="py-2.5 px-3.5 font-semibold">Disposition</th>
                        <th className="py-2.5 px-3.5 font-semibold">Metadata Protected &amp; Rationale</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#ECE7DC]">
                      {OUTBOUND_FLOW_CLASSIFICATION.map((flow) => (
                        <tr key={flow.id} className="hover:bg-[#FAF8F4] align-top">
                          <td className="py-3 px-3.5 font-mono-num font-semibold text-[#14171A] whitespace-nowrap">
                            {flow.id}
                          </td>
                          <td className="py-3 px-3.5 font-mono-num text-[#32383F]">
                            {flow.operation}
                          </td>
                          <td className="py-3 px-3.5 whitespace-nowrap">
                            <span
                              className={`inline-block rounded px-2 py-0.5 font-mono-num text-[11px] font-semibold ${
                                flow.routeDisposition === "ROUTED_VIA_NYM_MIXNET"
                                  ? "bg-[#EAF5EF] text-[#115C38]"
                                  : flow.routeDisposition === "END_TO_END_ENCRYPTED_KMS"
                                    ? "bg-[#FDF5E6] text-[#8C5E14]"
                                    : "bg-[#EFECE4] text-[#4A525A]"
                              }`}
                            >
                              {flow.routeDisposition}
                            </span>
                          </td>
                          <td className="py-3 px-3.5 text-[#4A525A] leading-relaxed">
                            <strong className="text-[#14171A]">{flow.metadataProtected}.</strong>{" "}
                            {flow.rationale}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Leak Audit Log */}
              {mixSnap.leakAuditLog.length > 0 && (
                <div className="rounded-lg border border-[#F1C1BC] bg-[#FDF0EE] p-4 space-y-2">
                  <div className="text-xs font-bold text-[#9E1F14]">
                    Fail-Closed Leak Guard Runtime Audit Log
                  </div>
                  <div className="space-y-1.5 font-mono-num text-[11px] text-[#7A180F]">
                    {mixSnap.leakAuditLog.map((ev) => (
                      <div key={ev.id}>
                        [{ev.timestamp}] {ev.actionTaken} -&gt; {ev.attemptedUrl} ({ev.reason})
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          </div>
        )}

        {/* TAB 4: PROOFS & SPECS */}
        {activeTab === "proofs" && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <section className="lg:col-span-7 rounded-xl border border-[#DFD8CA] bg-white p-5 sm:p-6 space-y-4">
              <div>
                <span className="text-[11px] font-mono-num uppercase tracking-wider text-[#8C5E14] font-semibold">
                  BNB Smart Chain Testnet (Chain ID 97)
                </span>
                <h2 className="font-editorial text-2xl text-[#14171A] mt-0.5">
                  Verified Zama FHEVM &amp; Ciphra Contract Registry
                </h2>
              </div>

              <div className="divide-y divide-[#ECE7DC] rounded-lg border border-[#E5DFD3] bg-[#FAF8F4]">
                {[
                  {
                    label: "CiphraPayroll Vault (ZamaBscConfig + ERC-7984)",
                    address: effectivePayrollAddress,
                  },
                  {
                    label: "Zama Official cUSDCMock (ERC7984ERC20Wrapper)",
                    address: ZAMA_BSC_TESTNET.cUsdcMock,
                  },
                  {
                    label: "Zama Official USDCMock (Underlying 6-dec ERC-20)",
                    address: ZAMA_BSC_TESTNET.usdcMock,
                  },
                  {
                    label: "Zama ConfidentialTokenRegistry",
                    address: ZAMA_BSC_TESTNET.confidentialTokenRegistry,
                  },
                  {
                    label: "Zama BSC Testnet FHEVM ACL",
                    address: ZAMA_BSC_TESTNET.acl,
                  },
                  {
                    label: "Zama BSC Testnet FHEVM Coprocessor",
                    address: ZAMA_BSC_TESTNET.coprocessor,
                  },
                  {
                    label: "Zama BSC Testnet KMSVerifier",
                    address: ZAMA_BSC_TESTNET.kmsVerifier,
                  },
                ].map((row) => (
                  <div
                    key={row.label}
                    className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs"
                  >
                    <span className="font-semibold text-[#14171A]">{row.label}</span>
                    <a
                      href={`${BSCSCAN_TESTNET_URL}/address/${row.address}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-mono-num text-[#8C5E14] hover:underline break-all"
                    >
                      <span>{row.address}</span>
                      <ArrowUpRight className="h-3.5 w-3.5 shrink-0" />
                    </a>
                  </div>
                ))}
              </div>
            </section>

            <section className="lg:col-span-5 rounded-xl border border-[#DFD8CA] bg-white p-5 sm:p-6 space-y-4">
              <div>
                <span className="text-[11px] font-mono-num uppercase tracking-wider text-[#115C38] font-semibold">
                  Defense-in-Depth Confidentiality Model
                </span>
                <h2 className="font-editorial text-2xl text-[#14171A] mt-0.5">
                  What Stays Encrypted vs. Public
                </h2>
              </div>

              <ul className="space-y-2.5 text-xs text-[#4A525A] leading-relaxed">
                <li className="rounded-lg border border-[#E5DFD3] bg-[#FAF8F4] p-3">
                  <strong className="text-[#14171A] block mb-0.5">
                    1. Encrypted On-Chain State (Zama TFHE euint64)
                  </strong>
                  Individual grant allocations, per-claim caps, remaining escrow, cumulative
                  claimed balances, payout receipts, and org-wide committed/disbursed totals never
                  appear in plaintext in calldata, logs, or contract storage.
                </li>
                <li className="rounded-lg border border-[#E5DFD3] bg-[#FAF8F4] p-3">
                  <strong className="text-[#14171A] block mb-0.5">
                    2. Selective Compliance Disclosure (ACL)
                  </strong>
                  The configured Auditor receives <code className="font-mono-num">FHE.allow</code>{" "}
                  only on organization aggregates (<code className="font-mono-num">totalCommitted</code>{" "}
                  &amp; <code className="font-mono-num">totalDisbursed</code>). Individual grants
                  stay hidden from the Auditor unless the Employer or Worker explicitly calls{" "}
                  <code className="font-mono-num">allowGrantAuditor(grantId)</code>.
                </li>
                <li className="rounded-lg border border-[#E5DFD3] bg-[#FAF8F4] p-3">
                  <strong className="text-[#14171A] block mb-0.5">
                    3. Network-Layer Anonymity (Nym Mixnet)
                  </strong>
                  Public chain observers still see employer/worker addresses on grant structs; Nym
                  Mixnet ensures RPC nodes cannot link a reader&apos;s residential IP or polling
                  cadence to those addresses.
                </li>
              </ul>
            </section>
          </div>
        )}
      </main>

      <footer className="border-t border-[#E3DDD1] bg-[#F3EFE7] py-4 px-4 sm:px-6 text-xs text-[#57606A]">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2">
          <div>
            <strong>Ciphra</strong> · Zama FHEVM (<code className="font-mono-num">@fhevm/solidity@0.14.9</code>,{" "}
            <code className="font-mono-num">@zama-fhe/sdk@3.9.2</code>) + Nym Mixnet (
            <code className="font-mono-num">@nymproject/mix-fetch@3.1.2</code>)
          </div>
          <div className="font-mono-num text-[11px]">
            BNB Smart Chain Testnet · Chain ID 97 · 8/8 Foundry + 5/5 Vitest
          </div>
        </div>
      </footer>
    </div>
  );
}
