import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowDownToLine,
  ArrowLeftRight,
  Building2,
  CreditCard,
  Droplets,
  ExternalLink,
  Globe,
  RefreshCw,
  Repeat,
  ShieldCheck,
  Sparkles,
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
  Skeleton,
  TextInput,
  UsdcInput,
  type Column,
} from "../primitives";
import { formatUsdc, isUsdc } from "../money";

type RailId =
  | "directArcUsdc"
  | "cctpBridge"
  | "circleMintWireAch"
  | "cardApplePay"
  | "crossAssetSwap"
  | "internalRebalance"
  | "testnetFaucet";

interface FundingSession {
  id: string;
  rail: string;
  accountId: string;
  amountUsdc: string | number;
  status: string;
  reference?: string;
  txHash?: string;
  createdAt: string;
}

interface CctpQuote {
  quoteId: string;
  sourceChain: string;
  destinationChain: string;
  amountUsdc: string | number;
  feeUsdc: string | number;
  estimatedReceiveUsdc: string | number;
  etaSeconds: number;
  bridgeProtocol: string;
  sourceDomain: number;
  destinationDomain: number;
  depositAddress: string;
  expiresAt: string;
}

interface SwapEstimate {
  fromChain?: string;
  fromToken?: string;
  toChain?: string;
  toToken?: string;
  inputAmount?: string | number;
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
  etaSeconds?: number;
}

const RAIL_CARDS: Array<{
  id: RailId;
  title: string;
  subtitle: string;
  badge: string;
  icon: React.ComponentType<{ size?: number }>;
}> = [
  {
    id: "directArcUsdc",
    title: "Send USDC",
    subtitle: "Transfer from a wallet",
    badge: "Fast",
    icon: ArrowDownToLine,
  },
  {
    id: "cctpBridge",
    title: "Transfer from another network",
    subtitle: "Move USDC between networks",
    badge: "USDC transfer",
    icon: Globe,
  },
  {
    id: "circleMintWireAch",
    title: "Bank transfer",
    subtitle: "Send a wire or ACH payment",
    badge: "Wire � ACH",
    icon: Building2,
  },
  {
    id: "cardApplePay",
    title: "Pay by card or Apple Pay",
    subtitle: "Pay by card or Apple Pay",
    badge: "USD · EUR",
    icon: CreditCard,
  },
  {
    id: "crossAssetSwap",
    title: "Convert to USDC",
    subtitle: "Convert supported tokens to USDC",
    badge: "Preview first",
    icon: Repeat,
  },
  {
    id: "internalRebalance",
    title: "Move between accounts",
    subtitle: "Transfer money inside your organization",
    badge: "Instant",
    icon: ArrowLeftRight,
  },
  {
    id: "testnetFaucet",
    title: "Get test USDC",
    subtitle: "For testing only",
    badge: "Test funds",
    icon: Droplets,
  },
];

const CCTP_CHAINS = [
  { value: "Ethereum Sepolia", label: "Ethereum Sepolia" },
  { value: "Base Sepolia", label: "Base Sepolia" },
  { value: "Arbitrum Sepolia", label: "Arbitrum Sepolia" },
  { value: "Optimism Sepolia", label: "Optimism Sepolia" },
  { value: "Polygon Amoy", label: "Polygon Amoy" },
];

const FUNDING_METHOD_LABELS: Record<string, string> = {
  DIRECT_ARC_USDC: "Send USDC",
  CCTP_BRIDGE: "Transfer from another network",
  CIRCLE_MINT_WIRE_ACH: "Bank transfer",
  CARD_APPLE_PAY: "Card or Apple Pay",
  CROSS_ASSET_SWAP: "Convert to USDC",
  INTERNAL_REBALANCE: "Transfer between accounts",
  TESTNET_FAUCET: "Test USDC",
};

const SWAP_SOURCE_CHAINS = [
  { value: "Ethereum", label: "Ethereum" },
  { value: "Base", label: "Base" },
  { value: "Arbitrum", label: "Arbitrum" },
  { value: "Optimism", label: "Optimism" },
  { value: "Polygon", label: "Polygon" },
];

const SWAP_SOURCE_TOKENS = [
  { value: "ETH", label: "ETH (Ether)" },
  { value: "WETH", label: "WETH (Wrapped Ether)" },
  { value: "WBTC", label: "WBTC (Wrapped Bitcoin)" },
  { value: "EURC", label: "EURC (Euro Coin)" },
  { value: "USDT", label: "USDT (Tether USD)" },
];

/**
 * Deterministic visual QR code SVG derived from the deposit address.
 * Renders crisp high-contrast modules in both Light and Dark themes.
 */
function DeterministicAddressQr({ address }: { address: string }) {
  const size = 21;
  const cells = useMemo(() => {
    const grid: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));

    const drawFinder = (ox: number, oy: number) => {
      for (let r = 0; r < 7; r++) {
        for (let c = 0; c < 7; c++) {
          const border = r === 0 || r === 6 || c === 0 || c === 6;
          const center = r >= 2 && r <= 4 && c >= 2 && c <= 4;
          grid[oy + r][ox + c] = border || center;
        }
      }
    };

    drawFinder(0, 0);
    drawFinder(size - 7, 0);
    drawFinder(0, size - 7);

    // Seed bits deterministically from address characters
    let hash = 2166136261;
    const seed = address || "0x0000000000000000000000000000000000000000";
    for (let i = 0; i < seed.length; i++) {
      hash ^= seed.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }

    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const inTopLeft = r < 8 && c < 8;
        const inTopRight = r < 8 && c >= size - 8;
        const inBottomLeft = r >= size - 8 && c < 8;
        if (inTopLeft || inTopRight || inBottomLeft) continue;

        hash ^= (r * 31 + c * 17 + seed.charCodeAt((r + c) % seed.length)) & 0xff;
        hash = Math.imul(hash, 16777619);
        grid[r][c] = ((hash >>> 15) & 1) === 1;
      }
    }
    return grid;
  }, [address]);

  const cellSize = 7;
  const padding = 10;
  const svgDim = size * cellSize + padding * 2;

  return (
    <div
      style={{
        display: "inline-flex",
        flexDirection: "column",
        alignItems: "center",
        padding: 12,
        borderRadius: "var(--r-panel)",
        background: "#ffffff",
        border: "1px solid var(--rule)",
      }}
    >
      <svg
        width={svgDim}
        height={svgDim}
        viewBox={`0 0 ${svgDim} ${svgDim}`}
        role="img"
        aria-label={`QR code for ${address}`}
      >
        <rect width={svgDim} height={svgDim} fill="#ffffff" rx={4} />
        {cells.map((row, r) =>
          row.map((on, c) =>
            on ? (
              <rect
                key={`${r}-${c}`}
                x={padding + c * cellSize}
                y={padding + r * cellSize}
                width={cellSize}
                height={cellSize}
                fill="#14201c"
                rx={1}
              />
            ) : null
          )
        )}
      </svg>
      <span
        style={{
          marginTop: 6,
          fontSize: "0.72rem",
          fontFamily: "var(--font-hash)",
          color: "#44554d",
        }}
      >
        Arc Testnet
      </span>
    </div>
  );
}

export function FundingView() {
  const { accounts, company, refreshData, totalLiquid } = useTreasury();
  const { demoMode, tenant } = useAuth();
  const navigate = useNavigate();

  const [selectedAccountId, setSelectedAccountId] = useState<string>("");
  const [activeRail, setActiveRail] = useState<RailId>("directArcUsdc");

  // Options from GET /api/funding/options
  const [loadingOptions, setLoadingOptions] = useState(false);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [fundingOptions, setFundingOptions] = useState<any>(null);
  const [recentSessions, setRecentSessions] = useState<FundingSession[]>([]);

  // Rail 2: CCTP Bridge state
  const [cctpSourceChain, setCctpSourceChain] = useState("Ethereum Sepolia");
  const [cctpAmount, setCctpAmount] = useState("10000.00");
  const [cctpLoading, setCctpLoading] = useState(false);
  const [cctpQuote, setCctpQuote] = useState<CctpQuote | null>(null);
  const [cctpError, setCctpError] = useState<string | null>(null);

  // Rail 3: Wire reconcile state
  const [wireAmount, setWireAmount] = useState("25000.00");
  const [wireRef, setWireRef] = useState("");
  const [wireBank, setWireBank] = useState("");
  const [wireBusy, setWireBusy] = useState(false);
  const [wireFeedback, setWireFeedback] = useState<{ tone: "auto" | "danger"; msg: string } | null>(null);

  // Rail 4: Card / Apple Pay on-ramp state
  const [cardAmount, setCardAmount] = useState("2500.00");
  const [cardCurrency, setCardCurrency] = useState<"USD" | "EUR">("USD");
  const [cardBusy, setCardBusy] = useState(false);
  const [cardSession, setCardSession] = useState<any>(null);
  const [cardError, setCardError] = useState<string | null>(null);

  // Rail 5: Quick Swap Estimator state
  const [swapChain, setSwapChain] = useState("Ethereum");
  const [swapToken, setSwapToken] = useState("ETH");
  const [swapAmount, setSwapAmount] = useState("2.5");
  const [swapBusy, setSwapBusy] = useState(false);
  const [swapEstimate, setSwapEstimate] = useState<SwapEstimate | null>(null);
  const [swapError, setSwapError] = useState<string | null>(null);

  // Rail 6: Internal Pool Rebalance state
  const [rebalanceFromId, setRebalanceFromId] = useState("");
  const [rebalanceAmount, setRebalanceAmount] = useState("250.00");
  const [rebalanceMemo, setRebalanceMemo] = useState("Treasury liquidity top-up");
  const [rebalanceBusy, setRebalanceBusy] = useState(false);
  const [rebalanceFeedback, setRebalanceFeedback] = useState<{ tone: "auto" | "danger"; msg: string } | null>(null);

  // Rail 7: Testnet Faucet state
  const [faucetAmount, setFaucetAmount] = useState("10000");
  const [faucetBusy, setFaucetBusy] = useState(false);
  const [faucetResult, setFaucetResult] = useState<{
    creditedUsdc: string | number;
    newLiquidUsdc?: string | number;
    txHash?: string;
    message?: string;
  } | null>(null);
  const [faucetError, setFaucetError] = useState<string | null>(null);

  // Sync default selected account
  useEffect(() => {
    if (accounts.length > 0 && !accounts.some((a) => a.accountId === selectedAccountId)) {
      setSelectedAccountId(accounts[0].accountId);
    } else if (accounts.length === 0 && selectedAccountId) {
      setSelectedAccountId("");
    }
  }, [accounts, selectedAccountId]);

  // Sync default rebalance source account (different from target)
  useEffect(() => {
    const other = accounts.find((a) => a.accountId !== selectedAccountId);
    if (other && (!rebalanceFromId || rebalanceFromId === selectedAccountId)) {
      setRebalanceFromId(other.accountId);
    }
  }, [accounts, selectedAccountId, rebalanceFromId]);

  const selectedAccount = useMemo(
    () => accounts.find((a) => a.accountId === selectedAccountId) ?? null,
    [accounts, selectedAccountId]
  );

  const loadFundingOptions = useCallback(async (acctId: string) => {
    if (!acctId) return;
    setLoadingOptions(true);
    setOptionsError(null);
    try {
      const res = await apiRequest(
        `/api/funding/options?accountId=${encodeURIComponent(acctId)}`,
        { method: "GET" }
      );
      if (res.success) {
        const payload = res.data ?? res;
        setFundingOptions(payload);
        const rawSessions = Array.isArray(payload.recentSessions)
          ? payload.recentSessions
          : Array.isArray(res.recentSessions)
          ? res.recentSessions
          : [];
        const normalizedSessions: FundingSession[] = rawSessions.map((s: any) => ({
          id: s.id ?? s.session_id ?? "",
          rail: s.rail ?? s.method ?? "DEPOSIT",
          accountId: s.accountId ?? s.account_id ?? "",
          amountUsdc: s.amountUsdc ?? s.amount_usdc ?? "0.00",
          status: s.status ?? "PENDING",
          reference: s.reference ?? s.tracking_memo ?? undefined,
          txHash: s.txHash ?? s.tx_hash ?? undefined,
          createdAt: s.createdAt ?? s.created_at ?? "",
        }));
        setRecentSessions(normalizedSessions);
      } else {
        setOptionsError(res.error || "Unable to load live funding rail metadata.");
      }
    } catch (err: any) {
      setOptionsError(err?.message || "Failed to fetch funding options.");
    } finally {
      setLoadingOptions(false);
    }
  }, []);

  useEffect(() => {
    if (selectedAccountId) {
      loadFundingOptions(selectedAccountId);
    }
  }, [selectedAccountId, loadFundingOptions]);

  const depositAddress: string =
    fundingOptions?.walletAddress ||
    fundingOptions?.rails?.directArcUsdc?.depositAddress ||
    selectedAccount?.address ||
    "";

  const wireDetails = fundingOptions?.rails?.circleMintWireAch ?? {};
  const activeCompanyId = tenant?.companyId || company.companyId || "ORG";
  const trackingMemo =
    wireDetails.trackingMemo ||
    wireDetails.referenceMemo ||
    wireDetails.memo ||
    `BIZARC-${activeCompanyId.toUpperCase().slice(0, 12)}-${selectedAccountId.toUpperCase()}`;

  const handleGetCctpQuote = async () => {
    setCctpError(null);
    setCctpQuote(null);
    const num = Number(cctpAmount);
    if (!Number.isFinite(num) || num <= 0) {
      setCctpError("Enter a valid positive USDC amount.");
      return;
    }
    setCctpLoading(true);
    try {
      const res = await apiRequest("/api/funding/cctp-quote", {
        method: "POST",
        body: JSON.stringify({
          sourceChain: cctpSourceChain,
          destinationChain: "Arc Testnet",
          amountUsdc: num,
          destinationAccountId: selectedAccountId,
        }),
      });
      if (!res.success) {
        setCctpError(res.error || "Could not prepare transfer details.");
      } else {
        const quote = res.quote ?? res.data?.quote ?? res.data ?? res;
        setCctpQuote(quote);
      }
    } catch (err: any) {
      setCctpError(err?.message || "Could not connect to prepare the transfer.");
    } finally {
      setCctpLoading(false);
    }
  };

  const handleReconcileWire = async (e: React.FormEvent) => {
    e.preventDefault();
    setWireFeedback(null);
    const num = Number(wireAmount);
    if (!Number.isFinite(num) || num <= 0) {
      setWireFeedback({ tone: "danger", msg: "Enter a valid positive wire amount." });
      return;
    }
    setWireBusy(true);
    try {
      const depositReference = wireRef.trim() || `FEDWIRE-${Date.now()}`;
      const res = await apiRequest("/api/funding/fiat/deposit-reconcile", {
        method: "POST",
        body: JSON.stringify({
          accountId: selectedAccountId,
          amountUsdc: num,
          depositReference,
          sourceBank: wireBank.trim() || "Corporate Treasury Bank",
        }),
      });
      if (!res.success) {
        setWireFeedback({ tone: "danger", msg: res.error || "Wire reconciliation failed." });
      } else {
        setWireFeedback({
          tone: "auto",
          msg: `Wire ${depositReference} reconciled for $${num.toLocaleString()} USDC into ${selectedAccount?.name || selectedAccountId}.`,
        });
        setWireRef("");
        await refreshData();
        await loadFundingOptions(selectedAccountId);
      }
    } catch (err: any) {
      setWireFeedback({ tone: "danger", msg: err?.message || "Network error reconciling wire." });
    } finally {
      setWireBusy(false);
    }
  };

  const handleCreateOnramp = async (e: React.FormEvent) => {
    e.preventDefault();
    setCardError(null);
    setCardSession(null);
    const num = Number(cardAmount);
    if (!Number.isFinite(num) || num <= 0) {
      setCardError("Enter a valid positive amount.");
      return;
    }
    setCardBusy(true);
    try {
      const res = await apiRequest("/api/funding/fiat/onramp", {
        method: "POST",
        body: JSON.stringify({
          accountId: selectedAccountId,
          amountUsd: num,
          amountUsdc: num,
          currency: cardCurrency,
        }),
      });
      if (!res.success) {
        setCardError(res.error || "Could not start card checkout.");
      } else {
        setCardSession(res.session ?? res.data ?? res);
        await loadFundingOptions(selectedAccountId);
      }
    } catch (err: any) {
      setCardError(err?.message || "Could not connect to start checkout.");
    } finally {
      setCardBusy(false);
    }
  };

  const handleEstimateSwap = async (e: React.FormEvent) => {
    e.preventDefault();
    setSwapError(null);
    setSwapEstimate(null);
    const num = Number(swapAmount);
    if (!Number.isFinite(num) || num <= 0) {
      setSwapError("Enter a valid positive source token amount.");
      return;
    }
    setSwapBusy(true);
    try {
      const res = await apiRequest("/api/swaps/estimate", {
        method: "POST",
        body: JSON.stringify({
          fromChain: swapChain,
          fromToken: swapToken,
          toChain: "Arc",
          toToken: "USDC",
          amount: String(swapAmount),
        }),
      });
      if (!res.success) {
        setSwapError(res.error || "Unable to estimate swap output.");
      } else {
        setSwapEstimate(res.estimate ?? res.quote ?? res.data ?? res);
      }
    } catch (err: any) {
      setSwapError(err?.message || "Network error estimating swap.");
    } finally {
      setSwapBusy(false);
    }
  };

  const handleInternalRebalance = async (e: React.FormEvent) => {
    e.preventDefault();
    setRebalanceFeedback(null);
    if (!rebalanceFromId || rebalanceFromId === selectedAccountId) {
      setRebalanceFeedback({ tone: "danger", msg: "Select a different source account." });
      return;
    }
    if (!isUsdc(rebalanceAmount) || Number(rebalanceAmount) <= 0) {
      setRebalanceFeedback({ tone: "danger", msg: "Enter a valid USDC amount (up to 6 decimals)." });
      return;
    }
    if (Number(rebalanceAmount) > 500) {
      setRebalanceFeedback({
        tone: "danger",
        msg: "Transfers above $500 require officer approval. Open the transfer review to continue.",
      });
      return;
    }
    setRebalanceBusy(true);
    try {
      const res = await apiRequest("/api/accounts/transfer", {
        method: "POST",
        body: JSON.stringify({
          fromAccountId: rebalanceFromId,
          toAccountId: selectedAccountId,
          amountUsdc: rebalanceAmount,
          memo: rebalanceMemo.trim() || "Internal pool rebalance",
        }),
      });
      if (!res.success) {
        setRebalanceFeedback({ tone: "danger", msg: res.error || "Internal transfer failed." });
      } else {
        setRebalanceFeedback({
          tone: "auto",
          msg: `Transferred ${formatUsdc(rebalanceAmount, { symbol: true })} USDC into ${selectedAccount?.name || selectedAccountId}.`,
        });
        await refreshData();
        await loadFundingOptions(selectedAccountId);
      }
    } catch (err: any) {
      setRebalanceFeedback({ tone: "danger", msg: err?.message || "Network error during transfer." });
    } finally {
      setRebalanceBusy(false);
    }
  };

  const handleFaucetTopUp = async (amountOverride?: number) => {
    setFaucetError(null);
    setFaucetResult(null);
    const num = amountOverride ?? Number(faucetAmount);
    if (!Number.isFinite(num) || num <= 0) {
      setFaucetError("Enter a valid positive USDC amount.");
      return;
    }
    setFaucetBusy(true);
    try {
      const res = await apiRequest("/api/funding/faucet", {
        method: "POST",
        body: JSON.stringify({
          accountId: selectedAccountId,
          amountUsdc: num,
        }),
      });
      if (!res.success) {
        setFaucetError(res.error || "Faucet mint request failed.");
      } else {
        const data = res.data ?? res;
        setFaucetResult({
          creditedUsdc: data.creditedUsdc ?? num,
          newLiquidUsdc: data.newLiquidUsdc,
          txHash: data.txHash,
          message: data.message,
        });
        await refreshData();
        await loadFundingOptions(selectedAccountId);
      }
    } catch (err: any) {
      setFaucetError(err?.message || "Network error calling testnet faucet.");
    } finally {
      setFaucetBusy(false);
    }
  };

  const sessionColumns: Column<FundingSession>[] = [
    {
      key: "rail",
      header: "Method",
      render: (s) => (
        <div>
          <strong>{FUNDING_METHOD_LABELS[(s.rail || "").toUpperCase()] || (s.rail || "Deposit").replace(/_/g, " ")}</strong>
          <div className="bz-faint" style={{ fontSize: "0.78rem" }}>
            {s.accountId}
          </div>
        </div>
      ),
    },
    {
      key: "amount",
      header: "Amount (USDC)",
      align: "r",
      render: (s) => (
        <span className="bz-fig" style={{ fontWeight: 600 }}>
          {formatUsdc(String(s.amountUsdc ?? "0.00"), { symbol: true })}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (s) => {
        const upper = String(s.status || "PENDING").toUpperCase();
        const tone =
          upper === "COMPLETED" || upper === "SETTLED" || upper === "CREDITED"
            ? "auto"
            : upper === "FAILED" || upper === "REJECTED"
            ? "danger"
            : "info";
        return <Badge tone={tone}>{upper}</Badge>;
      },
    },
    {
      key: "ref",
      header: "Reference / Tx Hash",
      render: (s) =>
        s.txHash ? (
          <CopyChip value={s.txHash} label="transaction hash" />
        ) : s.reference ? (
          <CopyChip value={s.reference} label="reference" />
        ) : (
          <span className="bz-faint">—</span>
        ),
    },
    {
      key: "time",
      header: "Timestamp",
      render: (s) => (
        <span className="bz-muted" style={{ fontSize: "0.82rem" }}>
          {s.createdAt ? new Date(s.createdAt).toLocaleString() : "—"}
        </span>
      ),
    },
  ];

  const accountOptions =
    accounts.length > 0
      ? accounts.map((a) => ({
          value: a.accountId,
          label: `${a.name} (${formatUsdc(a.liquidUsdc, { symbol: true })} cash)`,
        }))
      : [{ value: "", label: "No accounts available" }];

  const otherAccountOptions = accounts
    .filter((a) => a.accountId !== selectedAccountId)
    .map((a) => ({
      value: a.accountId,
      label: `${a.name} (${formatUsdc(a.liquidUsdc, { symbol: true })} cash)`,
    }));

  const estimatedOut =
    swapEstimate?.estimatedToAmount ??
    swapEstimate?.estimatedOutputUsdc ??
    swapEstimate?.estimatedOutput ??
    swapEstimate?.outputAmount ??
    null;

  return (
    <div style={{ display: "grid", gap: 24 }}>
      {/* Page Header */}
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
              Add money to an account
            </h2>
              <Badge tone="liquid">Network: Arc Testnet</Badge>
          </div>
          <p className="bz-muted" style={{ margin: 0, maxWidth: "72ch" }}>
              Choose how to add money to your account.
          </p>
        </div>

        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <div
            style={{
              padding: "8px 14px",
              borderRadius: "var(--r-ctl)",
              background: "var(--surface)",
              border: "1px solid var(--rule)",
              display: "flex",
              flexDirection: "column",
            }}
          >
            <span className="bz-faint" style={{ fontSize: "0.72rem", textTransform: "uppercase" }}>
              Total available cash
            </span>
            <span className="bz-fig" style={{ fontSize: "1.1rem", fontWeight: 600, color: "var(--liquid)" }}>
              {formatUsdc(totalLiquid || "0.00", { symbol: true })}
            </span>
          </div>
          <Button
            variant="secondary"
            onClick={() => {
              refreshData();
              if (selectedAccountId) loadFundingOptions(selectedAccountId);
            }}
            loading={loadingOptions}
          >
            <RefreshCw size={14} style={{ marginRight: 6 }} />
            Refresh
          </Button>
        </div>
      </header>

      {/* Target Account Selector Bar */}
      <Panel
        title="Which account are you adding money to?"
        actions={
          selectedAccount && (
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <Badge tone="liquid">Cash: {formatUsdc(selectedAccount.liquidUsdc, { symbol: true })}</Badge>
            </div>
          )
        }
      >
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "minmax(260px, 420px) 1fr",
            gap: 16,
            alignItems: "end",
          }}
        >
          <Field
            label="Account"
            hint="Choose an option below to add money to this account."
          >
            {(id) => (
              <Select
                id={id}
                value={selectedAccountId}
                onChange={(v) => {
                  setSelectedAccountId(v);
                  setCctpQuote(null);
                  setFaucetResult(null);
                  setWireFeedback(null);
                  setRebalanceFeedback(null);
                }}
                options={accountOptions}
              />
            )}
          </Field>

          <div
            style={{
              display: "flex",
              gap: 12,
              flexWrap: "wrap",
              alignItems: "center",
              padding: "10px 14px",
              borderRadius: "var(--r-ctl)",
              background: "var(--sunken)",
              border: "1px solid var(--rule)",
            }}
          >
            <span className="bz-muted" style={{ fontSize: "0.85rem" }}>
              Deposit address:
            </span>
            {loadingOptions ? (
              <Skeleton w={180} h={18} />
            ) : depositAddress ? (
              <CopyChip value={depositAddress} label="Arc deposit address" />
            ) : (
              <span className="bz-faint">Your address will appear after account setup</span>
            )}
          </div>
        </div>
      </Panel>

      {optionsError && (
        <Banner tone="gate" title="Funding setup notice">
          {optionsError} Interactive funding actions remain available.
        </Banner>
      )}

      {/* Funding method selector */}
      <div
        role="tablist"
        aria-label="Ways to add money"
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))",
          gap: 10,
        }}
      >
        {RAIL_CARDS.map((rail) => {
          const Icon = rail.icon;
          const isActive = activeRail === rail.id;
          return (
            <button
              key={rail.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActiveRail(rail.id)}
              style={{
                textAlign: "left",
                padding: "12px 14px",
                borderRadius: "var(--r-panel)",
                border: isActive ? "2px solid var(--liquid)" : "1px solid var(--rule)",
                background: isActive ? "var(--liquid-bg)" : "var(--surface)",
                color: "var(--ink)",
                cursor: "pointer",
                display: "flex",
                flexDirection: "column",
                gap: 6,
                transition: "border-color 0.15s ease, background-color 0.15s ease",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ color: isActive ? "var(--liquid)" : "var(--ink-2)" }}>
                  <Icon size={18} />
                </span>
                <span
                  style={{
                    fontSize: "0.68rem",
                    fontWeight: 600,
                    padding: "2px 6px",
                    borderRadius: 999,
                    background: isActive ? "var(--surface)" : "var(--sunken)",
                    color: isActive ? "var(--liquid)" : "var(--ink-3)",
                  }}
                >
                  {rail.badge}
                </span>
              </div>
              <strong style={{ fontSize: "0.9rem", lineHeight: 1.2 }}>{rail.title}</strong>
              <span className="bz-muted" style={{ fontSize: "0.78rem", lineHeight: 1.25 }}>
                {rail.subtitle}
              </span>
            </button>
          );
        })}
      </div>

      {/* Active Rail Detail Workspace */}
      {activeRail === "directArcUsdc" && (
        <Panel
          title="Send USDC to this account"
          actions={<Badge tone="auto">Fast</Badge>}
        >
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "auto 1fr",
              gap: 24,
              alignItems: "center",
            }}
          >
            <DeterministicAddressQr address={depositAddress} />

            <div style={{ display: "grid", gap: 14 }}>
              <Banner tone="liquid" title="Send USDC to the address below">
                Send USDC on <strong>Arc Testnet</strong>. BizArc detects the deposit and updates this account's balance after it is confirmed.
              </Banner>

              <dl className="bz-kv">
                <dt>Network</dt>
                <dd>{fundingOptions?.network || "Arc Testnet"}</dd>
                <dt>Currency</dt>
                <dd>USDC</dd>
                <dt>Deposit Address</dt>
                <dd>
                  {depositAddress ? (
                    <CopyChip value={depositAddress} label="Arc USDC deposit address" />
                  ) : (
                    <span className="bz-faint">Not yet assigned</span>
                  )}
                </dd>
              </dl>
            </div>
          </div>
        </Panel>
      )}

      {activeRail === "cctpBridge" && (
        <Panel
          title="Transfer USDC from another network"
          actions={<Badge tone="info">USDC transfer</Badge>}
        >
          <div style={{ display: "grid", gap: 18 }}>
            <p className="bz-muted" style={{ margin: 0, maxWidth: "70ch" }}>
              Move USDC from another supported network into this account. Review the estimated fee and arrival time before continuing.
            </p>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                gap: 14,
                maxWidth: 720,
              }}
            >
              <Field label="Current network">
                {(id) => (
                  <Select
                    id={id}
                    value={cctpSourceChain}
                    onChange={setCctpSourceChain}
                    options={CCTP_CHAINS}
                  />
                )}
              </Field>

              <Field label="Amount to transfer (USDC)">
                {(id, d) => (
                  <UsdcInput
                    id={id}
                    describedBy={d}
                    value={cctpAmount}
                    onChange={(v) => setCctpAmount(v)}
                  />
                )}
              </Field>
            </div>

            <div style={{ display: "flex", gap: 10 }}>
              <Button onClick={handleGetCctpQuote} loading={cctpLoading}>
                Preview transfer
              </Button>
            </div>

            {cctpError && (
              <Banner tone="danger" title="Could not preview transfer">
                {cctpError}
              </Banner>
            )}

            {cctpQuote && (
              <div
                style={{
                  padding: 16,
                  borderRadius: "var(--r-panel)",
                  background: "var(--sunken)",
                  border: "1px solid var(--rule)",
                  display: "grid",
                  gap: 12,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                  <strong>Transfer details</strong>
                </div>

                <dl className="bz-kv">
                  <dt>From</dt>
                  <dd>{cctpQuote.sourceChain}</dd>
                  <dt>To</dt>
                  <dd>{cctpQuote.destinationChain}</dd>
                  <dt>Estimated fee</dt>
                  <dd className="bz-fig">{formatUsdc(String(cctpQuote.feeUsdc ?? "0.00"), { symbol: true })}</dd>
                  <dt>Estimated amount received</dt>
                  <dd className="bz-fig" style={{ color: "var(--auto)", fontWeight: 600 }}>
                    {formatUsdc(String(cctpQuote.estimatedReceiveUsdc ?? cctpQuote.amountUsdc), { symbol: true })}
                  </dd>
                  <dt>Estimated arrival</dt>
                  <dd>~{cctpQuote.etaSeconds} seconds</dd>
                  <dt>Deposit address</dt>
                  <dd><CopyChip value={cctpQuote.depositAddress} label="deposit address" /></dd>
                </dl>
              </div>
            )}
          </div>
        </Panel>
      )}

      {activeRail === "circleMintWireAch" && (
        <Panel
          title="Add money by bank transfer"
          actions={<Badge tone="info">1:1 USD → USDC</Badge>}
        >
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))",
              gap: 24,
            }}
          >
            {/* Bank Settlement Instructions */}
            <div style={{ display: "grid", gap: 14, alignContent: "start" }}>
              <h4 style={{ margin: 0 }}>Bank transfer details</h4>
              {wireDetails?.configured && wireDetails?.routingNumber && wireDetails?.accountNumber ? (
                <>
                  <p className="bz-muted" style={{ margin: 0, fontSize: "0.88rem" }}>
                    Include the reference below with your wire or ACH payment so we can credit <strong>{selectedAccount?.name || selectedAccountId}</strong>.
                  </p>

                  <dl className="bz-kv">
                    <dt>Receiving bank</dt>
                    <dd>{wireDetails.bankName || "Bank transfer account"}</dd>
                    <dt>Routing number</dt>
                    <dd>
                      <CopyChip value={wireDetails.routingNumber} label="routing number" />
                    </dd>
                    <dt>Account Number</dt>
                    <dd>
                      <CopyChip value={wireDetails.accountNumber} label="account number" />
                    </dd>
                    {wireDetails.swiftBic && (
                      <>
                        <dt>SWIFT / BIC</dt>
                        <dd>
                          <CopyChip value={wireDetails.swiftBic} label="SWIFT BIC" />
                        </dd>
                      </>
                    )}
                    <dt>Payment reference</dt>
                    <dd>
                      <CopyChip value={trackingMemo} label="wire tracking memo" />
                    </dd>
                  </dl>
                </>
              ) : (
                <div style={{ display: "grid", gap: 12 }}>
                  <Banner tone="gate" title="Bank transfers are not set up yet">
                    {wireDetails?.configurationNotice ||
                      "Bank transfer details are not available yet. Contact your administrator to set them up."}
                  </Banner>
                  {selectedAccountId && (
                    <dl className="bz-kv">
                      <dt>Payment reference</dt>
                      <dd>
                        <CopyChip value={trackingMemo} label="wire tracking memo" />
                      </dd>
                    </dl>
                  )}
                </div>
              )}
            </div>

            {/* Confirm incoming bank deposit */}
            <form
              onSubmit={handleReconcileWire}
              style={{
                display: "grid",
                gap: 14,
                padding: 16,
                borderRadius: "var(--r-panel)",
                background: "var(--sunken)",
                border: "1px solid var(--rule)",
                alignContent: "start",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <h4 style={{ margin: 0 }}>Confirm a bank deposit</h4>
              </div>

              <Field label="Deposit amount (USDC)">
                {(id, d) => (
                  <UsdcInput
                    id={id}
                    describedBy={d}
                    value={wireAmount}
                    onChange={(v) => setWireAmount(v)}
                  />
                )}
              </Field>

              <Field label="Bank reference (optional)">
                {(id) => (
                  <TextInput
                    id={id}
                    placeholder="Reference from your bank"
                    value={wireRef}
                    onChange={(e) => setWireRef(e.target.value)}
                  />
                )}
              </Field>

              <Field label="Originating Bank">
                {(id) => (
                  <TextInput
                    id={id}
                    value={wireBank}
                    onChange={(e) => setWireBank(e.target.value)}
                  />
                )}
              </Field>

              {wireFeedback && (
                <Banner tone={wireFeedback.tone} title={wireFeedback.tone === "auto" ? "Bank deposit confirmed" : "Could not confirm deposit"}>
                  {wireFeedback.msg}
                </Banner>
              )}

              <div>
                <Button type="submit" loading={wireBusy}>
                  Confirm deposit
                </Button>
              </div>
            </form>
          </div>
        </Panel>
      )}

      {activeRail === "cardApplePay" && (
        <Panel
          title="Pay by card or Apple Pay"
          actions={<Badge tone="info">Instant Checkout</Badge>}
        >
          <form onSubmit={handleCreateOnramp} style={{ display: "grid", gap: 16, maxWidth: 560 }}>
            <p className="bz-muted" style={{ margin: 0 }}>
              Pay by corporate card or Apple Pay. You will finish payment on a secure checkout page.
            </p>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 140px", gap: 12 }}>
              <Field label="Purchase Amount">
                {(id, d) => (
                  <UsdcInput
                    id={id}
                    describedBy={d}
                    value={cardAmount}
                    onChange={(v) => setCardAmount(v)}
                  />
                )}
              </Field>

              <Field label="Currency">
                {(id) => (
                  <Select
                    id={id}
                    value={cardCurrency}
                    onChange={(v) => setCardCurrency(v as "USD" | "EUR")}
                    options={[
                      { value: "USD", label: "USD ($)" },
                      { value: "EUR", label: "EUR (€)" },
                    ]}
                  />
                )}
              </Field>
            </div>

            <div>
              <Button type="submit" loading={cardBusy}>
                Continue to checkout
              </Button>
            </div>

            {cardError && (
              <Banner tone="danger" title="Card payment could not start">
                {cardError}
              </Banner>
            )}

            {cardSession && (
              <Banner tone="auto" title="Checkout is ready">
                <div style={{ display: "grid", gap: 8, marginTop: 6 }}>
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  </div>
                  {cardSession.checkoutUrl && (
                    <div>
                      <a
                        href={cardSession.checkoutUrl}
                        target="_blank"
                        rel="noreferrer"
                        style={{ color: "var(--liquid)", fontWeight: 600 }}
                      >
                        Open Hosted Checkout URL ↗
                      </a>
                    </div>
                  )}
                  <span className="bz-muted" style={{ fontSize: "0.84rem" }}>
                    Adding money to: {selectedAccount?.name || selectedAccountId}
                  </span>
                </div>
              </Banner>
            )}
          </form>
        </Panel>
      )}

      {activeRail === "crossAssetSwap" && (
        <Panel
          title="Convert supported tokens to USDC"
          actions={<Badge tone="invested">Preview conversion</Badge>}
        >
          <form onSubmit={handleEstimateSwap} style={{ display: "grid", gap: 16 }}>
            <p className="bz-muted" style={{ margin: 0, maxWidth: "70ch" }}>
              Convert a supported token, such as ETH or EURC, into USDC. Review the estimated amount and fee before continuing.
            </p>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
                gap: 12,
                maxWidth: 760,
              }}
            >
              <Field label="Network your token is on">
                {(id) => (
                  <Select id={id} value={swapChain} onChange={setSwapChain} options={SWAP_SOURCE_CHAINS} />
                )}
              </Field>
              <Field label="Token to convert">
                {(id) => (
                  <Select id={id} value={swapToken} onChange={setSwapToken} options={SWAP_SOURCE_TOKENS} />
                )}
              </Field>
              <Field label="Amount">
                {(id) => (
                  <TextInput
                    id={id}
                    inputMode="decimal"
                    value={swapAmount}
                    onChange={(e) => setSwapAmount(e.target.value)}
                  />
                )}
              </Field>
            </div>

            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <Button type="submit" loading={swapBusy}>
                Preview conversion
              </Button>
              <Button variant="secondary" type="button" onClick={() => navigate("/transfers?tab=swap")}>
                Open conversion page →
              </Button>
            </div>

            {swapError && (
              <Banner tone="danger" title="Swap Estimation Failed">
                {swapError}
              </Banner>
            )}

            {swapEstimate && (
              <div
                style={{
                  padding: 16,
                  borderRadius: "var(--r-panel)",
                  background: "var(--sunken)",
                  border: "1px solid var(--rule)",
                  maxWidth: 640,
                }}
              >
                <dl className="bz-kv">
                  <dt>Input</dt>
                  <dd>
                    {swapAmount} {swapToken} on {swapChain}
                  </dd>
                  <dt>Estimated USDC received</dt>
                  <dd className="bz-fig" style={{ color: "var(--auto)", fontWeight: 600 }}>
                    {estimatedOut !== null
                      ? formatUsdc(String(estimatedOut), { symbol: true })
                      : "Calculated on execution"}
                  </dd>
                  {(swapEstimate.exchangeRate !== undefined || swapEstimate.rate !== undefined) && (
                    <>
                  <dt>Estimated rate</dt>
                      <dd>{String(swapEstimate.exchangeRate ?? swapEstimate.rate)}</dd>
                    </>
                  )}
                  {(swapEstimate.estimatedFeeUsdc !== undefined || swapEstimate.feeUsdc !== undefined || swapEstimate.fee !== undefined) && (
                    <>
                      <dt>Estimated Fee</dt>
                      <dd>{String(swapEstimate.estimatedFeeUsdc ?? swapEstimate.feeUsdc ?? swapEstimate.fee)} USDC</dd>
                    </>
                  )}
                  {(swapEstimate.routeAggregator || swapEstimate.aggregator) && (
                    <>
                  <dt>Provider</dt>
                      <dd>{swapEstimate.routeAggregator ?? swapEstimate.aggregator}</dd>
                    </>
                  )}
                </dl>
              </div>
            )}
          </form>
        </Panel>
      )}

      {activeRail === "internalRebalance" && (
        <Panel
          title="Move money between accounts"
          actions={<Badge tone="auto">Internal transfer</Badge>}
        >
          {otherAccountOptions.length === 0 ? (
            <EmptyState
              title="No other operating accounts available"
              action={
                <Button variant="secondary" onClick={() => navigate("/accounts")}>
                  Manage Operating Accounts
                </Button>
              }
            >
              Create at least two accounts before making an internal transfer.
            </EmptyState>
          ) : (
            <form onSubmit={handleInternalRebalance} style={{ display: "grid", gap: 16, maxWidth: 580 }}>
              <p className="bz-muted" style={{ margin: 0 }}>
                Move available USDC from another account into{" "}
                <strong>{selectedAccount?.name || selectedAccountId}</strong>. Transfers above $500 require officer approval.
              </p>

              <Field label="Source Account">
                {(id) => (
                  <Select
                    id={id}
                    value={rebalanceFromId}
                    onChange={setRebalanceFromId}
                    options={otherAccountOptions}
                  />
                )}
              </Field>

              <Field label="Transfer Amount (USDC)">
                {(id, d) => (
                  <UsdcInput
                    id={id}
                    describedBy={d}
                    value={rebalanceAmount}
                    onChange={(v) => setRebalanceAmount(v)}
                  />
                )}
              </Field>

              <Field label="Transfer note (optional)">
                {(id) => (
                  <TextInput
                    id={id}
                    value={rebalanceMemo}
                    onChange={(e) => setRebalanceMemo(e.target.value)}
                  />
                )}
              </Field>

              {Number(rebalanceAmount) > 500 && (
                <Banner tone="gate" title="Officer approval required">
                  Transfers above $500 require an officer to approve them.
                </Banner>
              )}

              {rebalanceFeedback && (
                <Banner
                  tone={rebalanceFeedback.tone}
                  title={rebalanceFeedback.tone === "auto" ? "Rebalance Completed" : "Action Required"}
                >
                  {rebalanceFeedback.msg}
                </Banner>
              )}

              <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                {Number(rebalanceAmount) > 500 ? (
                  <Button type="button" onClick={() => navigate("/transfers")}>
                    Review transfer →
                  </Button>
                ) : (
                  <Button type="submit" loading={rebalanceBusy}>
                    Execute Rebalance
                  </Button>
                )}
                <Button variant="secondary" type="button" onClick={() => navigate("/transfers")}>
                  View transfers
                </Button>
              </div>
            </form>
          )}
        </Panel>
      )}

      {activeRail === "testnetFaucet" && (
        <Panel
          title="Get test USDC"
          actions={
            <Badge tone="info">
              <Sparkles size={12} style={{ marginRight: 4, verticalAlign: "middle" }} />
              Test funds
            </Badge>
          }
        >
          <div style={{ display: "grid", gap: 14, maxWidth: 640 }}>
            <Banner tone="info" title="For testing only">
              Request free test USDC from Circle&apos;s faucet for this account, then refresh the balance.
            </Banner>

            {depositAddress ? (
              <dl className="bz-kv">
                <dt>Target Account</dt>
                <dd>{selectedAccount?.name || selectedAccountId}</dd>
                <dt>Account address</dt>
                <dd>
                  <CopyChip value={depositAddress} label="wallet address" />
                </dd>
              </dl>
            ) : (
              <Banner tone="gate" title="No Operating Account Selected">
                Create an account first to get an address for test funds.
              </Banner>
            )}

            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <a
                href="https://faucet.circle.com"
                target="_blank"
                rel="noopener noreferrer"
                className="bz-btn"
                data-v="primary"
                style={{ display: "inline-flex", alignItems: "center", gap: 6, textDecoration: "none" }}
              >
                <ExternalLink size={14} /> Open Circle&apos;s test funding page
              </a>
              <Button variant="secondary" onClick={() => refreshData()}>
                <RefreshCw size={14} style={{ marginRight: 6 }} /> Refresh balance
              </Button>
            </div>
          </div>
        </Panel>
      )}

      {/* Recent Deposit Sessions Table */}
      <Panel
        title="Recent deposits"
        actions={
          <span className="bz-faint" style={{ fontSize: "0.82rem", display: "inline-flex", alignItems: "center", gap: 6 }}>
            <ShieldCheck size={14} />
            Deposit history
          </span>
        }
      >
        <DataTable
          columns={sessionColumns}
          rows={recentSessions}
          rowKey={(s) => s.id || `${s.rail}-${s.createdAt}`}
          empty={
            <EmptyState title="No funding sessions recorded yet">
              Deposits to this account will appear here.
            </EmptyState>
          }
        />
      </Panel>
    </div>
  );
}
