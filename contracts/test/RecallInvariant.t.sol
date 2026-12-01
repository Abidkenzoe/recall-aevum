// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {RecallSettler} from "../src/RecallSettler.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";
import {Signing} from "./Signing.sol";

/// @notice Handler drives random pay / recall / withdraw / warp sequences and tracks the
///         ghost sum of HELD amounts. The invariant: settler balance == ghost sum, always.
contract RecallHandler is Test {
    MockUSD8 public token;
    RecallSettler public settler;
    address public merchant;
    uint256 public merchantKey;
    address public payer;
    uint256 public payerKey;

    uint256 public ghostHeld;
    bytes32[] public hashes;
    mapping(bytes32 => uint256) public heldAmount;
    uint256 public nonceCounter;

    constructor(MockUSD8 token_, RecallSettler settler_, address merchant_, uint256 merchantKey_, address payer_, uint256 payerKey_) {
        token = token_;
        settler = settler_;
        merchant = merchant_;
        merchantKey = merchantKey_;
        payer = payer_;
        payerKey = payerKey_;
    }

    function pay(uint256 amountSeed, uint256 recallSeed) external {
        uint256 amount = bound(amountSeed, 1, 1e6);
        uint64 recallSecs = uint64(bound(recallSeed, 0, 30 days));
        nonceCounter++;
        RecallSettler.Invoice memory inv = RecallSettler.Invoice({
            merchant: merchant,
            payer: payer,
            amount: amount,
            invoiceId: keccak256(abi.encode("inv", nonceCounter)),
            validAfter: 0,
            validBefore: uint64(block.timestamp + 1 hours),
            recallSecs: recallSecs,
            memoHash: bytes32(0)
        });
        bytes32 h = settler.invoiceHash(inv);
        (uint8 mv, bytes32 mr, bytes32 ms) = vm.sign(merchantKey, h);
        Signing.Auth memory a = Signing.Auth({
            from: payer,
            to: address(settler),
            value: amount,
            validAfter: 0,
            validBefore: inv.validBefore,
            nonce: h
        });
        (uint8 v, bytes32 r, bytes32 s) = Signing.signReceive(vm, payerKey, token.DOMAIN_SEPARATOR(), a);
        try settler.payWithAuthorization(inv, abi.encodePacked(mr, ms, mv), payer, v, r, s) {
            hashes.push(h);
            heldAmount[h] = amount;
            ghostHeld += amount;
        } catch {}
    }

    function recall(uint256 idxSeed) external {
        if (hashes.length == 0) return;
        bytes32 h = hashes[idxSeed % hashes.length];
        if (settler.statusOf(h) != RecallSettler.Status.Held) return;
        vm.prank(payer);
        try settler.recall(h) {
            ghostHeld -= heldAmount[h];
            heldAmount[h] = 0;
        } catch {}
    }

    function withdraw(uint256 idxSeed) external {
        if (hashes.length == 0) return;
        bytes32 h = hashes[idxSeed % hashes.length];
        if (settler.statusOf(h) != RecallSettler.Status.Held) return;
        vm.prank(merchant);
        try settler.withdraw(h) {
            ghostHeld -= heldAmount[h];
            heldAmount[h] = 0;
        } catch {}
    }

    function warp(uint256 secsSeed) external {
        vm.warp(block.timestamp + bound(secsSeed, 1, 2 days));
    }
}

contract RecallInvariantTest is Test {
    MockUSD8 token;
    RecallSettler settler;
    RecallHandler handler;

    function setUp() public {
        (address merchant, uint256 merchantKey) = makeAddrAndKey("merchant");
        (address payer, uint256 payerKey) = makeAddrAndKey("payer");
        token = new MockUSD8();
        settler = new RecallSettler(IERC20(address(token)));
        token.mint(payer, 1_000_000e6);
        handler = new RecallHandler(token, settler, merchant, merchantKey, payer, payerKey);
        targetContract(address(handler));
    }

    function invariant_balanceEqualsSumOfHeld() public view {
        assertEq(token.balanceOf(address(settler)), handler.ghostHeld());
    }

    function invariant_noHeldRecordExceedsCap() public view {
        // Every HELD record's amount is within the per-invoice cap by construction;
        // the ghost sum can therefore never exceed hashes.length * cap.
        assertLe(handler.ghostHeld(), handler.nonceCounter() * settler.maxInvoiceAmount());
    }
}
