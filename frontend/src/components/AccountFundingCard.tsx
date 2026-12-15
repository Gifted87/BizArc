import React, { useCallback, useEffect, useState } from "react";
import { RefreshCw, ExternalLink, CreditCard, Wallet, Building2, Globe } from "lucide-react";
import {
  getAccountFundingOptions,
  type FundingOptionsResponse,
} from "../api/treasuryPhase1Api";
import { apiRequest } from "../api/httpClient";
import { Badge, Banner, Button, CopyChip, Field, Tabs, UsdcInput } from "../primitives";

export interface AccountFundingCardProps {
  accountId: string;
  accountName: string;
  walletAddress?: string;
  liquidUsdc?: string | number;
  initialFundingOptions?: FundingOptionsResponse | null;
  onRefreshBalance?: () => void | Promise<void>;
  compact?: boolean;
}

export function AccountFundingCard({
  accountId,
  accountName,
  walletAddress,
  liquidUsdc,
  initialFundingOptions,
  onRefreshBalance,
  compact = false,
}: AccountFundingCardProps) {
  const [tab, setTab] = useState<"arc" | "cctp" | "bank" | "card">("arc");
  const [options, setOptions] = useState<any>(initialFundingOptions || null);
  const [loadingOptions, setLoadingOptions] = useState(!initialFundingOptions);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const [cardAmount, setCardAmount] = useState("1000.000000");
  const [cardBusy, setCardBusy] = useState(false);
  const [cardError, setCardError] = useState<string | null>(null);
  const [cardSession, setCardSession] = useState<{
    sessionId?: string;
    checkoutUrl?: string;
    trackingMemo?: string;
  } | null>(null);

  const loadOptions = useCallback(async () => {
    if (!accountId) return;
    setLoadingOptions(true);
    setOptionsError(null);
    try {
      const res = await getAccountFundingOptions(accountId);
      if (res.success) {
        const raw = (res.data as any)?.data ?? res.data ?? res;
        setOptions(raw);
      } else {
        setOptionsError(res.error || "Unable to load deposit instructions for this account.");
      }
    } catch (err: any) {
      setOptionsError(err?.message || "Failed to load account funding options.");
    } finally {
      setLoadingOptions(false);
    }
  }, [accountId]);

  useEffect(() => {
    if (initialFundingOptions) {
      setOptions(initialFundingOptions);
      setLoadingOptions(false);
    } else {
      void loadOptions();
    }
  }, [accountId, initialFundingOptions, loadOptions]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await loadOptions();
      if (onRefreshBalance) {
        await onRefreshBalance();
      }
    } finally {
      setRefreshing(false);
    }
  };

  const handleStartCardOnramp = async () => {
    setCardError(null);
    setCardSession(null);
    const amt = parseFloat(cardAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setCardError("Enter a positive USDC deposit amount.");
      return;
    }
    setCardBusy(true);
    try {
      const res = await apiRequest<any>(
        `/api/accounts/${encodeURIComponent(accountId)}/fund`,
        {
          method: "POST",
          body: JSON.stringify({
            method: "FIAT_CARD_ONRAMP",
            amountUsdc: amt,
          }),
        }
      );
      if (!res.success) {
        setCardError(res.error || "Failed to initiate card on-ramp session.");
        return;
      }
      const payload = (res.data as any)?.data ?? res.data ?? res;
      setCardSession({
        sessionId: payload.sessionId,
        checkoutUrl: payload.checkoutUrl,
        trackingMemo: payload.trackingMemo,
      });
    } catch (err: any) {
      setCardError(err?.message || "Failed to create card funding session.");
    } finally {
      setCardBusy(false);
    }
  };

  const cryptoOpts = options?.cryptoOptions || options?.crypto || {};
  const fiatOpts = options?.fiatOptions || options?.fiat || {};

  const arcNative = cryptoOpts.arcNative || {};
  const cctp = cryptoOpts.crossChainBridge || cryptoOpts.cctp || cryptoOpts.bridge || {};
  const fedwire = fiatOpts.fedwire || {};
  const ach = fiatOpts.ach || {};
  const sepa = fiatOpts.sepa || {};
  const card = fiatOpts.cardOnramp || fiatOpts.card || {};

  const depositAddr =
    options?.accountWalletAddress ||
    options?.walletAddress ||
    arcNative.depositAddress ||
    walletAddress ||
    "";

  const custodyType = options?.walletCustodyType;
  const trackingMemo = fedwire.trackingMemo || ach.trackingMemo || sepa.trackingMemo || "";

  return (
    <div
      style={{
        padding: compact ? 12 : 16,
        borderRadius: "var(--r-panel)",
        border: "1px solid var(--rule)",
        backgroundColor: "var(--surface)",
        display: "grid",
        gap: 12,
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 8,
        }}
      >
        <div style={{ display: "grid", gap: 2 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <strong style={{ fontSize: "0.92rem" }}>
              Funding &amp; Deposit Coordinates — {accountName}
            </strong>
            {custodyType === "CIRCLE_PROGRAMMABLE_WALLET" ? (
              <Badge tone="auto">Circle Custody Wallet</Badge>
            ) : (
              <Badge tone="info">Arc L1 Address</Badge>
            )}
          </div>
          {liquidUsdc !== undefined && (
            <span className="bz-faint" style={{ fontSize: "0.8rem" }}>
              Current Liquid Balance:{" "}
              <strong className="bz-fig" style={{ color: "var(--ink)" }}>
                ${Number(liquidUsdc || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 })} USDC
              </strong>
            </span>
          )}
        </div>
        <Button variant="quiet" onClick={handleRefresh} loading={refreshing}>
          <RefreshCw size={13} style={{ marginRight: 5 }} />
          Refresh Balance
        </Button>
      </div>

      {optionsError && (
        <Banner tone="danger" title="Could Not Load Funding Methods">
          {optionsError}
        </Banner>
      )}

      {loadingOptions ? (
        <div className="bz-faint" style={{ fontSize: "0.84rem", padding: 8 }}>
          Loading real deposit coordinates...
        </div>
      ) : (
        <>
          <Tabs
            value={tab}
            onChange={(v) => setTab(v as any)}
            tabs={[
              { id: "arc", label: "Arc L1 USDC" },
              { id: "cctp", label: "Cross-Chain (CCTP)" },
              { id: "bank", label: "Wire / ACH / SEPA" },
              { id: "card", label: "Card On-Ramp" },
            ]}
          />

          {tab === "arc" && (
            <div style={{ display: "grid", gap: 10 }}>
              <dl className="bz-kv" style={{ fontSize: "0.86rem" }}>
                <dt>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                    <Wallet size={13} /> Deposit Address
                  </span>
                </dt>
                <dd>
                  {depositAddr ? (
                    <CopyChip value={depositAddr} label="Arc L1 address" />
                  ) : (
                    <span className="bz-faint">No wallet address assigned</span>
                  )}
                </dd>
                <dt>Network</dt>
                <dd>
                  {arcNative.chain || "Arc Testnet"} (Chain ID: {arcNative.chainId || 5042002})
                </dd>
                <dt>Asset &amp; Settlement</dt>
                <dd>
                  {arcNative.token || "USDC (Native Gas)"} · {arcNative.settlementSpeed || "Sub-second"}
                </dd>
              </dl>
              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <a
                  href="https://faucet.circle.com"
                  target="_blank"
                  rel="noreferrer"
                  className="bz-btn"
                  data-v="secondary"
                  style={{ display: "inline-flex", alignItems: "center", gap: 6, textDecoration: "none", fontSize: "0.82rem" }}
                >
                  <ExternalLink size={13} />
                  Open Official Circle Arc Testnet Faucet
                </a>
                <span className="bz-faint" style={{ fontSize: "0.78rem" }}>
                  Any inbound USDC transfer to this address is automatically reconciled on confirmation.
                </span>
              </div>
            </div>
          )}

          {tab === "cctp" && (
            <div style={{ display: "grid", gap: 10 }}>
              <Banner tone="info" title="Circle CCTP Native USDC Bridging">
                Send native USDC from supported EVM/Solana chains directly to this account's destination wallet with zero wrapped-token slippage.
              </Banner>
              <dl className="bz-kv" style={{ fontSize: "0.86rem" }}>
                <dt>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                    <Globe size={13} /> Target Address
                  </span>
                </dt>
                <dd>
                  {cctp.targetAddress || depositAddr ? (
                    <CopyChip value={cctp.targetAddress || depositAddr} label="CCTP address" />
                  ) : (
                    <span className="bz-faint">Unavailable</span>
                  )}
                </dd>
                <dt>Supported Chains</dt>
                <dd>
                  {Array.isArray(cctp.supportedChains)
                    ? cctp.supportedChains.join(", ")
                    : "Base, Ethereum, Arbitrum, Optimism, Polygon, Solana"}
                </dd>
                <dt>Settlement</dt>
                <dd>{cctp.settlementSpeed || "1-3 minutes (Circle CCTP)"}</dd>
              </dl>
            </div>
          )}

          {tab === "bank" && (
            <div style={{ display: "grid", gap: 12 }}>
              {trackingMemo && (
                <div style={{ fontSize: "0.84rem", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <strong>Mandatory Account Tracking Memo:</strong>
                  <CopyChip value={trackingMemo} label="tracking memo" />
                </div>
              )}

              {fedwire.available ? (
                <dl className="bz-kv" style={{ fontSize: "0.86rem" }}>
                  <dt>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                      <Building2 size={13} /> Fedwire / ACH
                    </span>
                  </dt>
                  <dd>
                    {fedwire.beneficiaryName} · {fedwire.bankName}
                  </dd>
                  <dt>Routing (ABA)</dt>
                  <dd>
                    <CopyChip value={fedwire.routingNumber} label="ABA routing" />
                  </dd>
                  <dt>Account Number</dt>
                  <dd>
                    <CopyChip value={fedwire.accountNumber} label="wire account" />
                  </dd>
                  <dt>Speed</dt>
                  <dd>{fedwire.settlementSpeed || ach.settlementSpeed}</dd>
                </dl>
              ) : (
                <Banner tone="info" title="Commercial Wire & ACH Banking Not Configured">
                  {fedwire.configurationNotice ||
                    "Configure Circle Mint Fedwire/ACH bank coordinates on the server to receive fiat bank wires directly into this account."}
                </Banner>
              )}

              {sepa.available ? (
                <dl className="bz-kv" style={{ fontSize: "0.86rem" }}>
                  <dt>SEPA IBAN</dt>
                  <dd>
                    <CopyChip value={sepa.iban} label="IBAN" />
                  </dd>
                  <dt>BIC / SWIFT</dt>
                  <dd>{sepa.swiftBic}</dd>
                </dl>
              ) : (
                <span className="bz-faint" style={{ fontSize: "0.78rem" }}>
                  SEPA Euro bank transfers: {sepa.configurationNotice || "Configure CIRCLE_MINT_SEPA_IBAN on the server."}
                </span>
              )}
            </div>
          )}

          {tab === "card" && (
            <div style={{ display: "grid", gap: 12 }}>
              {!card.available && (
                <Banner tone="info" title="Circle Card On-Ramp Requires API Key">
                  Configure <code>CIRCLE_API_KEY</code> on the backend server to issue live Circle Payment Intent card/Apple Pay checkout links.
                </Banner>
              )}
              {cardError && (
                <Banner tone="danger" title="Card Session Error">
                  {cardError}
                </Banner>
              )}
              {cardSession && (
                <Banner tone="auto" title="Funding Session Created">
                  Session ID: <code>{cardSession.sessionId}</code>
                  {cardSession.trackingMemo ? ` · Memo: ${cardSession.trackingMemo}` : ""}
                  {cardSession.checkoutUrl && (
                    <>
                      {" · "}
                      <a href={cardSession.checkoutUrl} target="_blank" rel="noreferrer">
                        Open Checkout
                      </a>
                    </>
                  )}
                </Banner>
              )}
              <div style={{ display: "flex", gap: 10, alignItems: "flex-end", flexWrap: "wrap" }}>
                <div style={{ minWidth: 200, flex: 1 }}>
                  <Field label="Deposit Amount (USDC)">
                    {(id, d) => (
                      <UsdcInput
                        id={id}
                        describedBy={d}
                        value={cardAmount}
                        onChange={setCardAmount}
                      />
                    )}
                  </Field>
                </div>
                <Button
                  variant="secondary"
                  loading={cardBusy}
                  disabled={!card.available}
                  onClick={handleStartCardOnramp}
                >
                  <CreditCard size={14} style={{ marginRight: 6 }} />
                  Create Card Checkout Session
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
