// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";

/// @title CiphraPayroll
/// @notice Confidential payroll & milestone escrow vault on BNB Chain powered by Zama FHEVM (ERC-7984).
/// @dev    All grant allocations, per-claim caps, remaining balances, and payout receipts remain
///         FHE-encrypted (`euint64`) on-chain. Out-of-bounds claim attempts settle for an encrypted `0`
///         via `FHE.select` rather than reverting, preventing binary-search balance/cap side-channel leaks.
contract CiphraPayroll is ZamaBscConfig {
    error InvalidConfidentialToken();
    error InvalidWorker();
    error UnauthorizedEmployer();
    error UnauthorizedWorker();
    error UnauthorizedGrantParty();
    error GrantNotFound();
    error GrantAlreadyCancelled();
    error CliffNotReached(uint48 releaseAfter, uint48 currentTimestamp);

    struct OrgVault {
        string name;
        address auditor;
        uint32 grantCount;
        uint32 receiptCount;
        euint64 totalCommitted;
        euint64 totalDisbursed;
        bool configured;
    }

    struct Grant {
        uint256 id;
        address employer;
        address worker;
        bytes32 roleTag;
        uint48 createdAt;
        uint48 releaseAfter;
        bool cancelled;
        bool auditorAllowed;
        euint64 initialFunded;
        euint64 remaining;
        euint64 claimed;
        euint64 claimCap;
    }

    struct PayoutReceipt {
        uint256 id;
        uint256 grantId;
        address employer;
        address worker;
        uint48 timestamp;
        euint64 amount;
    }

    struct GrantView {
        uint256 id;
        address employer;
        address worker;
        bytes32 roleTag;
        uint48 createdAt;
        uint48 releaseAfter;
        bool cancelled;
        bool auditorAllowed;
        bytes32 initialFundedHandle;
        bytes32 remainingHandle;
        bytes32 claimedHandle;
        bytes32 claimCapHandle;
    }

    struct ReceiptView {
        uint256 id;
        uint256 grantId;
        address employer;
        address worker;
        uint48 timestamp;
        bytes32 amountHandle;
    }

    IERC7984 public immutable confidentialToken;

    uint256 public nextGrantId = 1;
    uint256 public nextReceiptId = 1;

    mapping(address employer => OrgVault) private _orgs;
    mapping(uint256 grantId => Grant) private _grants;
    mapping(uint256 receiptId => PayoutReceipt) private _receipts;
    mapping(address employer => uint256[]) private _employerGrants;
    mapping(address worker => uint256[]) private _workerGrants;
    mapping(uint256 grantId => uint256[]) private _grantReceipts;

    event OrgConfigured(address indexed employer, string name, address indexed auditor);
    event GrantCreated(
        uint256 indexed grantId,
        address indexed employer,
        address indexed worker,
        bytes32 roleTag,
        uint48 releaseAfter,
        bytes32 fundedHandle,
        bytes32 capHandle
    );
    event GrantToppedUp(uint256 indexed grantId, address indexed employer, bytes32 addedHandle, bytes32 remainingHandle);
    event ConfidentialClaimProcessed(
        uint256 indexed receiptId,
        uint256 indexed grantId,
        address indexed worker,
        bytes32 payoutHandle,
        bytes32 remainingHandle
    );
    event GrantCancelled(uint256 indexed grantId, address indexed employer, bytes32 refundHandle);
    event GrantAuditorEnabled(uint256 indexed grantId, address indexed authorizedBy, address indexed auditor);

    constructor(address confidentialToken_) {
        if (confidentialToken_ == address(0)) revert InvalidConfidentialToken();
        confidentialToken = IERC7984(confidentialToken_);
    }

    /// @notice Configures or updates an employer's organization label and optional compliance auditor.
    /// @dev    The auditor receives FHE decrypt permission ONLY on org-wide encrypted aggregates
    ///         (`totalCommitted` and `totalDisbursed`), never individual salaries unless opted in.
    function configureOrg(string calldata name, address auditor) external {
        OrgVault storage org = _orgs[msg.sender];
        if (!org.configured) {
            org.configured = true;
            org.totalCommitted = FHE.asEuint64(0);
            org.totalDisbursed = FHE.asEuint64(0);
            FHE.allowThis(org.totalCommitted);
            FHE.allowThis(org.totalDisbursed);
            FHE.allow(org.totalCommitted, msg.sender);
            FHE.allow(org.totalDisbursed, msg.sender);
        }
        org.name = name;
        org.auditor = auditor;
        if (auditor != address(0)) {
            FHE.allow(org.totalCommitted, auditor);
            FHE.allow(org.totalDisbursed, auditor);
        }
        emit OrgConfigured(msg.sender, name, auditor);
    }

    /// @notice Creates an FHE-encrypted compensation / milestone escrow grant backed 1:1 by ERC-7984 tokens.
    /// @dev    Caller must first set this contract as an operator on `confidentialToken` (`setOperator`).
    function createGrant(
        address worker,
        bytes32 roleTag,
        uint48 releaseAfter,
        externalEuint64 encAllocation,
        externalEuint64 encClaimCap,
        bytes calldata inputProof
    ) external returns (uint256 grantId) {
        if (worker == address(0) || worker == msg.sender) revert InvalidWorker();

        OrgVault storage org = _ensureOrg(msg.sender);

        euint64 funded = _pullConfidential(msg.sender, FHE.fromExternal(encAllocation, inputProof));
        euint64 rawCap = FHE.fromExternal(encClaimCap, inputProof);
        euint64 effectiveCap = FHE.select(FHE.le(rawCap, funded), rawCap, funded);

        grantId = nextGrantId++;
        uint48 effectiveRelease = releaseAfter == 0 ? uint48(block.timestamp) : releaseAfter;

        Grant storage g = _grants[grantId];
        g.id = grantId;
        g.employer = msg.sender;
        g.worker = worker;
        g.roleTag = roleTag;
        g.createdAt = uint48(block.timestamp);
        g.releaseAfter = effectiveRelease;
        g.initialFunded = funded;
        g.remaining = funded;
        g.claimed = FHE.asEuint64(0);
        g.claimCap = effectiveCap;

        _employerGrants[msg.sender].push(grantId);
        _workerGrants[worker].push(grantId);

        org.grantCount += 1;
        org.totalCommitted = FHE.add(org.totalCommitted, funded);

        _allowGrantHandles(g);
        _allowOrgHandles(org, msg.sender);

        emit GrantCreated(
            grantId,
            g.employer,
            g.worker,
            g.roleTag,
            g.releaseAfter,
            euint64.unwrap(g.initialFunded),
            euint64.unwrap(g.claimCap)
        );
    }

    function _pullConfidential(address from, euint64 requested) private returns (euint64) {
        FHE.allowThis(requested);
        FHE.allowTransient(requested, address(confidentialToken));
        return confidentialToken.confidentialTransferFrom(from, address(this), requested);
    }

    /// @notice Adds encrypted ERC-7984 liquidity to an active grant.
    function topUpGrant(
        uint256 grantId,
        externalEuint64 encTopUp,
        bytes calldata inputProof
    ) external returns (euint64 added) {
        Grant storage g = _mustGetGrant(grantId);
        if (msg.sender != g.employer) revert UnauthorizedEmployer();
        if (g.cancelled) revert GrantAlreadyCancelled();

        euint64 requested = FHE.fromExternal(encTopUp, inputProof);
        FHE.allowThis(requested);
        FHE.allowTransient(requested, address(confidentialToken));
        added = confidentialToken.confidentialTransferFrom(msg.sender, address(this), requested);

        g.initialFunded = FHE.add(g.initialFunded, added);
        g.remaining = FHE.add(g.remaining, added);

        OrgVault storage org = _ensureOrg(msg.sender);
        org.totalCommitted = FHE.add(org.totalCommitted, added);

        _allowGrantHandles(g);
        _allowOrgHandles(org, msg.sender);

        FHE.allowThis(added);
        FHE.allow(added, g.employer);
        FHE.allow(added, g.worker);

        emit GrantToppedUp(grantId, msg.sender, euint64.unwrap(added), euint64.unwrap(g.remaining));
    }

    /// @notice Settles a confidential claim without revealing requested amount, cap, or remaining escrow.
    /// @dev    If `requested > claimCap` or `requested > remaining`, transfers an encrypted `0` instead of reverting.
    function claimConfidential(
        uint256 grantId,
        externalEuint64 encRequested,
        bytes calldata inputProof
    ) external returns (uint256 receiptId, euint64 paid) {
        Grant storage g = _mustGetGrant(grantId);
        if (msg.sender != g.worker) revert UnauthorizedWorker();
        if (g.cancelled) revert GrantAlreadyCancelled();
        if (block.timestamp < g.releaseAfter) {
            revert CliffNotReached(g.releaseAfter, uint48(block.timestamp));
        }

        euint64 requested = FHE.fromExternal(encRequested, inputProof);

        ebool withinCap = FHE.le(requested, g.claimCap);
        ebool withinRemaining = FHE.le(requested, g.remaining);
        ebool approved = FHE.and(withinCap, withinRemaining);
        euint64 candidate = FHE.select(approved, requested, FHE.asEuint64(0));

        FHE.allowThis(candidate);
        FHE.allowTransient(candidate, address(confidentialToken));
        paid = confidentialToken.confidentialTransfer(g.worker, candidate);

        g.remaining = FHE.sub(g.remaining, paid);
        g.claimed = FHE.add(g.claimed, paid);

        OrgVault storage org = _ensureOrg(g.employer);
        org.receiptCount += 1;
        org.totalDisbursed = FHE.add(org.totalDisbursed, paid);

        _allowGrantHandles(g);
        _allowOrgHandles(org, g.employer);

        FHE.allowThis(paid);
        FHE.allow(paid, g.employer);
        FHE.allow(paid, g.worker);
        if (g.auditorAllowed && org.auditor != address(0)) {
            FHE.allow(paid, org.auditor);
        }

        receiptId = nextReceiptId++;
        _receipts[receiptId] = PayoutReceipt({
            id: receiptId,
            grantId: grantId,
            employer: g.employer,
            worker: g.worker,
            timestamp: uint48(block.timestamp),
            amount: paid
        });
        _grantReceipts[grantId].push(receiptId);

        emit ConfidentialClaimProcessed(
            receiptId,
            grantId,
            g.worker,
            euint64.unwrap(paid),
            euint64.unwrap(g.remaining)
        );
    }

    /// @notice Cancels an active grant and refunds the remaining encrypted balance back to the employer.
    function cancelGrant(uint256 grantId) external returns (euint64 refunded) {
        Grant storage g = _mustGetGrant(grantId);
        if (msg.sender != g.employer) revert UnauthorizedEmployer();
        if (g.cancelled) revert GrantAlreadyCancelled();

        g.cancelled = true;
        euint64 toRefund = g.remaining;
        g.remaining = FHE.asEuint64(0);

        FHE.allowThis(toRefund);
        FHE.allowTransient(toRefund, address(confidentialToken));
        refunded = confidentialToken.confidentialTransfer(g.employer, toRefund);

        OrgVault storage org = _ensureOrg(g.employer);
        org.totalCommitted = FHE.sub(org.totalCommitted, refunded);

        _allowGrantHandles(g);
        _allowOrgHandles(org, g.employer);

        FHE.allowThis(refunded);
        FHE.allow(refunded, g.employer);
        FHE.allow(refunded, g.worker);

        emit GrantCancelled(grantId, msg.sender, euint64.unwrap(refunded));
    }

    /// @notice Opts a specific grant into selective disclosure for the organization's configured auditor.
    function allowGrantAuditor(uint256 grantId) external {
        Grant storage g = _mustGetGrant(grantId);
        if (msg.sender != g.employer && msg.sender != g.worker) revert UnauthorizedGrantParty();

        OrgVault storage org = _orgs[g.employer];
        address auditor = org.auditor;
        if (auditor == address(0)) revert InvalidWorker();

        g.auditorAllowed = true;
        _allowGrantHandles(g);

        uint256[] storage rIds = _grantReceipts[grantId];
        for (uint256 i = 0; i < rIds.length; i++) {
            FHE.allow(_receipts[rIds[i]].amount, auditor);
        }

        emit GrantAuditorEnabled(grantId, msg.sender, auditor);
    }

    function getOrgSummary(
        address employer
    )
        external
        view
        returns (
            string memory name,
            address auditor,
            uint32 grantCount,
            uint32 receiptCount,
            bytes32 totalCommittedHandle,
            bytes32 totalDisbursedHandle,
            bool configured
        )
    {
        OrgVault storage org = _orgs[employer];
        return (
            org.name,
            org.auditor,
            org.grantCount,
            org.receiptCount,
            euint64.unwrap(org.totalCommitted),
            euint64.unwrap(org.totalDisbursed),
            org.configured
        );
    }

    function getGrant(uint256 grantId) external view returns (GrantView memory) {
        Grant storage g = _mustGetGrant(grantId);
        return
            GrantView({
                id: g.id,
                employer: g.employer,
                worker: g.worker,
                roleTag: g.roleTag,
                createdAt: g.createdAt,
                releaseAfter: g.releaseAfter,
                cancelled: g.cancelled,
                auditorAllowed: g.auditorAllowed,
                initialFundedHandle: euint64.unwrap(g.initialFunded),
                remainingHandle: euint64.unwrap(g.remaining),
                claimedHandle: euint64.unwrap(g.claimed),
                claimCapHandle: euint64.unwrap(g.claimCap)
            });
    }

    function getEmployerGrantIds(address employer) external view returns (uint256[] memory) {
        return _employerGrants[employer];
    }

    function getWorkerGrantIds(address worker) external view returns (uint256[] memory) {
        return _workerGrants[worker];
    }

    function getGrantReceipts(uint256 grantId) external view returns (ReceiptView[] memory out) {
        uint256[] storage ids = _grantReceipts[grantId];
        out = new ReceiptView[](ids.length);
        for (uint256 i = 0; i < ids.length; i++) {
            PayoutReceipt storage r = _receipts[ids[i]];
            out[i] = ReceiptView({
                id: r.id,
                grantId: r.grantId,
                employer: r.employer,
                worker: r.worker,
                timestamp: r.timestamp,
                amountHandle: euint64.unwrap(r.amount)
            });
        }
    }

    function _ensureOrg(address employer) private returns (OrgVault storage org) {
        org = _orgs[employer];
        if (!org.configured) {
            org.configured = true;
            org.name = "Confidential Treasury";
            org.totalCommitted = FHE.asEuint64(0);
            org.totalDisbursed = FHE.asEuint64(0);
            FHE.allowThis(org.totalCommitted);
            FHE.allowThis(org.totalDisbursed);
            FHE.allow(org.totalCommitted, employer);
            FHE.allow(org.totalDisbursed, employer);
        }
    }

    function _mustGetGrant(uint256 grantId) private view returns (Grant storage g) {
        g = _grants[grantId];
        if (g.id == 0) revert GrantNotFound();
    }

    function _allowOrgHandles(OrgVault storage org, address employer) private {
        FHE.allowThis(org.totalCommitted);
        FHE.allowThis(org.totalDisbursed);
        FHE.allow(org.totalCommitted, employer);
        FHE.allow(org.totalDisbursed, employer);
        if (org.auditor != address(0)) {
            FHE.allow(org.totalCommitted, org.auditor);
            FHE.allow(org.totalDisbursed, org.auditor);
        }
    }

    function _allowGrantHandles(Grant storage g) private {
        address[2] memory parties = [g.employer, g.worker];
        euint64[4] memory handles = [g.initialFunded, g.remaining, g.claimed, g.claimCap];

        address auditor = g.auditorAllowed ? _orgs[g.employer].auditor : address(0);

        for (uint256 i = 0; i < 4; i++) {
            FHE.allowThis(handles[i]);
            FHE.allow(handles[i], parties[0]);
            FHE.allow(handles[i], parties[1]);
            if (auditor != address(0)) {
                FHE.allow(handles[i], auditor);
            }
        }
    }
}
