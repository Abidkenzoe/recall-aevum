// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {RecallSettler} from "../../src/RecallSettler.sol";
import {Signing} from "../Signing.sol";

interface ITUSD8 is IERC20 {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function authorizationState(address, bytes32) external view returns (bool);
    function decimals() external view returns (uint8);
}

/// @notice RecallSettler against the REAL tUSD8 on a fork of Aevum testnet (chain 44005).
///         Run with: forge test --match-path 'test/fork/RecallFork.t.sol' --fork-url aevum --evm-version shanghai
contract RecallForkTest is Test {
    ITUSD8 constant TUSD8 = ITUSD8(0x456569838f1d43009A91ebA4263147Afd7233483);

    RecallSettler settler;
    address merchant;
    uint256 merchantKey;
    address payer;
    uint256 payerKey;

    function setUp() public {
        (merchant, merchantKey) = makeAddrAndKey("merchant");
        (payer, payerKey) = makeAddrAndKey("payer");
        settler = new RecallSettler(IERC20(address(TUSD8)));
        deal(address(TUSD8), payer, 10e6);
    }

    function _invoice(uint256 amount) internal view returns (RecallSettler.Invoice memory) {
        return RecallSettler.Invoice({
            merchant: merchant,
            payer: payer,
            amount: amount,
            invoiceId: keccak256("fork-invoice"),
            validAfter: uint64(block.timestamp - 60),
            validBefore: uint64(block.timestamp + 1 hours),
            recallSecs: 3600,
            memoHash: keccak256("fork-memo")
        });
    }

    function test_realTusd8_fullRecallCycle() public {
        assertEq(block.chainid, 44005, "run with --fork-url aevum");
        assertEq(TUSD8.decimals(), 6);

        RecallSettler.Invoice memory inv = _invoice(250_000);
        bytes32 h = settler.invoiceHash(inv);
        (uint8 mv, bytes32 mr, bytes32 ms) = vm.sign(merchantKey, h);
        Signing.Auth memory a = Signing.Auth({
            from: payer,
            to: address(settler),
            value: inv.amount,
            validAfter: inv.validAfter,
            validBefore: inv.validBefore,
            nonce: h
        });
        (uint8 v, bytes32 r, bytes32 s) = Signing.signReceive(vm, payerKey, TUSD8.DOMAIN_SEPARATOR(), a);

        vm.prank(makeAddr("relayer"));
        settler.payWithAuthorization(inv, abi.encodePacked(mr, ms, mv), payer, v, r, s);
        assertEq(TUSD8.balanceOf(address(settler)), 250_000);
        assertTrue(TUSD8.authorizationState(payer, h));

        vm.prank(payer);
        settler.recall(h);
        assertEq(TUSD8.balanceOf(payer), 10e6);
        assertEq(TUSD8.balanceOf(address(settler)), 0);
    }

    /// Day-0 probe: does the real tUSD8 expose EIP-3009 cancelAuthorization?
    /// Logs the result either way; Recall does not depend on it (the recall window
    /// is the payer exit), but a live cancelAuthorization is a belt-and-braces extra.
    function test_probe_cancelAuthorization() public {
        bytes32 nonce = keccak256("probe-nonce");
        bytes32 typehash = keccak256("CancelAuthorization(address authorizer,bytes32 nonce)");
        bytes32 structHash = keccak256(abi.encode(typehash, payer, nonce));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", TUSD8.DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(payerKey, digest);

        (bool ok, bytes memory ret) = address(TUSD8).call(
            abi.encodeWithSignature("cancelAuthorization(address,bytes32,uint8,bytes32,bytes32)", payer, nonce, v, r, s)
        );
        console.log("cancelAuthorization call ok:", ok);
        if (!ok && ret.length > 0) console.logBytes(ret);
        if (ok) {
            assertTrue(TUSD8.authorizationState(payer, nonce));
            console.log("cancelAuthorization SUPPORTED by real tUSD8");
        } else {
            console.log("cancelAuthorization NOT supported (or rejected) on real tUSD8");
        }
    }
}
