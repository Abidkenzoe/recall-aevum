// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {RecallSettler} from "../src/RecallSettler.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";

/// @notice Deploys RecallSettler.
///   - Aevum testnet (44005) and `make fork` (440050): uses the real tUSD8.
///   - `make anvil` (31337) only: deploys MockUSD8 first and mints 1,000 to the deployer.
///   - Anywhere else it stops, rather than deploy against a token anyone can mint.
///   The deployer becomes the owner (pause + caps). Pause blocks new payments only;
///   recall and withdraw always work, so the owner cannot trap HELD funds.
///
///   Gas preview (no broadcast, simulates against a fork of Aevum):
///     forge script script/DeployRecall.s.sol --fork-url https://rpc-test.qday.info
///   Local fork deploy (throwaway sender, see `make deploy-fork`):
///     make deploy-fork-recall
///   Aevum testnet (needs ACCOUNT=<keystore name>, see README):
///     make deploy-aevum-recall ACCOUNT=aevum-deployer
contract DeployRecall is Script {
    address constant AEVUM_TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;
    uint256 constant ANVIL_CHAIN = 31337;

    function run() external returns (RecallSettler settler, address token) {
        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();

        if (AEVUM_TUSD8.code.length > 0) {
            token = AEVUM_TUSD8;
        } else {
            require(block.chainid == ANVIL_CHAIN, "tUSD8 not found on this chain. Check the RPC (Aevum testnet is 44005).");
            MockUSD8 mock = new MockUSD8();
            mock.mint(deployer, 1_000e6);
            token = address(mock);
        }
        settler = new RecallSettler(IERC20(token));
        vm.stopBroadcast();

        console.log("chainId       ", block.chainid);
        console.log("token         ", token);
        console.log("owner         ", deployer);
        console.log("RecallSettler ", address(settler));
    }
}
