import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useAccount, useSignTypedData } from "wagmi";
import {
  Badge,
  Banner,
  Button,
  CopyChip,
  EmptyState,
  Field,
  Panel,
  Select,
  Skeleton,
  TextInput,
  UsdcInput,
  type Tone,
} from "../primitives";
import { FIAT_LABEL, RAIL_LABEL, RailBadge } from "../domain";
import { useTreasury } from "../context/TreasuryContext";
import { formatUsdc, isUsdc, toMicro } from "../money";
import {
  getVendorDetail,
  getVendors,
  payVendor,
  type PayVendorRequest,
  type PayVendorResponse,
  type VendorBankItem,
} from "../api/payablesPhase2Api";
import type * as T from "../types";

const STEP_LABELS = [
  "Select Vendor",
  "Amount & Invoice",
  "Payment Rail",
  "Policy Pre-Check",
  "Sign & Authorize",
  "Execution Receipt",
] as const;

interface VendorOption {
  vendorId: string;
  name: string;
  verifiedPayoutAddress?: string;
  changeLock: boolean;
  authorizedCategory: string;
  preferredRail: T.PaymentRail;
  paymentEndpointUrl?: string;
  verifiedByAdmin?: string;
  allowlisted?: boolean;
}

const RAIL_CARDS: Array<{
  rail: T.PaymentRail;
  index: number;
  title: string;
  subtitle: string;
  badge: string;
  tone: Tone;
}> = [
  {
    rail: "DISBURSAL_VAULT",
    index: 1,
    title: "Rail 1 — DisbursalVault",
    subtitle: "On-chain Smart Vault on Arc L1 for allowlisted corporate payees with atomic ledger anchoring.",
    badge: "On-Chain Vault",
    tone: "liquid",
  },
  {
    rail: "MODULAR_SESSION_KEY",
    index: 2,
    title: "Rail 2 — Modular Session Key",
    subtitle: "Scoped ERC-7579 session key execution within pre-authorized spend & category caps.",
    badge: "ERC-7579 Scoped",
    tone: "auto",
  },
  {
    rail: "ERC3009_AUTHORIZATION",
    index: 3,
    title: "Rail 3 — ERC-3009 Authorization",
    subtitle: "Gasless signed transferWithAuthorization mandate settled directly in USDC.",
    badge: "Gasless Mandate",
    tone: "invested",
  },
  {
    rail: "GATEWAY_X402",
    index: 4,
    title: "Rail 4 — Gateway x402",
    subtitle: "Pay-per-call HTTP 402 settlement directly to a vendor's programmatic payment endpoint URL.",
    badge: "HTTP 402 API",
    tone: "info",
  },
  {
    rail: "FIAT_PAYOUT",
    index: 5,
    title: "Rail 5 — Circle Fiat Payout",
    subtitle: "Convert USDC to bank wire or card settlement via Circle Mint (Fedwire, ACH, SEPA, SWIFT, Push-to-Card).",
    badge: "Bank & Card",
    tone: "gate",
  },
];

const FIAT_SUBMETHODS: T.FiatSubMethod[] = [
  "FEDWIRE",
  "ACH",
  "SEPA",
  "SWIFT",
  "PUSH_TO_CARD",
];

function normalizeVendor(raw: any): VendorOption {
  const railRaw = String(raw?.preferredRail || raw?.payoutRail || "DISBURSAL_VAULT").toUpperCase();
  const validRails: T.PaymentRail[] = [
    "DISBURSAL_VAULT",
    "MODULAR_SESSION_KEY",
    "ERC3009_AUTHORIZATION",
    "GATEWAY_X402",
    "FIAT_PAYOUT",
  ];
  const preferredRail: T.PaymentRail = validRails.includes(railRaw as T.PaymentRail)
    ? (railRaw as T.PaymentRail)
    : "DISBURSAL_VAULT";

  return {
    vendorId: String(raw?.vendorId || raw?.vendor_id || raw?.id || ""),
    name: String(raw?.name || raw?.vendorName || raw?.vendor_name || "Unnamed Vendor"),
    verifiedPayoutAddress:
      raw?.verifiedPayoutAddress || raw?.verified_payout_address || raw?.payoutAddress || undefined,
    changeLock: raw?.changeLock !== undefined ? Boolean(raw.changeLock) : Boolean(raw?.change_lock ?? true),
    authorizedCategory: String(raw?.authorizedCategory || raw?.authorized_category || "GENERAL_OPEX"),
    preferredRail,
    paymentEndpointUrl: raw?.paymentEndpointUrl || raw?.payment_endpoint_url || undefined,
    verifiedByAdmin: raw?.verifiedByAdmin || raw?.verified_by_admin || undefined,
    allowlisted: raw?.allowlisted ?? raw?.isAllowlisted ?? undefined,
  };
}

function formatBeneficiaryLabel(item: VendorBankItem): string {
  if (item.cardLast4 || item.cardNetwork) {
    const net = item.paymentSubMethod || item.cardNetwork || "PUSH_TO_CARD";
    return `[${net}] ${item.accountHolderName} — Card •••• ${item.cardLast4 || "****"}`;
  }
  const sub = item.paymentSubMethod || "BANK";
  const acctTail = item.ibanAccountNumber
    ? `••••${item.ibanAccountNumber.slice(-4)}`
    : "••••";
  const bankPart = item.bankName ? ` (${item.bankName})` : "";
  const routingPart = item.routingSwift ? ` / ${item.routingSwift}` : "";
  return `[${sub}] ${item.accountHolderName}${bankPart} — ${acctTail}${routingPart}`;
}

function statusTone(status?: string): Tone {
  const s = (status || "").toUpperCase();
  if (s === "EXECUTED" || s === "SETTLED" || s === "COMPLETED" || s === "PASSED") return "auto";
  if (s === "PROCESSING" || s === "INITIATED" || s === "PENDING_SETTLEMENT") return "info";
  if (s === "ESCALATED_TO_SPRS" || s === "ESCALATED" || s === "PENDING" || s === "AWAITING_APPROVAL" || s === "WARN") return "gate";
  if (s === "FAILED" || s === "REJECTED" || s === "BLOCKED") return "danger";
  return "neutral";
}

export function PayVendorView() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { accounts, refreshData, circuitBreakerTripped } = useTreasury();
  const { address: connectedWallet, isConnected } = useAccount();
  const { signTypedDataAsync } = useSignTypedData();

  const preselectedVendorId = searchParams.get("vendorId") || "";

  // Wizard step state (1..6)
  const [step, setStep] = useState<number>(1);
  const [completedSteps, setCompletedSteps] = useState<number[]>([]);

  // Step 1: Vendor selection
  const [vendors, setVendors] = useState<VendorOption[]>([]);
  const [vendorsLoading, setVendorsLoading] = useState<boolean>(true);
  const [vendorsError, setVendorsError] = useState<string | null>(null);
  const [vendorSearch, setVendorSearch] = useState<string>("");
  const [selectedVendorId, setSelectedVendorId] = useState<string>(preselectedVendorId);

  // Step 2: Amount & Invoice details
  const [accountId, setAccountId] = useState<string>("");
  const [amountUsdc, setAmountUsdc] = useState<string>("");
  const [invoiceRef, setInvoiceRef] = useState<string>("");
  const [poRef, setPoRef] = useState<string>("");
  const [reason, setReason] = useState<string>("");

  // Step 3: Rail selection
  const [rail, setRail] = useState<T.PaymentRail>("DISBURSAL_VAULT");
  const [fiatSubMethod, setFiatSubMethod] = useState<T.FiatSubMethod>("FEDWIRE");
  const [endpointUrl, setEndpointUrl] = useState<string>("");
  const [vendorBanks, setVendorBanks] = useState<VendorBankItem[]>([]);
  const [vendorCards, setVendorCards] = useState<VendorBankItem[]>([]);
  const [vendorDetailLoading, setVendorDetailLoading] = useState<boolean>(false);
  const [selectedBankAccountId, setSelectedBankAccountId] = useState<string>("");

  // Step 4: Policy & Balance Pre-Check
  const [precheckLoading, setPrecheckLoading] = useState<boolean>(false);
  const [precheckError, setPrecheckError] = useState<string | null>(null);
  const [precheckResult, setPrecheckResult] = useState<PayVendorResponse | null>(null);

  // Step 5: Authorization & EIP-712 Signing
  const [sprsRequestId, setSprsRequestId] = useState<string>("");
  const [clearanceCode, setClearanceCode] = useState<string>("");
  const [eip712Signature, setEip712Signature] = useState<string>("");
  const [signedTypedData, setSignedTypedData] = useState<Record<string, any> | null>(null);
  const [signingWallet, setSigningWallet] = useState<boolean>(false);
  const [signError, setSignError] = useState<string | null>(null);
  const [executing, setExecuting] = useState<boolean>(false);
  const [execError, setExecError] = useState<string | null>(null);

  // Step 6: Execution Receipt
  const [receipt, setReceipt] = useState<PayVendorResponse | null>(null);

  // Load vendors
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setVendorsLoading(true);
      setVendorsError(null);

      try {
        const res = await getVendors();
        if (cancelled) return;
        if (res.success) {
          const rawList = res.data?.vendors ?? res.vendors ?? (Array.isArray(res.data) ? res.data : []);
          const list = Array.isArray(rawList) ? rawList.map(normalizeVendor) : [];
          setVendors(list);
          if (preselectedVendorId && list.some((v) => v.vendorId === preselectedVendorId)) {
            setSelectedVendorId(preselectedVendorId);
          }
        } else {
          setVendors([]);
          setVendorsError(res.error || "Failed to load vendors from backend.");
        }
      } catch (err: any) {
        if (!cancelled) {
          setVendors([]);
          setVendorsError(err?.message || "Network error while loading vendors.");
        }
      } finally {
        if (!cancelled) setVendorsLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [preselectedVendorId]);

  // Default paying account to first non-payroll active account
  useEffect(() => {
    if (!accountId && accounts.length > 0) {
      const preferred =
        accounts.find((a) => a.isActive && a.role !== "PAYROLL" && !a.excludeFromWaterfall) ||
        accounts.find((a) => a.isActive) ||
        accounts[0];
      if (preferred) setAccountId(preferred.accountId);
    }
  }, [accounts, accountId]);

  const selectedVendor = useMemo(
    () => vendors.find((v) => v.vendorId === selectedVendorId) || null,
    [vendors, selectedVendorId]
  );

  const selectedAccount = useMemo(
    () => accounts.find((a) => a.accountId === accountId) || null,
    [accounts, accountId]
  );

  // Sync preferred rail & endpoint when vendor changes
  useEffect(() => {
    if (selectedVendor) {
      setRail(selectedVendor.preferredRail);
      setEndpointUrl(selectedVendor.paymentEndpointUrl || "");
    }
  }, [selectedVendor]);

  // Load saved vendor banks & cards when vendor selection changes (Blocker 18)
  useEffect(() => {
    let cancelled = false;
    setSelectedBankAccountId("");
    setVendorBanks([]);
    setVendorCards([]);

    if (!selectedVendorId) {
      setVendorDetailLoading(false);
      return;
    }

    (async () => {
      setVendorDetailLoading(true);
      try {
        const res = await getVendorDetail(selectedVendorId);
        if (cancelled) return;
        if (res.success) {
          const data: any = res.data ?? res;
          const banks: VendorBankItem[] = Array.isArray(data?.banks) ? data.banks : [];
          const cards: VendorBankItem[] = Array.isArray(data?.cards) ? data.cards : [];
          setVendorBanks(banks);
          setVendorCards(cards);
          const firstAvailable = banks[0] || cards[0];
          if (firstAvailable?.bankAccountId) {
            setSelectedBankAccountId(firstAvailable.bankAccountId);
          }
        }
      } catch {
        // Gracefully ignore detail fetch errors; user can still manage banks in /vendors
      } finally {
        if (!cancelled) setVendorDetailLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [selectedVendorId]);

  const beneficiaryAccounts = useMemo(
    () => [...vendorBanks, ...vendorCards],
    [vendorBanks, vendorCards]
  );

  const selectedBeneficiary = useMemo(
    () => beneficiaryAccounts.find((b) => b.bankAccountId === selectedBankAccountId) || null,
    [beneficiaryAccounts, selectedBankAccountId]
  );

  const filteredVendors = useMemo(() => {
    const q = vendorSearch.trim().toLowerCase();
    if (!q) return vendors;
    return vendors.filter(
      (v) =>
        v.name.toLowerCase().includes(q) ||
        v.vendorId.toLowerCase().includes(q) ||
        v.authorizedCategory.toLowerCase().includes(q) ||
        (v.verifiedPayoutAddress || "").toLowerCase().includes(q)
    );
  }, [vendors, vendorSearch]);

  const amountValid = useMemo(() => {
    if (!amountUsdc || !isUsdc(amountUsdc)) return false;
    try {
      return toMicro(amountUsdc) > 0n;
    } catch {
      return false;
    }
  }, [amountUsdc]);

  const requiresPo = useMemo(() => {
    if (!amountValid) return false;
    try {
      return toMicro(amountUsdc) >= 1_000_000_000n; // >= $1,000.000000
    } catch {
      return false;
    }
  }, [amountUsdc, amountValid]);

  const isPayrollProtected = useMemo(() => {
    if (!selectedAccount) return false;
    const isPayrollAcct =
      selectedAccount.role === "PAYROLL" || selectedAccount.excludeFromWaterfall;
    const isPayrollVendor = selectedVendor?.authorizedCategory === "PAYROLL";
    return isPayrollAcct && !isPayrollVendor;
  }, [selectedAccount, selectedVendor]);

  const hasSufficientLiquid = useMemo(() => {
    if (!selectedAccount || !amountValid) return false;
    try {
      return toMicro(selectedAccount.liquidUsdc) >= toMicro(amountUsdc);
    } catch {
      return false;
    }
  }, [selectedAccount, amountUsdc, amountValid]);

  const buildPayload = useCallback(
    (dryRun: boolean): PayVendorRequest => {
      const payload: PayVendorRequest = {
        vendorId: selectedVendorId,
        primaryAccountId: accountId,
        amountUsdc,
        rail,
        subMethod: rail === "FIAT_PAYOUT" ? fiatSubMethod : undefined,
        bankAccountId:
          rail === "FIAT_PAYOUT" && selectedBankAccountId
            ? selectedBankAccountId
            : undefined,
        invoiceRef: invoiceRef.trim() || undefined,
        poReference: poRef.trim() || undefined,
        declaredReason: reason.trim() || "Vendor disbursement",
        payoutAddress: selectedVendor?.verifiedPayoutAddress || undefined,
        paymentEndpointUrl:
          rail === "GATEWAY_X402" && endpointUrl.trim() ? endpointUrl.trim() : undefined,
        dryRun,
      };

      if (!dryRun) {
        if (sprsRequestId.trim()) payload.sprsRequestId = sprsRequestId.trim();
        if (clearanceCode.trim()) payload.clearanceCode = clearanceCode.trim();
        if (eip712Signature.trim()) {
          payload.adminSignature = eip712Signature.trim();
          if (signedTypedData) payload.typedData = signedTypedData;
        }
      }
      return payload;
    },
    [
      selectedVendorId,
      selectedVendor,
      accountId,
      amountUsdc,
      rail,
      invoiceRef,
      poRef,
      reason,
      fiatSubMethod,
      selectedBankAccountId,
      endpointUrl,
      sprsRequestId,
      clearanceCode,
      eip712Signature,
      signedTypedData,
    ]
  );

  const runPrecheck = useCallback(async () => {
    setPrecheckLoading(true);
    setPrecheckError(null);
    setPrecheckResult(null);

    try {
      const res = await payVendor(buildPayload(true));
      if (res.success) {
        setPrecheckResult((res.data ?? res) as PayVendorResponse);
      } else {
        setPrecheckError(res.error || "Policy pre-check returned an error.");
        if (res.data) {
          setPrecheckResult(res.data as PayVendorResponse);
        }
      }
    } catch (err: any) {
      setPrecheckError(err?.message || "Failed to execute policy pre-check.");
    } finally {
      setPrecheckLoading(false);
    }
  }, [
    buildPayload,
    isPayrollProtected,
    rail,
    amountUsdc,
    selectedVendorId,
    accountId,
    hasSufficientLiquid,
    selectedVendor,
    requiresPo,
    poRef,
  ]);

  // Automatically trigger dry-run when entering Step 4
  useEffect(() => {
    if (step === 4) {
      runPrecheck();
    }
  }, [step, runPrecheck]);

  const markCompleted = (s: number) => {
    setCompletedSteps((prev) => (prev.includes(s) ? prev : [...prev, s]));
  };

  const goNext = () => {
    markCompleted(step);
    setStep((s) => Math.min(6, s + 1));
  };

  const goBack = () => {
    setStep((s) => Math.max(1, s - 1));
  };

  const handleSignEip712 = async () => {
    setSigningWallet(true);
    setSignError(null);
    try {
      const permissionRequestId =
        sprsRequestId.trim() || `pay_${selectedVendorId}_${Date.now()}`;
      const actionType = "VENDOR_PAYMENT";
      const nonce = BigInt(Date.now());
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
      const domain = {
        name: "BizArc Authorization Gate",
        version: "1",
        chainId: 5042002,
        verifyingContract: "0x0000000000000000000000000000000000000000" as `0x${string}`,
      };
      const actionAuthorizationFields = [
        { name: "permissionRequestId", type: "string" },
        { name: "actionType", type: "string" },
        { name: "accountId", type: "string" },
        { name: "amountUsdc", type: "string" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ] as const;

      const sig = await signTypedDataAsync({
        domain,
        types: {
          ActionAuthorization: actionAuthorizationFields,
        },
        primaryType: "ActionAuthorization",
        message: {
          permissionRequestId,
          actionType,
          accountId,
          amountUsdc,
          nonce,
          deadline,
        },
      });

      setSignedTypedData({
        domain,
        types: {
          ActionAuthorization: actionAuthorizationFields.map((f) => ({ ...f })),
        },
        primaryType: "ActionAuthorization",
        message: {
          permissionRequestId,
          actionType,
          accountId,
          amountUsdc,
          nonce: String(nonce),
          deadline: String(deadline),
        },
      });
      setEip712Signature(sig);
    } catch (err: any) {
      setSignError(err?.shortMessage || err?.message || "Wallet signing cancelled or failed.");
    } finally {
      setSigningWallet(false);
    }
  };

  const handleExecutePayment = async () => {
    setExecuting(true);
    setExecError(null);

    try {
      const res = await payVendor(buildPayload(false));
      if (res.success) {
        const data = (res.data ?? res) as PayVendorResponse;
        setReceipt(data);
        markCompleted(5);
        setStep(6);
        refreshData().catch(() => {});
      } else {
        setExecError(res.error || "Payment execution failed.");
      }
    } catch (err: any) {
      setExecError(err?.message || "Network error executing payment.");
    } finally {
      setExecuting(false);
    }
  };

  const resetWizard = () => {
    setStep(1);
    setCompletedSteps([]);
    setAmountUsdc("");
    setInvoiceRef("");
    setPoRef("");
    setReason("");
    setSelectedBankAccountId("");
    setPrecheckResult(null);
    setPrecheckError(null);
    setSprsRequestId("");
    setClearanceCode("");
    setEip712Signature("");
    setSignedTypedData(null);
    setSignError(null);
    setExecError(null);
    setReceipt(null);
  };

  // Pre-check checklist evaluation
  const checklist = useMemo(() => {
    if (Array.isArray(precheckResult?.policyChecks) && precheckResult.policyChecks.length > 0) {
      return precheckResult.policyChecks.map((c: any, idx: number) => {
        if (typeof c === "string") {
          const lower = c.toLowerCase();
          const isPayrollCheck = lower.includes("payroll");
          return {
            key: `check-${idx}-${c}`,
            id: isPayrollCheck ? "payroll" : `check-${idx}`,
            isPayroll: isPayrollCheck,
            label: c,
            passed: true,
            detail: "",
          };
        }
        const obj = c && typeof c === "object" ? c : {};
        const displayLabel = String(
          obj.label ?? obj.code ?? obj.name ?? `Policy Check ${idx + 1}`
        );
        const lower = displayLabel.toLowerCase();
        const codeLower = String(obj.code ?? "").toLowerCase();
        const isPayrollCheck = lower.includes("payroll") || codeLower.includes("payroll");
        return {
          key: String(obj.code ?? obj.label ?? obj.name ?? `check-${idx}`),
          id: isPayrollCheck ? "payroll" : String(obj.code ?? `check-${idx}`),
          isPayroll: isPayrollCheck,
          label: displayLabel,
          passed: Boolean(obj.passed),
          detail: String(obj.detail ?? ""),
        };
      });
    }

    return [
      {
        key: "liquid",
        id: "liquid",
        isPayroll: false,
        label: "Liquid Balance Sufficiency",
        passed: hasSufficientLiquid,
        detail: selectedAccount
          ? `Account liquid cash: ${formatUsdc(selectedAccount.liquidUsdc, { symbol: true })} vs requested ${formatUsdc(amountUsdc || "0", { symbol: true })}.`
          : "No paying account selected.",
      },
      {
        key: "payroll",
        id: "payroll",
        isPayroll: true,
        label: "Payroll Protection Wall",
        passed: !isPayrollProtected,
        detail: !isPayrollProtected
          ? "Paying account is authorized for non-payroll vendor disbursements."
          : "Blocked: Corporate Payroll Escrow cannot be drawn for non-payroll vendors.",
      },
      {
        key: "rule3",
        id: "rule3",
        isPayroll: false,
        label: "Vendor Rule-3 Verification",
        passed: Boolean(selectedVendor?.changeLock),
        detail: selectedVendor?.changeLock
          ? `${selectedVendor.name} is verified and protected by Rule-3 Change Lock.`
          : "Vendor payout address is not change-locked — may require SPRS human approval.",
      },
      {
        key: "match",
        id: "match",
        isPayroll: false,
        label: "Three-Way Match Check",
        passed: !requiresPo || poRef.trim().length > 0,
        detail: !requiresPo
          ? "Amount is below $1,000.00 threshold; PO reference is optional."
          : poRef.trim()
          ? `PO Reference ${poRef.trim()} attached for >= $1,000.00 disbursement.`
          : "PO Reference missing for payment >= $1,000.00 — will escalate to SPRS approval gate.",
      },
    ];
  }, [
    precheckResult,
    hasSufficientLiquid,
    isPayrollProtected,
    selectedVendor,
    selectedAccount,
    amountUsdc,
    requiresPo,
    poRef,
  ]);

  const step2CanContinue =
    Boolean(accountId) &&
    amountValid &&
    reason.trim().length >= 3 &&
    !isPayrollProtected;

  const step3CanContinue =
    rail !== "GATEWAY_X402" || endpointUrl.trim().length > 0;

  return (
    <div style={{ display: "grid", gap: 24 }}>
      {/* Header */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          flexWrap: "wrap",
          gap: 12,
        }}
      >
        <div>
          <h1 style={{ fontSize: "var(--fs-3)", fontWeight: 700, margin: 0, color: "var(--ink)" }}>
            Pay a Vendor
          </h1>
          <p className="bz-muted" style={{ margin: "4px 0 0", fontSize: "0.9rem" }}>
            Guided 6-step disbursement workflow across all 5 BizArc settlement rails with live policy & Rule-3 checks.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Button variant="secondary" onClick={() => navigate("/payments")}>
            Payments Tracker
          </Button>
          <Button variant="quiet" onClick={() => navigate("/vendors")}>
            Vendor Directory
          </Button>
        </div>
      </div>

      {circuitBreakerTripped && (
        <Banner tone="danger" title="Circuit Breaker Tripped">
          Autonomous and manual disbursements are halted until an administrator disarms the circuit breaker.
        </Banner>
      )}

      {/* Visual 6-Step Progress Bar */}
      <Panel>
        <ol className="bz-steps" aria-label="Pay-a-Vendor progress">
          {STEP_LABELS.map((label, idx) => {
            const n = idx + 1;
            const status =
              completedSteps.includes(n) && n !== step
                ? "done"
                : n === step
                ? "current"
                : "todo";
            const canJump = n < step && step < 6;
            return (
              <li
                key={label}
                data-s={status}
                aria-current={status === "current" ? "step" : undefined}
                onClick={() => canJump && setStep(n)}
                style={{ cursor: canJump ? "pointer" : "default" }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <span>
                    {n}. {label}
                  </span>
                  {status === "done" && <span className="bz-faint">(done)</span>}
                </span>
              </li>
            );
          })}
        </ol>
      </Panel>

      {/* STEP 1: Select Vendor */}
      {step === 1 && (
        <Panel
          title="Step 1 — Select Verified Vendor"
          actions={
            <Button variant="secondary" onClick={() => navigate("/vendors")}>
              + Manage Vendors
            </Button>
          }
        >
          <div style={{ display: "grid", gap: 16 }}>
            <Field label="Search vendors by name, ID, category, or payout address">
              {(id) => (
                <TextInput
                  id={id}
                  value={vendorSearch}
                  onChange={(e) => setVendorSearch(e.target.value)}
                  placeholder="Search e.g. AWS, Datadog, 0x..."
                />
              )}
            </Field>

            {vendorsError && (
              <Banner tone="danger" title="Could not load vendors">
                {vendorsError}
              </Banner>
            )}

            {vendorsLoading ? (
              <div style={{ display: "grid", gap: 10 }}>
                <Skeleton h={64} />
                <Skeleton h={64} />
                <Skeleton h={64} />
              </div>
            ) : filteredVendors.length === 0 ? (
              <EmptyState
                title="No matching vendors"
                action={
                  <Button variant="primary" onClick={() => navigate("/vendors")}>
                    Register a Verified Vendor
                  </Button>
                }
              >
                Register a vendor in the Vendor Master Registry before initiating a disbursement.
              </EmptyState>
            ) : (
              <div style={{ display: "grid", gap: 10 }}>
                {filteredVendors.map((v) => {
                  const selected = v.vendorId === selectedVendorId;
                  return (
                    <div
                      key={v.vendorId}
                      role="button"
                      tabIndex={0}
                      onClick={() => setSelectedVendorId(v.vendorId)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setSelectedVendorId(v.vendorId);
                        }
                      }}
                      style={{
                        padding: 14,
                        borderRadius: "var(--r-panel)",
                        border: selected
                          ? "2px solid var(--ink)"
                          : "1px solid var(--rule)",
                        background: selected ? "var(--surface-elevated)" : "var(--surface)",
                        cursor: "pointer",
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: 12,
                      }}
                    >
                      <div style={{ display: "grid", gap: 4, minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <strong style={{ color: "var(--ink)", fontSize: "var(--fs-1)" }}>
                            {v.name}
                          </strong>
                          <Badge tone="neutral">{v.authorizedCategory}</Badge>
                          <Badge tone={v.changeLock ? "auto" : "gate"}>
                            {v.changeLock ? "Rule-3 Locked" : "Unlocked"}
                          </Badge>
                          <RailBadge rail={v.preferredRail} />
                        </div>
                        <div
                          className="bz-faint"
                          style={{
                            fontSize: "0.8rem",
                            display: "flex",
                            alignItems: "center",
                            gap: 10,
                            flexWrap: "wrap",
                          }}
                        >
                          <span className="bz-hash">{v.vendorId}</span>
                          {v.verifiedPayoutAddress ? (
                            <CopyChip value={v.verifiedPayoutAddress} label="payout address" />
                          ) : (
                            <Badge tone="info" hollow>
                              Bank / Fiat Beneficiary
                            </Badge>
                          )}
                        </div>
                      </div>

                      <div>
                        <Badge tone={selected ? "liquid" : "neutral"} hollow={!selected}>
                          {selected ? "Selected" : "Choose"}
                        </Badge>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, paddingTop: 8 }}>
              <Button
                variant="primary"
                disabled={!selectedVendor}
                onClick={goNext}
              >
                Next: Amount & Invoice →
              </Button>
            </div>
          </div>
        </Panel>
      )}

      {/* STEP 2: Amount & Invoice Details */}
      {step === 2 && (
        <Panel
          title="Step 2 — Amount & Invoice Details"
          actions={
            selectedVendor && <Badge tone="liquid">Vendor: {selectedVendor.name}</Badge>
          }
        >
          <div style={{ display: "grid", gap: 16 }}>
            <Field
              label="Paying Treasury Account"
              hint="Corporate Payroll Escrow accounts are shielded from non-payroll disbursements."
            >
              {(id) => (
                <Select
                  id={id}
                  value={accountId}
                  onChange={setAccountId}
                  options={
                    accounts.length > 0
                      ? accounts.map((a) => ({
                          value: a.accountId,
                          label: `${a.name} (${a.role}) — Liquid: ${formatUsdc(a.liquidUsdc, { symbol: true })}${
                            a.role === "PAYROLL" || a.excludeFromWaterfall
                              ? " [PAYROLL PROTECTED]"
                              : ""
                          }`,
                        }))
                      : [{ value: "", label: "No treasury accounts available" }]
                  }
                />
              )}
            </Field>

            {isPayrollProtected && (
              <Banner tone="danger" title="Payroll Protection Wall Active">
                <strong>{selectedAccount?.name}</strong> is a protected payroll escrow account. Non-payroll vendor payments are strictly blocked from drawing on payroll funds. Please choose an operating expense account.
              </Banner>
            )}

            <div
              style={{
                display: "grid",
                gap: 16,
                gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
              }}
            >
              <Field
                label="Payment Amount (USDC)"
                hint={
                  selectedAccount
                    ? `Available liquid balance: ${formatUsdc(selectedAccount.liquidUsdc, { symbol: true })}`
                    : "Enter exact USDC amount (up to 6 decimals)."
                }
                error={
                  amountUsdc && !amountValid
                    ? "Enter a valid positive USDC amount (max 6 decimal places)."
                    : undefined
                }
              >
                {(id, d) => (
                  <UsdcInput
                    id={id}
                    describedBy={d}
                    value={amountUsdc}
                    onChange={(v) => setAmountUsdc(v)}
                  />
                )}
              </Field>

              <Field
                label="Invoice Reference"
                hint="Vendor invoice number for audit & ledger anchoring."
              >
                {(id) => (
                  <TextInput
                    id={id}
                    value={invoiceRef}
                    onChange={(e) => setInvoiceRef(e.target.value)}
                    placeholder="e.g. INV-2026-0412"
                  />
                )}
              </Field>
            </div>

            <div
              style={{
                display: "grid",
                gap: 16,
                gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
              }}
            >
              <Field
                label={
                  requiresPo
                    ? "Purchase Order (PO) Reference — Required for >= $1,000"
                    : "Purchase Order (PO) Reference (Optional)"
                }
                hint={
                  requiresPo
                    ? "Three-Way Match policy requires a PO reference for disbursements >= $1,000.00 USDC."
                    : "Optional for payments under $1,000.00 USDC."
                }
              >
                {(id) => (
                  <TextInput
                    id={id}
                    value={poRef}
                    onChange={(e) => setPoRef(e.target.value)}
                    placeholder="e.g. PO-2026-0089"
                    style={
                      requiresPo && !poRef.trim()
                        ? { borderColor: "var(--gate)" }
                        : undefined
                    }
                  />
                )}
              </Field>

              <Field
                label="Declared Business Reason"
                hint="Recorded permanently in the cryptographic journal voucher."
              >
                {(id) => (
                  <TextInput
                    id={id}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="e.g. Monthly cloud compute & GPU cluster invoice"
                    required
                  />
                )}
              </Field>
            </div>

            {requiresPo && !poRef.trim() && (
              <Banner tone="gate" title="Three-Way Match Notice">
                Payments of $1,000.00 USDC or more without a Purchase Order reference will be flagged during Policy Pre-Check and may escalate to an SPRS human approval gate.
              </Banner>
            )}

            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                gap: 10,
                paddingTop: 8,
              }}
            >
              <Button variant="secondary" onClick={goBack}>
                ← Back
              </Button>
              <Button
                variant="primary"
                disabled={!step2CanContinue}
                onClick={goNext}
              >
                Next: Select Payment Rail →
              </Button>
            </div>
          </div>
        </Panel>
      )}

      {/* STEP 3: Select Payment Rail (1–5) */}
      {step === 3 && (
        <Panel
          title="Step 3 — Select Payment Rail (1–5)"
          actions={
            <Badge tone="neutral">
              {formatUsdc(amountUsdc || "0", { symbol: true })} to {selectedVendor?.name}
            </Badge>
          }
        >
          <div style={{ display: "grid", gap: 16 }}>
            <div
              style={{
                display: "grid",
                gap: 12,
                gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
              }}
            >
              {RAIL_CARDS.map((card) => {
                const active = rail === card.rail;
                return (
                  <div
                    key={card.rail}
                    role="radio"
                    aria-checked={active}
                    tabIndex={0}
                    onClick={() => setRail(card.rail)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setRail(card.rail);
                      }
                    }}
                    style={{
                      padding: 16,
                      borderRadius: "var(--r-panel)",
                      border: active
                        ? "2px solid var(--ink)"
                        : "1px solid var(--rule)",
                      background: active ? "var(--surface-elevated)" : "var(--surface)",
                      cursor: "pointer",
                      display: "grid",
                      gap: 8,
                      alignContent: "start",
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
                      <strong style={{ color: "var(--ink)" }}>{card.title}</strong>
                      <Badge tone={card.tone} hollow={!active}>
                        {card.badge}
                      </Badge>
                    </div>
                    <p className="bz-muted" style={{ margin: 0, fontSize: "0.85rem" }}>
                      {card.subtitle}
                    </p>
                  </div>
                );
              })}
            </div>

            {rail === "GATEWAY_X402" && (
              <div
                style={{
                  padding: 14,
                  borderRadius: "var(--r-panel)",
                  background: "var(--sunken)",
                  border: "1px solid var(--rule)",
                }}
              >
                <Field
                  label="Vendor HTTP 402 Payment Endpoint URL"
                  hint="BizArc Gateway will negotiate the x402 payment challenge against this endpoint."
                >
                  {(id) => (
                    <TextInput
                      id={id}
                      type="url"
                      value={endpointUrl}
                      onChange={(e) => setEndpointUrl(e.target.value)}
                      placeholder="https://api.vendor.com/x402/pay"
                      required
                    />
                  )}
                </Field>
              </div>
            )}

            {rail === "FIAT_PAYOUT" && (
              <div
                style={{
                  padding: 14,
                  borderRadius: "var(--r-panel)",
                  background: "var(--sunken)",
                  border: "1px solid var(--rule)",
                  display: "grid",
                  gap: 14,
                }}
              >
                <div style={{ display: "grid", gap: 10 }}>
                  <div style={{ fontWeight: 600, fontSize: "var(--fs-0)", color: "var(--ink)" }}>
                    Circle Mint Fiat Sub-Method
                  </div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    {FIAT_SUBMETHODS.map((sub) => {
                      const active = fiatSubMethod === sub;
                      return (
                        <Button
                          key={sub}
                          type="button"
                          variant={active ? "primary" : "secondary"}
                          onClick={() => setFiatSubMethod(sub)}
                        >
                          {FIAT_LABEL[sub]}
                        </Button>
                      );
                    })}
                  </div>
                </div>

                {/* Beneficiary Bank / Card Selector (Blocker 18) */}
                {vendorDetailLoading ? (
                  <Skeleton h={44} />
                ) : beneficiaryAccounts.length > 0 ? (
                  <Field
                    label="Beneficiary Bank Account / Card"
                    hint="Select a verified beneficiary bank account or push-to-card destination for this vendor."
                  >
                    {(id) => (
                      <Select
                        id={id}
                        value={selectedBankAccountId}
                        onChange={setSelectedBankAccountId}
                        options={beneficiaryAccounts.map((item) => ({
                          value: item.bankAccountId,
                          label: formatBeneficiaryLabel(item),
                        }))}
                      />
                    )}
                  </Field>
                ) : (
                  <Banner tone="info" title="No Saved Bank Accounts or Cards">
                    This vendor does not have a saved bank account or card on file yet. You can add one in the{" "}
                    <Link to="/vendors" style={{ color: "inherit", fontWeight: 600 }}>
                      Vendor Directory
                    </Link>
                    .
                  </Banner>
                )}
              </div>
            )}

            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                gap: 10,
                paddingTop: 8,
              }}
            >
              <Button variant="secondary" onClick={goBack}>
                ← Back
              </Button>
              <Button
                variant="primary"
                disabled={!step3CanContinue}
                onClick={goNext}
              >
                Next: Policy & Balance Pre-Check →
              </Button>
            </div>
          </div>
        </Panel>
      )}

      {/* STEP 4: Policy & Balance Pre-Check */}
      {step === 4 && (
        <Panel
          title="Step 4 — Policy & Balance Pre-Check (Dry Run)"
          actions={
            <Button variant="secondary" loading={precheckLoading} onClick={runPrecheck}>
              Re-run Pre-Check
            </Button>
          }
        >
          <div style={{ display: "grid", gap: 16 }}>
            {precheckLoading ? (
              <div style={{ display: "grid", gap: 10 }}>
                <Skeleton h={48} />
                <Skeleton h={48} />
                <Skeleton h={48} />
                <Skeleton h={48} />
              </div>
            ) : (
              <>
                {precheckError && (
                  <Banner tone="gate" title="Pre-Check Returned Policy Warning">
                    {precheckError}
                  </Banner>
                )}

                <div style={{ display: "grid", gap: 10 }}>
                  {checklist.map((item) => (
                    <div
                      key={item.key}
                      style={{
                        padding: 12,
                        borderRadius: "var(--r-ctl)",
                        border: "1px solid var(--rule)",
                        background: "var(--surface-elevated)",
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 12,
                        flexWrap: "wrap",
                      }}
                    >
                      <div>
                        <strong style={{ color: "var(--ink)" }}>{item.label}</strong>
                        <div className="bz-muted" style={{ fontSize: "0.85rem", marginTop: 2 }}>
                          {item.detail}
                        </div>
                      </div>
                      <Badge tone={item.passed ? "auto" : item.isPayroll ? "danger" : "gate"}>
                        {item.passed ? "Passed" : item.isPayroll ? "Blocked" : "Review / SPRS"}
                      </Badge>
                    </div>
                  ))}
                </div>

                {(precheckResult as any)?.message && (
                  <Banner
                    tone={statusTone((precheckResult as any)?.status)}
                    title={`Dry-Run Status: ${(precheckResult as any)?.status || "EVALUATED"}`}
                  >
                    {(precheckResult as any).message}
                  </Banner>
                )}
              </>
            )}

            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                gap: 10,
                paddingTop: 8,
              }}
            >
              <Button variant="secondary" onClick={goBack}>
                ← Back
              </Button>
              <Button
                variant="primary"
                disabled={precheckLoading || isPayrollProtected}
                onClick={goNext}
              >
                Next: Authorization & Signing →
              </Button>
            </div>
          </div>
        </Panel>
      )}

      {/* STEP 5: Authorization / EIP-712 Signing */}
      {step === 5 && (
        <Panel title="Step 5 — Authorization & EIP-712 Signing">
          <div style={{ display: "grid", gap: 18 }}>
            {/* Summary */}
            <div
              style={{
                padding: 16,
                borderRadius: "var(--r-panel)",
                background: "var(--sunken)",
                border: "1px solid var(--rule)",
                display: "grid",
                gap: 10,
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "baseline",
                  flexWrap: "wrap",
                  gap: 8,
                }}
              >
                <span className="bz-muted">Total Disbursement</span>
                <span className="bz-fig bz-total" style={{ fontSize: "var(--fs-3)", fontWeight: 700 }}>
                  {formatUsdc(amountUsdc || "0", { symbol: true })} USDC
                </span>
              </div>

              <dl className="bz-kv">
                <dt>Vendor</dt>
                <dd>{selectedVendor?.name} ({selectedVendor?.vendorId})</dd>
                <dt>Paying Account</dt>
                <dd>{selectedAccount?.name || accountId}</dd>
                <dt>Settlement Rail</dt>
                <dd>
                  <RailBadge
                    rail={rail}
                    sub={rail === "FIAT_PAYOUT" ? fiatSubMethod : undefined}
                  />
                </dd>
                {rail === "FIAT_PAYOUT" && selectedBeneficiary && (
                  <>
                    <dt>Beneficiary Account</dt>
                    <dd>{formatBeneficiaryLabel(selectedBeneficiary)}</dd>
                  </>
                )}
                {invoiceRef && (
                  <>
                    <dt>Invoice Ref</dt>
                    <dd>{invoiceRef}</dd>
                  </>
                )}
                {poRef && (
                  <>
                    <dt>PO Ref</dt>
                    <dd>{poRef}</dd>
                  </>
                )}
                <dt>Declared Reason</dt>
                <dd>{reason}</dd>
              </dl>
            </div>

            {/* Optional SPRS / Clearance Override */}
            <div
              style={{
                display: "grid",
                gap: 14,
                gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
              }}
            >
              <Field
                label="SPRS Request ID (Optional)"
                hint="Attach an already-approved SPRS request ID if applicable."
              >
                {(id) => (
                  <TextInput
                    id={id}
                    value={sprsRequestId}
                    onChange={(e) => setSprsRequestId(e.target.value)}
                    placeholder="e.g. spr_..."
                  />
                )}
              </Field>

              <Field
                label="Clearance Code (Optional)"
                hint="Optional compliance clearance token."
              >
                {(id) => (
                  <TextInput
                    id={id}
                    value={clearanceCode}
                    onChange={(e) => setClearanceCode(e.target.value)}
                    placeholder="e.g. CLR-..."
                  />
                )}
              </Field>
            </div>

            {/* Wallet EIP-712 Signing */}
            <div
              style={{
                padding: 14,
                borderRadius: "var(--r-panel)",
                border: "1px solid var(--rule)",
                background: "var(--surface-elevated)",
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
                <div>
                  <strong style={{ color: "var(--ink)" }}>EIP-712 Cryptographic Signature (Optional)</strong>
                  <div className="bz-muted" style={{ fontSize: "0.85rem" }}>
                    {isConnected
                      ? `Connected wallet: ${connectedWallet}`
                      : "Connect a corporate approver wallet or paste an EIP-712 signature below."}
                  </div>
                </div>
                {isConnected && (
                  <Button
                    type="button"
                    variant="secondary"
                    loading={signingWallet}
                    onClick={handleSignEip712}
                  >
                    Sign with Wallet (EIP-712)
                  </Button>
                )}
              </div>

              <Field label="Signature Hex">
                {(id) => (
                  <TextInput
                    id={id}
                    className="bz-hash"
                    value={eip712Signature}
                    onChange={(e) => setEip712Signature(e.target.value)}
                    placeholder="0x..."
                  />
                )}
              </Field>

              {signError && <Banner tone="danger">{signError}</Banner>}
            </div>

            {execError && (
              <Banner tone="danger" title="Execution Failed">
                {execError}
              </Banner>
            )}

            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                gap: 10,
                paddingTop: 8,
              }}
            >
              <Button variant="secondary" disabled={executing} onClick={goBack}>
                ← Back
              </Button>
              <Button
                variant="primary"
                loading={executing}
                disabled={circuitBreakerTripped}
                onClick={handleExecutePayment}
              >
                Execute Payment
              </Button>
            </div>
          </div>
        </Panel>
      )}

      {/* STEP 6: Execution Receipt & Tx Link */}
      {step === 6 && receipt && (
        <Panel
          title="Step 6 — Execution Receipt"
          actions={
            <Badge tone={statusTone((receipt as any).status)}>
              {(receipt as any).status || "SUBMITTED"}
            </Badge>
          }
        >
          <div style={{ display: "grid", gap: 18 }}>
            {String((receipt as any).status || "").toUpperCase().includes("SPRS") ||
            (receipt as any).sprsRequestId ? (
              <Banner tone="gate" title="Escalated to Human Approval Gate (SPRS)">
                This disbursement requires executive approval before settlement.{" "}
                {(receipt as any).sprsRequestId && (
                  <>
                    SPRS Request ID: <strong className="bz-hash">{(receipt as any).sprsRequestId}</strong>.{" "}
                  </>
                )}
                <Link to="/approvals" style={{ color: "inherit", fontWeight: 600 }}>
                  Open Approvals Queue →
                </Link>
              </Banner>
            ) : (
              <Banner tone="auto" title="Disbursement Executed">
                {(receipt as any).message ||
                  `Payment of ${formatUsdc(amountUsdc || "0", { symbol: true })} USDC to ${selectedVendor?.name} has been submitted via ${RAIL_LABEL[rail]}.`}
              </Banner>
            )}

            <dl className="bz-kv">
              <dt>Status</dt>
              <dd>
                <Badge tone={statusTone((receipt as any).status)}>
                  {(receipt as any).status || "EXECUTED"}
                </Badge>
              </dd>
              <dt>Vendor</dt>
              <dd>{selectedVendor?.name}</dd>
              <dt>Amount</dt>
              <dd className="bz-fig" style={{ fontWeight: 600 }}>
                {formatUsdc((receipt as any).amountUsdc || amountUsdc || "0", { symbol: true })} USDC
              </dd>
              <dt>Payment Rail</dt>
              <dd>
                <RailBadge
                  rail={((receipt.railUsed || (receipt as any).rail) as T.PaymentRail) || rail}
                  sub={
                    rail === "FIAT_PAYOUT"
                      ? ((receipt as any).subMethod as T.FiatSubMethod) || fiatSubMethod
                      : undefined
                  }
                />
              </dd>
              {(receipt as any).txHash && (
                <>
                  <dt>Transaction Hash</dt>
                  <dd style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                    <CopyChip value={(receipt as any).txHash} label="transaction hash" />
                    <a
                      href={`https://testnet.arcscan.app/tx/${(receipt as any).txHash}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ color: "var(--info)", fontWeight: 600, fontSize: "var(--fs-0)" }}
                    >
                      View on ArcScan ↗
                    </a>
                  </dd>
                </>
              )}
              {((receipt as any).payoutId || (receipt as any).circlePayoutId) && (
                <>
                  <dt>Payout ID</dt>
                  <dd>
                    <CopyChip
                      value={(receipt as any).payoutId || (receipt as any).circlePayoutId}
                      label="payout ID"
                    />
                  </dd>
                </>
              )}
              {(receipt as any).sprsRequestId && (
                <>
                  <dt>SPRS Request ID</dt>
                  <dd>
                    <CopyChip value={(receipt as any).sprsRequestId} label="SPRS request ID" />
                  </dd>
                </>
              )}
            </dl>

            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", paddingTop: 8 }}>
              <Button variant="primary" onClick={() => navigate("/payments")}>
                View in Payments
              </Button>
              <Button variant="secondary" onClick={resetWizard}>
                Start Another Payment
              </Button>
            </div>
          </div>
        </Panel>
      )}
    </div>
  );
}
