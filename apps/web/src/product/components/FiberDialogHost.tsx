import { useEffect, useRef, useState } from "react";

import {
  cancelPassphrase,
  resolveFiberConfirm,
  resolvePassphrase,
  subscribeFiberDialog,
  type FiberConfirmRequest,
  type FiberDialogState,
} from "../lib/fiberDialogs";

const SHANNONS = 100_000_000n;

function formatCkb(shannons: bigint): string {
  const negative = shannons < 0n;
  const abs = negative ? -shannons : shannons;
  const whole = abs / SHANNONS;
  const fraction = (abs % SHANNONS).toString().padStart(8, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""} CKB`;
}

function PassphraseDialog({
  reason,
}: {
  reason: "create" | "unlock";
}) {
  const creating = reason === "create";
  const [passphrase, setPassphrase] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (passphrase.length === 0) {
      setError("Enter a passphrase to continue.");
      return;
    }
    if (creating) {
      if (passphrase.length < 8) {
        setError("Use at least 8 characters.");
        return;
      }
      if (passphrase !== confirm) {
        setError("The passphrases do not match.");
        return;
      }
    }
    resolvePassphrase(passphrase);
  };

  return (
    <form className="fiber-dialog-body" onSubmit={submit}>
      <div className="fiber-dialog-icon">
        <span className="fiber-dialog-icon-glyph" aria-hidden="true">
          {creating ? "✳" : "🔒"}
        </span>
      </div>
      <div className="fiber-dialog-heading">
        <span className="eyebrow">
          {creating ? "Fiber channel setup" : "Fiber channel locked"}
        </span>
        <h2 id="fiber-dialog-title">
          {creating ? "Create your channel passphrase" : "Unlock your Fiber channel"}
        </h2>
        <p>
          {creating
            ? "Your Fiber channel keys and payment state are encrypted in this browser. Choose a passphrase to protect them — you'll enter it again when you open or pay from this channel."
            : "Enter the passphrase you created for this browser to unlock your local Fiber channel state and continue."}
        </p>
      </div>

      <label className="fiber-dialog-field">
        <span>{creating ? "New passphrase" : "Channel passphrase"}</span>
        <input
          ref={inputRef}
          type="password"
          value={passphrase}
          onChange={(event) => {
            setPassphrase(event.target.value);
            setError(null);
          }}
          placeholder={creating ? "At least 8 characters" : "Your channel passphrase"}
          autoComplete={creating ? "new-password" : "current-password"}
          aria-label={creating ? "New passphrase" : "Channel passphrase"}
        />
      </label>

      {creating && (
        <label className="fiber-dialog-field">
          <span>Confirm passphrase</span>
          <input
            type="password"
            value={confirm}
            onChange={(event) => {
              setConfirm(event.target.value);
              setError(null);
            }}
            placeholder="Type it again"
            autoComplete="new-password"
            aria-label="Confirm passphrase"
          />
        </label>
      )}

      {creating && (
        <div className="fiber-dialog-note fiber-dialog-note-warn">
          <strong>Keep it safe.</strong> It stays in this browser and is never
          sent to Reune. If you forget it, this browser cannot recover your channel
          keys.
        </div>
      )}

      {error && (
        <p className="pay-error" role="alert">
          {error}
        </p>
      )}

      <div className="fiber-dialog-actions">
        <button
          type="button"
          className="fiber-dialog-btn fiber-dialog-btn-ghost"
          onClick={() => cancelPassphrase()}
        >
          Cancel
        </button>
        <button type="submit" className="fiber-dialog-btn fiber-dialog-btn-primary">
          {creating ? "Create & continue" : "Unlock channel"}
        </button>
      </div>
    </form>
  );
}

function ConfirmDialog({ request }: { request: FiberConfirmRequest }) {
  const confirm = (value: boolean) => resolveFiberConfirm(value);

  if (request.kind === "pay") {
    const maxTotal = request.amount + request.feeBudget;
    return (
      <div className="fiber-dialog-body">
        <div className="fiber-dialog-icon fiber-dialog-icon-pay" aria-hidden="true">
          ₵
        </div>
        <div className="fiber-dialog-heading">
          <span className="eyebrow">Fiber payment</span>
          <h2 id="fiber-dialog-title">Confirm your ticket payment</h2>
          <p>
            This sends a payment from your Fiber channel directly to the Reune
            merchant node. It is not an on-chain wallet transfer.
          </p>
        </div>

        <div className="fiber-dialog-receipt">
          <div className="fiber-dialog-receipt-row">
            <span>Ticket amount</span>
            <strong>{formatCkb(request.amount)}</strong>
          </div>
          <div className="fiber-dialog-receipt-row">
            <span>Max routing fee</span>
            <strong>{formatCkb(request.feeBudget)}</strong>
          </div>
          <div className="fiber-dialog-receipt-row fiber-dialog-receipt-total">
            <span>Max total</span>
            <strong>{formatCkb(maxTotal)}</strong>
          </div>
        </div>

        <div className="fiber-dialog-note">
          Paid from your <strong>channel local balance</strong> (your prepaid
          ticket balance). Any unused fee budget stays in your channel.
        </div>

        <div className="fiber-dialog-actions">
          <button
            type="button"
            className="fiber-dialog-btn fiber-dialog-btn-ghost"
            onClick={() => confirm(false)}
          >
            Cancel
          </button>
          <button
            type="button"
            className="fiber-dialog-btn fiber-dialog-btn-primary"
            onClick={() => confirm(true)}
          >
            Approve payment
          </button>
        </div>
      </div>
    );
  }

  if (request.kind === "open") {
    const channelCapacity = request.fundingAmount + request.remoteFundingAmount;
    return (
      <div className="fiber-dialog-body">
        <div className="fiber-dialog-icon fiber-dialog-icon-open" aria-hidden="true">
          ⇄
        </div>
        <div className="fiber-dialog-heading">
          <span className="eyebrow">Open Fiber channel</span>
          <h2 id="fiber-dialog-title">Fund your ticket balance</h2>
          <p>
            You are about to open a Fiber channel with the hosted LSP. This locks
            CKB from your JoyID wallet into the channel on-chain.
          </p>
        </div>

        <div className="fiber-dialog-receipt">
          <div className="fiber-dialog-receipt-row">
            <span>Your contribution</span>
            <strong>{formatCkb(request.fundingAmount)}</strong>
          </div>
          <div className="fiber-dialog-receipt-row">
            <span>LSP remote contribution</span>
            <strong>{formatCkb(request.remoteFundingAmount)}</strong>
          </div>
          <div className="fiber-dialog-receipt-row">
            <span>Max funding fee</span>
            <strong>{formatCkb(request.maxFundingFee)}</strong>
          </div>
          <div className="fiber-dialog-receipt-row fiber-dialog-receipt-total">
            <span>Channel capacity</span>
            <strong>{formatCkb(channelCapacity)}</strong>
          </div>
        </div>

        <div className="fiber-dialog-note">
          Your contribution leaves your JoyID on-chain balance once. Later ticket
          payments spend from your <strong>channel local balance</strong> without
          another on-chain transaction. You can close the channel to return what
          remains after the closing transaction confirms on CKB.
        </div>

        <div className="fiber-dialog-actions">
          <button
            type="button"
            className="fiber-dialog-btn fiber-dialog-btn-ghost"
            onClick={() => confirm(false)}
          >
            Cancel
          </button>
          <button
            type="button"
            className="fiber-dialog-btn fiber-dialog-btn-primary"
            onClick={() => confirm(true)}
          >
            Approve &amp; sign funding
          </button>
        </div>
      </div>
    );
  }

  const returned = request.localAmount - request.fee;
  return (
    <div className="fiber-dialog-body">
      <div className="fiber-dialog-icon fiber-dialog-icon-close" aria-hidden="true">
        ↩
      </div>
      <div className="fiber-dialog-heading">
        <span className="eyebrow">Close Fiber channel</span>
        <h2 id="fiber-dialog-title">Return your remaining balance?</h2>
        <p>
          This requests a cooperative close with the hosted LSP. Your remaining
          channel balance returns to your JoyID wallet after the closing
          transaction confirms on CKB.
        </p>
      </div>

      <div className="fiber-dialog-receipt">
        <div className="fiber-dialog-receipt-row">
          <span>Your channel balance</span>
          <strong>{formatCkb(request.localAmount)}</strong>
        </div>
        <div className="fiber-dialog-receipt-row">
          <span>Close fee</span>
          <strong>{formatCkb(request.fee)}</strong>
        </div>
        <div className="fiber-dialog-receipt-row">
          <span>Returned to you</span>
          <strong>{formatCkb(returned)}</strong>
        </div>
        <div className="fiber-dialog-receipt-row">
          <span>LSP counterpart balance</span>
          <strong>{formatCkb(request.remoteAmount)}</strong>
        </div>
      </div>

      <div className="fiber-dialog-note fiber-dialog-note-warn">
        Ticket payments already spent from this channel are <strong>not</strong>{" "}
        refunded. Closing also means a new channel will need to be opened before
        your next Fiber purchase.
      </div>

      <div className="fiber-dialog-actions">
        <button
          type="button"
          className="fiber-dialog-btn fiber-dialog-btn-ghost"
          onClick={() => confirm(false)}
        >
          Keep channel open
        </button>
        <button
          type="button"
          className="fiber-dialog-btn fiber-dialog-btn-danger"
          onClick={() => confirm(true)}
        >
          Confirm close
        </button>
      </div>
    </div>
  );
}

export function FiberDialogHost() {
  const [dialog, setDialog] = useState<FiberDialogState | null>(null);

  useEffect(() => subscribeFiberDialog(setDialog), []);

  useEffect(() => {
    if (!dialog) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (dialog.kind === "passphrase") cancelPassphrase();
      else resolveFiberConfirm(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dialog]);

  if (!dialog) return null;

  const cancelBackdrop = () => {
    if (dialog.kind === "passphrase") cancelPassphrase();
    else resolveFiberConfirm(false);
  };

  return (
    <div
      className="fiber-dialog-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) cancelBackdrop();
      }}
    >
      <div
        className="fiber-dialog-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="fiber-dialog-title"
      >
        {dialog.kind === "passphrase" ? (
          <PassphraseDialog reason={dialog.reason} />
        ) : (
          <ConfirmDialog request={dialog.request} />
        )}
      </div>
    </div>
  );
}
