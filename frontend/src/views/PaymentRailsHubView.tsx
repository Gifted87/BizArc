import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useAccount, useSignTypedData } from "wagmi";
import {
  Badge,
  Banner,
  Button,
  CopyChip,
  DataTable,
  EmptyState,
  Field,
  Meter,
  Panel,
  Select,
  Skeleton,
  Switch,
  Tabs,
  TextInput,
  UsdcInput,
  type Column,
  type Tone,
} from "../primitives";
import { formatUsdc, isUsdc, pctOf } from "../money";
import { useAuth } from "../context/AuthContext";
import {
  railsPhase4Api,
  type DisbursalVaultState,
  type DisbursalVaultTx,
  type Erc3009AuthDto,
  type Erc3009ListResponse,
  type Erc3009Method,
  type ExecuteDisbursalVaultResponse,
  type FiatMethodCode,
  type FiatMethodInfo,
  type FiatPayoutDto,
  type FiatRailsResponse,
  type PrepareErc3009Response,
  type RailsSummaryResponse,
  type RailSummaryItem,
  type SessionKeyDto,
  type SessionKeysListResponse,
  type SubmitErc3009Response,
  type X402LogDto,
  type X402LogsResponse,
} from "../api/railsPhase4Api";

type RailTabId = "disbursal" | "session-keys" | "erc3009" | "x402" | "fiat";

function mapRailKeyToTab(railKey?: string | null): RailTabId {
  const k = (railKey || "").toUpperCase();
  if (k.includes("SESSION")) return "session-keys";
  if (k.includes("3009") || k.includes("ERC")) return "erc3009";
  if (k.includes("402")) return "x402";
  if (k.includes("FIAT") || k.includes("BANK")) return "fiat";
  return "disbursal";
}

function statusTone(status?: string | null): Tone {
  const s = (status || "").toUpperCase();
  if (
    s.includes("OPERATIONAL") ||
    s.includes("ACTIVE") ||
    s.includes("SETTLED") ||
    s.includes("EXECUTED") ||
    s.includes("SUCCESS") ||
    s.includes("PAID") ||
    s.includes("CONFIRMED") ||
    s.includes("OK") ||
    s.includes("ONLINE") ||
    s.includes("READY")
  ) {
    return "auto";
  }
  if (
    s.includes("SIMULAT") ||
    s.includes("DRY") ||
    s.includes("INITIATED") ||
    s.includes("PROCESSING") ||
    s.includes("PROBED")
  ) {
    return "info";
  }
  if (
    s.includes("PENDING") ||
    s.includes("REQUIRED") ||
    s.includes("ESCALAT") ||
    s.includes("WARN") ||
    s.includes("DEGRADED") ||
    s.includes("402")
  ) {
    return "gate";
  }
  if (
    s.includes("FAIL") ||
    s.includes("REVOK") ||
    s.includes("ERROR") ||
    s.includes("REJECT") ||
    s.includes("OFFLINE") ||
    s.includes("EXPIRED")
  ) {
    return "danger";
  }
  return "neutral";
}

function formatDateTime(value?: string | number | null): string {
  if (value === null || value === undefined || value === "") return "—";
  const date =
    typeof value === "number"
      ? new Date(value > 1e12 ? value : value * 1000)
      : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatCycleLabel(seconds: number): string {
  if (seconds <= 86400) return "Daily (24h)";
  if (seconds <= 604800) return "Weekly (7d)";
  if (seconds <= 2678400) return "Monthly (30d)";
  return `${Math.round(seconds / 86400)}d cycle`;
}

function MetricCard({
  label,
  value,
  sub,
}: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
}) {
  return (
    <div
      style={{
        background: "var(--surface)",
        border: "1px solid var(--rule)",
        borderRadius: "var(--r-panel)",
        padding: "14px 16px",
        display: "grid",
        gap: 6,
      }}
    >
      <span
        style={{
          fontSize: "var(--fs-0)",
          color: "var(--ink-3)",
          textTransform: "uppercase",
          letterSpacing: "0.04em",
          fontWeight: 600,
        }}
      >
        {label}
      </span>
      <div
        style={{
          fontSize: "var(--fs-2)",
          fontWeight: 600,
          color: "var(--ink)",
          fontVariantNumeric: "tabular-nums",
        }}
      >
        {value}
      </div>
      {sub && (
        <div style={{ fontSize: "var(--fs-0)", color: "var(--ink-2)" }}>{sub}</div>
      )}
    </div>
  );
}

export function PaymentRailsHubView() {
  const { role, demoMode } = useAuth();
  const upperRole = (role || "").trim().toUpperCase();
  const isReadOnlyRole =
    !demoMode &&
    (!upperRole ||
      upperRole === "VIEWER" ||
      upperRole === "AUDITOR" ||
      upperRole === "AUDITOR_VIEWER");

  const { address: connectedAddress, isConnected } = useAccount();
  const { signTypedDataAsync, isPending: signingTypedData } = useSignTypedData();

  const [activeTab, setActiveTab] = useState<RailTabId>("disbursal");

  /* ── Summary Strip State ── */
  const [summary, setSummary] = useState<RailsSummaryResponse | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [summaryError, setSummaryError] = useState<string | null>(null);

  /* ── Tab 1: DisbursalVault State ── */
  const [vault, setVault] = useState<DisbursalVaultState | null>(null);
  const [vaultLoading, setVaultLoading] = useState(false);
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [dvAccountId, setDvAccountId] = useState("");
  const [dvPayoutAddress, setDvPayoutAddress] = useState("");
  const [dvAmountUsdc, setDvAmountUsdc] = useState("");
  const [dvInvoiceId, setDvInvoiceId] = useState("");
  const [dvVendorId, setDvVendorId] = useState("");
  const [dvSimulateOnly, setDvSimulateOnly] = useState(true);
  const [dvSubmitting, setDvSubmitting] = useState(false);
  const [dvSubmitError, setDvSubmitError] = useState<string | null>(null);
  const [dvResult, setDvResult] = useState<ExecuteDisbursalVaultResponse | null>(null);

  /* ── Tab 2: Session Keys State ── */
  const [sessionKeysData, setSessionKeysData] =
    useState<SessionKeysListResponse | null>(null);
  const [skLoading, setSkLoading] = useState(false);
  const [skError, setSkError] = useState<string | null>(null);
  const [skFormOpen, setSkFormOpen] = useState(false);
  const [skAccountId, setSkAccountId] = useState("");
  const [skRecipient, setSkRecipient] = useState("");
  const [skMaxCycleUsdc, setSkMaxCycleUsdc] = useState("");
  const [skCycleSeconds, setSkCycleSeconds] = useState<string>("86400");
  const [skExpiryDays, setSkExpiryDays] = useState("30");
  const [skPublicKeyHex, setSkPublicKeyHex] = useState("");
  const [skCreating, setSkCreating] = useState(false);
  const [skActionError, setSkActionError] = useState<string | null>(null);
  const [skActionSuccess, setSkActionSuccess] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  /* ── Tab 3: ERC-3009 State ── */
  const [ercData, setErcData] = useState<Erc3009ListResponse | null>(null);
  const [ercLoading, setErcLoading] = useState(false);
  const [ercError, setErcError] = useState<string | null>(null);
  const [ercFrom, setErcFrom] = useState("");
  const [ercTo, setErcTo] = useState("");
  const [ercAmountUsdc, setErcAmountUsdc] = useState("");
  const [ercMethod, setErcMethod] = useState<Erc3009Method>(
    "transferWithAuthorization"
  );
  const [ercValidForSeconds, setErcValidForSeconds] = useState("3600");
  const [ercPreparing, setErcPreparing] = useState(false);
  const [ercPrepared, setErcPrepared] = useState<PrepareErc3009Response | null>(
    null
  );
  const [ercSignature, setErcSignature] = useState("");
  const [ercSignError, setErcSignError] = useState<string | null>(null);
  const [ercSubmitting, setErcSubmitting] = useState(false);
  const [ercSubmitError, setErcSubmitError] = useState<string | null>(null);
  const [ercSubmitResult, setErcSubmitResult] =
    useState<SubmitErc3009Response | null>(null);

  /* ── Tab 4: Gateway x402 State ── */
  const [x402Data, setX402Data] = useState<X402LogsResponse | null>(null);
  const [x402Loading, setX402Loading] = useState(false);
  const [x402Error, setX402Error] = useState<string | null>(null);
  const [x402Url, setX402Url] = useState("");
  const [x402Method, setX402Method] = useState<"GET" | "POST">("GET");
  const [x402MaxPrice, setX402MaxPrice] = useState("1.00");
  const [x402DryRun, setX402DryRun] = useState(true);
  const [x402Probing, setX402Probing] = useState(false);
  const [x402ProbeError, setX402ProbeError] = useState<string | null>(null);
  const [x402ProbeResult, setX402ProbeResult] = useState<X402LogDto | null>(null);

  /* ── Tab 5: Fiat Payouts State ── */
  const [fiatData, setFiatData] = useState<FiatRailsResponse | null>(null);
  const [fiatLoading, setFiatLoading] = useState(false);
  const [fiatError, setFiatError] = useState<string | null>(null);
  const [fiatMethod, setFiatMethod] = useState<FiatMethodCode>("ACH");
  const [fiatAccountId, setFiatAccountId] = useState("");
  const [fiatVendorId, setFiatVendorId] = useState("");
  const [fiatAmountUsdc, setFiatAmountUsdc] = useState("");
  const [fiatInvoiceRef, setFiatInvoiceRef] = useState("");
  const [fiatHolderName, setFiatHolderName] = useState("");
  const [fiatAccountNumber, setFiatAccountNumber] = useState("");
  const [fiatRoutingCode, setFiatRoutingCode] = useState("");
  const [fiatBankCountry, setFiatBankCountry] = useState("US");
  const [fiatBankName, setFiatBankName] = useState("");
  const [fiatDispatching, setFiatDispatching] = useState(false);
  const [fiatDispatchError, setFiatDispatchError] = useState<string | null>(null);
  const [fiatDispatchResult, setFiatDispatchResult] =
    useState<FiatPayoutDto | null>(null);

  /* Auto-fill ERC-3009 `from` address from connected Wagmi wallet */
  useEffect(() => {
    if (connectedAddress && !ercFrom) {
      setErcFrom(connectedAddress);
    }
  }, [connectedAddress, ercFrom]);

  /* ── Data Fetchers ── */
  const loadSummary = useCallback(async () => {
    setSummaryLoading(true);
    setSummaryError(null);
    const res = await railsPhase4Api.getRailsSummary();
    if (res.success && res.data) {
      setSummary(res.data);
    } else {
      setSummaryError(res.error || "Failed to load payment rails summary.");
    }
    setSummaryLoading(false);
  }, []);

  const loadVault = useCallback(async () => {
    setVaultLoading(true);
    setVaultError(null);
    const res = await railsPhase4Api.getDisbursalVault();
    if (res.success && res.data) {
      setVault(res.data);
    } else {
      setVaultError(res.error || "Failed to load DisbursalVault telemetry.");
    }
    setVaultLoading(false);
  }, []);

  const loadSessionKeys = useCallback(async () => {
    setSkLoading(true);
    setSkError(null);
    const res = await railsPhase4Api.getSessionKeys();
    if (res.success && res.data) {
      setSessionKeysData(res.data);
    } else {
      setSkError(res.error || "Failed to load session keys.");
    }
    setSkLoading(false);
  }, []);

  const loadErc3009 = useCallback(async () => {
    setErcLoading(true);
    setErcError(null);
    const res = await railsPhase4Api.getErc3009Authorizations();
    if (res.success && res.data) {
      setErcData(res.data);
    } else {
      setErcError(res.error || "Failed to load ERC-3009 authorizations.");
    }
    setErcLoading(false);
  }, []);

  const loadX402 = useCallback(async () => {
    setX402Loading(true);
    setX402Error(null);
    const res = await railsPhase4Api.getX402Logs();
    if (res.success && res.data) {
      setX402Data(res.data);
    } else {
      setX402Error(res.error || "Failed to load x402 gateway logs.");
    }
    setX402Loading(false);
  }, []);

  const loadFiat = useCallback(async () => {
    setFiatLoading(true);
    setFiatError(null);
    const res = await railsPhase4Api.getFiatRails();
    if (res.success && res.data) {
      setFiatData(res.data);
    } else {
      setFiatError(res.error || "Failed to load fiat payout methods and history.");
    }
    setFiatLoading(false);
  }, []);

  const loadActiveTab = useCallback(
    async (tab: RailTabId) => {
      if (tab === "disbursal") await loadVault();
      else if (tab === "session-keys") await loadSessionKeys();
      else if (tab === "erc3009") await loadErc3009();
      else if (tab === "x402") await loadX402();
      else if (tab === "fiat") await loadFiat();
    },
    [loadVault, loadSessionKeys, loadErc3009, loadX402, loadFiat]
  );

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  useEffect(() => {
    void loadActiveTab(activeTab);
  }, [activeTab, loadActiveTab]);

  const handleRefreshAll = async () => {
    await Promise.all([loadSummary(), loadActiveTab(activeTab)]);
  };

  /* ── Handlers: Tab 1 (DisbursalVault) ── */
  const handleExecuteDisbursal = async (e: FormEvent) => {
    e.preventDefault();
    if (isReadOnlyRole) return;
    setDvSubmitError(null);
    setDvResult(null);

    if (!dvAccountId.trim()) {
      setDvSubmitError("Account ID is required.");
      return;
    }
    if (!dvPayoutAddress.trim()) {
      setDvSubmitError("Payout address is required.");
      return;
    }
    if (!isUsdc(dvAmountUsdc) || Number(dvAmountUsdc) <= 0) {
      setDvSubmitError("Enter a valid positive USDC amount (max 6 decimals).");
      return;
    }

    setDvSubmitting(true);
    const res = await railsPhase4Api.executeDisbursalVault({
      accountId: dvAccountId.trim(),
      payoutAddress: dvPayoutAddress.trim(),
      amountUsdc: Number(dvAmountUsdc),
      invoiceId: dvInvoiceId.trim() || undefined,
      vendorId: dvVendorId.trim() || undefined,
      simulateOnly: dvSimulateOnly,
    });
    setDvSubmitting(false);

    if (res.success && res.data) {
      setDvResult(res.data);
      await Promise.all([loadVault(), loadSummary()]);
    } else {
      setDvSubmitError(res.error || "DisbursalVault execution failed.");
    }
  };

  /* ── Handlers: Tab 2 (Session Keys) ── */
  const handleCreateSessionKey = async (e: FormEvent) => {
    e.preventDefault();
    if (isReadOnlyRole) return;
    setSkActionError(null);
    setSkActionSuccess(null);

    if (!skAccountId.trim() || !skRecipient.trim()) {
      setSkActionError("Account ID and allowed recipient address are required.");
      return;
    }
    if (!isUsdc(skMaxCycleUsdc) || Number(skMaxCycleUsdc) <= 0) {
      setSkActionError("Enter a valid positive cycle cap in USDC.");
      return;
    }
    const expiryDaysNum = Number(skExpiryDays);
    if (!Number.isFinite(expiryDaysNum) || expiryDaysNum <= 0) {
      setSkActionError("Expiry days must be a positive number.");
      return;
    }

    const validUntilTimestamp =
      Math.floor(Date.now() / 1000) + Math.round(expiryDaysNum * 86400);

    setSkCreating(true);
    const res = await railsPhase4Api.createSessionKey({
      accountId: skAccountId.trim(),
      allowedRecipient: skRecipient.trim(),
      maxAmountPerCycleUsdc: Number(skMaxCycleUsdc),
      cycleDurationSeconds: Number(skCycleSeconds),
      validUntilTimestamp,
      publicKeyHex: skPublicKeyHex.trim() || undefined,
    });
    setSkCreating(false);

    if (res.success && res.data) {
      setSkActionSuccess(`Session key ${res.data.sessionKeyId} created.`);
      setSkFormOpen(false);
      setSkAccountId("");
      setSkRecipient("");
      setSkMaxCycleUsdc("");
      setSkPublicKeyHex("");
      await Promise.all([loadSessionKeys(), loadSummary()]);
    } else {
      setSkActionError(res.error || "Failed to create session key.");
    }
  };

  const handleRevokeSessionKey = async (sessionKeyId: string) => {
    if (isReadOnlyRole) return;
    setSkActionError(null);
    setSkActionSuccess(null);
    setRevokingId(sessionKeyId);
    const res = await railsPhase4Api.revokeSessionKey(sessionKeyId);
    setRevokingId(null);

    if (res.success && res.data) {
      setSkActionSuccess(`Session key ${res.data.sessionKeyId} revoked.`);
      await Promise.all([loadSessionKeys(), loadSummary()]);
    } else {
      setSkActionError(res.error || "Failed to revoke session key.");
    }
  };

  /* ── Handlers: Tab 3 (ERC-3009) ── */
  const handlePrepareErc3009 = async (e: FormEvent) => {
    e.preventDefault();
    if (isReadOnlyRole) return;
    setErcSignError(null);
    setErcSubmitError(null);
    setErcSubmitResult(null);
    setErcSignature("");

    if (!ercFrom.trim() || !ercTo.trim()) {
      setErcSignError("Both 'From' and 'To' addresses are required.");
      return;
    }
    if (!isUsdc(ercAmountUsdc) || Number(ercAmountUsdc) <= 0) {
      setErcSignError("Enter a valid positive USDC amount.");
      return;
    }

    setErcPreparing(true);
    const res = await railsPhase4Api.prepareErc3009({
      from: ercFrom.trim(),
      to: ercTo.trim(),
      amountUsdc: Number(ercAmountUsdc),
      validForSeconds: Number(ercValidForSeconds) || 3600,
      method: ercMethod,
    });
    setErcPreparing(false);

    if (res.success && res.data) {
      setErcPrepared(res.data);
    } else {
      setErcSignError(res.error || "Failed to prepare ERC-3009 mandate.");
    }
  };

  const handleSignErc3009WithWallet = async () => {
    if (isReadOnlyRole || !ercPrepared) return;
    setErcSignError(null);

    try {
      const { domain, types, primaryType, message } = ercPrepared.typedData;
      const { EIP712Domain: _ignored, ...filteredTypes } = types;

      const normalizedDomain: {
        name?: string;
        version?: string;
        chainId?: number;
        verifyingContract?: `0x${string}`;
        salt?: `0x${string}`;
      } = {
        ...(typeof domain.name === "string" ? { name: domain.name } : {}),
        ...(typeof domain.version === "string" ? { version: domain.version } : {}),
        ...(domain.chainId !== undefined ? { chainId: Number(domain.chainId) } : {}),
        ...(typeof domain.verifyingContract === "string"
          ? { verifyingContract: domain.verifyingContract as `0x${string}` }
          : {}),
        ...(typeof domain.salt === "string"
          ? { salt: domain.salt as `0x${string}` }
          : {}),
      };

      const normalizedMessage: Record<string, unknown> = { ...message };
      const primaryFields = Array.isArray(filteredTypes[primaryType])
        ? filteredTypes[primaryType]
        : [];
      for (const field of primaryFields) {
        const val = normalizedMessage[field.name];
        if (
          /^(u?int)(\d+)?$/.test(field.type) &&
          (typeof val === "string" || typeof val === "number") &&
          /^-?\d+$/.test(String(val))
        ) {
          normalizedMessage[field.name] = BigInt(val);
        }
      }

      const sig = await signTypedDataAsync({
        domain: normalizedDomain,
        types: filteredTypes,
        primaryType,
        message: normalizedMessage,
      });
      setErcSignature(sig);
    } catch (err) {
      setErcSignError(
        err instanceof Error ? err.message : "Wallet EIP-712 signing failed."
      );
    }
  };

  const handleSubmitErc3009 = async () => {
    if (isReadOnlyRole || !ercPrepared) return;
    setErcSubmitError(null);
    setErcSubmitResult(null);

    if (!ercSignature.trim()) {
      setErcSubmitError(
        "Provide an EIP-712 signature (sign with wallet or paste signature hex)."
      );
      return;
    }

    setErcSubmitting(true);
    const res = await railsPhase4Api.submitErc3009({
      from: ercFrom.trim(),
      to: ercTo.trim(),
      value: ercPrepared.amountRaw,
      validAfter: ercPrepared.validAfter,
      validBefore: ercPrepared.validBefore,
      nonce: ercPrepared.nonce,
      signature: ercSignature.trim(),
      method: ercPrepared.method,
    });
    setErcSubmitting(false);

    if (res.success && res.data) {
      setErcSubmitResult(res.data);
      setErcPrepared(null);
      setErcSignature("");
      await Promise.all([loadErc3009(), loadSummary()]);
    } else {
      setErcSubmitError(res.error || "Failed to submit ERC-3009 authorization.");
    }
  };

  /* ── Handlers: Tab 4 (Gateway x402) ── */
  const handleProbeX402 = async (e: FormEvent) => {
    e.preventDefault();
    if (isReadOnlyRole) return;
    setX402ProbeError(null);
    setX402ProbeResult(null);

    if (!x402Url.trim()) {
      setX402ProbeError("Enter an endpoint URL to probe.");
      return;
    }
    if (x402MaxPrice && (!isUsdc(x402MaxPrice) || Number(x402MaxPrice) < 0)) {
      setX402ProbeError("Enter a valid max auto-pay cap in USDC.");
      return;
    }

    setX402Probing(true);
    const res = await railsPhase4Api.testX402Endpoint({
      url: x402Url.trim(),
      method: x402Method,
      maxPriceUsdc: x402MaxPrice ? Number(x402MaxPrice) : undefined,
      dryRun: x402DryRun,
    });
    setX402Probing(false);

    if (res.success && res.data) {
      setX402ProbeResult(res.data);
      await Promise.all([loadX402(), loadSummary()]);
    } else {
      setX402ProbeError(res.error || "x402 probe failed.");
    }
  };

  /* ── Handlers: Tab 5 (Fiat Payouts) ── */
  const handleDispatchFiat = async (e: FormEvent) => {
    e.preventDefault();
    if (isReadOnlyRole) return;
    setFiatDispatchError(null);
    setFiatDispatchResult(null);

    if (!fiatAccountId.trim() || !fiatVendorId.trim()) {
      setFiatDispatchError("Account ID and Vendor ID are required.");
      return;
    }
    if (!isUsdc(fiatAmountUsdc) || Number(fiatAmountUsdc) <= 0) {
      setFiatDispatchError("Enter a valid positive USDC amount.");
      return;
    }
    if (
      !fiatHolderName.trim() ||
      !fiatAccountNumber.trim() ||
      !fiatRoutingCode.trim() ||
      !fiatBankCountry.trim()
    ) {
      setFiatDispatchError(
        "Complete all required beneficiary banking fields (holder name, account/IBAN, routing/SWIFT/sort code, bank country)."
      );
      return;
    }

    setFiatDispatching(true);
    const res = await railsPhase4Api.dispatchFiatPayout({
      accountId: fiatAccountId.trim(),
      vendorId: fiatVendorId.trim(),
      amountUsdc: Number(fiatAmountUsdc),
      method: fiatMethod,
      invoiceRef: fiatInvoiceRef.trim() || undefined,
      beneficiary: {
        accountHolderName: fiatHolderName.trim(),
        accountNumberOrIban: fiatAccountNumber.trim(),
        routingOrSwiftOrSortCode: fiatRoutingCode.trim(),
        bankCountry: fiatBankCountry.trim().toUpperCase(),
        bankName: fiatBankName.trim() || undefined,
      },
    });
    setFiatDispatching(false);

    if (res.success && res.data) {
      setFiatDispatchResult(res.data);
      setFiatAmountUsdc("");
      setFiatInvoiceRef("");
      await Promise.all([loadFiat(), loadSummary()]);
    } else {
      setFiatDispatchError(res.error || "Fiat payout dispatch failed.");
    }
  };

  /* ── Table Column Definitions ── */
  const disbursalColumns: Column<DisbursalVaultTx>[] = [
    {
      key: "status",
      header: "Status",
      render: row => (
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <Badge tone={statusTone(row.status)}>{row.status}</Badge>
          {row.simulated && (
            <Badge tone="info" hollow>
              Simulated
            </Badge>
          )}
        </div>
      ),
    },
    {
      key: "amount",
      header: "Amount",
      align: "r",
      render: row => (
        <span style={{ fontVariantNumeric: "tabular-nums", fontWeight: 600 }}>
          {formatUsdc(row.amountUsdc, { symbol: true })}
        </span>
      ),
    },
    {
      key: "recipient",
      header: "Recipient",
      render: row => <CopyChip value={row.payoutAddress} label="payout address" />,
    },
    {
      key: "txHash",
      header: "Tx Hash",
      render: row =>
        row.txHash ? (
          <CopyChip value={row.txHash} label="transaction hash" />
        ) : (
          <span style={{ color: "var(--ink-3)" }}>—</span>
        ),
    },
    {
      key: "executedAt",
      header: "Timestamp",
      render: row => (
        <span style={{ color: "var(--ink-2)" }}>
          {formatDateTime(row.executedAt)}
        </span>
      ),
    },
  ];

  const sessionKeyColumns: Column<SessionKeyDto>[] = [
    {
      key: "id",
      header: "Key ID",
      render: row => <CopyChip value={row.sessionKeyId} label="session key ID" />,
    },
    {
      key: "account",
      header: "Account",
      render: row => <span style={{ fontWeight: 500 }}>{row.accountId}</span>,
    },
    {
      key: "recipient",
      header: "Allowed Recipient",
      render: row => (
        <CopyChip value={row.allowedRecipient} label="allowed recipient" />
      ),
    },
    {
      key: "spend",
      header: "Cycle Spend",
      render: row => {
        const pct = pctOf(row.currentCycleSpentUsdc, row.maxAmountPerCycleUsdc);
        return (
          <div style={{ minWidth: 150, display: "grid", gap: 4 }}>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                fontSize: "var(--fs-0)",
                fontVariantNumeric: "tabular-nums",
              }}
            >
              <span>{formatUsdc(row.currentCycleSpentUsdc, { symbol: true })}</span>
              <span style={{ color: "var(--ink-3)" }}>
                / {formatUsdc(row.maxAmountPerCycleUsdc, { symbol: true })}
              </span>
            </div>
            <Meter
              value={pct}
              tone={pct >= 90 ? "danger" : pct >= 70 ? "gate" : undefined}
            />
            <span style={{ fontSize: "0.75rem", color: "var(--ink-3)" }}>
              {formatCycleLabel(row.cycleDurationSeconds)}
            </span>
          </div>
        );
      },
    },
    {
      key: "expiry",
      header: "Expires",
      render: row => (
        <span style={{ color: "var(--ink-2)" }}>
          {formatDateTime(row.validUntilTimestamp)}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: row => (
        <Badge tone={row.isActive ? "auto" : "danger"}>
          {row.isActive ? "Active" : "Revoked"}
        </Badge>
      ),
    },
    {
      key: "actions",
      header: "Action",
      align: "r",
      render: row =>
        row.isActive ? (
          <Button
            variant="danger"
            disabled={isReadOnlyRole}
            loading={revokingId === row.sessionKeyId}
            onClick={() => void handleRevokeSessionKey(row.sessionKeyId)}
          >
            Revoke
          </Button>
        ) : (
          <span style={{ color: "var(--ink-3)", fontSize: "var(--fs-0)" }}>
            {row.revokedAt ? `Revoked ${formatDateTime(row.revokedAt)}` : "Revoked"}
          </span>
        ),
    },
  ];

  const erc3009Columns: Column<Erc3009AuthDto>[] = [
    {
      key: "nonce",
      header: "Nonce",
      render: row => <CopyChip value={row.nonce} label="authorization nonce" />,
    },
    {
      key: "from",
      header: "From",
      render: row => {
        const fromAddr = row.fromAddress || row.from;
        return fromAddr ? (
          <CopyChip value={fromAddr} label="sender address" />
        ) : (
          <span style={{ color: "var(--ink-3)" }}>—</span>
        );
      },
    },
    {
      key: "to",
      header: "To",
      render: row => {
        const toAddr = row.toAddress || row.to;
        return toAddr ? (
          <CopyChip value={toAddr} label="recipient address" />
        ) : (
          <span style={{ color: "var(--ink-3)" }}>—</span>
        );
      },
    },
    {
      key: "amount",
      header: "Amount",
      align: "r",
      render: row => (
        <span style={{ fontVariantNumeric: "tabular-nums", fontWeight: 600 }}>
          {formatUsdc(row.amountUsdc, { symbol: true })}
        </span>
      ),
    },
    {
      key: "window",
      header: "Valid Window",
      render: row =>
        row.validAfter !== undefined || row.validBefore !== undefined ? (
          <span style={{ fontSize: "var(--fs-0)", color: "var(--ink-2)" }}>
            {formatDateTime(row.validAfter)} → {formatDateTime(row.validBefore)}
          </span>
        ) : (
          <span style={{ color: "var(--ink-3)" }}>—</span>
        ),
    },
    {
      key: "txHash",
      header: "Tx Hash",
      render: row =>
        row.txHash ? (
          <CopyChip value={row.txHash} label="transaction hash" />
        ) : (
          <span style={{ color: "var(--ink-3)" }}>—</span>
        ),
    },
    {
      key: "executedAt",
      header: "Executed At",
      render: row => (
        <span style={{ color: "var(--ink-2)" }}>
          {formatDateTime(row.executedAt)}
        </span>
      ),
    },
  ];

  const x402Columns: Column<X402LogDto>[] = [
    {
      key: "url",
      header: "Endpoint URL",
      render: row => (
        <span
          title={row.url}
          style={{
            fontFamily: "var(--font-hash)",
            fontSize: "var(--fs-0)",
            wordBreak: "break-all",
          }}
        >
          {row.url}
        </span>
      ),
    },
    {
      key: "method",
      header: "Method",
      render: row => (
        <Badge tone="neutral" hollow>
          {row.method}
        </Badge>
      ),
    },
    {
      key: "httpStatus",
      header: "HTTP",
      render: row => (
        <Badge
          tone={
            row.httpStatus === 402
              ? "gate"
              : row.httpStatus >= 200 && row.httpStatus < 300
              ? "auto"
              : "danger"
          }
        >
          {row.httpStatus}
        </Badge>
      ),
    },
    {
      key: "price",
      header: "Price",
      align: "r",
      render: row => {
        const amount = row.amountUsdc ?? row.priceUsdc;
        return (
          <span style={{ fontVariantNumeric: "tabular-nums", fontWeight: 600 }}>
            {amount !== null && amount !== undefined
              ? formatUsdc(amount, { symbol: true })
              : "—"}
          </span>
        );
      },
    },
    {
      key: "scheme",
      header: "Scheme",
      render: row => (
        <span style={{ color: "var(--ink-2)" }}>{row.scheme || "—"}</span>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: row => <Badge tone={statusTone(row.status)}>{row.status}</Badge>,
    },
    {
      key: "latency",
      header: "Latency",
      align: "r",
      render: row => (
        <span style={{ fontVariantNumeric: "tabular-nums", color: "var(--ink-2)" }}>
          {row.latencyMs} ms
        </span>
      ),
    },
    {
      key: "createdAt",
      header: "Timestamp",
      render: row => (
        <span style={{ color: "var(--ink-2)" }}>
          {formatDateTime(row.probedAt ?? row.createdAt)}
        </span>
      ),
    },
  ];

  const fiatColumns: Column<FiatPayoutDto>[] = [
    {
      key: "payoutId",
      header: "Payout ID",
      render: row => <CopyChip value={row.payoutId} label="payout ID" />,
    },
    {
      key: "method",
      header: "Method",
      render: row => (
        <Badge tone="info" hollow>
          {row.method}
        </Badge>
      ),
    },
    {
      key: "vendor",
      header: "Vendor",
      render: row => (
        <div>
          <div style={{ fontWeight: 500 }}>{row.vendorId}</div>
          {row.beneficiaryName && (
            <div style={{ fontSize: "0.75rem", color: "var(--ink-3)" }}>
              {row.beneficiaryName}
            </div>
          )}
        </div>
      ),
    },
    {
      key: "amount",
      header: "Amount",
      align: "r",
      render: row => (
        <span style={{ fontVariantNumeric: "tabular-nums", fontWeight: 600 }}>
          {formatUsdc(row.amountUsdc, { symbol: true })}
        </span>
      ),
    },
    {
      key: "fee",
      header: "Fee",
      align: "r",
      render: row => (
        <span style={{ fontVariantNumeric: "tabular-nums", color: "var(--ink-2)" }}>
          {formatUsdc(row.feeUsdc, { symbol: true })}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: row => <Badge tone={statusTone(row.status)}>{row.status}</Badge>,
    },
    {
      key: "trace",
      header: "Trace / Ref",
      render: row => {
        const ref =
          row.imadOmadTrace ||
          row.traceRef ||
          row.circlePayoutRef ||
          row.invoiceRef;
        return ref ? (
          <CopyChip value={ref} label="trace reference" />
        ) : (
          <span style={{ color: "var(--ink-3)" }}>—</span>
        );
      },
    },
    {
      key: "eta",
      header: "ETA",
      render: row => (
        <span style={{ color: "var(--ink-2)" }}>
          {row.eta ||
            (row.estimatedArrival
              ? formatDateTime(row.estimatedArrival)
              : "—")}
        </span>
      ),
    },
    {
      key: "createdAt",
      header: "Created",
      render: row => (
        <span style={{ color: "var(--ink-2)" }}>
          {formatDateTime(row.createdAt)}
        </span>
      ),
    },
  ];

  const vaultDailyPct = vault
    ? pctOf(vault.dailySpentUsdc, vault.dailyCapUsdc)
    : 0;

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {/* ── Top Header ── */}
      <header
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          gap: 16,
          flexWrap: "wrap",
        }}
      >
        <div>
          <h2
            style={{
              font: "600 var(--fs-4)/1.1 var(--font-figure)",
              margin: 0,
              color: "var(--ink)",
            }}
          >
            Payment Rails Hub
          </h2>
          <p
            style={{
              margin: "6px 0 0",
              maxWidth: "74ch",
              color: "var(--ink-2)",
              fontSize: "var(--fs-1)",
            }}
          >
            Unified settlement control plane across DisbursalVault on Arc Testnet,
            Modular Session Keys, EIP-712 ERC-3009 Authorizations, Gateway x402
            micropayments, and 5-method Fiat Payout rails.
          </p>
          {summary && (
            <div
              style={{
                display: "flex",
                gap: 12,
                flexWrap: "wrap",
                marginTop: 8,
                fontSize: "var(--fs-0)",
                color: "var(--ink-3)",
              }}
            >
              <span>
                Active rails:{" "}
                <strong style={{ color: "var(--ink)" }}>
                  {summary.activeRailsCount}
                </strong>
              </span>
              <span>·</span>
              <span>
                Total volume:{" "}
                <strong style={{ color: "var(--ink)" }}>
                  {formatUsdc(summary.totalVolumeUsdc, { symbol: true })}
                </strong>
              </span>
              <span>·</span>
              <span>Updated {formatDateTime(summary.updatedAt)}</span>
            </div>
          )}
        </div>
        <Button
          variant="secondary"
          loading={
            summaryLoading ||
            vaultLoading ||
            skLoading ||
            ercLoading ||
            x402Loading ||
            fiatLoading
          }
          onClick={() => void handleRefreshAll()}
        >
          Refresh
        </Button>
      </header>

      {isReadOnlyRole && (
        <Banner tone="gate" title="Read-Only Payment Rails View">
          Your current role ({upperRole || "VIEWER"}) has read-only access to payment rails
          telemetry and logs. Disbursal execution, session key creation/revocation, ERC-3009
          mandates, x402 probes, and fiat payouts are disabled.
        </Banner>
      )}

      {/* ── 5-Card Live Summary Strip ── */}
      {summaryError && (
        <Banner tone="danger" title="Could not load rails summary">
          {summaryError}
        </Banner>
      )}

      {summaryLoading && !summary ? (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
            gap: 12,
          }}
        >
          {[0, 1, 2, 3, 4].map(i => (
            <div
              key={i}
              style={{
                background: "var(--surface)",
                border: "1px solid var(--rule)",
                borderRadius: "var(--r-panel)",
                padding: 16,
                display: "grid",
                gap: 10,
              }}
            >
              <Skeleton w="60%" h={14} />
              <Skeleton w="80%" h={24} />
              <Skeleton w="45%" h={12} />
            </div>
          ))}
        </div>
      ) : summary && summary.rails.length > 0 ? (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
            gap: 12,
          }}
        >
          {summary.rails.map((item: RailSummaryItem, index: number) => {
            const railKey = item.id || item.rail || "";
            const tabTarget = mapRailKeyToTab(railKey);
            const selected = activeTab === tabTarget;
            const txTotal = item.txCount ?? item.count;
            const volumeUsdc = item.totalVolumeUsdc ?? item.volumeUsdc ?? 0;
            return (
              <button
                key={railKey || `${tabTarget}-${index}`}
                type="button"
                onClick={() => setActiveTab(tabTarget)}
                style={{
                  textAlign: "left",
                  cursor: "pointer",
                  background: selected
                    ? "var(--surface-elevated)"
                    : "var(--surface)",
                  border: selected
                    ? "1.5px solid var(--focus)"
                    : "1px solid var(--rule)",
                  borderRadius: "var(--r-panel)",
                  padding: "14px 16px",
                  display: "grid",
                  gap: 8,
                  color: "var(--ink)",
                  boxShadow: selected ? "var(--shadow-sm)" : "none",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                  }}
                >
                  <span
                    style={{
                      fontSize: "var(--fs-0)",
                      fontWeight: 600,
                      color: "var(--ink)",
                    }}
                  >
                    {item.label || item.name || railKey || "Rail"}
                  </span>
                  <Badge tone={statusTone(item.status)}>{item.status}</Badge>
                </div>
                <div
                  style={{
                    fontSize: "var(--fs-2)",
                    fontWeight: 600,
                    fontVariantNumeric: "tabular-nums",
                  }}
                >
                  {formatUsdc(volumeUsdc, { symbol: true })}
                </div>
                <div
                  style={{
                    fontSize: "var(--fs-0)",
                    color: "var(--ink-3)",
                    display: "flex",
                    justifyContent: "space-between",
                  }}
                >
                  <span>
                    {item.metricLabel
                      ? `${item.metricLabel}: ${item.metricValue ?? "—"}`
                      : txTotal !== undefined
                      ? `${txTotal} tx`
                      : item.description || "Click to inspect"}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      ) : !summaryLoading && !summaryError ? (
        <EmptyState title="No rail summary data returned by server" />
      ) : null}

      {/* ── 5-Tab Navigation Bar ── */}
      <Tabs<RailTabId>
        value={activeTab}
        onChange={setActiveTab}
        tabs={[
          {
            id: "disbursal",
            label: "DisbursalVault",
            count: vault?.recentDisbursals.length,
          },
          {
            id: "session-keys",
            label: "Session Keys",
            count: sessionKeysData?.activeCount,
          },
          {
            id: "erc3009",
            label: "ERC-3009 Authorizations",
            count: ercData?.authorizations.length,
          },
          {
            id: "x402",
            label: "Gateway x402",
            count: x402Data?.totalProbes,
          },
          {
            id: "fiat",
            label: "Fiat Payouts (5 Methods)",
            count: fiatData?.payouts.length,
          },
        ]}
      />

      {/* ═══════════════════════ TAB 1: DISBURSAL VAULT ═══════════════════════ */}
      {activeTab === "disbursal" && (
        <div style={{ display: "grid", gap: 16 }}>
          {vaultError && (
            <Banner tone="danger" title="DisbursalVault Error">
              {vaultError}
            </Banner>
          )}

          {vaultLoading && !vault ? (
            <Panel title="DisbursalVault Telemetry">
              <div style={{ display: "grid", gap: 12 }}>
                <Skeleton h={24} />
                <Skeleton h={24} />
              </div>
            </Panel>
          ) : vault ? (
            <>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                  gap: 12,
                }}
              >
                <MetricCard
                  label="Vault Contract"
                  value={<CopyChip value={vault.vaultAddress} label="vault address" />}
                  sub={
                    <span>
                      {vault.network} · Chain ID {vault.chainId}
                    </span>
                  }
                />
                <MetricCard
                  label="Vault Balance"
                  value={formatUsdc(vault.vaultBalanceUsdc, { symbol: true })}
                  sub={`Per-Tx Cap: ${formatUsdc(vault.perTxCapUsdc, { symbol: true })}`}
                />
                <MetricCard
                  label="Daily Spend / Cap"
                  value={`${formatUsdc(vault.dailySpentUsdc, { symbol: true })} / ${formatUsdc(
                    vault.dailyCapUsdc,
                    { symbol: true }
                  )}`}
                  sub={
                    <div style={{ display: "grid", gap: 4, marginTop: 4 }}>
                      <Meter
                        value={vaultDailyPct}
                        tone={
                          vaultDailyPct >= 90
                            ? "danger"
                            : vaultDailyPct >= 75
                            ? "gate"
                            : undefined
                        }
                      />
                      <span>{vaultDailyPct.toFixed(1)}% of daily cap used</span>
                    </div>
                  }
                />
                <MetricCard
                  label="Executor & Approver"
                  value={
                    <Badge tone={vault.executorGranted ? "auto" : "danger"}>
                      {vault.executorGranted
                        ? "EXECUTOR_ROLE Granted"
                        : "Executor Role Missing"}
                    </Badge>
                  }
                  sub={
                    <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 4 }}>
                      <span>Admin:</span>
                      <CopyChip value={vault.adminApprover} label="admin approver" />
                    </div>
                  }
                />
              </div>

              <Panel title="Execute / Simulate Disbursal">
                <form
                  onSubmit={handleExecuteDisbursal}
                  style={{ display: "grid", gap: 14 }}
                >
                  {dvSubmitError && (
                    <Banner tone="danger" title="Execution Failed">
                      {dvSubmitError}
                    </Banner>
                  )}

                  {dvResult && (
                    <Banner
                      tone={dvResult.simulated ? "info" : statusTone(dvResult.status)}
                      title={
                        dvResult.simulated
                          ? `Simulation Complete (${dvResult.status})`
                          : `Disbursal ${dvResult.status}`
                      }
                    >
                      <div style={{ display: "grid", gap: 6 }}>
                        <span>{dvResult.message}</span>
                        <div
                          style={{
                            display: "flex",
                            flexWrap: "wrap",
                            gap: 10,
                            alignItems: "center",
                          }}
                        >
                          <span>
                            Amount:{" "}
                            <strong>
                              {formatUsdc(dvResult.amountUsdc, { symbol: true })}
                            </strong>
                          </span>
                          <span>ID: {dvResult.executionId}</span>
                          {dvResult.txHash && (
                            <CopyChip value={dvResult.txHash} label="tx hash" />
                          )}
                          <CopyChip
                            value={dvResult.idempotencyKey}
                            label="idempotency key"
                          />
                        </div>
                      </div>
                    </Banner>
                  )}

                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                      gap: 12,
                    }}
                  >
                    <Field label="Account ID">
                      {(id, d) => (
                        <TextInput
                          id={id}
                          aria-describedby={d}
                          placeholder="e.g. acc_operating"
                          value={dvAccountId}
                          onChange={e => setDvAccountId(e.target.value)}
                        />
                      )}
                    </Field>
                    <Field label="Payout Address">
                      {(id, d) => (
                        <TextInput
                          id={id}
                          aria-describedby={d}
                          placeholder="0x..."
                          value={dvPayoutAddress}
                          onChange={e => setDvPayoutAddress(e.target.value)}
                        />
                      )}
                    </Field>
                    <Field label="Amount (USDC)">
                      {(id, d) => (
                        <UsdcInput
                          id={id}
                          describedBy={d}
                          value={dvAmountUsdc}
                          onChange={v => setDvAmountUsdc(v)}
                        />
                      )}
                    </Field>
                    <Field label="Invoice ID (optional)">
                      {(id, d) => (
                        <TextInput
                          id={id}
                          aria-describedby={d}
                          placeholder="INV-2026-001"
                          value={dvInvoiceId}
                          onChange={e => setDvInvoiceId(e.target.value)}
                        />
                      )}
                    </Field>
                    <Field label="Vendor ID (optional)">
                      {(id, d) => (
                        <TextInput
                          id={id}
                          aria-describedby={d}
                          placeholder="vnd_..."
                          value={dvVendorId}
                          onChange={e => setDvVendorId(e.target.value)}
                        />
                      )}
                    </Field>
                  </div>

                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 12,
                    }}
                  >
                    <Switch
                      checked={dvSimulateOnly}
                      onChange={setDvSimulateOnly}
                      label="Simulate only (dry-run without broadcasting on-chain)"
                    />
                    <Button type="submit" disabled={isReadOnlyRole} loading={dvSubmitting}>
                      {dvSimulateOnly ? "Simulate Disbursal" : "Execute Disbursal"}
                    </Button>
                  </div>
                </form>
              </Panel>

              <Panel title="Recent Disbursals">
                <DataTable
                  columns={disbursalColumns}
                  rows={vault.recentDisbursals}
                  rowKey={r =>
                    r.executionId ||
                    r.id ||
                    r.idempotencyKey ||
                    `${r.payoutAddress}-${r.executedAt}`
                  }
                  empty={
                    <EmptyState title="No vault disbursals yet">
                      Run a simulation or execute a disbursal above to record on-chain vault activity.
                    </EmptyState>
                  }
                />
              </Panel>
            </>
          ) : null}
        </div>
      )}

      {/* ═══════════════════════ TAB 2: SESSION KEYS ═══════════════════════ */}
      {activeTab === "session-keys" && (
        <div style={{ display: "grid", gap: 16 }}>
          {skError && (
            <Banner tone="danger" title="Session Keys Error">
              {skError}
            </Banner>
          )}
          {skActionError && (
            <Banner tone="danger" title="Session Key Action Failed">
              {skActionError}
            </Banner>
          )}
          {skActionSuccess && (
            <Banner tone="auto" title="Session Key Updated">
              {skActionSuccess}
            </Banner>
          )}

          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 12,
            }}
          >
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <Badge tone="auto">
                Active: {sessionKeysData?.activeCount ?? 0}
              </Badge>
              <Badge tone="danger" hollow>
                Revoked: {sessionKeysData?.revokedCount ?? 0}
              </Badge>
            </div>
            <Button
              variant={skFormOpen ? "secondary" : "primary"}
              disabled={isReadOnlyRole}
              onClick={() => setSkFormOpen(prev => !prev)}
            >
              {skFormOpen ? "Cancel" : "Create Session Key"}
            </Button>
          </div>

          {skFormOpen && (
            <Panel title="Create Modular Session Key">
              <form
                onSubmit={handleCreateSessionKey}
                style={{ display: "grid", gap: 14 }}
              >
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                    gap: 12,
                  }}
                >
                  <Field label="Account ID">
                    {(id, d) => (
                      <TextInput
                        id={id}
                        aria-describedby={d}
                        placeholder="e.g. acc_operating"
                        value={skAccountId}
                        onChange={e => setSkAccountId(e.target.value)}
                      />
                    )}
                  </Field>
                  <Field label="Allowed Recipient Address">
                    {(id, d) => (
                      <TextInput
                        id={id}
                        aria-describedby={d}
                        placeholder="0x..."
                        value={skRecipient}
                        onChange={e => setSkRecipient(e.target.value)}
                      />
                    )}
                  </Field>
                  <Field label="Max Amount Per Cycle (USDC)">
                    {(id, d) => (
                      <UsdcInput
                        id={id}
                        describedBy={d}
                        value={skMaxCycleUsdc}
                        onChange={v => setSkMaxCycleUsdc(v)}
                      />
                    )}
                  </Field>
                  <Field label="Cycle Duration">
                    {id => (
                      <Select
                        id={id}
                        value={skCycleSeconds}
                        onChange={setSkCycleSeconds}
                        options={[
                          { value: "86400", label: "Daily (86,400s)" },
                          { value: "604800", label: "Weekly (604,800s)" },
                          { value: "2592000", label: "Monthly (2,592,000s)" },
                        ]}
                      />
                    )}
                  </Field>
                  <Field label="Expiry (Days from now)">
                    {(id, d) => (
                      <TextInput
                        id={id}
                        aria-describedby={d}
                        type="number"
                        min={1}
                        max={365}
                        value={skExpiryDays}
                        onChange={e => setSkExpiryDays(e.target.value)}
                      />
                    )}
                  </Field>
                  <Field label="Public Key Hex (optional)">
                    {(id, d) => (
                      <TextInput
                        id={id}
                        aria-describedby={d}
                        placeholder="0x..."
                        value={skPublicKeyHex}
                        onChange={e => setSkPublicKeyHex(e.target.value)}
                      />
                    )}
                  </Field>
                </div>
                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <Button type="submit" disabled={isReadOnlyRole} loading={skCreating}>
                    Issue Session Key
                  </Button>
                </div>
              </form>
            </Panel>
          )}

          <Panel title="Scoped Session Keys">
            {skLoading && !sessionKeysData ? (
              <div style={{ display: "grid", gap: 10 }}>
                <Skeleton h={22} />
                <Skeleton h={22} />
              </div>
            ) : (
              <DataTable
                columns={sessionKeyColumns}
                rows={sessionKeysData?.sessionKeys ?? []}
                rowKey={r => r.sessionKeyId}
                empty={
                  <EmptyState title="No session keys issued">
                    Create a scoped session key to grant bounded autonomous spend to a specific recipient.
                  </EmptyState>
                }
              />
            )}
          </Panel>
        </div>
      )}

      {/* ═══════════════════════ TAB 3: ERC-3009 AUTHORIZATIONS ═══════════════════════ */}
      {activeTab === "erc3009" && (
        <div style={{ display: "grid", gap: 16 }}>
          {ercError && (
            <Banner tone="danger" title="ERC-3009 Error">
              {ercError}
            </Banner>
          )}

          {ercData && (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                gap: 12,
              }}
            >
              <MetricCard label="EIP-712 Chain ID" value={ercData.chainId} />
              <MetricCard
                label="USDC Verifying Contract"
                value={
                  <CopyChip
                    value={ercData.usdcContract}
                    label="USDC contract address"
                  />
                }
              />
              <MetricCard
                label="Connected Signer Wallet"
                value={
                  isConnected && connectedAddress ? (
                    <CopyChip value={connectedAddress} label="connected wallet" />
                  ) : (
                    <Badge tone="gate" hollow>
                      Wallet Disconnected (Manual Paste Enabled)
                    </Badge>
                  )
                }
              />
            </div>
          )}

          {/* Step 1: Prepare Mandate */}
          <Panel
            title="Step 1 · Prepare EIP-712 Mandate"
            actions={<Badge tone="info">POST /api/rails/erc3009/prepare</Badge>}
          >
            <form
              onSubmit={handlePrepareErc3009}
              style={{ display: "grid", gap: 14 }}
            >
              {ercSignError && (
                <Banner tone="danger" title="Preparation / Signing Error">
                  {ercSignError}
                </Banner>
              )}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                  gap: 12,
                }}
              >
                <Field
                  label="From (Authorizer Address)"
                  hint={
                    isConnected
                      ? "Auto-filled from connected wallet"
                      : "Enter signer address"
                  }
                >
                  {(id, d) => (
                    <TextInput
                      id={id}
                      aria-describedby={d}
                      placeholder="0x..."
                      value={ercFrom}
                      onChange={e => setErcFrom(e.target.value)}
                    />
                  )}
                </Field>
                <Field label="To (Recipient Address)">
                  {(id, d) => (
                    <TextInput
                      id={id}
                      aria-describedby={d}
                      placeholder="0x..."
                      value={ercTo}
                      onChange={e => setErcTo(e.target.value)}
                    />
                  )}
                </Field>
                <Field label="Amount (USDC)">
                  {(id, d) => (
                    <UsdcInput
                      id={id}
                      describedBy={d}
                      value={ercAmountUsdc}
                      onChange={v => setErcAmountUsdc(v)}
                    />
                  )}
                </Field>
                <Field label="ERC-3009 Method">
                  {id => (
                    <Select<Erc3009Method>
                      id={id}
                      value={ercMethod}
                      onChange={setErcMethod}
                      options={[
                        {
                          value: "transferWithAuthorization",
                          label: "transferWithAuthorization",
                        },
                        {
                          value: "receiveWithAuthorization",
                          label: "receiveWithAuthorization",
                        },
                      ]}
                    />
                  )}
                </Field>
                <Field label="Validity Window">
                  {id => (
                    <Select
                      id={id}
                      value={ercValidForSeconds}
                      onChange={setErcValidForSeconds}
                      options={[
                        { value: "900", label: "15 minutes (900s)" },
                        { value: "3600", label: "1 hour (3,600s)" },
                        { value: "86400", label: "24 hours (86,400s)" },
                      ]}
                    />
                  )}
                </Field>
              </div>
              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <Button type="submit" disabled={isReadOnlyRole} loading={ercPreparing}>
                  Prepare Mandate
                </Button>
              </div>
            </form>
          </Panel>

          {/* Step 2 & 3: Sign & Submit */}
          {ercPrepared && (
            <Panel
              title="Step 2 & 3 · Sign EIP-712 Typed Data & Submit Authorization"
              actions={<Badge tone="gate">Nonce Ready</Badge>}
            >
              <div style={{ display: "grid", gap: 14 }}>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
                    gap: 10,
                  }}
                >
                  <MetricCard
                    label="Domain Chain ID"
                    value={String(ercPrepared.typedData.domain.chainId ?? ercPrepared.chainId)}
                  />
                  <MetricCard
                    label="Verifying Contract"
                    value={
                      <CopyChip
                        value={
                          ercPrepared.typedData.domain.verifyingContract ||
                          ercPrepared.usdcContract
                        }
                        label="verifying contract"
                      />
                    }
                  />
                  <MetricCard
                    label="Replay-Protection Nonce"
                    value={<CopyChip value={ercPrepared.nonce} label="nonce" />}
                  />
                  <MetricCard
                    label="Raw Value (6 dec)"
                    value={ercPrepared.amountRaw}
                    sub={`Valid until ${formatDateTime(ercPrepared.validBefore)}`}
                  />
                </div>

                <pre
                  style={{
                    margin: 0,
                    padding: 12,
                    borderRadius: "var(--r-ctl)",
                    background: "var(--sunken)",
                    border: "1px solid var(--rule)",
                    fontFamily: "var(--font-hash)",
                    fontSize: "0.75rem",
                    overflowX: "auto",
                    maxHeight: 200,
                    color: "var(--ink-2)",
                  }}
                >
                  {JSON.stringify(ercPrepared.typedData, null, 2)}
                </pre>

                <div
                  style={{
                    display: "flex",
                    gap: 12,
                    alignItems: "flex-end",
                    flexWrap: "wrap",
                  }}
                >
                  <Button
                    type="button"
                    variant="secondary"
                    loading={signingTypedData}
                    disabled={isReadOnlyRole || !isConnected}
                    onClick={() => void handleSignErc3009WithWallet()}
                  >
                    Sign with Wallet (EIP-712)
                  </Button>
                  <div style={{ flex: "1 1 320px" }}>
                    <Field
                      label="EIP-712 Signature Hex"
                      hint="Populated by wallet signing or paste a valid 65-byte hex signature for headless testing"
                    >
                      {(id, d) => (
                        <TextInput
                          id={id}
                          aria-describedby={d}
                          disabled={isReadOnlyRole}
                          placeholder="0x..."
                          value={ercSignature}
                          onChange={e => setErcSignature(e.target.value)}
                        />
                      )}
                    </Field>
                  </div>
                  <Button
                    type="button"
                    loading={ercSubmitting}
                    disabled={isReadOnlyRole || !ercSignature.trim()}
                    onClick={() => void handleSubmitErc3009()}
                  >
                    Submit Signed Authorization
                  </Button>
                </div>
              </div>
            </Panel>
          )}

          {ercSubmitError && (
            <Banner tone="danger" title="Submission Failed">
              {ercSubmitError}
            </Banner>
          )}

          {ercSubmitResult && (
            <Banner
              tone={statusTone(ercSubmitResult.status)}
              title={`Authorization ${ercSubmitResult.status}`}
            >
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: 10,
                  alignItems: "center",
                }}
              >
                <span>
                  Amount:{" "}
                  <strong>
                    {formatUsdc(ercSubmitResult.amountUsdc, { symbol: true })}
                  </strong>
                </span>
                <CopyChip value={ercSubmitResult.nonce} label="nonce" />
                {ercSubmitResult.txHash && (
                  <CopyChip value={ercSubmitResult.txHash} label="tx hash" />
                )}
              </div>
            </Banner>
          )}

          <Panel title="Recent Authorizations & Replay-Protection Log">
            {ercLoading && !ercData ? (
              <div style={{ display: "grid", gap: 10 }}>
                <Skeleton h={22} />
                <Skeleton h={22} />
              </div>
            ) : (
              <DataTable
                columns={erc3009Columns}
                rows={ercData?.authorizations ?? []}
                rowKey={r => r.nonce}
                empty={
                  <EmptyState title="No ERC-3009 authorizations recorded yet">
                    Prepare, sign, and submit a gasless USDC authorization mandate above.
                  </EmptyState>
                }
              />
            )}
          </Panel>
        </div>
      )}

      {/* ═══════════════════════ TAB 4: GATEWAY X402 ═══════════════════════ */}
      {activeTab === "x402" && (
        <div style={{ display: "grid", gap: 16 }}>
          {x402Error && (
            <Banner tone="danger" title="Gateway x402 Error">
              {x402Error}
            </Banner>
          )}

          {x402Data && (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                gap: 12,
              }}
            >
              <MetricCard
                label="Auto-Pay Cap"
                value={formatUsdc(x402Data.autoPayCapUsdc, { symbol: true })}
                sub="Autonomous per-call ceiling"
              />
              <MetricCard
                label="Total x402 Probes"
                value={x402Data.totalProbes}
                sub="Logged HTTP 402 inspections & payments"
              />
            </div>
          )}

          <Panel title="Interactive x402 Test Probe">
            <form
              onSubmit={handleProbeX402}
              style={{ display: "grid", gap: 14 }}
            >
              {x402ProbeError && (
                <Banner tone="danger" title="Probe Failed">
                  {x402ProbeError}
                </Banner>
              )}

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                  gap: 12,
                }}
              >
                <div style={{ gridColumn: "span 2" }}>
                  <Field label="Target Endpoint URL">
                    {(id, d) => (
                      <TextInput
                        id={id}
                        aria-describedby={d}
                        placeholder="https://api.example.com/v1/paid-resource"
                        value={x402Url}
                        onChange={e => setX402Url(e.target.value)}
                      />
                    )}
                  </Field>
                </div>
                <Field label="HTTP Method">
                  {id => (
                    <Select<"GET" | "POST">
                      id={id}
                      value={x402Method}
                      onChange={setX402Method}
                      options={[
                        { value: "GET", label: "GET" },
                        { value: "POST", label: "POST" },
                      ]}
                    />
                  )}
                </Field>
                <Field label="Max Auto-Pay Cap (USDC)">
                  {(id, d) => (
                    <UsdcInput
                      id={id}
                      describedBy={d}
                      value={x402MaxPrice}
                      onChange={v => setX402MaxPrice(v)}
                    />
                  )}
                </Field>
              </div>

              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 12,
                }}
              >
                <Switch
                  checked={x402DryRun}
                  onChange={setX402DryRun}
                  label="Dry-run probe (inspect HTTP 402 headers without settling)"
                />
                <Button type="submit" disabled={isReadOnlyRole} loading={x402Probing}>
                  Probe Endpoint
                </Button>
              </div>
            </form>

            {x402ProbeResult && (
              <div
                style={{
                  marginTop: 16,
                  padding: 14,
                  borderRadius: "var(--r-panel)",
                  border: "1px solid var(--rule)",
                  background: "var(--sunken)",
                  display: "grid",
                  gap: 10,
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
                  <strong style={{ color: "var(--ink)" }}>Live Probe Result</strong>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <Badge
                      tone={
                        x402ProbeResult.httpStatus === 402
                          ? "gate"
                          : x402ProbeResult.httpStatus < 300
                          ? "auto"
                          : "danger"
                      }
                    >
                      HTTP {x402ProbeResult.httpStatus}
                    </Badge>
                    {(() => {
                      const challengeDetected =
                        x402ProbeResult.challengeDetected ??
                        x402ProbeResult.paymentRequired ??
                        x402ProbeResult.httpStatus === 402;
                      return (
                        <Badge tone={challengeDetected ? "gate" : "neutral"}>
                          {challengeDetected
                            ? "Payment Required (402)"
                            : "No Payment Required"}
                        </Badge>
                      );
                    })()}
                    <Badge tone={statusTone(x402ProbeResult.status)}>
                      {x402ProbeResult.status}
                    </Badge>
                  </div>
                </div>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
                    gap: 10,
                    fontSize: "var(--fs-0)",
                  }}
                >
                  <div>
                    <span style={{ color: "var(--ink-3)" }}>Detected Price: </span>
                    <strong>
                      {(() => {
                        const amount =
                          x402ProbeResult.amountUsdc ??
                          x402ProbeResult.priceUsdc;
                        return amount !== null && amount !== undefined
                          ? formatUsdc(amount, { symbol: true })
                          : "—";
                      })()}
                    </strong>
                  </div>
                  <div>
                    <span style={{ color: "var(--ink-3)" }}>Scheme: </span>
                    <strong>{x402ProbeResult.scheme || "—"}</strong>
                  </div>
                  <div>
                    <span style={{ color: "var(--ink-3)" }}>Latency: </span>
                    <strong>{x402ProbeResult.latencyMs} ms</strong>
                  </div>
                  <div>
                    <span style={{ color: "var(--ink-3)" }}>PayTo: </span>
                    {x402ProbeResult.payTo ? (
                      <CopyChip value={x402ProbeResult.payTo} label="payTo address" />
                    ) : (
                      <span>—</span>
                    )}
                  </div>
                </div>
                {x402ProbeResult.message && (
                  <div style={{ fontSize: "var(--fs-0)", color: "var(--ink-2)" }}>
                    {x402ProbeResult.message}
                  </div>
                )}
              </div>
            )}
          </Panel>

          <Panel title="x402 Micropayment Logs">
            {x402Loading && !x402Data ? (
              <div style={{ display: "grid", gap: 10 }}>
                <Skeleton h={22} />
                <Skeleton h={22} />
              </div>
            ) : (
              <DataTable
                columns={x402Columns}
                rows={x402Data?.logs ?? []}
                rowKey={r =>
                  r.id ||
                  r.logId ||
                  `${r.url}-${r.probedAt || r.createdAt || ""}-${r.latencyMs}`
                }
                empty={
                  <EmptyState title="No x402 probe logs yet">
                    Probe a pay-per-call HTTP endpoint above to inspect 402 challenges and micropayments.
                  </EmptyState>
                }
              />
            )}
          </Panel>
        </div>
      )}

      {/* ═══════════════════════ TAB 5: FIAT PAYOUTS (5 METHODS) ═══════════════════════ */}
      {activeTab === "fiat" && (
        <div style={{ display: "grid", gap: 16 }}>
          {fiatError && (
            <Banner tone="danger" title="Fiat Payouts Error">
              {fiatError}
            </Banner>
          )}

          {/* 5 Method Cards */}
          {fiatLoading && !fiatData ? (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
                gap: 12,
              }}
            >
              {[0, 1, 2, 3, 4].map(i => (
                <div
                  key={i}
                  style={{
                    background: "var(--surface)",
                    border: "1px solid var(--rule)",
                    borderRadius: "var(--r-panel)",
                    padding: 16,
                    display: "grid",
                    gap: 8,
                  }}
                >
                  <Skeleton w="50%" h={16} />
                  <Skeleton w="70%" h={14} />
                  <Skeleton w="60%" h={14} />
                </div>
              ))}
            </div>
          ) : fiatData && fiatData.methods.length > 0 ? (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
                gap: 12,
              }}
            >
              {fiatData.methods.map((m: FiatMethodInfo) => {
                const selected = fiatMethod === m.method;
                const feeVal =
                  m.feeEstimateUsdc ?? m.estimatedFeeUsdc ?? m.feeUsdc;
                return (
                  <button
                    key={m.method}
                    type="button"
                    onClick={() => setFiatMethod(m.method)}
                    style={{
                      textAlign: "left",
                      cursor: "pointer",
                      background: selected
                        ? "var(--surface-elevated)"
                        : "var(--surface)",
                      border: selected
                        ? "1.5px solid var(--focus)"
                        : "1px solid var(--rule)",
                      borderRadius: "var(--r-panel)",
                      padding: "14px 16px",
                      display: "grid",
                      gap: 6,
                      color: "var(--ink)",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 6,
                      }}
                    >
                      <strong>{m.label || m.name || m.method}</strong>
                      <Badge tone={m.available ? "auto" : "danger"}>
                        {m.available ? "Available" : "Unavailable"}
                      </Badge>
                    </div>
                    <div
                      style={{
                        fontSize: "var(--fs-0)",
                        color: "var(--ink-2)",
                      }}
                    >
                      {m.currency} · ETA: {m.settlementEta || m.eta || "—"}
                    </div>
                    <div
                      style={{
                        fontSize: "var(--fs-0)",
                        color: "var(--ink-3)",
                      }}
                    >
                      Fee:{" "}
                      {m.feeDescription
                        ? m.feeDescription
                        : feeVal !== undefined
                        ? formatUsdc(feeVal, { symbol: true })
                        : "—"}
                    </div>
                    <div
                      style={{
                        fontSize: "0.75rem",
                        color: "var(--ink-3)",
                      }}
                    >
                      Provider: {m.provider}
                    </div>
                  </button>
                );
              })}
            </div>
          ) : !fiatLoading && !fiatError ? (
            <EmptyState title="No fiat payout methods configured" />
          ) : null}

          <Panel
            title="Dispatch Fiat Payout"
            actions={<Badge tone="info">{fiatMethod}</Badge>}
          >
            <form
              onSubmit={handleDispatchFiat}
              style={{ display: "grid", gap: 14 }}
            >
              {fiatDispatchError && (
                <Banner tone="danger" title="Dispatch Failed">
                  {fiatDispatchError}
                </Banner>
              )}

              {fiatDispatchResult && (
                <Banner
                  tone={statusTone(fiatDispatchResult.status)}
                  title={`Fiat Payout ${fiatDispatchResult.status}`}
                >
                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      gap: 10,
                      alignItems: "center",
                    }}
                  >
                    <CopyChip
                      value={fiatDispatchResult.payoutId}
                      label="payout ID"
                    />
                    <span>
                      {fiatDispatchResult.method} ·{" "}
                      <strong>
                        {formatUsdc(fiatDispatchResult.amountUsdc, {
                          symbol: true,
                        })}
                      </strong>{" "}
                      (Fee:{" "}
                      {formatUsdc(fiatDispatchResult.feeUsdc, { symbol: true })})
                    </span>
                    {(fiatDispatchResult.eta ||
                      fiatDispatchResult.estimatedArrival) && (
                      <span>
                        ETA:{" "}
                        {fiatDispatchResult.eta ||
                          formatDateTime(fiatDispatchResult.estimatedArrival)}
                      </span>
                    )}
                  </div>
                </Banner>
              )}

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
                  gap: 12,
                }}
              >
                <Field label="Account ID">
                  {(id, d) => (
                    <TextInput
                      id={id}
                      aria-describedby={d}
                      placeholder="e.g. acc_operating"
                      value={fiatAccountId}
                      onChange={e => setFiatAccountId(e.target.value)}
                    />
                  )}
                </Field>
                <Field label="Vendor ID">
                  {(id, d) => (
                    <TextInput
                      id={id}
                      aria-describedby={d}
                      placeholder="e.g. vnd_aws"
                      value={fiatVendorId}
                      onChange={e => setFiatVendorId(e.target.value)}
                    />
                  )}
                </Field>
                <Field label="Amount (USDC)">
                  {(id, d) => (
                    <UsdcInput
                      id={id}
                      describedBy={d}
                      value={fiatAmountUsdc}
                      onChange={v => setFiatAmountUsdc(v)}
                    />
                  )}
                </Field>
                <Field label="Fiat Rail Method">
                  {id => (
                    <Select<FiatMethodCode>
                      id={id}
                      value={fiatMethod}
                      onChange={setFiatMethod}
                      options={[
                        { value: "ACH", label: "ACH" },
                        { value: "WIRE", label: "WIRE" },
                        { value: "SEPA", label: "SEPA" },
                        { value: "FASTER_PAYMENTS", label: "FASTER_PAYMENTS" },
                        { value: "INSTANT_RTP", label: "INSTANT_RTP" },
                      ]}
                    />
                  )}
                </Field>
                <Field label="Invoice Reference (optional)">
                  {(id, d) => (
                    <TextInput
                      id={id}
                      aria-describedby={d}
                      placeholder="INV-2026-042"
                      value={fiatInvoiceRef}
                      onChange={e => setFiatInvoiceRef(e.target.value)}
                    />
                  )}
                </Field>
              </div>

              <div
                style={{
                  borderTop: "1px solid var(--rule)",
                  paddingTop: 12,
                  display: "grid",
                  gap: 10,
                }}
              >
                <strong style={{ fontSize: "var(--fs-0)", color: "var(--ink-2)" }}>
                  Beneficiary Bank Details
                </strong>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
                    gap: 12,
                  }}
                >
                  <Field label="Account Holder Name">
                    {(id, d) => (
                      <TextInput
                        id={id}
                        aria-describedby={d}
                        placeholder="Acme Cloud Services LLC"
                        value={fiatHolderName}
                        onChange={e => setFiatHolderName(e.target.value)}
                      />
                    )}
                  </Field>
                  <Field label="Account Number / IBAN">
                    {(id, d) => (
                      <TextInput
                        id={id}
                        aria-describedby={d}
                        placeholder="Account # or IBAN"
                        value={fiatAccountNumber}
                        onChange={e => setFiatAccountNumber(e.target.value)}
                      />
                    )}
                  </Field>
                  <Field label="Routing / SWIFT / Sort Code">
                    {(id, d) => (
                      <TextInput
                        id={id}
                        aria-describedby={d}
                        placeholder="021000021 / CHASUS33"
                        value={fiatRoutingCode}
                        onChange={e => setFiatRoutingCode(e.target.value)}
                      />
                    )}
                  </Field>
                  <Field label="Bank Country (ISO-2)">
                    {(id, d) => (
                      <TextInput
                        id={id}
                        aria-describedby={d}
                        placeholder="US, GB, DE..."
                        maxLength={2}
                        value={fiatBankCountry}
                        onChange={e => setFiatBankCountry(e.target.value)}
                      />
                    )}
                  </Field>
                  <Field label="Bank Name (optional)">
                    {(id, d) => (
                      <TextInput
                        id={id}
                        aria-describedby={d}
                        placeholder="JPMorgan Chase"
                        value={fiatBankName}
                        onChange={e => setFiatBankName(e.target.value)}
                      />
                    )}
                  </Field>
                </div>
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <Button type="submit" disabled={isReadOnlyRole} loading={fiatDispatching}>
                  Dispatch {fiatMethod} Payout
                </Button>
              </div>
            </form>
          </Panel>

          <Panel title="Fiat Payout History">
            {fiatLoading && !fiatData ? (
              <div style={{ display: "grid", gap: 10 }}>
                <Skeleton h={22} />
                <Skeleton h={22} />
              </div>
            ) : (
              <DataTable
                columns={fiatColumns}
                rows={fiatData?.payouts ?? []}
                rowKey={r => r.payoutId}
                empty={
                  <EmptyState title="No fiat payouts dispatched yet">
                    Select one of the 5 fiat methods above and dispatch a payout to track settlement.
                  </EmptyState>
                }
              />
            )}
          </Panel>
        </div>
      )}
    </div>
  );
}

export default PaymentRailsHubView;
