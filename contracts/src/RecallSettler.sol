// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @notice EIP-3009 (USDC-style) signed transfers. tUSD8 on Aevum implements this.
interface IERC3009 {
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
}

/// @title RecallSettler
/// @notice Stablecoin payments with a payer-side recall window ("chargeback for stablecoins").
///
///         Flow:
///         1. The merchant signs an EIP-712 `Invoice` binding merchant, payer, exact amount,
///            a random invoice id, the validity window, the recall window and a memo hash.
///         2. The payer signs an EIP-3009 `ReceiveWithAuthorization` whose nonce is the
///            invoice hash. Anyone (a relayer) submits `payWithAuthorization`; the settler
///            verifies the merchant signature and every bound field, pulls the funds and
///            HOLDS them. Status: HELD.
///         3. During the recall window the payer can unilaterally `recall` the full amount
///            back — no merchant cooperation needed. Status: RECALLED.
///         4. After the window the merchant pulls the funds with `withdraw`. Status: SETTLED.
///
///         This fixes the starter-kit Checkout flaw ("anyone can pay any orderId with any
///         amount"): the amount and payer come only from the merchant-signed invoice, the
///         EIP-3009 nonce is the invoice hash, and there is no `isPaid(orderId)` to trust —
///         receipts are read from contract storage by invoice hash.
///
///         Invariant: the settler's token balance always equals the sum of HELD amounts.
contract RecallSettler is EIP712, ReentrancyGuard, Pausable, Ownable {
    using SafeERC20 for IERC20;

    struct Invoice {
        address merchant;
        address payer;
        uint256 amount;
        bytes32 invoiceId;
        uint64 validAfter;
        uint64 validBefore;
        uint64 recallSecs;
        bytes32 memoHash;
    }

    enum Status {
        None,
        Held,
        Recalled,
        Settled
    }

    struct Record {
        address merchant;
        address payer;
        uint256 amount;
        uint64 paidAt;
        uint64 recallUntil;
        Status status;
    }

    bytes32 public constant INVOICE_TYPEHASH = keccak256(
        "Invoice(address merchant,address payer,uint256 amount,bytes32 invoiceId,uint64 validAfter,uint64 validBefore,uint64 recallSecs,bytes32 memoHash)"
    );
    bytes32 public constant RECALL_TYPEHASH = keccak256("Recall(bytes32 invoiceHash,uint64 deadline)");

    IERC20 public immutable token;

    /// @notice Hard per-invoice amount cap (testnet default: 1 tUSD8 = 1e6).
    uint256 public maxInvoiceAmount = 1e6;
    /// @notice Maximum invoice validity window (validBefore - validAfter).
    uint64 public maxValidity = 7 days;
    /// @notice Maximum recall window a merchant may offer.
    uint64 public maxRecallSecs = 30 days;

    mapping(bytes32 invoiceHash => Record) private _records;

    event InvoicePaid(
        bytes32 indexed invoiceHash,
        bytes32 indexed invoiceId,
        address indexed merchant,
        address payer,
        uint256 amount,
        uint64 recallUntil,
        bytes32 memoHash
    );
    event PaymentRecalled(bytes32 indexed invoiceHash, address indexed payer, uint256 amount);
    event InvoiceSettled(bytes32 indexed invoiceHash, address indexed merchant, uint256 amount);
    event CapsSet(uint256 maxInvoiceAmount, uint64 maxValidity, uint64 maxRecallSecs);

    error ZeroAddress();
    error BadMerchantSig();
    error BadRecallSig();
    error PayerMismatch();
    error AmountOutOfRange();
    error NotYetValid();
    error Expired();
    error ValidityTooLong();
    error RecallTooLong();
    error AlreadySettled(bytes32 invoiceHash);
    error NotHeld(bytes32 invoiceHash);
    error NotPayer();
    error NotMerchant();
    error RecallWindowClosed();
    error RecallWindowOpen();
    error RecallSigExpired();

    constructor(IERC20 token_) EIP712("Recall", "1") Ownable(msg.sender) {
        if (address(token_) == address(0)) revert ZeroAddress();
        token = token_;
    }

    /// @notice The EIP-712 digest of an invoice. This is also the EIP-3009 nonce the payer signs.
    function invoiceHash(Invoice memory inv) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    INVOICE_TYPEHASH,
                    inv.merchant,
                    inv.payer,
                    inv.amount,
                    inv.invoiceId,
                    inv.validAfter,
                    inv.validBefore,
                    inv.recallSecs,
                    inv.memoHash
                )
            )
        );
    }

    /// @notice Pay a merchant-signed invoice with an EIP-3009 authorization signed by `from`.
    /// @dev `merchantSig` is the merchant's EIP-712 signature over `invoiceHash(inv)`
    ///      (EOA or EIP-1271). The payer's authorization must use nonce = invoiceHash and
    ///      `to` = this contract, so it cannot be redirected or reused for another invoice.
    function payWithAuthorization(
        Invoice memory inv,
        bytes memory merchantSig,
        address from,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external nonReentrant whenNotPaused {
        if (inv.merchant == address(0) || inv.payer == address(0)) revert ZeroAddress();
        if (inv.payer != from) revert PayerMismatch();
        if (inv.amount == 0 || inv.amount > maxInvoiceAmount) revert AmountOutOfRange();
        if (block.timestamp <= inv.validAfter) revert NotYetValid();
        if (block.timestamp >= inv.validBefore) revert Expired();
        if (inv.validBefore - inv.validAfter > maxValidity) revert ValidityTooLong();
        if (inv.recallSecs > maxRecallSecs) revert RecallTooLong();

        bytes32 h = invoiceHash(inv);
        if (!SignatureChecker.isValidSignatureNow(inv.merchant, h, merchantSig)) revert BadMerchantSig();
        if (_records[h].status != Status.None) revert AlreadySettled(h);

        uint64 recallUntil = uint64(block.timestamp) + inv.recallSecs;
        _records[h] = Record({
            merchant: inv.merchant,
            payer: from,
            amount: inv.amount,
            paidAt: uint64(block.timestamp),
            recallUntil: recallUntil,
            status: Status.Held
        });
        emit InvoicePaid(h, inv.invoiceId, inv.merchant, from, inv.amount, recallUntil, inv.memoHash);

        // Token call last: burns nonce h at the token level and moves funds into the hold.
        IERC3009(address(token)).receiveWithAuthorization(
            from, address(this), inv.amount, inv.validAfter, inv.validBefore, h, v, r, s
        );
    }

    /// @notice Payer recalls a HELD payment in full during the recall window.
    function recall(bytes32 h) external nonReentrant {
        _recall(h, msg.sender);
    }

    /// @notice Gasless recall: the payer signs an EIP-712 `Recall` intent, anyone relays it.
    /// @dev Replay is impossible: a successful recall flips the status away from Held.
    function recallBySig(bytes32 h, uint64 deadline, bytes memory payerSig) external nonReentrant {
        if (block.timestamp > deadline) revert RecallSigExpired();
        Record storage rec = _records[h];
        if (rec.status != Status.Held) revert NotHeld(h);
        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(RECALL_TYPEHASH, h, deadline)));
        if (!SignatureChecker.isValidSignatureNow(rec.payer, digest, payerSig)) revert BadRecallSig();
        _recall(h, rec.payer);
    }

    /// @notice Merchant pulls a HELD payment after the recall window has closed.
    function withdraw(bytes32 h) external nonReentrant {
        _withdraw(h);
    }

    /// @notice Batch pull for merchants settling many invoices at once.
    function withdrawMany(bytes32[] memory hashes) external nonReentrant {
        for (uint256 i = 0; i < hashes.length; i++) {
            _withdraw(hashes[i]);
        }
    }

    function getRecord(bytes32 h) external view returns (Record memory) {
        return _records[h];
    }

    function statusOf(bytes32 h) external view returns (Status) {
        return _records[h].status;
    }

    // ---------- owner controls (pause blocks payments only; recall/withdraw always work) ----------

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    function setCaps(uint256 maxInvoiceAmount_, uint64 maxValidity_, uint64 maxRecallSecs_) external onlyOwner {
        maxInvoiceAmount = maxInvoiceAmount_;
        maxValidity = maxValidity_;
        maxRecallSecs = maxRecallSecs_;
        emit CapsSet(maxInvoiceAmount_, maxValidity_, maxRecallSecs_);
    }

    // ---------- internals ----------

    function _recall(bytes32 h, address caller) private {
        Record storage rec = _records[h];
        if (rec.status != Status.Held) revert NotHeld(h);
        if (caller != rec.payer) revert NotPayer();
        if (block.timestamp >= rec.recallUntil) revert RecallWindowClosed();
        rec.status = Status.Recalled;
        emit PaymentRecalled(h, rec.payer, rec.amount);
        token.safeTransfer(rec.payer, rec.amount);
    }

    function _withdraw(bytes32 h) private {
        Record storage rec = _records[h];
        if (rec.status != Status.Held) revert NotHeld(h);
        if (msg.sender != rec.merchant) revert NotMerchant();
        if (block.timestamp < rec.recallUntil) revert RecallWindowOpen();
        rec.status = Status.Settled;
        emit InvoiceSettled(h, rec.merchant, rec.amount);
        token.safeTransfer(rec.merchant, rec.amount);
    }
}
