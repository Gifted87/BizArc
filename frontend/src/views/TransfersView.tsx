import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useAccount, useConnect, useSignTypedData } from "wagmi";
import {
  ArrowLeftRight,
  CheckCircle2,
  RefreshCw,
  Repeat,
  ShieldAlert,
  Wallet,
} from "lucide-react";
import { apiRequest } from "../api/httpClient";
import { useTreasury } from "../context/TreasuryContext";
import { useAuth } from "../context/AuthContext";
import {
  Badge,
  Banner,
  Button,
  CopyChip,
  DataTable,
  EmptyState,
  Field,
  Panel,
  Select,
  Tabs,
  TextInput,
  UsdcInput,
  type Column,
} from "../primitives";
import { formatUsdc, isUsdc } from "../money";

type ActiveTab = "transfer" | "swap";
type HistoryFilter = "ALL" | "INTERNAL_TRANSFER" | "TOKEN_SWAP";

interface TransferHistoryRow {
  id: string;
  kind: "INTERNAL_TRANSFER" | "TOKEN_SWAP";
  fromAccountId: string;
  toAccountId?: string;
  fromToken: string;
  toToken: string;
  fromChain?: string;
  toChain?: string;
  amountUsdc: string | number;
  receivedAmount?: string | number;
  status: string;
  txHash?: string;
  memo?: string;
  requiresSignature?: boolean;
  createdAt: string;
}

interface SwapQuote {
  estimatedToAmount?: string | number;
  estimatedOutput?: string | number;
  estimatedOutputUsdc?: string | number;
  outputAmount?: string | number;
  exchangeRate?: string | number;
  rate?: string | number;
  estimatedFeeUsdc?: string | number;
  feeUsdc?: string | number;
  fee?: string | number;
  routeAggregator?: string;
  aggregator?: string;
  route?: string;
  etaSeconds?: number;
}

const SOURCE_CHAINS = [
  { value: "Ethereum", label: "Ethereum" },
  { value: "Base", label: "Base" },
  { value: "Arbitrum", label: "Arbitrum" },
  { value: "Optimism", label: "Optimism" },
  { value: "Polygon", label: "Polygon" },
  { value: "Arc Testnet", label: "Arc Testnet" },
];

const SOURCE_TOKENS = [
  { value: "ETH", label: "ETH" },
  { value: "WETH", label: "WETH" },
  { value: "WBTC", label: "WBTC" },
  { value: "EURC", label: "EURC" },
  { value: "USDT", label: "USDT" },
  { value: "USDC", label: "USDC" },
];

const DEST_TOKENS = [
  { value: "USDC", label: "USDC (Arc Native)" },
  { value: "EURC", label: "EURC (Euro Coin)" },
  { value: "USYC", label: "USYC (Treasury Bill Yield)" },
];

const SLIPPAGE_OPTIONS = [
  { value: "50", label: "0.50% (50 bps)" },
  { value: "100", label: "1.00% (100 bps)" },
  { value: "200", label: "2.00% (200 bps)" },
];

const EIP712_ACTION_AUTH_TYPES = {
  ActionAuthorization: [
    { name: "permissionRequestId", type: "string" },
    { name: "actionType", type: "string" },
    { name: "accountId", type: "string" },
    { name: "amountUsdc", type: "string" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
} as const;

export function TransfersView() {
  const { accounts, company, refreshData } = useTreasury();
  const { demoMode, tenant } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();

  const initialTab: ActiveTab = searchParams.get("tab") === "swap" ? "swap" : "transfer";
  const [activeTab, setActiveTab] = useState<ActiveTab>(initialTab);

  // Wagmi hooks for >$500 EIP-712 Officer signing
  const { address: connectedWallet, isConnected } = useAccount();
  const { connect, connectors, isPending: connectingWallet } = useConnect();
  const { signTypedDataAsync, isPending: signingTypedData } = useSignTypedData();

  // Tab 1: Inter-Account USDC Transfer state
  const [fromAccountId, setFromAccountId] = useState("");
  const [toAccountId, setToAccountId] = useState("");
  const [transferAmount, setTransferAmount] = useState("250.00");
  const [transferMemo, setTransferMemo] = useState("");
  const [adminSignature, setAdminSignature] = useState<string>("");
  const [signedTypedData, setSignedTypedData] = useState<Record<string, any> | null>(null);
  const [signedSnapshotKey, setSignedSnapshotKey] = useState<string>("");
  const [transferBusy, setTransferBusy] = useState(false);
  const [transferFeedback, setTransferFeedback] = useState<{
    tone: "auto" | "danger" | "gate";
    title: string;
    msg: string;
    txHash?: string;
  } | null>(null);

  // Tab 2: Cross-Asset Token Swap state
  const [swapAccountId, setSwapAccountId] = useState("");
  const [fromChain, setFromChain] = useState("Ethereum");
  const [fromToken, setFromToken] = useState("ETH");
  const [toChain] = useState("Arc Testnet");
  const [toToken, setToToken] = useState("USDC");
  const [swapAmount, setSwapAmount] = useState("1.5");
  const [slippageBps, setSlippageBps] = useState("50");
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [swapQuote, setSwapQuote] = useState<SwapQuote | null>(null);
  const [swapExecuting, setSwapExecuting] = useState(false);
  const [swapFeedback, setSwapFeedback] = useState<{
    tone: "auto" | "danger";
    title: string;
    msg: string;
    txHash?: string;
  } | null>(null);

  // Bottom section: Transfer & Swap History
  const [history, setHistory] = useState<TransferHistoryRow[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>("ALL");

  // Sync URL ?tab=
  useEffect(() => {
    const q = searchParams.get("tab");
    if (q === "swap" && activeTab !== "swap") setActiveTab("swap");
    if (q === "transfer" && activeTab !== "transfer") setActiveTab("transfer");
  }, [searchParams, activeTab]);

  // Default account selections
  useEffect(() => {
    if (accounts.length > 0) {
      if (!fromAccountId || !accounts.some((a) => a.accountId === fromAccountId)) {
        setFromAccountId(accounts[0].accountId);
      }
      if (!swapAccountId || !accounts.some((a) => a.accountId === swapAccountId)) {
        setSwapAccountId(accounts[0].accountId);
      }
      if (accounts.length > 1) {
        if (!toAccountId || toAccountId === fromAccountId || !accounts.some((a) => a.accountId === toAccountId)) {
          const second = accounts.find((a) => a.accountId !== (fromAccountId || accounts[0].accountId));
          if (second) setToAccountId(second.accountId);
        }
      } else if (!toAccountId) {
        setToAccountId(accounts[0].accountId);
      }
    }
  }, [accounts, fromAccountId, toAccountId, swapAccountId]);

  const fromAccount = useMemo(
    () => accounts.find((a) => a.accountId === fromAccountId) ?? null,
    [accounts, fromAccountId]
  );
  const toAccount = useMemo(
    () => accounts.find((a) => a.accountId === toAccountId) ?? null,
    [accounts, toAccountId]
  );

  const parsedTransferNum = useMemo(() => {
    const n = parseFloat(transferAmount);
    return Number.isFinite(n) ? n : 0;
  }, [transferAmount]);

  const requiresOfficerSignature = parsedTransferNum > 500;
  const currentTransferKey = `${fromAccountId}|${toAccountId}|${transferAmount}|${transferMemo.trim()}`;
  const hasValidSignature =
    Boolean(adminSignature) && Boolean(signedTypedData) && signedSnapshotKey === currentTransferKey;

  const activeCompanyId = tenant?.companyId || company.companyId || "org_default";

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const res = await apiRequest("/api/transfers/history?limit=50", { method: "GET" });
      if (res.success) {
        const rows = res.transfers ?? res.data?.transfers ?? [];
        setHistory(Array.isArray(rows) ? rows : []);
      } else {
        setHistoryError(res.error || "Failed to load transfer & swap history.");
      }
    } catch (err: any) {
      setHistoryError(err?.message || "Network error loading transfer history.");
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  const handleSignEip712 = async () => {
    setTransferFeedback(null);
    if (!isUsdc(transferAmount) || parsedTransferNum <= 0) {
      setTransferFeedback({
        tone: "danger",
        title: "Invalid Amount",
        msg: "Enter a valid USDC amount (up to 6 decimal places) before signing.",
      });
      return;
    }
    if (!isConnected) {
      setTransferFeedback({
        tone: "gate",
        title: "Connect Officer Wallet",
        msg: "Connect your institutional CFO/Officer wallet first to produce an EIP-712 signature.",
      });
      return;
    }

    try {
      const nonce = BigInt(Date.now());
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
      const permissionRequestId = `TRANSFER_${fromAccountId}_${toAccountId}_${nonce.toString()}`;
      const domain = {
        name: "BizArc Authorization Gate",
        version: "1",
        chainId: 5042002,
        verifyingContract: "0x0000000000000000000000000000000000000000" as `0x${string}`,
      };
      const message = {
        permissionRequestId,
        actionType: "INTER_ACCOUNT_TRANSFER",
        accountId: fromAccountId,
        amountUsdc: transferAmount,
        nonce,
        deadline,
      };
      const sig = await signTypedDataAsync({
        domain,
        types: EIP712_ACTION_AUTH_TYPES,
        primaryType: "ActionAuthorization",
        message,
      });
      setAdminSignature(sig);
      setSignedTypedData({
        domain,
        types: EIP712_ACTION_AUTH_TYPES,
        primaryType: "ActionAuthorization",
        message: {
          permissionRequestId,
          actionType: "INTER_ACCOUNT_TRANSFER",
          accountId: fromAccountId,
          amountUsdc: transferAmount,
          nonce: nonce.toString(),
          deadline: deadline.toString(),
        },
      });
      setSignedSnapshotKey(currentTransferKey);
      setTransferFeedback({
        tone: "auto",
        title: "EIP-712 Officer Signature Verified",
        msg: `Signed by ${connectedWallet}. You may now submit the transfer.`,
      });
    } catch (err: any) {
      setTransferFeedback({
        tone: "danger",
        title: "EIP-712 Signing Cancelled or Failed",
        msg: err?.shortMessage || err?.message || "Wallet rejected typed-data signature.",
      });
    }
  };

  const handleSubmitTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    setTransferFeedback(null);

    if (!fromAccountId || !toAccountId) {
      setTransferFeedback({
        tone: "danger",
        title: "Accounts Required",
        msg: "Select both source and destination operating accounts.",
      });
      return;
    }
    if (fromAccountId === toAccountId) {
      setTransferFeedback({
        tone: "danger",
        title: "Invalid Route",
        msg: "Source and destination accounts must be different.",
      });
      return;
    }
    if (!isUsdc(transferAmount) || parsedTransferNum <= 0) {
      setTransferFeedback({
        tone: "danger",
        title: "Invalid USDC Amount",
        msg: "Enter a valid positive USDC amount (max 6 decimal places).",
      });
      return;
    }
    if (requiresOfficerSignature && !hasValidSignature) {
      setTransferFeedback({
        tone: "gate",
        title: "Officer EIP-712 Signature Required",
        msg: "Transfers above $500.00 USDC require signing the EIP-712 ActionAuthorization payload before submission.",
      });
      return;
    }

    setTransferBusy(true);
    try {
      const res = await apiRequest("/api/accounts/transfer", {
        method: "POST",
        body: JSON.stringify({
          fromAccountId,
          toAccountId,
          amountUsdc: transferAmount,
          memo: transferMemo.trim() || "Inter-account USDC transfer",
          ...(requiresOfficerSignature && hasValidSignature
            ? { adminSignature, typedData: signedTypedData }
            : {}),
        }),
      });

      if (!res.success) {
        setTransferFeedback({
          tone: "danger",
          title: "Transfer Rejected",
          msg: res.error || "Could not complete inter-account transfer.",
        });
      } else {
        const data = res.data ?? res;
        setTransferFeedback({
          tone: "auto",
          title: "Inter-Account Transfer Settled",
          msg: `Moved ${formatUsdc(transferAmount, { symbol: true })} USDC from ${fromAccount?.name || fromAccountId} to ${toAccount?.name || toAccountId}.`,
          txHash: data.txHash,
        });
        setAdminSignature("");
        setSignedTypedData(null);
        setSignedSnapshotKey("");
        await refreshData();
        await loadHistory();
      }
    } catch (err: any) {
      setTransferFeedback({
        tone: "danger",
        title: "Network Error",
        msg: err?.message || "Failed to execute inter-account transfer.",
      });
    } finally {
      setTransferBusy(false);
    }
  };

  const handleGetSwapQuote = async () => {
    setSwapFeedback(null);
    setSwapQuote(null);
    const num = Number(swapAmount);
    if (!Number.isFinite(num) || num <= 0) {
      setSwapFeedback({
        tone: "danger",
        title: "Invalid Amount",
        msg: "Enter a valid positive swap amount.",
      });
      return;
    }
    setQuoteLoading(true);
    try {
      const res = await apiRequest("/api/swaps/estimate", {
        method: "POST",
        body: JSON.stringify({
          fromChain,
          fromToken,
          toChain,
          toToken,
          amount: String(swapAmount),
        }),
      });
      if (!res.success) {
        setSwapFeedback({
          tone: "danger",
          title: "Quote Unavailable",
          msg: res.error || "Failed to retrieve swap quote.",
        });
      } else {
        setSwapQuote(res.estimate ?? res.quote ?? res.data ?? res);
      }
    } catch (err: any) {
      setSwapFeedback({
        tone: "danger",
        title: "Network Error",
        msg: err?.message || "Unable to fetch swap estimate.",
      });
    } finally {
      setQuoteLoading(false);
    }
  };

  const handleExecuteSwap = async (e: React.FormEvent) => {
    e.preventDefault();
    setSwapFeedback(null);
    const num = Number(swapAmount);
    if (!Number.isFinite(num) || num <= 0) {
      setSwapFeedback({
        tone: "danger",
        title: "Invalid Amount",
        msg: "Enter a valid positive swap amount.",
      });
      return;
    }
    const targetSwapAccountId = swapAccountId || accounts[0]?.accountId || "";
    if (!targetSwapAccountId) {
      setSwapFeedback({
        tone: "danger",
        title: "Account Required",
        msg: "Select a target treasury account before executing a swap.",
      });
      return;
    }
    setSwapExecuting(true);
    try {
      const res = await apiRequest("/api/swaps/execute", {
        method: "POST",
        body: JSON.stringify({
          accountId: targetSwapAccountId,
          fromChain,
          fromToken,
          toChain,
          toToken,
          amount: String(swapAmount),
          slippage: Number(slippageBps) / 10000,
          slippageBps: Number(slippageBps),
        }),
      });
      if (!res.success) {
        setSwapFeedback({
          tone: "danger",
          title: "Swap Execution Failed",
          msg: res.error || "Cross-asset swap could not be executed.",
        });
      } else {
        const data = res.data ?? res;
        setSwapFeedback({
          tone: "auto",
          title: "Swap Executed",
          msg: `Swapped ${swapAmount} ${fromToken} (${fromChain}) → ${toToken} (${toChain}) for account ${targetSwapAccountId}.`,
          txHash: data.sourceTxHash ?? data.destinationTxHash ?? data.txHash,
        });
        await refreshData();
        await loadHistory();
      }
    } catch (err: any) {
      setSwapFeedback({
        tone: "danger",
        title: "Network Error",
        msg: err?.message || "Failed to execute swap.",
      });
    } finally {
      setSwapExecuting(false);
    }
  };

  const filteredHistory = useMemo(() => {
    if (historyFilter === "ALL") return history;
    return history.filter((row) => row.kind === historyFilter);
  }, [history, historyFilter]);

  const historyColumns: Column<TransferHistoryRow>[] = [
    {
      key: "kind",
      header: "Type",
      render: (r) =>
        r.kind === "TOKEN_SWAP" ? (
          <Badge tone="invested">Token Swap</Badge>
        ) : (
          <Badge tone="liquid">Internal Transfer</Badge>
        ),
    },
    {
      key: "route",
      header: "Route & Memo",
      render: (r) => (
        <div>
          <strong>
            {r.kind === "TOKEN_SWAP"
              ? `${r.fromToken} (${r.fromChain || "EVM"}) → ${r.toToken} (${r.toChain || "Arc"})`
              : `${r.fromAccountId} → ${r.toAccountId || "—"}`}
          </strong>
          {r.memo && (
            <div className="bz-faint" style={{ fontSize: "0.78rem" }}>
              {r.memo}
            </div>
          )}
        </div>
      ),
    },
    {
      key: "amount",
      header: "Amount",
      align: "r",
      render: (r) => (
        <div style={{ textAlign: "right" }}>
          <span className="bz-fig" style={{ fontWeight: 600 }}>
            {formatUsdc(String(r.amountUsdc ?? "0.00"), { symbol: true })}
          </span>
          {r.receivedAmount !== undefined && r.receivedAmount !== null && (
            <div className="bz-faint" style={{ fontSize: "0.76rem" }}>
              Rec: {String(r.receivedAmount)} {r.toToken}
            </div>
          )}
        </div>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (r) => {
        const upper = String(r.status || "COMPLETED").toUpperCase();
        const tone =
          upper === "COMPLETED" || upper === "SETTLED" || upper === "EXECUTED"
            ? "auto"
            : upper === "FAILED" || upper === "REJECTED"
            ? "danger"
            : "gate";
        return (
          <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
            <Badge tone={tone}>{upper}</Badge>
            {r.requiresSignature && <Badge tone="gate" hollow>EIP-712</Badge>}
          </div>
        );
      },
    },
    {
      key: "tx",
      header: "Tx Hash",
      render: (r) =>
        r.txHash ? <CopyChip value={r.txHash} label="transaction hash" /> : <span className="bz-faint">—</span>,
    },
    {
      key: "time",
      header: "Timestamp",
      render: (r) => (
        <span className="bz-muted" style={{ fontSize: "0.82rem" }}>
          {r.createdAt ? new Date(r.createdAt).toLocaleString() : "—"}
        </span>
      ),
    },
  ];

  const accountSelectOptions =
    accounts.length > 0
      ? accounts.map((a) => ({
          value: a.accountId,
          label: `${a.name} — Liquid ${formatUsdc(a.liquidUsdc, { symbol: true })} (Floor ${formatUsdc(a.protectedReserveUsdc, { symbol: true })})`,
        }))
      : [{ value: "", label: "No operating accounts available" }];

  const estimatedSwapOut =
    swapQuote?.estimatedToAmount ??
    swapQuote?.estimatedOutputUsdc ??
    swapQuote?.estimatedOutput ??
    swapQuote?.outputAmount ??
    null;

  return (
    <div style={{ display: "grid", gap: 24 }}>
      {/* Header */}
      <header
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          flexWrap: "wrap",
          gap: 16,
        }}
      >
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 4 }}>
            <h2 style={{ font: "600 var(--fs-4)/1.1 var(--font-figure)", margin: 0 }}>
              Transfers &amp; Cross-Asset Swaps
            </h2>
            <Badge tone="liquid">Arc L1 · 5042002</Badge>
            {demoMode && <Badge tone="gate">Demo Mode</Badge>}
          </div>
          <p className="bz-muted" style={{ margin: 0, maxWidth: "72ch" }}>
            Move USDC between departmental operating accounts with EIP-712 CFO signing enforcement above $500, or convert cross-chain assets into Arc USDC, EURC, or USYC.
          </p>
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          {isConnected && connectedWallet ? (
            <div
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 8,
                padding: "6px 12px",
                borderRadius: "var(--r-ctl)",
                background: "var(--auto-bg)",
                border: "1px solid var(--rule)",
                color: "var(--auto)",
                fontSize: "0.82rem",
                fontWeight: 600,
              }}
            >
              <Wallet size={14} />
              <span>Officer Wallet: {connectedWallet.slice(0, 6)}…{connectedWallet.slice(-4)}</span>
            </div>
          ) : (
            <Button
              variant="secondary"
              loading={connectingWallet}
              onClick={() => {
                if (connectors.length > 0) {
                  connect({ connector: connectors[0] });
                }
              }}
              disabled={connectors.length === 0}
            >
              <Wallet size={14} style={{ marginRight: 6 }} />
              Connect Officer Wallet
            </Button>
          )}
        </div>
      </header>

      {/* Main Mode Tabs */}
      <Tabs
        value={activeTab}
        onChange={(v) => {
          setActiveTab(v);
          setSearchParams({ tab: v });
        }}
        tabs={[
          { id: "transfer", label: "Inter-Account USDC Transfer" },
          { id: "swap", label: "Cross-Asset Token Swap" },
        ]}
      />

      {/* TAB 1: Inter-Account USDC Transfer */}
      {activeTab === "transfer" && (
        <Panel
          title={
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <ArrowLeftRight size={16} />
              Inter-Account USDC Transfer
            </span>
          }
          actions={
            requiresOfficerSignature ? (
              <Badge tone="gate">EIP-712 Officer Gate (&gt;$500)</Badge>
            ) : (
              <Badge tone="auto">Autonomous Tier (&le;$500)</Badge>
            )
          }
        >
          <form onSubmit={handleSubmitTransfer} style={{ display: "grid", gap: 18 }}>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
                gap: 16,
              }}
            >
              {/* From Account */}
              <div
                style={{
                  padding: 14,
                  borderRadius: "var(--r-panel)",
                  background: "var(--sunken)",
                  border: "1px solid var(--rule)",
                  display: "grid",
                  gap: 10,
                }}
              >
                <Field label="From Account (Source)">
                  {(id) => (
                    <Select
                      id={id}
                      value={fromAccountId}
                      onChange={(v) => {
                        setFromAccountId(v);
                        setAdminSignature("");
                        setSignedTypedData(null);
                      }}
                      options={accountSelectOptions}
                    />
                  )}
                </Field>
                {fromAccount && (
                  <dl className="bz-kv" style={{ fontSize: "0.84rem" }}>
                    <dt>Liquid Balance (B_L)</dt>
                    <dd className="bz-fig" style={{ color: "var(--liquid)", fontWeight: 600 }}>
                      {formatUsdc(fromAccount.liquidUsdc, { symbol: true })}
                    </dd>
                    <dt>Protected Floor / Reserve</dt>
                    <dd className="bz-fig">{formatUsdc(fromAccount.protectedReserveUsdc, { symbol: true })}</dd>
                    <dt>Free Capital</dt>
                    <dd className="bz-fig">{formatUsdc(fromAccount.freeCapitalUsdc, { symbol: true })}</dd>
                  </dl>
                )}
              </div>

              {/* To Account */}
              <div
                style={{
                  padding: 14,
                  borderRadius: "var(--r-panel)",
                  background: "var(--sunken)",
                  border: "1px solid var(--rule)",
                  display: "grid",
                  gap: 10,
                }}
              >
                <Field label="To Account (Destination)">
                  {(id) => (
                    <Select
                      id={id}
                      value={toAccountId}
                      onChange={(v) => {
                        setToAccountId(v);
                        setAdminSignature("");
                        setSignedTypedData(null);
                      }}
                      options={accountSelectOptions}
                    />
                  )}
                </Field>
                {toAccount && (
                  <dl className="bz-kv" style={{ fontSize: "0.84rem" }}>
                    <dt>Liquid Balance (B_L)</dt>
                    <dd className="bz-fig" style={{ color: "var(--liquid)", fontWeight: 600 }}>
                      {formatUsdc(toAccount.liquidUsdc, { symbol: true })}
                    </dd>
                    <dt>Protected Floor / Reserve</dt>
                    <dd className="bz-fig">{formatUsdc(toAccount.protectedReserveUsdc, { symbol: true })}</dd>
                    <dt>Free Capital</dt>
                    <dd className="bz-fig">{formatUsdc(toAccount.freeCapitalUsdc, { symbol: true })}</dd>
                  </dl>
                )}
              </div>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "minmax(220px, 280px) 1fr",
                gap: 14,
              }}
            >
              <Field
                label="Transfer Amount (USDC)"
                hint="Amounts above $500.00 USDC trigger the EIP-712 Officer Governance Gate."
              >
                {(id, d) => (
                  <UsdcInput
                    id={id}
                    describedBy={d}
                    value={transferAmount}
                    onChange={(v) => {
                      setTransferAmount(v);
                      setAdminSignature("");
                      setSignedTypedData(null);
                    }}
                  />
                )}
              </Field>

              <Field label="Transfer Memo / Audit Justification">
                {(id) => (
                  <TextInput
                    id={id}
                    placeholder="e.g. Q4 Cloud Infrastructure liquidity top-up"
                    value={transferMemo}
                    onChange={(e) => setTransferMemo(e.target.value)}
                  />
                )}
              </Field>
            </div>

            {/* >$500 EIP-712 Officer Governance Gate */}
            {requiresOfficerSignature && (
              <div
                style={{
                  padding: 16,
                  borderRadius: "var(--r-panel)",
                  background: "var(--gate-bg)",
                  border: "1px solid var(--gate)",
                  display: "grid",
                  gap: 12,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, color: "var(--gate)", fontWeight: 600 }}>
                    <ShieldAlert size={18} />
                    <span>Governance Gate: EIP-712 CFO / Officer Signature Required (&gt;$500 USDC)</span>
                  </div>
                  {hasValidSignature ? (
                    <Badge tone="auto">
                      <CheckCircle2 size={12} style={{ marginRight: 4, verticalAlign: "middle" }} />
                      Signed
                    </Badge>
                  ) : (
                    <Badge tone="gate">Signature Pending</Badge>
                  )}
                </div>

                <p style={{ margin: 0, fontSize: "0.86rem", color: "var(--ink-2)" }}>
                  Per institutional treasury policy, inter-account transfers above <strong>$500.00 USDC</strong> must be cryptographically authorized via EIP-712 typed data (<code>ActionAuthorization</code>) on Arc Testnet (<code>chainId: 5042002</code>).
                </p>

                <div
                  style={{
                    padding: 10,
                    borderRadius: "var(--r-ctl)",
                    background: "var(--surface)",
                    border: "1px solid var(--rule)",
                    fontFamily: "var(--font-hash)",
                    fontSize: "0.78rem",
                    color: "var(--ink-2)",
                    display: "grid",
                    gap: 4,
                  }}
                >
                  <div>Domain: BizArc Authorization Gate · v1 · chainId 5042002</div>
                  <div>PrimaryType: ActionAuthorization · ActionType: INTER_ACCOUNT_TRANSFER</div>
                  <div>
                    Payload: {fromAccountId || "—"} → {toAccountId || "—"} · {transferAmount || "0"} USDC · Company: {activeCompanyId}
                  </div>
                </div>

                <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                  {!isConnected ? (
                    <Button
                      type="button"
                      variant="secondary"
                      loading={connectingWallet}
                      onClick={() => {
                        if (connectors.length > 0) connect({ connector: connectors[0] });
                      }}
                      disabled={connectors.length === 0}
                    >
                      <Wallet size={14} style={{ marginRight: 6 }} />
                      Connect Wallet to Sign EIP-712
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="secondary"
                      loading={signingTypedData}
                      onClick={handleSignEip712}
                    >
                      {hasValidSignature ? "Re-Sign EIP-712 Payload" : "Sign EIP-712 Authorization"}
                    </Button>
                  )}

                  {hasValidSignature && (
                    <CopyChip value={adminSignature} label="EIP-712 signature" />
                  )}
                </div>
              </div>
            )}

            {transferFeedback && (
              <Banner tone={transferFeedback.tone} title={transferFeedback.title}>
                <div style={{ display: "grid", gap: 6 }}>
                  <span>{transferFeedback.msg}</span>
                  {transferFeedback.txHash && (
                    <CopyChip value={transferFeedback.txHash} label="transfer tx hash" />
                  )}
                </div>
              </Banner>
            )}

            <div style={{ display: "flex", gap: 10 }}>
              <Button
                type="submit"
                loading={transferBusy}
                disabled={requiresOfficerSignature && !hasValidSignature}
              >
                {requiresOfficerSignature
                  ? "Submit Signed Inter-Account Transfer"
                  : "Execute Inter-Account Transfer"}
              </Button>
            </div>
          </form>
        </Panel>
      )}

      {/* TAB 2: Cross-Asset Token Swap */}
      {activeTab === "swap" && (
        <Panel
          title={
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <Repeat size={16} />
              Cross-Asset Token Swap
            </span>
          }
          actions={<Badge tone="invested">Arc Settlement</Badge>}
        >
          <form onSubmit={handleExecuteSwap} style={{ display: "grid", gap: 18 }}>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
                gap: 14,
              }}
            >
              <Field label="Target Treasury Account">
                {(id) => (
                  <Select
                    id={id}
                    value={swapAccountId}
                    onChange={setSwapAccountId}
                    options={accountSelectOptions}
                  />
                )}
              </Field>

              <Field label="Source Chain">
                {(id) => (
                  <Select
                    id={id}
                    value={fromChain}
                    onChange={(v) => {
                      setFromChain(v);
                      setSwapQuote(null);
                    }}
                    options={SOURCE_CHAINS}
                  />
                )}
              </Field>

              <Field label="Source Token">
                {(id) => (
                  <Select
                    id={id}
                    value={fromToken}
                    onChange={(v) => {
                      setFromToken(v);
                      setSwapQuote(null);
                    }}
                    options={SOURCE_TOKENS}
                  />
                )}
              </Field>

              <Field label="Destination Chain">
                {(id) => <TextInput id={id} value={toChain} readOnly />}
              </Field>

              <Field label="Destination Token">
                {(id) => (
                  <Select
                    id={id}
                    value={toToken}
                    onChange={(v) => {
                      setToToken(v);
                      setSwapQuote(null);
                    }}
                    options={DEST_TOKENS}
                  />
                )}
              </Field>

              <Field label="Amount">
                {(id) => (
                  <TextInput
                    id={id}
                    inputMode="decimal"
                    value={swapAmount}
                    onChange={(e) => {
                      setSwapAmount(e.target.value);
                      setSwapQuote(null);
                    }}
                  />
                )}
              </Field>

              <Field label="Max Slippage Tolerance">
                {(id) => (
                  <Select
                    id={id}
                    value={slippageBps}
                    onChange={setSlippageBps}
                    options={SLIPPAGE_OPTIONS}
                  />
                )}
              </Field>
            </div>

            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <Button type="button" variant="secondary" loading={quoteLoading} onClick={handleGetSwapQuote}>
                Get Live Quote
              </Button>
              <Button type="submit" loading={swapExecuting}>
                Execute Swap
              </Button>
            </div>

            {swapQuote && (
              <div
                style={{
                  padding: 16,
                  borderRadius: "var(--r-panel)",
                  background: "var(--sunken)",
                  border: "1px solid var(--rule)",
                  maxWidth: 680,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                  <strong>Live Aggregator Quote</strong>
                  <Badge tone="auto">{swapQuote.routeAggregator || swapQuote.aggregator || swapQuote.route || "Arc Liquidity Router"}</Badge>
                </div>
                <dl className="bz-kv">
                  <dt>Estimated Output</dt>
                  <dd className="bz-fig" style={{ color: "var(--auto)", fontWeight: 600 }}>
                    {estimatedSwapOut !== null ? `${estimatedSwapOut} ${toToken}` : "—"}
                  </dd>
                  <dt>Exchange Rate</dt>
                  <dd>{String(swapQuote.exchangeRate ?? swapQuote.rate ?? "Market spot")}</dd>
                  <dt>Estimated Fee</dt>
                  <dd>{String(swapQuote.estimatedFeeUsdc ?? swapQuote.feeUsdc ?? swapQuote.fee ?? "0.00")} USDC</dd>
                  <dt>Slippage Guard</dt>
                  <dd>{(Number(slippageBps) / 100).toFixed(2)}% ({slippageBps} bps)</dd>
                  {swapQuote.etaSeconds !== undefined && (
                    <>
                      <dt>Estimated Settlement</dt>
                      <dd>~{swapQuote.etaSeconds}s</dd>
                    </>
                  )}
                </dl>
              </div>
            )}

            {swapFeedback && (
              <Banner tone={swapFeedback.tone} title={swapFeedback.title}>
                <div style={{ display: "grid", gap: 6 }}>
                  <span>{swapFeedback.msg}</span>
                  {swapFeedback.txHash && (
                    <CopyChip value={swapFeedback.txHash} label="swap tx hash" />
                  )}
                </div>
              </Banner>
            )}
          </form>
        </Panel>
      )}

      {/* Bottom Section: Live Transfer & Swap History Table */}
      <Panel
        title="Live Transfer & Swap History"
        actions={
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <div style={{ display: "inline-flex", gap: 4 }}>
              {(
                [
                  { id: "ALL", label: "All" },
                  { id: "INTERNAL_TRANSFER", label: "Transfers" },
                  { id: "TOKEN_SWAP", label: "Swaps" },
                ] as const
              ).map((f) => (
                <Button
                  key={f.id}
                  variant={historyFilter === f.id ? "primary" : "quiet"}
                  style={{ padding: "4px 10px", fontSize: "0.8rem" }}
                  onClick={() => setHistoryFilter(f.id)}
                >
                  {f.label}
                </Button>
              ))}
            </div>
            <Button variant="secondary" loading={historyLoading} onClick={loadHistory}>
              <RefreshCw size={14} style={{ marginRight: 6 }} />
              Refresh
            </Button>
          </div>
        }
      >
        {historyError && (
          <div style={{ marginBottom: 12 }}>
            <Banner tone="gate" title="History Sync Notice">
              {historyError}
            </Banner>
          </div>
        )}

        <DataTable
          columns={historyColumns}
          rows={filteredHistory}
          rowKey={(r) => r.id}
          empty={
            <EmptyState title="No transfers or swaps recorded yet">
              Execute an inter-account USDC transfer or cross-asset swap above to populate the live treasury history ledger.
            </EmptyState>
          }
        />
      </Panel>
    </div>
  );
}
