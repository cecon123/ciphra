// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {CiphraPayroll} from "../src/CiphraPayroll.sol";
import {MockZamaACL, MockZamaCoprocessor, MockUSDC, MockConfidentialUSDC} from "./mocks/MockFhevmBsc.sol";

interface Vm {
    function chainId(uint256 newChainId) external;
    function etch(address target, bytes calldata newRuntimeBytecode) external;
    function prank(address msgSender) external;
    function startPrank(address msgSender) external;
    function stopPrank() external;
    function warp(uint256 newTimestamp) external;
    function expectRevert(bytes calldata revertData) external;
    function expectRevert(bytes4 revertSelector) external;
}

contract CiphraPayrollTest {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    address private constant LOCAL_ACL = 0x50157CFfD6bBFA2DECe204a89ec419c23ef5755D;
    address private constant LOCAL_COPROCESSOR = 0xe3a9105a3a932253A70F126eb1E3b589C643dD24;

    address private constant EMPLOYER = address(0xA11CE);
    address private constant WORKER_A = address(0xB0B1);
    address private constant WORKER_B = address(0xB0B2);
    address private constant AUDITOR = address(0xA0D17);
    address private constant OUTSIDER = address(0xDEAD);

    MockZamaACL private acl;
    MockZamaCoprocessor private coprocessor;
    MockUSDC private usdc;
    MockConfidentialUSDC private cUsdc;
    CiphraPayroll private payroll;

    uint256 private _extNonce = 1;

    function setUp() public {
        vm.chainId(31337);
        vm.warp(1_797_500_000);

        MockZamaACL aclImpl = new MockZamaACL();
        MockZamaCoprocessor coprocImpl = new MockZamaCoprocessor();
        vm.etch(LOCAL_ACL, address(aclImpl).code);
        vm.etch(LOCAL_COPROCESSOR, address(coprocImpl).code);

        acl = MockZamaACL(LOCAL_ACL);
        coprocessor = MockZamaCoprocessor(LOCAL_COPROCESSOR);

        usdc = new MockUSDC();
        cUsdc = new MockConfidentialUSDC(usdc);
        payroll = new CiphraPayroll(address(cUsdc));

        // Fund employer with 25,000 USDCMock -> wrap into 25,000 cUSDCMock & approve payroll operator.
        usdc.mint(EMPLOYER, 25_000_000_000);
        vm.startPrank(EMPLOYER);
        usdc.approve(address(cUsdc), type(uint256).max);
        cUsdc.wrap(EMPLOYER, 25_000_000_000);
        cUsdc.setOperator(address(payroll), uint48(block.timestamp + 365 days));
        payroll.configureOrg("Ciphra Institutional Treasury", AUDITOR);
        vm.stopPrank();
    }

    function _stageEnc64(uint64 val, address user) private returns (externalEuint64) {
        bytes32 h = keccak256(abi.encodePacked("ext.handle", _extNonce++, user, val));
        coprocessor.stageExternalInput(h, val, user);
        return externalEuint64.wrap(h);
    }

    function _assertEq(uint256 a, uint256 b, string memory err) private pure {
        require(a == b, err);
    }

    function _assertTrue(bool cond, string memory err) private pure {
        require(cond, err);
    }

    function test_CreateGrantEscrowsEncryptedFundsAndEnforcesStrictACL() public {
        externalEuint64 encAlloc = _stageEnc64(6_000_000_000, EMPLOYER); // 6,000 cUSDC
        externalEuint64 encCap = _stageEnc64(2_000_000_000, EMPLOYER); // 2,000 cUSDC per claim

        vm.prank(EMPLOYER);
        uint256 grantId = payroll.createGrant(
            WORKER_A,
            bytes32("CORE_CRYPTO_ENG"),
            0,
            encAlloc,
            encCap,
            hex"01"
        );

        CiphraPayroll.GrantView memory gv = payroll.getGrant(grantId);
        _assertEq(gv.id, 1, "grant id mismatch");
        _assertEq(coprocessor.readClear(gv.initialFundedHandle), 6_000_000_000, "funded clear mismatch");
        _assertEq(coprocessor.readClear(gv.remainingHandle), 6_000_000_000, "remaining clear mismatch");
        _assertEq(coprocessor.readClear(gv.claimCapHandle), 2_000_000_000, "cap clear mismatch");
        _assertEq(coprocessor.readClear(gv.claimedHandle), 0, "claimed clear mismatch");

        // Strict ACL: Employer and Worker_A can decrypt grant handles; Outsider, Worker_B, and Auditor CANNOT!
        _assertTrue(acl.persistAllowed(gv.remainingHandle, EMPLOYER), "employer must be allowed");
        _assertTrue(acl.persistAllowed(gv.remainingHandle, WORKER_A), "worker A must be allowed");
        _assertTrue(!acl.persistAllowed(gv.remainingHandle, OUTSIDER), "outsider must NOT be allowed");
        _assertTrue(!acl.persistAllowed(gv.remainingHandle, WORKER_B), "coworker must NOT be allowed");
        _assertTrue(!acl.persistAllowed(gv.remainingHandle, AUDITOR), "auditor must NOT see individual grant by default");

        // Org aggregates ARE allowed to Auditor for compliance solvency proof!
        (, , uint32 gCount, , bytes32 committedH, , ) = payroll.getOrgSummary(EMPLOYER);
        _assertEq(gCount, 1, "org grant count");
        _assertEq(coprocessor.readClear(committedH), 6_000_000_000, "org committed");
        _assertTrue(acl.persistAllowed(committedH, AUDITOR), "auditor must see org total committed");
    }

    function test_ClaimConfidentialWithinCapPaysExactAndUpdatesRemaining() public {
        externalEuint64 encAlloc = _stageEnc64(5_000_000_000, EMPLOYER);
        externalEuint64 encCap = _stageEnc64(2_000_000_000, EMPLOYER);

        vm.prank(EMPLOYER);
        uint256 grantId = payroll.createGrant(
            WORKER_A,
            bytes32("LEAD_SOLIDITY"),
            0,
            encAlloc,
            encCap,
            hex"01"
        );

        externalEuint64 encClaim = _stageEnc64(1_500_000_000, WORKER_A);
        vm.prank(WORKER_A);
        (uint256 receiptId, euint64 paid) = payroll.claimConfidential(
            grantId,
            encClaim,
            hex"01"
        );

        _assertEq(receiptId, 1, "receipt id");
        _assertEq(coprocessor.readClear(euint64.unwrap(paid)), 1_500_000_000, "paid 1,500 cUSDC");

        CiphraPayroll.GrantView memory gv = payroll.getGrant(grantId);
        _assertEq(coprocessor.readClear(gv.remainingHandle), 3_500_000_000, "remaining 3,500 cUSDC");
        _assertEq(coprocessor.readClear(gv.claimedHandle), 1_500_000_000, "claimed 1,500 cUSDC");

        bytes32 workerBalH = euint64.unwrap(cUsdc.confidentialBalanceOf(WORKER_A));
        _assertEq(coprocessor.readClear(workerBalH), 1_500_000_000, "worker cUSDC balance 1,500");
    }

    function test_ClaimExceedingCapOrRemainingPaysZeroWithoutRevertLeak() public {
        externalEuint64 encAlloc = _stageEnc64(2_500_000_000, EMPLOYER); // 2,500 total
        externalEuint64 encCap = _stageEnc64(1_800_000_000, EMPLOYER); // 1,800 per-claim cap

        vm.prank(EMPLOYER);
        uint256 grantId = payroll.createGrant(
            WORKER_A,
            bytes32("ZK_RESEARCH"),
            0,
            encAlloc,
            encCap,
            hex"01"
        );

        // 1. Request 2,000 (> 1,800 cap): must NOT revert, must pay encrypted 0!
        externalEuint64 req1 = _stageEnc64(2_000_000_000, WORKER_A);
        vm.prank(WORKER_A);
        (, euint64 paidOverCap) = payroll.claimConfidential(grantId, req1, hex"01");
        _assertEq(coprocessor.readClear(euint64.unwrap(paidOverCap)), 0, "over-cap must settle 0");

        // 2. Claim 1,500 (valid -> 1,000 remaining)
        externalEuint64 req2 = _stageEnc64(1_500_000_000, WORKER_A);
        vm.prank(WORKER_A);
        payroll.claimConfidential(grantId, req2, hex"01");

        // 3. Request 1,200 (<= 1,800 cap, > 1,000 remaining): must NOT revert, must pay encrypted 0!
        externalEuint64 req3 = _stageEnc64(1_200_000_000, WORKER_A);
        vm.prank(WORKER_A);
        (, euint64 paidOverRem) = payroll.claimConfidential(grantId, req3, hex"01");
        _assertEq(coprocessor.readClear(euint64.unwrap(paidOverRem)), 0, "over-remaining must settle 0");

        CiphraPayroll.GrantView memory gv = payroll.getGrant(grantId);
        _assertEq(coprocessor.readClear(gv.remainingHandle), 1_000_000_000, "remaining preserved at 1,000");
    }

    function test_CliffReleaseAfterBlocksEarlyClaim() public {
        uint48 cliff = uint48(block.timestamp + 7 days);
        externalEuint64 encAlloc = _stageEnc64(1_000_000_000, EMPLOYER);
        externalEuint64 encCap = _stageEnc64(1_000_000_000, EMPLOYER);

        vm.prank(EMPLOYER);
        uint256 grantId = payroll.createGrant(
            WORKER_A,
            bytes32("MILESTONE_1"),
            cliff,
            encAlloc,
            encCap,
            hex"01"
        );

        externalEuint64 reqEarly = _stageEnc64(500_000_000, WORKER_A);
        vm.prank(WORKER_A);
        vm.expectRevert(
            abi.encodeWithSelector(CiphraPayroll.CliffNotReached.selector, cliff, uint48(block.timestamp))
        );
        payroll.claimConfidential(grantId, reqEarly, hex"01");

        // Advance past cliff -> claim succeeds
        vm.warp(cliff + 1);
        externalEuint64 reqPost = _stageEnc64(500_000_000, WORKER_A);
        vm.prank(WORKER_A);
        (, euint64 paid) = payroll.claimConfidential(grantId, reqPost, hex"01");
        _assertEq(coprocessor.readClear(euint64.unwrap(paid)), 500_000_000, "post-cliff claim paid");
    }

    function test_SelectiveAuditorDisclosureOptIn() public {
        externalEuint64 encAlloc = _stageEnc64(3_000_000_000, EMPLOYER);
        externalEuint64 encCap = _stageEnc64(3_000_000_000, EMPLOYER);

        vm.prank(EMPLOYER);
        uint256 grantId = payroll.createGrant(
            WORKER_A,
            bytes32("SECURITY_AUDIT"),
            0,
            encAlloc,
            encCap,
            hex"01"
        );

        externalEuint64 encClaim = _stageEnc64(1_000_000_000, WORKER_A);
        vm.prank(WORKER_A);
        payroll.claimConfidential(grantId, encClaim, hex"01");

        CiphraPayroll.ReceiptView[] memory recsBefore = payroll.getGrantReceipts(grantId);
        _assertTrue(!acl.persistAllowed(recsBefore[0].amountHandle, AUDITOR), "auditor blocked before opt-in");

        // Outsider cannot enable auditor disclosure
        vm.prank(OUTSIDER);
        vm.expectRevert(CiphraPayroll.UnauthorizedGrantParty.selector);
        payroll.allowGrantAuditor(grantId);

        // Worker opts grant into compliance audit
        vm.prank(WORKER_A);
        payroll.allowGrantAuditor(grantId);

        CiphraPayroll.GrantView memory gv = payroll.getGrant(grantId);
        _assertTrue(gv.auditorAllowed, "auditorAllowed flag");
        _assertTrue(acl.persistAllowed(gv.remainingHandle, AUDITOR), "auditor allowed on grant remaining");
        _assertTrue(acl.persistAllowed(recsBefore[0].amountHandle, AUDITOR), "auditor allowed on historical receipt");
    }

    function test_TopUpAndCancelGrantRefundsRemainingEncryptedBalance() public {
        externalEuint64 encAlloc = _stageEnc64(2_000_000_000, EMPLOYER);
        externalEuint64 encCap = _stageEnc64(2_000_000_000, EMPLOYER);

        vm.prank(EMPLOYER);
        uint256 grantId = payroll.createGrant(
            WORKER_A,
            bytes32("RETAINER"),
            0,
            encAlloc,
            encCap,
            hex"01"
        );

        // Top up +1,000 -> 3,000
        externalEuint64 encTopUp = _stageEnc64(1_000_000_000, EMPLOYER);
        vm.prank(EMPLOYER);
        payroll.topUpGrant(grantId, encTopUp, hex"01");

        // Worker claims 800 -> 2,200 remaining
        externalEuint64 encClaim = _stageEnc64(800_000_000, WORKER_A);
        vm.prank(WORKER_A);
        payroll.claimConfidential(grantId, encClaim, hex"01");

        uint256 empBalBefore = coprocessor.readClear(euint64.unwrap(cUsdc.confidentialBalanceOf(EMPLOYER)));

        // Cancel grant -> refunds exact 2,200 cUSDC back to Employer
        vm.prank(EMPLOYER);
        euint64 refunded = payroll.cancelGrant(grantId);
        _assertEq(coprocessor.readClear(euint64.unwrap(refunded)), 2_200_000_000, "refunded 2,200");

        uint256 empBalAfter = coprocessor.readClear(euint64.unwrap(cUsdc.confidentialBalanceOf(EMPLOYER)));
        _assertEq(empBalAfter - empBalBefore, 2_200_000_000, "employer cUSDC balance increased by 2,200");

        CiphraPayroll.GrantView memory gv = payroll.getGrant(grantId);
        _assertTrue(gv.cancelled, "grant marked cancelled");
        _assertEq(coprocessor.readClear(gv.remainingHandle), 0, "remaining zeroed");

        // Double cancel must revert
        vm.prank(EMPLOYER);
        vm.expectRevert(CiphraPayroll.GrantAlreadyCancelled.selector);
        payroll.cancelGrant(grantId);
    }

    function test_UnderfundedEmployerGrantRecordsZeroNotUnbackedAllocation() public {
        // Employer currently has 25,000 cUSDC; requesting 50,000 cUSDC transfers 0 in ERC-7984 _update!
        externalEuint64 encAlloc = _stageEnc64(50_000_000_000, EMPLOYER);
        externalEuint64 encCap = _stageEnc64(10_000_000_000, EMPLOYER);

        vm.prank(EMPLOYER);
        uint256 grantId = payroll.createGrant(
            WORKER_A,
            bytes32("OVER_BUDGET"),
            0,
            encAlloc,
            encCap,
            hex"01"
        );

        CiphraPayroll.GrantView memory gv = payroll.getGrant(grantId);
        _assertEq(coprocessor.readClear(gv.initialFundedHandle), 0, "unbacked grant must record 0 funded");
        _assertEq(coprocessor.readClear(gv.remainingHandle), 0, "unbacked grant must record 0 remaining");
        _assertEq(coprocessor.readClear(gv.claimCapHandle), 0, "effective cap clamped to 0");
    }

    function test_OutsiderCannotClaimCancelOrTopUp() public {
        externalEuint64 encAlloc = _stageEnc64(1_000_000_000, EMPLOYER);
        externalEuint64 encCap = _stageEnc64(1_000_000_000, EMPLOYER);

        vm.prank(EMPLOYER);
        uint256 grantId = payroll.createGrant(WORKER_A, bytes32("OPS"), 0, encAlloc, encCap, hex"01");

        externalEuint64 outsiderClaim = _stageEnc64(100_000_000, OUTSIDER);
        vm.prank(OUTSIDER);
        vm.expectRevert(CiphraPayroll.UnauthorizedWorker.selector);
        payroll.claimConfidential(grantId, outsiderClaim, hex"01");

        externalEuint64 outsiderTop = _stageEnc64(100_000_000, OUTSIDER);
        vm.prank(OUTSIDER);
        vm.expectRevert(CiphraPayroll.UnauthorizedEmployer.selector);
        payroll.topUpGrant(grantId, outsiderTop, hex"01");

        vm.prank(OUTSIDER);
        vm.expectRevert(CiphraPayroll.UnauthorizedEmployer.selector);
        payroll.cancelGrant(grantId);
    }
}
