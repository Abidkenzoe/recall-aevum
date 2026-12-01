// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {RecallSettler} from "../src/RecallSettler.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";
import {Signing} from "./Signing.sol";

contract RecallTest is Test {
    MockUSD8 token;
    RecallSettler settler;
    address merchant;
    uint256 merchantKey;
    address payer;
    uint256 payerKey;
    address relayer = makeAddr("relayer");
    address attacker = makeAddr("attacker");

    uint256 constant AMOUNT = 250_000; // 0.25 tUSD8
    uint64 constant RECALL_SECS = 3600;

    function setUp() public {
        (merchant, merchantKey) = makeAddrAndKey("merchant");
        (payer, payerKey) = makeAddrAndKey("payer");
        token = new MockUSD8();
        settler = new RecallSettler(IERC20(address(token)));
        token.mint(payer, 100e6);
        token.mint(attacker, 100e6);
    }

    function _invoice(uint256 amount) internal view returns (RecallSettler.Invoice memory) {
        return RecallSettler.Invoice({
            merchant: merchant,
            payer: payer,
            amount: amount,
            invoiceId: keccak256("invoice-1"),
            validAfter: 0,
            validBefore: uint64(block.timestamp + 1 hours),
            recallSecs: RECALL_SECS,
            memoHash: keccak256("memo")
        });
    }

    function _merchantSig(RecallSettler.Invoice memory inv) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(merchantKey, settler.invoiceHash(inv));
        return abi.encodePacked(r, s, v);
    }

    function _payerAuth(RecallSettler.Invoice memory inv, bytes32 h)
        internal
        view
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        Signing.Auth memory a = Signing.Auth({
            from: payer,
            to: address(settler),
            value: inv.amount,
            validAfter: inv.validAfter,
            validBefore: inv.validBefore,
            nonce: h
        });
        return Signing.signReceive(vm, payerKey, token.DOMAIN_SEPARATOR(), a);
    }

    function _pay(RecallSettler.Invoice memory inv) internal returns (bytes32 h) {
        h = settler.invoiceHash(inv);
        (uint8 v, bytes32 r, bytes32 s) = _payerAuth(inv, h);
        vm.prank(relayer);
        settler.payWithAuthorization(inv, _merchantSig(inv), payer, v, r, s);
    }

    // ---------- happy path ----------

    function test_pay_holdsFundsAndWritesReceipt() public {
        RecallSettler.Invoice memory inv = _invoice(AMOUNT);
        bytes32 h = _pay(inv);

        assertEq(token.balanceOf(address(settler)), AMOUNT);
        assertEq(token.balanceOf(merchant), 0);
        assertEq(token.balanceOf(payer), 100e6 - AMOUNT);
        RecallSettler.Record memory rec = settler.getRecord(h);
        assertEq(rec.merchant, merchant);
        assertEq(rec.payer, payer);
        assertEq(rec.amount, AMOUNT);
        assertEq(rec.recallUntil, uint64(block.timestamp) + RECALL_SECS);
        assertEq(uint256(rec.status), uint256(RecallSettler.Status.Held));
    }

    function test_recall_inWindow_returnsFullAmount() public {
        bytes32 h = _pay(_invoice(AMOUNT));
        vm.prank(payer);
        settler.recall(h);
        assertEq(token.balanceOf(payer), 100e6);
        assertEq(token.balanceOf(address(settler)), 0);
        assertEq(uint256(settler.statusOf(h)), uint256(RecallSettler.Status.Recalled));
    }

    function test_recallBySig_gasless() public {
        bytes32 h = _pay(_invoice(AMOUNT));
        uint64 deadline = uint64(block.timestamp + 600);
        bytes32 digest = settler.invoiceHash(_invoice(AMOUNT)); // sanity: hash stable
        assertEq(digest, h);
        // Sign the Recall intent the same way a wallet would (EIP-712 over settler domain).
        bytes32 recallDigest = _recallDigest(h, deadline);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(payerKey, recallDigest);
        vm.prank(relayer);
        settler.recallBySig(h, deadline, abi.encodePacked(r, s, v));
        assertEq(token.balanceOf(payer), 100e6);
    }

    function _recallDigest(bytes32 h, uint64 deadline) internal view returns (bytes32) {
        bytes32 domainSeparator = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Recall"),
                keccak256("1"),
                block.chainid,
                address(settler)
            )
        );
        bytes32 structHash = keccak256(abi.encode(settler.RECALL_TYPEHASH(), h, deadline));
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator, structHash));
    }

    function test_withdraw_afterWindow_paysMerchant() public {
        bytes32 h = _pay(_invoice(AMOUNT));
        vm.warp(block.timestamp + RECALL_SECS);
        vm.prank(merchant);
        settler.withdraw(h);
        assertEq(token.balanceOf(merchant), AMOUNT);
        assertEq(token.balanceOf(address(settler)), 0);
        assertEq(uint256(settler.statusOf(h)), uint256(RecallSettler.Status.Settled));
    }

    function test_withdrawMany() public {
        RecallSettler.Invoice memory inv1 = _invoice(AMOUNT);
        RecallSettler.Invoice memory inv2 = _invoice(AMOUNT);
        inv2.invoiceId = keccak256("invoice-2");
        bytes32 h1 = _pay(inv1);
        bytes32 h2 = _pay(inv2);
        vm.warp(block.timestamp + RECALL_SECS);
        bytes32[] memory hs = new bytes32[](2);
        hs[0] = h1;
        hs[1] = h2;
        vm.prank(merchant);
        settler.withdrawMany(hs);
        assertEq(token.balanceOf(merchant), 2 * AMOUNT);
    }

    // ---------- window enforcement ----------

    function test_recall_afterWindow_reverts() public {
        bytes32 h = _pay(_invoice(AMOUNT));
        vm.warp(block.timestamp + RECALL_SECS);
        vm.prank(payer);
        vm.expectRevert(RecallSettler.RecallWindowClosed.selector);
        settler.recall(h);
    }

    function test_withdraw_duringWindow_reverts() public {
        bytes32 h = _pay(_invoice(AMOUNT));
        vm.prank(merchant);
        vm.expectRevert(RecallSettler.RecallWindowOpen.selector);
        settler.withdraw(h);
    }

    function test_zeroRecallSecs_settlesImmediately() public {
        RecallSettler.Invoice memory inv = _invoice(AMOUNT);
        inv.recallSecs = 0;
        bytes32 h = _pay(inv);
        vm.prank(payer);
        vm.expectRevert(RecallSettler.RecallWindowClosed.selector);
        settler.recall(h);
        vm.prank(merchant);
        settler.withdraw(h);
        assertEq(token.balanceOf(merchant), AMOUNT);
    }

    // ---------- binding: amount, payer, merchant sig ----------

    function test_tamperedAmount_reverts() public {
        RecallSettler.Invoice memory inv = _invoice(AMOUNT);
        bytes memory sig = _merchantSig(inv);
        inv.amount = AMOUNT + 1; // attacker inflates after merchant signed
        bytes32 h = settler.invoiceHash(inv);
        (uint8 v, bytes32 r, bytes32 s) = _payerAuth(inv, h);
        vm.expectRevert(RecallSettler.BadMerchantSig.selector);
        settler.payWithAuthorization(inv, sig, payer, v, r, s);
    }

    function test_wrongPayer_reverts() public {
        RecallSettler.Invoice memory inv = _invoice(AMOUNT);
        bytes32 h = settler.invoiceHash(inv);
        (uint8 v, bytes32 r, bytes32 s) = _payerAuth(inv, h);
        bytes memory sig = _merchantSig(inv);
        vm.expectRevert(RecallSettler.PayerMismatch.selector);
        settler.payWithAuthorization(inv, sig, attacker, v, r, s);
    }

    function test_badMerchantSig_reverts() public {
        RecallSettler.Invoice memory inv = _invoice(AMOUNT);
        bytes32 h = settler.invoiceHash(inv);
        (uint8 v, bytes32 r, bytes32 s) = _payerAuth(inv, h);
        (, uint256 attackerKey) = makeAddrAndKey("attacker");
        (uint8 mv, bytes32 mr, bytes32 ms) = vm.sign(attackerKey, h);
        vm.expectRevert(RecallSettler.BadMerchantSig.selector);
        settler.payWithAuthorization(inv, abi.encodePacked(mr, ms, mv), payer, v, r, s);
    }

    function test_doublePay_reverts() public {
        RecallSettler.Invoice memory inv = _invoice(AMOUNT);
        _pay(inv);
        bytes32 h = settler.invoiceHash(inv);
        (uint8 v, bytes32 r, bytes32 s) = _payerAuth(inv, h);
        bytes memory sig = _merchantSig(inv);
        vm.expectRevert(abi.encodeWithSelector(RecallSettler.AlreadySettled.selector, h));
        settler.payWithAuthorization(inv, sig, payer, v, r, s);
    }

    function test_overCap_reverts() public {
        RecallSettler.Invoice memory inv = _invoice(1e6 + 1);
        bytes32 h = settler.invoiceHash(inv);
        (uint8 v, bytes32 r, bytes32 s) = _payerAuth(inv, h);
        bytes memory sig = _merchantSig(inv);
        vm.expectRevert(RecallSettler.AmountOutOfRange.selector);
        settler.payWithAuthorization(inv, sig, payer, v, r, s);
    }

    function test_expired_reverts() public {
        RecallSettler.Invoice memory inv = _invoice(AMOUNT);
        inv.validBefore = uint64(block.timestamp); // already expired (now >= validBefore)
        bytes32 h = settler.invoiceHash(inv);
        (uint8 v, bytes32 r, bytes32 s) = _payerAuth(inv, h);
        bytes memory sig = _merchantSig(inv);
        vm.expectRevert(RecallSettler.Expired.selector);
        settler.payWithAuthorization(inv, sig, payer, v, r, s);
    }

    function test_notYetValid_reverts() public {
        RecallSettler.Invoice memory inv = _invoice(AMOUNT);
        inv.validAfter = uint64(block.timestamp + 100);
        inv.validBefore = uint64(block.timestamp + 200);
        bytes32 h = settler.invoiceHash(inv);
        (uint8 v, bytes32 r, bytes32 s) = _payerAuth(inv, h);
        bytes memory sig = _merchantSig(inv);
        vm.expectRevert(RecallSettler.NotYetValid.selector);
        settler.payWithAuthorization(inv, sig, payer, v, r, s);
    }

    // ---------- access control ----------

    function test_recall_byNonPayer_reverts() public {
        bytes32 h = _pay(_invoice(AMOUNT));
        vm.prank(attacker);
        vm.expectRevert(RecallSettler.NotPayer.selector);
        settler.recall(h);
    }

    function test_withdraw_byNonMerchant_reverts() public {
        bytes32 h = _pay(_invoice(AMOUNT));
        vm.warp(block.timestamp + RECALL_SECS);
        vm.prank(attacker);
        vm.expectRevert(RecallSettler.NotMerchant.selector);
        settler.withdraw(h);
    }

    function test_recall_unknownInvoice_reverts() public {
        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(RecallSettler.NotHeld.selector, keccak256("nope")));
        settler.recall(keccak256("nope"));
    }

    function test_pause_blocksPayNotRecallOrWithdraw() public {
        bytes32 h = _pay(_invoice(AMOUNT));
        settler.pause();
        // pay blocked
        RecallSettler.Invoice memory inv2 = _invoice(AMOUNT);
        inv2.invoiceId = keccak256("invoice-2");
        bytes32 h2 = settler.invoiceHash(inv2);
        (uint8 v, bytes32 r, bytes32 s) = _payerAuth(inv2, h2);
        bytes memory sig2 = _merchantSig(inv2);
        vm.expectRevert();
        settler.payWithAuthorization(inv2, sig2, payer, v, r, s);
        // recall still works while paused
        vm.prank(payer);
        settler.recall(h);
        assertEq(token.balanceOf(payer), 100e6);
    }

    // ---------- invariant: balance == sum(HELD) ----------

    function test_balanceEqualsSumOfHeld() public {
        RecallSettler.Invoice memory inv1 = _invoice(AMOUNT);
        RecallSettler.Invoice memory inv2 = _invoice(AMOUNT);
        inv2.invoiceId = keccak256("invoice-2");
        bytes32 h1 = _pay(inv1);
        _pay(inv2);
        assertEq(token.balanceOf(address(settler)), 2 * AMOUNT);
        vm.prank(payer);
        settler.recall(h1);
        assertEq(token.balanceOf(address(settler)), AMOUNT);
    }

    function testFuzz_payRecall_roundtrip(uint256 amount) public {
        amount = bound(amount, 1, 1e6);
        bytes32 h = _pay(_invoice(amount));
        assertEq(token.balanceOf(address(settler)), amount);
        vm.prank(payer);
        settler.recall(h);
        assertEq(token.balanceOf(payer), 100e6);
        assertEq(token.balanceOf(address(settler)), 0);
    }
}
