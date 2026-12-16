import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAccount, useConnect } from "wagmi";
import { injected } from "wagmi/connectors";
import {
  ArrowRight,
  Building2,
  CheckCircle2,
  CreditCard,
  FileText,
  Landmark,
  Link2,
  Plus,
  Rocket,
  ShieldCheck,
  Trash2,
  Wallet,
} from "lucide-react";
import {
  activateOnboarding,
  createOnboardingAccount,
  createOnboardingLiability,
  deleteOnboardingAccount,
  deleteOnboardingLiability,
  getOnboardingSession,
  saveOnboardingGovernance,
  saveOnboardingProfile,
  type OnboardingAccountDto,
  type OnboardingLiabilityDto,
  type OnboardingSessionResponse,
} from "../api/treasuryPhase1Api";
import { AccountFundingCard } from "../components/AccountFundingCard";
import { useAuth } from "../context/AuthContext";
import { useTreasury } from "../context/TreasuryContext";
import { RailPicker } from "../domain";
import { formatUsdc, isUsdc } from "../money";
import {
  Badge,
  Banner,
  Button,
  CopyChip,
  Field,
  Panel,
  Select,
  Switch,
  TextInput,
  UsdcInput,
} from "../primitives";
import type * as T from "../types";

const STEP_LABELS = [
  "Organization & Posture",
  "Accounts & Funding",
  "Liabilities & Rules",
  "Approver & Vault",
  "Review & Activate",
] as const;

const BUSINESS_TYPES = [
  { value: "SOLE_PROPRIETORSHIP", label: "Sole Proprietorship / Independent Operator" },
  { value: "LLC", label: "Limited Liability Company (LLC)" },
  { value: "CORPORATION", label: "Corporation (C-Corp / S-Corp / Ltd)" },
  { value: "PARTNERSHIP", label: "Partnership / LLP" },
  { value: "NON_PROFIT", label: "Non-Profit / Foundation" },
  { value: "OTHER", label: "Other Legal Entity" },
];

const ACCOUNT_ROLE_OPTIONS = [
  { value: "OPERATING", label: "General Operating Account" },
  { value: "TREASURY_RESERVE", label: "Treasury Reserve" },
  { value: "TAX_RESERVE", label: "Tax Reserve" },
  { value: "PAYROLL", label: "Payroll / Compensation" },
  { value: "CLIENT_ESCROW", label: "Client Escrow / Retainers" },
  { value: "OPEX_DEV", label: "Software & Infrastructure OpEx" },
  { value: "OPEX_GROWTH", label: "Growth & Marketing" },
  { value: "OPEX_LEGAL", label: "Legal & Compliance" },
  { value: "CUSTOM", label: "Custom Purpose..." },
];

const KNOWN_ROLES = new Set(ACCOUNT_ROLE_OPTIONS.map((r) => r.value));

const LIABILITY_CATEGORIES = [
  { value: "INFRASTRUCTURE", label: "Infrastructure & Hosting" },
  { value: "SAAS", label: "Software & Subscriptions" },
  { value: "CONTRACTOR", label: "Contractors & Professional Services" },
  { value: "SUPPLIER", label: "Inventory & Suppliers" },
  { value: "TAX", label: "Taxes & Regulatory" },
  { value: "PAYROLL", label: "Payroll & Compensation" },
  { value: "GENERAL_OPERATIONS", label: "General Operations" },
];

const PURPOSE_HELPERS = [
  {
    label: "General Operating",
    name: "Operating Cash",
    role: "OPERATING",
    floor: "500.000000",
    ratio: "1.20",
    perTx: "2500.000000",
    daily: "10000.000000",
    allowSweep: true,
    maxSweep: "10000.000000",
    exclude: false,
  },
  {
    label: "Tax Reserve",
    name: "Tax Reserve",
    role: "TAX_RESERVE",
    floor: "1000.000000",
    ratio: "1.25",
    perTx: "10000.000000",
    daily: "25000.000000",
    allowSweep: false,
    maxSweep: "0.000000",
    exclude: true,
  },
  {
    label: "Treasury Reserve",
    name: "Yield Reserve",
    role: "TREASURY_RESERVE",
    floor: "2000.000000",
    ratio: "1.30",
    perTx: "10000.000000",
    daily: "50000.000000",
    allowSweep: true,
    maxSweep: "50000.000000",
    exclude: false,
  },
  {
    label: "Payroll Pool",
    name: "Payroll Reserve",
    role: "PAYROLL",
    floor: "2500.000000",
    ratio: "1.25",
    perTx: "15000.000000",
    daily: "50000.000000",
    allowSweep: false,
    maxSweep: "0.000000",
    exclude: true,
  },
];

function isValidHexAddress(val: string): boolean {
  return /^0x[a-fA-F0-9]{40}$/.test(val.trim());
}

export function OnboardingView() {
  const { setActiveView, refreshData } = useTreasury();
  const { user, tenant } = useAuth();
  const navigate = useNavigate();

  const { address: connectedWallet, isConnected } = useAccount();
  const { connect, isPending: connectingWallet } = useConnect();

  const [step, setStep] = useState<number>(1);
  const [completedSteps, setCompletedSteps] = useState<number[]>([]);
  const [loadingSession, setLoadingSession] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const [circleConfigured, setCircleConfigured] = useState(false);
  const [vaultConfig, setVaultConfig] = useState<OnboardingSessionResponse["vaultConfig"]>({
    vaultAddress: null,
    usycContractAddress: null,
    disbursalVaultAddress: null,
    vaultAllowlisted: false,
    vaultRegistered: false,
    chainId: 5042002,
    chainName: "Arc Testnet",
  });

  // Step 1: Organization & Treasury Posture
  const [companyName, setCompanyName] = useState(tenant?.name || "");
  const [businessType, setBusinessType] = useState("SOLE_PROPRIETORSHIP");
  const [taxId, setTaxId] = useState("");
  const [jurisdiction, setJurisdiction] = useState("Delaware, USA");
  const [reportingCurrency, setReportingCurrency] = useState("USDC");
  const [businessDescription, setBusinessDescription] = useState("");

  const [monthlyBurnUsdc, setMonthlyBurnUsdc] = useState("5000.000000");
  const [minRunwayMonths, setMinRunwayMonths] = useState("3");
  const [revenueVolatility, setRevenueVolatility] = useState("LOW");
  const [safetyMultiplier, setSafetyMultiplier] = useState("1.20");
  const [maxYieldPct, setMaxYieldPct] = useState("80");
  const [minSweepUsdc, setMinSweepUsdc] = useState("100.000000");
  const [hysteresisUsdc, setHysteresisUsdc] = useState("50.000000");
  const [autoSweepEnabled, setAutoSweepEnabled] = useState(true);
  const [autoRecallEnabled, setAutoRecallEnabled] = useState(true);
  const [savingStep1, setSavingStep1] = useState(false);

  // Step 2: Operating Accounts, Caps/Floors & Initial Funding
  const [accountsList, setAccountsList] = useState<OnboardingAccountDto[]>([]);
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null);
  const [accName, setAccName] = useState("");
  const [accRoleSelect, setAccRoleSelect] = useState("OPERATING");
  const [accCustomRole, setAccCustomRole] = useState("");
  const [accWalletAddress, setAccWalletAddress] = useState("");
  const [accMinFloor, setAccMinFloor] = useState("500.000000");
  const [accSafetyBuffer, setAccSafetyBuffer] = useState("1.20");
  const [accPerTxCap, setAccPerTxCap] = useState("2500.000000");
  const [accDailyCap, setAccDailyCap] = useState("10000.000000");
  const [accWeeklyCap, setAccWeeklyCap] = useState("25000.000000");
  const [accMonthlyCap, setAccMonthlyCap] = useState("100000.000000");
  const [accAllowSweep, setAccAllowSweep] = useState(true);
  const [accMaxSweep, setAccMaxSweep] = useState("10000.000000");
  const [accExcludeWaterfall, setAccExcludeWaterfall] = useState(false);
  const [savingAccount, setSavingAccount] = useState(false);
  const [accountErr, setAccountErr] = useState<string | null>(null);
  const [expandedFundingId, setExpandedFundingId] = useState<string | null>(null);

  // Step 3: Liabilities & Automation Rules (Per Account)
  const [liabilitiesList, setLiabilitiesList] = useState<OnboardingLiabilityDto[]>([]);
  const [vendorsList, setVendorsList] = useState<
    Array<{ vendorId: string; name: string; verifiedPayoutAddress?: string | null }>
  >([]);
  const [selectedLiabilityAccountId, setSelectedLiabilityAccountId] = useState<string>("");
  const [libTitle, setLibTitle] = useState("");
  const [libVendorId, setLibVendorId] = useState("__new__");
  const [libNewVendorName, setLibNewVendorName] = useState("");
  const [libCategory, setLibCategory] = useState<T.LiabilityCategory>("INFRASTRUCTURE");
  const [libAmountUsdc, setLibAmountUsdc] = useState("250.000000");
  const [libDueDate, setLibDueDate] = useState(
    new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10)
  );
  const [libFrequencyCron, setLibFrequencyCron] = useState("0 0 1 * *");
  const [libRail, setLibRail] = useState<T.PaymentRail>("CIRCLE_DEVELOPER_CONTROLLED");
  const [libSubMethod, setLibSubMethod] = useState<T.FiatSubMethod>("FEDWIRE");
  const [libPayoutAddress, setLibPayoutAddress] = useState("");
  const [libServiceUrl, setLibServiceUrl] = useState("");
  const [fiatHolderName, setFiatHolderName] = useState("");
  const [fiatAccountNumber, setFiatAccountNumber] = useState("");
  const [fiatRoutingSwift, setFiatRoutingSwift] = useState("");
  const [fiatBankName, setFiatBankName] = useState("");
  const [fiatBankCountry, setFiatBankCountry] = useState("US");

  const [libBaselineUsdc, setLibBaselineUsdc] = useState("250.000000");
  const [libCreepTolerancePct, setLibCreepTolerancePct] = useState("5");
  const [libAutoPayCeilingUsdc, setLibAutoPayCeilingUsdc] = useState("300.000000");
  const [libLeadHours, setLibLeadHours] = useState("48");
  const [libEarlyDiscountPct, setLibEarlyDiscountPct] = useState("0");
  const [libThreeWayMatch, setLibThreeWayMatch] = useState(true);
  const [libAutoFreezePayee, setLibAutoFreezePayee] = useState(true);
  const [savingLiability, setSavingLiability] = useState(false);
  const [liabilityErr, setLiabilityErr] = useState<string | null>(null);

  // Step 4: Approver & Yield Vault
  const [approverWallet, setApproverWallet] = useState("");
  const [vaultAddressOverride, setVaultAddressOverride] = useState("");
  const [savingGovernance, setSavingGovernance] = useState(false);
  const [governanceErr, setGovernanceErr] = useState<string | null>(null);

  // Step 5: Review & Activate
  const [reviewFundingId, setReviewFundingId] = useState<string | null>(null);
  const [activating, setActivating] = useState(false);
  const [activateErr, setActivateErr] = useState<string | null>(null);

  const applySessionPayload = useCallback(
    (payload: OnboardingSessionResponse, preserveStep = false) => {
      if (!payload) return;
      if (payload.profile) {
        setCompanyName(payload.profile.companyName || tenant?.name || "");
        if (payload.profile.businessType) setBusinessType(payload.profile.businessType);
        if (payload.profile.taxId !== undefined) setTaxId(payload.profile.taxId || "");
        if (payload.profile.jurisdiction) setJurisdiction(payload.profile.jurisdiction);
        if (payload.profile.reportingCurrency) {
          setReportingCurrency(payload.profile.reportingCurrency);
        }
        if (payload.profile.businessDescription !== undefined) {
          setBusinessDescription(payload.profile.businessDescription || "");
        }
        if (payload.profile.approverWallet) {
          setApproverWallet(payload.profile.approverWallet);
        }
      }
      if (payload.orgPolicies) {
        const p = payload.orgPolicies;
        if (p.monthlyOperatingBurnUsdc !== undefined) {
          setMonthlyBurnUsdc(Number(p.monthlyOperatingBurnUsdc).toFixed(6));
        }
        if (p.minRunwayMonths !== undefined) setMinRunwayMonths(String(p.minRunwayMonths));
        if (p.revenueVolatility) setRevenueVolatility(p.revenueVolatility);
        if (p.cashSafetyBufferMultiplier !== undefined) {
          setSafetyMultiplier(String(p.cashSafetyBufferMultiplier));
        }
        if (p.maxYieldAllocationPct !== undefined) {
          setMaxYieldPct(String(p.maxYieldAllocationPct));
        }
        if (p.minSweepThresholdUsdc !== undefined) {
          setMinSweepUsdc(Number(p.minSweepThresholdUsdc).toFixed(6));
        }
        if (p.hysteresisBandUsdc !== undefined) {
          setHysteresisUsdc(Number(p.hysteresisBandUsdc).toFixed(6));
        }
        setAutoSweepEnabled(p.autoSweepEnabled !== false);
        setAutoRecallEnabled(p.autoRecallEnabled !== false);
      }
      if (Array.isArray(payload.accounts)) {
        setAccountsList(payload.accounts);
        setSelectedLiabilityAccountId((prev) =>
          prev && payload.accounts.some((a) => a.accountId === prev)
            ? prev
            : payload.accounts[0]?.accountId || ""
        );
      }
      if (Array.isArray(payload.liabilities)) {
        setLiabilitiesList(payload.liabilities);
      }
      if (Array.isArray(payload.vendors)) {
        setVendorsList(payload.vendors);
      }
      if (typeof payload.circleConfigured === "boolean") {
        setCircleConfigured(payload.circleConfigured);
      }
      if (payload.vaultConfig) {
        setVaultConfig(payload.vaultConfig);
        if (payload.vaultConfig.vaultAddress && !vaultAddressOverride) {
          setVaultAddressOverride(payload.vaultConfig.vaultAddress);
        }
      }
      if (payload.session) {
        if (Array.isArray(payload.session.completedSteps)) {
          setCompletedSteps(payload.session.completedSteps);
        }
        if (!preserveStep && payload.session.currentStep >= 1 && payload.session.currentStep <= 5) {
          setStep(payload.session.currentStep);
        }
      }
    },
    [tenant?.name, vaultAddressOverride]
  );

  const loadSession = useCallback(
    async (preserveStep = false) => {
      setLoadingSession(true);
      setSessionError(null);
      try {
        const res = await getOnboardingSession();
        if (!res.success) {
          setSessionError(res.error || "Unable to load onboarding session from PostgreSQL.");
          return;
        }
        const payload = (
          (res.data as any)?.session ? res.data : res
        ) as OnboardingSessionResponse;
        applySessionPayload(payload, preserveStep);
      } catch (err: any) {
        setSessionError(err?.message || "Failed to load onboarding state.");
      } finally {
        setLoadingSession(false);
      }
    },
    [applySessionPayload]
  );

  useEffect(() => {
    void loadSession(false);
  }, [loadSession]);

  const markStepComplete = (n: number) => {
    setCompletedSteps((prev) => (prev.includes(n) ? prev : [...prev, n]));
  };

  const resetAccountForm = () => {
    setEditingAccountId(null);
    setAccName("");
    setAccRoleSelect("OPERATING");
    setAccCustomRole("");
    setAccWalletAddress("");
    setAccMinFloor("500.000000");
    setAccSafetyBuffer("1.20");
    setAccPerTxCap("2500.000000");
    setAccDailyCap("10000.000000");
    setAccWeeklyCap("25000.000000");
    setAccMonthlyCap("100000.000000");
    setAccAllowSweep(true);
    setAccMaxSweep("10000.000000");
    setAccExcludeWaterfall(false);
    setAccountErr(null);
  };

  const handleSaveStep1 = async (e: React.FormEvent) => {
    e.preventDefault();
    setSessionError(null);
    setStatusBanner(null);

    if (!companyName.trim()) {
      setSessionError("Organization or business name is required.");
      return;
    }

    setSavingStep1(true);
    try {
      const res = await saveOnboardingProfile({
        companyName: companyName.trim(),
        businessType,
        taxId: taxId.trim(),
        jurisdiction: jurisdiction.trim() || "Delaware, USA",
        reportingCurrency,
        businessDescription: businessDescription.trim(),
        entryPath: "GUIDED",
        monthlyOperatingBurnUsdc: parseFloat(monthlyBurnUsdc) || 0,
        minRunwayMonths: parseInt(minRunwayMonths, 10) || 3,
        revenueVolatility,
        cashSafetyBufferMultiplier: parseFloat(safetyMultiplier) || 1.2,
        maxYieldAllocationPct: parseFloat(maxYieldPct) || 80,
        minSweepThresholdUsdc: parseFloat(minSweepUsdc) || 0,
        hysteresisBandUsdc: parseFloat(hysteresisUsdc) || 0,
        autoSweepEnabled,
        autoRecallEnabled,
      });

      if (!res.success) {
        setSessionError(res.message || res.error || "Could not save organization posture.");
        return;
      }

      markStepComplete(1);
      setStep(2);
      setStatusBanner("Organization profile & treasury posture saved.");
    } catch (err: any) {
      setSessionError(err?.message || "Failed to save organization profile.");
    } finally {
      setSavingStep1(false);
    }
  };

  const handleCreateOrUpdateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setAccountErr(null);
    setStatusBanner(null);

    if (!accName.trim()) {
      setAccountErr("Account name is required.");
      return;
    }

    const resolvedRole =
      accRoleSelect === "CUSTOM"
        ? accCustomRole.trim().toUpperCase().replace(/\s+/g, "_")
        : accRoleSelect;

    if (!resolvedRole) {
      setAccountErr("Specify a purpose or role for this account.");
      return;
    }

    const trimmedWallet = accWalletAddress.trim();
    if (!trimmedWallet && !circleConfigured) {
      setAccountErr(
        "Connect or enter a valid 0x... Arc L1 wallet address (Circle auto-provisioning is not configured on this server)."
      );
      return;
    }
    if (trimmedWallet && !isValidHexAddress(trimmedWallet)) {
      setAccountErr("Wallet address must be a valid 42-character 0x... EVM address.");
      return;
    }

    const floor = parseFloat(accMinFloor);
    const buffer = parseFloat(accSafetyBuffer);
    if (!Number.isFinite(floor) || floor < 0) {
      setAccountErr("Minimum operating floor must be a non-negative USDC amount.");
      return;
    }
    if (!Number.isFinite(buffer) || buffer < 1.0) {
      setAccountErr("Safety buffer multiplier must be at least 1.0.");
      return;
    }

    setSavingAccount(true);
    try {
      const payload: Record<string, any> = {
        ...(editingAccountId ? { accountId: editingAccountId } : {}),
        name: accName.trim(),
        role: resolvedRole,
        ...(trimmedWallet ? { walletAddress: trimmedWallet } : {}),
        minOperatingFloorUsdc: floor,
        safetyBufferRatio: buffer,
        perTxCapUsdc: Math.max(0, parseFloat(accPerTxCap) || 0),
        dailyCapUsdc: Math.max(0, parseFloat(accDailyCap) || 0),
        weeklyCapUsdc: Math.max(0, parseFloat(accWeeklyCap) || 0),
        monthlyCapUsdc: Math.max(0, parseFloat(accMonthlyCap) || 0),
        allowYieldSweep: accAllowSweep,
        maxAutonomousSweepUsdc: accAllowSweep ? Math.max(0, parseFloat(accMaxSweep) || 0) : 0,
        excludeFromWaterfall: accExcludeWaterfall,
      };

      const res = await createOnboardingAccount(payload);
      if (!res.success) {
        setAccountErr(res.message || res.error || "Failed to provision account.");
        return;
      }

      const rawData = (res.data as any)?.account ? res.data : res;
      const savedAccount: OnboardingAccountDto | undefined = rawData?.account;
      const fundingOptions = rawData?.fundingOptions;

      if (savedAccount) {
        const enriched = fundingOptions ? { ...savedAccount, fundingOptions } : savedAccount;
        setAccountsList((prev) => {
          const exists = prev.some((a) => a.accountId === enriched.accountId);
          return exists
            ? prev.map((a) => (a.accountId === enriched.accountId ? enriched : a))
            : [...prev, enriched];
        });
        setExpandedFundingId(enriched.accountId);
        setSelectedLiabilityAccountId(enriched.accountId);
      } else {
        await loadSession(true);
      }

      markStepComplete(2);
      resetAccountForm();
      setStatusBanner(
        editingAccountId
          ? `Updated operating rules for "${accName.trim()}".`
          : `Account "${accName.trim()}" created. Fund it below or attach recurring liabilities.`
      );
    } catch (err: any) {
      setAccountErr(err?.message || "Failed to save account.");
    } finally {
      setSavingAccount(false);
    }
  };

  const handleEditExistingAccount = (acc: OnboardingAccountDto) => {
    setEditingAccountId(acc.accountId);
    setAccName(acc.name);
    if (KNOWN_ROLES.has(acc.role) && acc.role !== "CUSTOM") {
      setAccRoleSelect(acc.role);
      setAccCustomRole("");
    } else {
      setAccRoleSelect("CUSTOM");
      setAccCustomRole(acc.role);
    }
    setAccWalletAddress(acc.walletAddress || "");
    setAccMinFloor(Number(acc.minOperatingFloorUsdc ?? 0).toFixed(6));
    setAccSafetyBuffer(String(acc.safetyBufferRatio ?? 1.2));
    setAccPerTxCap(Number(acc.perTxCapUsdc ?? 0).toFixed(6));
    setAccDailyCap(Number(acc.dailyCapUsdc ?? 0).toFixed(6));
    setAccWeeklyCap(Number(acc.weeklyCapUsdc ?? 0).toFixed(6));
    setAccMonthlyCap(Number(acc.monthlyCapUsdc ?? 0).toFixed(6));
    setAccAllowSweep(Boolean(acc.allowYieldSweep));
    setAccMaxSweep(Number(acc.maxAutonomousSweepUsdc ?? 0).toFixed(6));
    setAccExcludeWaterfall(Boolean(acc.excludeFromWaterfall));
    setAccountErr(null);
  };

  const handleDeleteAccount = async (accountId: string, accountName: string) => {
    setAccountErr(null);
    try {
      const res = await deleteOnboardingAccount(accountId);
      if (!res.success) {
        setAccountErr(res.message || res.error || "Could not remove account.");
        return;
      }
      setAccountsList((prev) => prev.filter((a) => a.accountId !== accountId));
      setLiabilitiesList((prev) => prev.filter((l) => l.accountId !== accountId));
      if (expandedFundingId === accountId) setExpandedFundingId(null);
      if (editingAccountId === accountId) resetAccountForm();
      setStatusBanner(`Removed account "${accountName}".`);
    } catch (err: any) {
      setAccountErr(err?.message || "Failed to remove account.");
    }
  };

  const handleAddLiability = async (e: React.FormEvent) => {
    e.preventDefault();
    setLiabilityErr(null);
    setStatusBanner(null);

    if (!selectedLiabilityAccountId) {
      setLiabilityErr("Create or select an account in Step 2 before attaching a liability.");
      return;
    }
    if (!libTitle.trim()) {
      setLiabilityErr("Bill description or title is required.");
      return;
    }
    if (libVendorId === "__new__" && !libNewVendorName.trim()) {
      setLiabilityErr("Enter a vendor name or select an existing vendor.");
      return;
    }
    if (!isUsdc(libAmountUsdc) || parseFloat(libAmountUsdc) <= 0) {
      setLiabilityErr("Amount must be greater than zero.");
      return;
    }
    if (libRail === "FIAT_PAYOUT") {
      if (!fiatHolderName.trim() || !fiatAccountNumber.trim() || !fiatRoutingSwift.trim()) {
        setLiabilityErr("Beneficiary name, bank account/IBAN, and routing/SWIFT are required for fiat payout.");
        return;
      }
    } else if (libRail === "GATEWAY_X402") {
      if (!libServiceUrl.trim()) {
        setLiabilityErr("Enter the API / X402 service endpoint URL.");
        return;
      }
    } else if (libPayoutAddress.trim() && !isValidHexAddress(libPayoutAddress.trim())) {
      setLiabilityErr("Payout address must be a valid 42-character 0x... address.");
      return;
    }

    setSavingLiability(true);
    try {
      const amt = parseFloat(libAmountUsdc);
      const baseline = parseFloat(libBaselineUsdc);
      const autoPay = parseFloat(libAutoPayCeilingUsdc);

      const res = await createOnboardingLiability({
        accountId: selectedLiabilityAccountId,
        title: libTitle.trim(),
        vendorId: libVendorId,
        ...(libVendorId === "__new__" ? { vendorName: libNewVendorName.trim() } : {}),
        category: libCategory,
        amountUsdc: amt,
        dueDate: new Date(`${libDueDate}T00:00:00Z`).toISOString(),
        frequencyCron: libFrequencyCron || null,
        preferredPaymentRail: libRail,
        ...(libRail === "FIAT_PAYOUT"
          ? {
              preferredSubMethod: libSubMethod,
              fiatDetails: {
                beneficiaryName: fiatHolderName.trim(),
                accountNumber: fiatAccountNumber.trim(),
                routingOrSwift: fiatRoutingSwift.trim(),
                bankName: fiatBankName.trim() || undefined,
                country: fiatBankCountry.trim() || "US",
              },
            }
          : libRail === "GATEWAY_X402"
          ? { serviceUrl: libServiceUrl.trim() }
          : { payoutAddress: libPayoutAddress.trim() || undefined }),
        disbursalRules: {
          historicalAverageInvoiceUsdc: Number.isFinite(baseline) && baseline > 0 ? baseline : amt,
          stealthPriceCreepTolerancePct: Math.max(0, parseFloat(libCreepTolerancePct) || 0),
          autoPayThresholdUsdc: Number.isFinite(autoPay) && autoPay > 0 ? autoPay : amt,
          preFlightLeadTimeHours: Math.max(1, parseInt(libLeadHours, 10) || 48),
          earlyPayDiscountPct: Math.max(0, parseFloat(libEarlyDiscountPct) || 0),
          requireThreeWayMatch: libThreeWayMatch,
          autoFreezeOnPayeeChange: libAutoFreezePayee,
        },
      });

      if (!res.success) {
        setLiabilityErr(res.message || res.error || "Failed to attach liability.");
        return;
      }

      const raw = (res.data as any)?.liability ? res.data : res;
      if (raw?.liability) {
        setLiabilitiesList((prev) => [...prev, raw.liability]);
      } else {
        await loadSession(true);
      }
      if (raw?.vendor?.vendorId) {
        setVendorsList((prev) =>
          prev.some((v) => v.vendorId === raw.vendor.vendorId)
            ? prev
            : [
                ...prev,
                {
                  vendorId: raw.vendor.vendorId,
                  name: raw.vendor.name,
                  verifiedPayoutAddress: raw.vendor.verifiedPayoutAddress || null,
                },
              ]
        );
      }

      setLibTitle("");
      setLibNewVendorName("");
      setLibVendorId("__new__");
      setLibPayoutAddress("");
      setLibServiceUrl("");
      setStatusBanner(`Attached "${libTitle.trim()}" to account and saved automation rules.`);
    } catch (err: any) {
      setLiabilityErr(err?.message || "Failed to create liability.");
    } finally {
      setSavingLiability(false);
    }
  };

  const handleDeleteLiability = async (liabilityId: string, title: string) => {
    setLiabilityErr(null);
    try {
      const res = await deleteOnboardingLiability(liabilityId);
      if (!res.success) {
        setLiabilityErr(res.message || res.error || "Failed to delete liability.");
        return;
      }
      setLiabilitiesList((prev) => prev.filter((l) => l.liabilityId !== liabilityId));
      setStatusBanner(`Removed liability "${title}".`);
    } catch (err: any) {
      setLiabilityErr(err?.message || "Failed to delete liability.");
    }
  };

  const handleSaveStep4 = async (e: React.FormEvent) => {
    e.preventDefault();
    setGovernanceErr(null);
    setStatusBanner(null);

    if (!isValidHexAddress(approverWallet)) {
      setGovernanceErr("Connect or enter a valid 42-character 0x... Approver Wallet address.");
      return;
    }
    if (vaultAddressOverride.trim() && !isValidHexAddress(vaultAddressOverride.trim())) {
      setGovernanceErr("Yield Vault address override must be a valid 42-character 0x... address.");
      return;
    }

    setSavingGovernance(true);
    try {
      const res = await saveOnboardingGovernance({
        approverWallet: approverWallet.trim(),
        ...(vaultAddressOverride.trim() ? { vaultAddress: vaultAddressOverride.trim() } : {}),
        vaultRegistered: true,
      });
      if (!res.success) {
        setGovernanceErr(res.message || res.error || "Failed to save governance configuration.");
        return;
      }
      markStepComplete(4);
      setStep(5);
      setStatusBanner("Governance approver & yield vault configuration saved.");
    } catch (err: any) {
      setGovernanceErr(err?.message || "Failed to save governance settings.");
    } finally {
      setSavingGovernance(false);
    }
  };

  const handleActivate = async () => {
    setActivateErr(null);
    if (accountsList.length === 0) {
      setActivateErr("Create at least one operating account in Step 2 before activating.");
      return;
    }
    if (!isValidHexAddress(approverWallet)) {
      setActivateErr("Configure a valid Approver Wallet in Step 4 before activating.");
      return;
    }

    setActivating(true);
    try {
      const res = await activateOnboarding({});
      if (!res.success) {
        setActivateErr(res.message || res.error || "Activation failed.");
        return;
      }
      markStepComplete(5);
      await refreshData();
      setActiveView("overview");
      navigate("/");
    } catch (err: any) {
      setActivateErr(err?.message || "Activation failed.");
    } finally {
      setActivating(false);
    }
  };

  const selectedAccountForLiability = useMemo(
    () => accountsList.find((a) => a.accountId === selectedLiabilityAccountId) ?? accountsList[0],
    [accountsList, selectedLiabilityAccountId]
  );

  const liabilitiesForSelectedAccount = useMemo(
    () =>
      selectedAccountForLiability
        ? liabilitiesList.filter((l) => l.accountId === selectedAccountForLiability.accountId)
        : [],
    [liabilitiesList, selectedAccountForLiability]
  );

  const vendorSelectOptions = useMemo(
    () => [
      { value: "__new__", label: "+ Create New Vendor..." },
      ...vendorsList.map((v) => ({ value: v.vendorId, label: v.name })),
    ],
    [vendorsList]
  );

  const totalLiquidUsdc = useMemo(
    () => accountsList.reduce((sum, a) => sum + Number(a.liquidUsdc || 0), 0),
    [accountsList]
  );

  if (loadingSession) {
    return (
      <Panel title="Loading Organization Onboarding">
        <p className="bz-muted" style={{ margin: 0 }}>
          Hydrating saved progress — fetching your organization profile, accounts, and scheduled liabilities...
        </p>
      </Panel>
    );
  }

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {/* Header */}
      <header
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          flexWrap: "wrap",
          gap: 12,
        }}
      >
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 4 }}>
            <h2 style={{ font: "600 var(--fs-4)/1.1 var(--font-figure)", margin: 0 }}>
              Treasury Setup &amp; Account Provisioning
            </h2>
            <Badge tone="liquid">Step {step} of {STEP_LABELS.length}</Badge>
          </div>
          <p className="bz-muted" style={{ margin: 0, maxWidth: "74ch" }}>
            Configure your organization&apos;s liquidity posture, open dedicated operating accounts with
            per-account caps &amp; real deposit rails, attach recurring liabilities, and register your
            signing approver{companyName ? ` for ${companyName}.` : "."}
          </p>
        </div>
        {user?.email && (
          <Badge tone="info">Signed in as {user.email}</Badge>
        )}
      </header>

      {/* 5-Step Progress Bar */}
      <ol className="bz-steps" aria-label="Onboarding progress" style={{ margin: 0 }}>
        {STEP_LABELS.map((label, idx) => {
          const n = idx + 1;
          const isDone = completedSteps.includes(n) && step !== n;
          const isCurrent = step === n;
          const st = isDone ? "done" : isCurrent ? "current" : "todo";
          return (
            <li
              key={label}
              data-s={st}
              aria-current={isCurrent ? "step" : undefined}
              onClick={() => setStep(n)}
              style={{ cursor: "pointer" }}
            >
              <span className="bz-step-n">{n}</span>
              <span>{label}</span>
            </li>
          );
        })}
      </ol>

      {sessionError && (
        <Banner tone="danger" title="Action Required">
          {sessionError}
        </Banner>
      )}
      {statusBanner && (
        <Banner tone="auto" title="Saved to PostgreSQL">
          {statusBanner}
        </Banner>
      )}

      {/* STEP 1: Organization & Treasury Posture */}
      {step === 1 && (
        <form onSubmit={handleSaveStep1} style={{ display: "grid", gap: 16 }}>
          <Panel title="1. Organization Profile">
            <p className="bz-muted" style={{ margin: "0 0 14px", fontSize: "0.88rem" }}>
              Supports sole proprietors, LLCs, corporations, partnerships, and foundations alike.
            </p>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 14 }}>
              <Field label="Legal or Operating Name">
                {(id) => (
                  <TextInput
                    id={id}
                    value={companyName}
                    onChange={(e) => setCompanyName(e.target.value)}
                    placeholder="e.g. Rivera Design Studio or Northstar Labs Inc."
                  />
                )}
              </Field>
              <Field label="Business Structure">
                {(id) => (
                  <Select
                    id={id}
                    value={businessType}
                    onChange={setBusinessType}
                    options={BUSINESS_TYPES}
                  />
                )}
              </Field>
              <Field label="Primary Jurisdiction">
                {(id) => (
                  <TextInput
                    id={id}
                    value={jurisdiction}
                    onChange={(e) => setJurisdiction(e.target.value)}
                    placeholder="e.g. Delaware, USA / United Kingdom"
                  />
                )}
              </Field>
              <Field label="Tax ID / Registration Number (Optional)">
                {(id) => (
                  <TextInput
                    id={id}
                    value={taxId}
                    onChange={(e) => setTaxId(e.target.value)}
                    placeholder="EIN, VAT, or sole proprietor reference"
                  />
                )}
              </Field>
              <Field label="Reporting Currency">
                {(id) => (
                  <Select
                    id={id}
                    value={reportingCurrency}
                    onChange={setReportingCurrency}
                    options={[
                      { value: "USDC", label: "USDC (USD Stablecoin)" },
                      { value: "USD", label: "USD (US Dollar)" },
                      { value: "EUR", label: "EUR (Euro)" },
                      { value: "GBP", label: "GBP (British Pound)" },
                    ]}
                  />
                )}
              </Field>
              <Field label="Business Summary (Optional)">
                {(id) => (
                  <TextInput
                    id={id}
                    value={businessDescription}
                    onChange={(e) => setBusinessDescription(e.target.value)}
                    placeholder="e.g. Freelance software consultancy or B2B SaaS"
                  />
                )}
              </Field>
            </div>

            <div
              style={{
                marginTop: 14,
                padding: "10px 14px",
                border: "1px solid var(--rule)",
                borderRadius: "var(--r-control)",
                backgroundColor: "var(--surface-sunk)",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 8,
              }}
            >
              <span className="bz-muted" style={{ fontSize: "0.85rem" }}>
                Need to sync invoices from QuickBooks, Xero, or NetSuite later? You can connect accounting apps after setup.
              </span>
              <Button
                type="button"
                variant="quiet"
                onClick={() => navigate("/integrations")}
              >
                <Link2 size={14} /> Integrations Directory
              </Button>
            </div>
          </Panel>

          <Panel title="Organization Cash Runway & Yield Posture">
            <p className="bz-muted" style={{ margin: "0 0 14px", fontSize: "0.88rem" }}>
              Organization-wide guardrails for minimum cash cushion and idle-capital USYC sweeps. Per-account limits are configured when creating each account in Step 2.
            </p>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 14 }}>
              <Field label="Estimated Monthly Expenses (USDC)" hint="Baseline monthly outflow">
                {(id, d) => (
                  <UsdcInput
                    id={id}
                    describedBy={d}
                    value={monthlyBurnUsdc}
                    onChange={setMonthlyBurnUsdc}
                  />
                )}
              </Field>
              <Field label="Target Liquid Runway (Months)" hint="Months of operating cash to keep liquid">
                {(id) => (
                  <TextInput
                    id={id}
                    type="number"
                    min="0.5"
                    max="36"
                    step="0.5"
                    value={minRunwayMonths}
                    onChange={(e) => setMinRunwayMonths(e.target.value)}
                  />
                )}
              </Field>
              <Field label="Revenue Predictability">
                {(id) => (
                  <Select
                    id={id}
                    value={revenueVolatility}
                    onChange={setRevenueVolatility}
                    options={[
                      { value: "LOW", label: "Steady / Retainer Revenue" },
                      { value: "MEDIUM", label: "Seasonal / Moderate Variance" },
                      { value: "HIGH", label: "Project-Based / High Variance" },
                    ]}
                  />
                )}
              </Field>
              <Field label="Liquidity Buffer Multiplier (x)" hint="Extra margin above obligations (e.g. 1.20x)">
                {(id) => (
                  <TextInput
                    id={id}
                    type="number"
                    min="1.0"
                    max="5.0"
                    step="0.05"
                    value={safetyMultiplier}
                    onChange={(e) => setSafetyMultiplier(e.target.value)}
                  />
                )}
              </Field>
              <Field label="Max Idle Yield Allocation (%)" hint="Upper cap of eligible surplus in USYC">
                {(id) => (
                  <TextInput
                    id={id}
                    type="number"
                    min="0"
                    max="95"
                    step="5"
                    value={maxYieldPct}
                    onChange={(e) => setMaxYieldPct(e.target.value)}
                  />
                )}
              </Field>
              <Field label="Min Sweep Transfer (USDC)" hint="Avoid micro-sweeps below this amount">
                {(id, d) => (
                  <UsdcInput
                    id={id}
                    describedBy={d}
                    value={minSweepUsdc}
                    onChange={setMinSweepUsdc}
                  />
                )}
              </Field>
              <Field label="Rebalance Deadband (USDC)" hint="Tolerance band before triggering recall">
                {(id, d) => (
                  <UsdcInput
                    id={id}
                    describedBy={d}
                    value={hysteresisUsdc}
                    onChange={setHysteresisUsdc}
                  />
                )}
              </Field>
            </div>

            <div style={{ display: "grid", gap: 10, marginTop: 14 }}>
              <Switch
                checked={autoSweepEnabled}
                onChange={setAutoSweepEnabled}
                label="Enable autonomous surplus sweeps from eligible accounts into USYC yield"
              />
              <Switch
                checked={autoRecallEnabled}
                onChange={setAutoRecallEnabled}
                label="Enable autonomous USYC redemptions before scheduled bills fall due"
              />
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 18 }}>
              <Button type="submit" variant="primary" disabled={savingStep1}>
                {savingStep1 ? "Saving..." : "Save & Create Operating Accounts"}
                <ArrowRight size={15} />
              </Button>
            </div>
          </Panel>
        </form>
      )}

      {/* STEP 2: Create Accounts, Configure Caps/Floors & View Immediate Funding Coordinates */}
      {step === 2 && (
        <div style={{ display: "grid", gap: 16 }}>
          <Panel
            title={
              editingAccountId
                ? `Edit Operating Account (${accName || editingAccountId})`
                : "2. Create an Operating Account"
            }
          >
            <p className="bz-muted" style={{ margin: "0 0 14px", fontSize: "0.88rem" }}>
              New organizations start clean with zero preset accounts. Add only the accounts your business actually uses and configure caps &amp; floors right inside each account.
            </p>
            {!editingAccountId && (
              <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 14 }}>
                <span className="bz-faint" style={{ fontSize: "0.82rem" }}>
                  Optional quick-fill templates:
                </span>
                {PURPOSE_HELPERS.map((tpl) => (
                  <button
                    key={tpl.label}
                    type="button"
                    className="bz-btn"
                    data-v="quiet"
                    style={{ fontSize: "0.78rem", padding: "4px 10px" }}
                    onClick={() => {
                      setAccName(tpl.name);
                      setAccRoleSelect(tpl.role);
                      setAccMinFloor(tpl.floor);
                      setAccSafetyBuffer(tpl.ratio);
                      setAccPerTxCap(tpl.perTx);
                      setAccDailyCap(tpl.daily);
                      setAccAllowSweep(tpl.allowSweep);
                      setAccMaxSweep(tpl.maxSweep);
                      setAccExcludeWaterfall(tpl.exclude);
                    }}
                  >
                    + Fill {tpl.label}
                  </button>
                ))}
              </div>
            )}

            {accountErr && (
              <div style={{ marginBottom: 12 }}>
                <Banner tone="danger" title="Account Provisioning Error">
                  {accountErr}
                </Banner>
              </div>
            )}

            <form onSubmit={handleCreateOrUpdateAccount} style={{ display: "grid", gap: 14 }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
                <Field label="Account Name">
                  {(id) => (
                    <TextInput
                      id={id}
                      value={accName}
                      onChange={(e) => setAccName(e.target.value)}
                      placeholder="e.g. Main Business Checking or Studio OpEx"
                    />
                  )}
                </Field>
                <Field label="Account Purpose / Category">
                  {(id) => (
                    <Select
                      id={id}
                      value={accRoleSelect}
                      onChange={setAccRoleSelect}
                      options={ACCOUNT_ROLE_OPTIONS}
                    />
                  )}
                </Field>
                {accRoleSelect === "CUSTOM" && (
                  <Field label="Custom Purpose Identifier">
                    {(id) => (
                      <TextInput
                        id={id}
                        value={accCustomRole}
                        onChange={(e) => setAccCustomRole(e.target.value)}
                        placeholder="e.g. EQUIPMENT_FUND"
                      />
                    )}
                  </Field>
                )}
              </div>

              <Field
                label="Custody Wallet Address (Arc L1)"
                hint={
                  circleConfigured
                    ? "Enter a connected 0x... wallet or leave blank to provision a dedicated Circle custody wallet."
                    : "Circle auto-wallet keys are not set on this server — connect or paste a real 0x... wallet address you control."
                }
              >
                {(id) => (
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <div style={{ flex: "1 1 280px" }}>
                      <TextInput
                        id={id}
                        value={accWalletAddress}
                        onChange={(e) => setAccWalletAddress(e.target.value)}
                        placeholder={circleConfigured ? "Optional (auto-created if blank)" : "0x..."}
                        disabled={Boolean(editingAccountId)}
                      />
                    </div>
                    {!editingAccountId && (
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={connectingWallet}
                        onClick={async () => {
                          if (isConnected && connectedWallet) {
                            setAccWalletAddress(connectedWallet);
                          } else {
                            connect(
                              { connector: injected() },
                              {
                                onSuccess: (data) => {
                                  if (data.accounts?.[0]) {
                                    setAccWalletAddress(data.accounts[0]);
                                  }
                                },
                              }
                            );
                          }
                        }}
                      >
                        <Wallet size={14} />{" "}
                        {isConnected && connectedWallet
                          ? `Use ${connectedWallet.slice(0, 6)}...${connectedWallet.slice(-4)}`
                          : connectingWallet
                          ? "Connecting..."
                          : "Connect Wallet"}
                      </Button>
                    )}
                  </div>
                )}
              </Field>

              {/* Embedded Operating Account Caps & Floors */}
              <div
                style={{
                  border: "1px solid var(--rule)",
                  borderRadius: "var(--r-control)",
                  padding: 14,
                  backgroundColor: "var(--surface-sunk)",
                  display: "grid",
                  gap: 12,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <strong style={{ fontSize: "0.9rem" }}>Operating Account Caps &amp; Floors</strong>
                  <span className="bz-faint" style={{ fontSize: "0.8rem" }}>
                    Enforced directly on this account
                  </span>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 12 }}>
                  <Field label="Minimum Operating Floor (USDC)">
                    {(id, d) => (
                      <UsdcInput
                        id={id}
                        describedBy={d}
                        value={accMinFloor}
                        onChange={setAccMinFloor}
                      />
                    )}
                  </Field>
                  <Field label="Safety Buffer Multiplier (x)">
                    {(id) => (
                      <TextInput
                        id={id}
                        type="number"
                        min="1.0"
                        max="5.0"
                        step="0.05"
                        value={accSafetyBuffer}
                        onChange={(e) => setAccSafetyBuffer(e.target.value)}
                      />
                    )}
                  </Field>
                  <Field label="Per-Transaction Cap (USDC)">
                    {(id, d) => (
                      <UsdcInput
                        id={id}
                        describedBy={d}
                        value={accPerTxCap}
                        onChange={setAccPerTxCap}
                      />
                    )}
                  </Field>
                  <Field label="Daily Spending Cap (USDC)">
                    {(id, d) => (
                      <UsdcInput
                        id={id}
                        describedBy={d}
                        value={accDailyCap}
                        onChange={setAccDailyCap}
                      />
                    )}
                  </Field>
                  <Field label="Weekly Cap (USDC)">
                    {(id, d) => (
                      <UsdcInput
                        id={id}
                        describedBy={d}
                        value={accWeeklyCap}
                        onChange={setAccWeeklyCap}
                      />
                    )}
                  </Field>
                  <Field label="Monthly Cap (USDC)">
                    {(id, d) => (
                      <UsdcInput
                        id={id}
                        describedBy={d}
                        value={accMonthlyCap}
                        onChange={setAccMonthlyCap}
                      />
                    )}
                  </Field>
                </div>

                <div style={{ display: "grid", gap: 8 }}>
                  <Switch
                    checked={accAllowSweep}
                    onChange={(v) => {
                      setAccAllowSweep(v);
                      if (!v) setAccMaxSweep("0.000000");
                    }}
                    label="Allow surplus above operating floor to sweep into USYC yield"
                  />
                  {accAllowSweep && (
                    <div style={{ maxWidth: 260 }}>
                      <Field label="Max Autonomous Sweep per Cycle (USDC)">
                        {(id, d) => (
                          <UsdcInput
                            id={id}
                            describedBy={d}
                            value={accMaxSweep}
                            onChange={setAccMaxSweep}
                          />
                        )}
                      </Field>
                    </div>
                  )}
                  <Switch
                    checked={accExcludeWaterfall}
                    onChange={setAccExcludeWaterfall}
                    label="Ring-fence account (exclude from automated waterfall coverage for other accounts)"
                  />
                </div>
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                {editingAccountId && (
                  <Button type="button" variant="secondary" onClick={resetAccountForm}>
                    Cancel Edit
                  </Button>
                )}
                <Button type="submit" variant="primary" disabled={savingAccount}>
                  <Plus size={15} />
                  {savingAccount
                    ? "Provisioning..."
                    : editingAccountId
                    ? "Update Account Policy"
                    : "Create Account & Reveal Funding Details"}
                </Button>
              </div>
            </form>
          </Panel>

          {/* Created Accounts + Immediate Per-Account Funding Drawer */}
          <Panel title={`Your Operating Accounts (${accountsList.length})`}>
            <p className="bz-muted" style={{ margin: "0 0 14px", fontSize: "0.88rem" }}>
              Inspect real deposit coordinates (Arc L1 address, CCTP, Bank Wire / Card) for each account or attach recurring liabilities directly.
            </p>
            {accountsList.length === 0 ? (
              <Banner tone="info" title="No Accounts Created Yet">
                Use the form above to open your first operating account. Immediately after creation,
                its real deposit address and funding rails appear here.
              </Banner>
            ) : (
              <div style={{ display: "grid", gap: 14 }}>
                {accountsList.map((acc) => {
                  const isFundingOpen = expandedFundingId === acc.accountId;
                  const attachedCount = liabilitiesList.filter(
                    (l) => l.accountId === acc.accountId
                  ).length;

                  return (
                    <div
                      key={acc.accountId}
                      style={{
                        border: "1px solid var(--rule-strong)",
                        borderRadius: "var(--r-panel)",
                        padding: 16,
                        backgroundColor: "var(--surface)",
                        display: "grid",
                        gap: 12,
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "flex-start",
                          flexWrap: "wrap",
                          gap: 10,
                        }}
                      >
                        <div style={{ display: "grid", gap: 4 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            <strong style={{ fontSize: "1rem" }}>{acc.name}</strong>
                            <Badge tone="info">{acc.role}</Badge>
                            {acc.excludeFromWaterfall && <Badge tone="gate">Ring-Fenced</Badge>}
                            <Badge tone="liquid">{attachedCount} liabilities</Badge>
                          </div>
                          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                            <CopyChip text={acc.walletAddress} label={acc.walletAddress} />
                            <span className="bz-faint" style={{ fontSize: "0.82rem" }}>
                              Floor {formatUsdc(acc.minOperatingFloorUsdc)} · Buffer {acc.safetyBufferRatio}x ·
                              Per-Tx {formatUsdc(acc.perTxCapUsdc)} · Daily {formatUsdc(acc.dailyCapUsdc)}
                            </span>
                          </div>
                        </div>

                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                          <Button
                            type="button"
                            variant={isFundingOpen ? "primary" : "secondary"}
                            onClick={() =>
                              setExpandedFundingId(isFundingOpen ? null : acc.accountId)
                            }
                          >
                            <CreditCard size={14} />{" "}
                            {isFundingOpen ? "Hide Funding Rails" : "Deposit / Funding"}
                          </Button>
                          <Button
                            type="button"
                            variant="secondary"
                            onClick={() => handleEditExistingAccount(acc)}
                          >
                            Edit Rules
                          </Button>
                          <Button
                            type="button"
                            variant="primary"
                            onClick={() => {
                              setSelectedLiabilityAccountId(acc.accountId);
                              markStepComplete(2);
                              setStep(3);
                            }}
                          >
                            Attach Liabilities <ArrowRight size={14} />
                          </Button>
                          <Button
                            type="button"
                            variant="quiet"
                            onClick={() => handleDeleteAccount(acc.accountId, acc.name)}
                            aria-label={`Remove ${acc.name}`}
                          >
                            <Trash2 size={14} />
                          </Button>
                        </div>
                      </div>

                      {isFundingOpen && (
                        <AccountFundingCard
                          accountId={acc.accountId}
                          accountName={acc.name}
                          walletAddress={acc.walletAddress}
                          liquidUsdc={acc.liquidUsdc}
                          initialFundingOptions={acc.fundingOptions}
                          onRefreshBalance={() => loadSession(true)}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                marginTop: 18,
                paddingTop: 14,
                borderTop: "1px solid var(--rule)",
              }}
            >
              <Button type="button" variant="secondary" onClick={() => setStep(1)}>
                &larr; Back to Organization
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={accountsList.length === 0}
                onClick={() => {
                  markStepComplete(2);
                  setStep(3);
                }}
              >
                Continue to Recurring Liabilities <ArrowRight size={15} />
              </Button>
            </div>
          </Panel>
        </div>
      )}

      {/* STEP 3: Recurring Liabilities & Per-Liability Automation Math */}
      {step === 3 && (
        <div style={{ display: "grid", gap: 16 }}>
          {accountsList.length === 0 ? (
            <Panel title="No Operating Accounts Found">
              <Banner tone="gate" title="Account Required First">
                Create at least one operating account in Step 2 before attaching recurring bills or
                liabilities.
              </Banner>
              <div style={{ marginTop: 12 }}>
                <Button type="button" variant="primary" onClick={() => setStep(2)}>
                  &larr; Go to Step 2: Create Account
                </Button>
              </div>
            </Panel>
          ) : (
            <>
              <Panel title="3. Recurring Liabilities &amp; Invoice Automation Rules">
                <p className="bz-muted" style={{ margin: "0 0 14px", fontSize: "0.88rem" }}>
                  Select an account to attach scheduled vendor bills, contractor retainers, taxes, or SaaS obligations. Sole proprietors with no recurring bills yet can skip straight to Step 4.
                </p>
                {/* Account tabs/selector */}
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 16 }}>
                  {accountsList.map((acc) => {
                    const active = acc.accountId === selectedAccountForLiability?.accountId;
                    const count = liabilitiesList.filter((l) => l.accountId === acc.accountId).length;
                    return (
                      <button
                        key={acc.accountId}
                        type="button"
                        className="bz-btn"
                        data-v={active ? "primary" : "ghost"}
                        onClick={() => setSelectedLiabilityAccountId(acc.accountId)}
                      >
                        <Landmark size={14} />
                        <span>{acc.name}</span>
                        <Badge tone={active ? "liquid" : "info"}>{count}</Badge>
                      </button>
                    );
                  })}
                </div>

                {liabilityErr && (
                  <div style={{ marginBottom: 12 }}>
                    <Banner tone="danger" title="Liability Validation Error">
                      {liabilityErr}
                    </Banner>
                  </div>
                )}

                <form onSubmit={handleAddLiability} style={{ display: "grid", gap: 14 }}>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
                    <Field label="Paying Account">
                      {(id) => (
                        <Select
                          id={id}
                          value={selectedAccountForLiability?.accountId || ""}
                          onChange={setSelectedLiabilityAccountId}
                          options={accountsList.map((a) => ({
                            value: a.accountId,
                            label: `${a.name} (${a.role})`,
                          }))}
                        />
                      )}
                    </Field>
                    <Field label="Bill Title / Description">
                      {(id) => (
                        <TextInput
                          id={id}
                          value={libTitle}
                          onChange={(e) => setLibTitle(e.target.value)}
                          placeholder="e.g. Monthly Cloud Hosting, Legal Retainer"
                        />
                      )}
                    </Field>
                    <Field label="Category">
                      {(id) => (
                        <Select
                          id={id}
                          value={libCategory}
                          onChange={(v) => setLibCategory(v as T.LiabilityCategory)}
                          options={LIABILITY_CATEGORIES}
                        />
                      )}
                    </Field>
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 12 }}>
                    <Field label="Vendor">
                      {(id) => (
                        <Select
                          id={id}
                          value={libVendorId}
                          onChange={(v) => {
                            setLibVendorId(v);
                            const found = vendorsList.find((item) => item.vendorId === v);
                            if (found?.verifiedPayoutAddress) {
                              setLibPayoutAddress(found.verifiedPayoutAddress);
                            }
                          }}
                          options={vendorSelectOptions}
                        />
                      )}
                    </Field>
                    {libVendorId === "__new__" && (
                      <Field label="New Vendor Name">
                        {(id) => (
                          <TextInput
                            id={id}
                            value={libNewVendorName}
                            onChange={(e) => setLibNewVendorName(e.target.value)}
                            placeholder="e.g. Cloudflare Inc."
                          />
                        )}
                      </Field>
                    )}
                    <Field label="Amount (USDC)">
                      {(id, d) => (
                        <UsdcInput
                          id={id}
                          describedBy={d}
                          value={libAmountUsdc}
                          onChange={setLibAmountUsdc}
                        />
                      )}
                    </Field>
                    <Field label="Next Due Date">
                      {(id) => (
                        <TextInput
                          id={id}
                          type="date"
                          value={libDueDate}
                          onChange={(e) => setLibDueDate(e.target.value)}
                        />
                      )}
                    </Field>
                    <Field label="Schedule / Recurrence">
                      {(id) => (
                        <Select
                          id={id}
                          value={libFrequencyCron}
                          onChange={setLibFrequencyCron}
                          options={[
                            { value: "0 0 1 * *", label: "Monthly (1st)" },
                            { value: "0 0 15 * *", label: "Monthly (15th)" },
                            { value: "0 0 * * 1", label: "Weekly (Monday)" },
                            { value: "0 0 1 */3 *", label: "Quarterly" },
                            { value: "", label: "One-time Obligation" },
                          ]}
                        />
                      )}
                    </Field>
                  </div>

                  <RailPicker
                    rail={libRail}
                    sub={libSubMethod}
                    onChange={(r, s) => {
                      setLibRail(r);
                      if (s) setLibSubMethod(s);
                    }}
                  />

                  {libRail === "FIAT_PAYOUT" ? (
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 }}>
                      <Field label="Beneficiary Name">
                        {(id) => (
                          <TextInput
                            id={id}
                            value={fiatHolderName}
                            onChange={(e) => setFiatHolderName(e.target.value)}
                            placeholder="Legal beneficiary name"
                          />
                        )}
                      </Field>
                      <Field label="Bank Account / IBAN">
                        {(id) => (
                          <TextInput
                            id={id}
                            value={fiatAccountNumber}
                            onChange={(e) => setFiatAccountNumber(e.target.value)}
                            placeholder="Account or IBAN"
                          />
                        )}
                      </Field>
                      <Field label="Routing / SWIFT Code">
                        {(id) => (
                          <TextInput
                            id={id}
                            value={fiatRoutingSwift}
                            onChange={(e) => setFiatRoutingSwift(e.target.value)}
                            placeholder="ABA Routing or BIC/SWIFT"
                          />
                        )}
                      </Field>
                      <Field label="Bank Name (Optional)">
                        {(id) => (
                          <TextInput
                            id={id}
                            value={fiatBankName}
                            onChange={(e) => setFiatBankName(e.target.value)}
                            placeholder="e.g. Mercury / JPMorgan"
                          />
                        )}
                      </Field>
                      <Field label="Country Code">
                        {(id) => (
                          <TextInput
                            id={id}
                            value={fiatBankCountry}
                            onChange={(e) => setFiatBankCountry(e.target.value)}
                            placeholder="US"
                          />
                        )}
                      </Field>
                    </div>
                  ) : libRail === "GATEWAY_X402" ? (
                    <Field label="x402 Service Endpoint URL">
                      {(id) => (
                        <TextInput
                          id={id}
                          value={libServiceUrl}
                          onChange={(e) => setLibServiceUrl(e.target.value)}
                          placeholder="https://api.vendor.example/v1/billing"
                        />
                      )}
                    </Field>
                  ) : (
                    <Field
                      label="Destination Payout Wallet (Optional)"
                      hint="Verified 0x... settlement address for this vendor"
                    >
                      {(id) => (
                        <TextInput
                          id={id}
                          value={libPayoutAddress}
                          onChange={(e) => setLibPayoutAddress(e.target.value)}
                          placeholder="0x..."
                        />
                      )}
                    </Field>
                  )}

                  {/* Per-Liability Invoice Automation Math */}
                  <div
                    style={{
                      border: "1px solid var(--rule)",
                      borderRadius: "var(--r-control)",
                      padding: 14,
                      backgroundColor: "var(--surface-sunk)",
                      display: "grid",
                      gap: 12,
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <strong style={{ fontSize: "0.9rem" }}>Liability &amp; Invoice Automation Math</strong>
                      <span className="bz-faint" style={{ fontSize: "0.8rem" }}>
                        Autonomous verification rules for this bill
                      </span>
                    </div>

                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 12 }}>
                      <Field label="Expected Baseline Invoice (USDC)">
                        {(id, d) => (
                          <UsdcInput
                            id={id}
                            describedBy={d}
                            value={libBaselineUsdc}
                            onChange={setLibBaselineUsdc}
                          />
                        )}
                      </Field>
                      <Field label="Max Price Creep Tolerance (%)">
                        {(id) => (
                          <TextInput
                            id={id}
                            type="number"
                            min="0"
                            max="100"
                            step="0.5"
                            value={libCreepTolerancePct}
                            onChange={(e) => setLibCreepTolerancePct(e.target.value)}
                          />
                        )}
                      </Field>
                      <Field label="Auto-Pay Ceiling (USDC)">
                        {(id, d) => (
                          <UsdcInput
                            id={id}
                            describedBy={d}
                            value={libAutoPayCeilingUsdc}
                            onChange={setLibAutoPayCeilingUsdc}
                          />
                        )}
                      </Field>
                      <Field label="Pre-Flight Lead Window (hours)">
                        {(id) => (
                          <TextInput
                            id={id}
                            type="number"
                            min="1"
                            max="336"
                            value={libLeadHours}
                            onChange={(e) => setLibLeadHours(e.target.value)}
                          />
                        )}
                      </Field>
                      <Field label="Early-Pay Discount Target (%)">
                        {(id) => (
                          <TextInput
                            id={id}
                            type="number"
                            min="0"
                            max="50"
                            step="0.25"
                            value={libEarlyDiscountPct}
                            onChange={(e) => setLibEarlyDiscountPct(e.target.value)}
                          />
                        )}
                      </Field>
                    </div>

                    <div style={{ display: "grid", gap: 8 }}>
                      <Switch
                        checked={libThreeWayMatch}
                        onChange={setLibThreeWayMatch}
                        label="Require 3-way match (PO + Receipt + Invoice) before settlement"
                      />
                      <Switch
                        checked={libAutoFreezePayee}
                        onChange={setLibAutoFreezePayee}
                        label="Auto-freeze payment and alert approver if vendor destination changes"
                      />
                    </div>
                  </div>

                  <div style={{ display: "flex", justifyContent: "flex-end" }}>
                    <Button type="submit" variant="primary" disabled={savingLiability}>
                      <Plus size={15} />
                      {savingLiability
                        ? "Saving Liability..."
                        : `Attach Liability to ${selectedAccountForLiability?.name || "Account"}`}
                    </Button>
                  </div>
                </form>
              </Panel>

              <Panel
                title={`Attached Liabilities for ${selectedAccountForLiability?.name || "Account"} (${liabilitiesForSelectedAccount.length})`}
              >
                <p className="bz-muted" style={{ margin: "0 0 14px", fontSize: "0.88rem" }}>
                  Total across all {accountsList.length} account(s): {liabilitiesList.length} scheduled obligations.
                </p>
                {liabilitiesForSelectedAccount.length === 0 ? (
                  <p className="bz-muted" style={{ margin: 0 }}>
                    No recurring liabilities attached to this account yet. Add one above or continue if none apply.
                  </p>
                ) : (
                  <div style={{ display: "grid", gap: 10 }}>
                    {liabilitiesForSelectedAccount.map((lib) => (
                      <div
                        key={lib.liabilityId}
                        style={{
                          border: "1px solid var(--rule)",
                          borderRadius: "var(--r-control)",
                          padding: "10px 14px",
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 12,
                          flexWrap: "wrap",
                        }}
                      >
                        <div style={{ display: "grid", gap: 3 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            <strong>{lib.title}</strong>
                            <Badge tone="info">{lib.category}</Badge>
                            <Badge tone="liquid">{lib.preferredPaymentRail}</Badge>
                          </div>
                          <span className="bz-faint" style={{ fontSize: "0.82rem" }}>
                            {formatUsdc(lib.amountUsdc)} · Creep &le;{" "}
                            {lib.disbursalRules?.stealthPriceCreepTolerancePct ?? 5}% · Pre-flight{" "}
                            {lib.disbursalRules?.preFlightLeadTimeHours ?? 48}h · Auto-pay ceiling{" "}
                            {formatUsdc(lib.disbursalRules?.autoPayThresholdUsdc ?? lib.amountUsdc)}
                          </span>
                        </div>
                        <Button
                          type="button"
                          variant="quiet"
                          onClick={() => handleDeleteLiability(lib.liabilityId, lib.title)}
                          aria-label={`Delete ${lib.title}`}
                        >
                          <Trash2 size={14} />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}

                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    marginTop: 18,
                    paddingTop: 14,
                    borderTop: "1px solid var(--rule)",
                  }}
                >
                  <Button type="button" variant="secondary" onClick={() => setStep(2)}>
                    &larr; Back to Accounts &amp; Funding
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    onClick={() => {
                      markStepComplete(3);
                      setStep(4);
                    }}
                  >
                    Continue to Approver &amp; Yield Vault <ArrowRight size={15} />
                  </Button>
                </div>
              </Panel>
            </>
          )}
        </div>
      )}

      {/* STEP 4: Governance Approver & Yield Vault */}
      {step === 4 && (
        <form onSubmit={handleSaveStep4} style={{ display: "grid", gap: 16 }}>
          <Panel title="4. Signing Approver &amp; Yield Vault Registration">
            <p className="bz-muted" style={{ margin: "0 0 14px", fontSize: "0.88rem" }}>
              Register the EIP-712 hardware/EOA signer required for escalated approvals and verify on-chain settlement contracts.
            </p>
            {governanceErr && (
              <div style={{ marginBottom: 12 }}>
                <Banner tone="danger" title="Governance Configuration Error">
                  {governanceErr}
                </Banner>
              </div>
            )}

            <div style={{ display: "grid", gap: 16 }}>
              <Field
                label="Primary EIP-712 Approver Wallet"
                hint="Required to sign ad-hoc payment clearances and high-value exception approvals."
              >
                {(id) => (
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <div style={{ flex: "1 1 280px" }}>
                      <TextInput
                        id={id}
                        value={approverWallet}
                        onChange={(e) => setApproverWallet(e.target.value)}
                        placeholder="0x..."
                      />
                    </div>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={connectingWallet}
                      onClick={() => {
                        if (isConnected && connectedWallet) {
                          setApproverWallet(connectedWallet);
                        } else {
                          connect(
                            { connector: injected() },
                            {
                              onSuccess: (data) => {
                                if (data.accounts?.[0]) {
                                  setApproverWallet(data.accounts[0]);
                                }
                              },
                            }
                          );
                        }
                      }}
                    >
                      <Wallet size={14} />{" "}
                      {isConnected && connectedWallet
                        ? `Use ${connectedWallet.slice(0, 6)}...${connectedWallet.slice(-4)}`
                        : connectingWallet
                        ? "Connecting..."
                        : "Connect Approver Wallet"}
                    </Button>
                  </div>
                )}
              </Field>

              <div
                style={{
                  border: "1px solid var(--rule)",
                  borderRadius: "var(--r-control)",
                  padding: 14,
                  backgroundColor: "var(--surface-sunk)",
                  display: "grid",
                  gap: 10,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <ShieldCheck size={16} />
                    <strong>Settlement &amp; USYC Yield Vault Network</strong>
                  </div>
                  <Badge tone={vaultConfig.vaultAllowlisted ? "liquid" : "gate"}>
                    {vaultConfig.chainName} (Chain {vaultConfig.chainId})
                  </Badge>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 10, fontSize: "0.85rem" }}>
                  <div>
                    <span className="bz-faint">Central Treasury Vault</span>
                    <div style={{ marginTop: 4 }}>
                      {vaultConfig.vaultAddress ? (
                        <CopyChip text={vaultConfig.vaultAddress} label={vaultConfig.vaultAddress} />
                      ) : (
                        <span className="bz-muted">Not configured in deployment environment</span>
                      )}
                    </div>
                  </div>
                  <div>
                    <span className="bz-faint">USYC Token Contract</span>
                    <div style={{ marginTop: 4 }}>
                      {vaultConfig.usycContractAddress ? (
                        <CopyChip
                          text={vaultConfig.usycContractAddress}
                          label={vaultConfig.usycContractAddress}
                        />
                      ) : (
                        <span className="bz-muted">Not configured in deployment environment</span>
                      )}
                    </div>
                  </div>
                  <div>
                    <span className="bz-faint">Disbursal Guardrail Vault</span>
                    <div style={{ marginTop: 4 }}>
                      {vaultConfig.disbursalVaultAddress ? (
                        <CopyChip
                          text={vaultConfig.disbursalVaultAddress}
                          label={vaultConfig.disbursalVaultAddress}
                        />
                      ) : (
                        <span className="bz-muted">Using active environment registry</span>
                      )}
                    </div>
                  </div>
                </div>

                <Field
                  label="Custom Central Vault Address Override (Optional)"
                  hint="Leave populated from deployment environment unless binding a dedicated tenant vault contract."
                >
                  {(id) => (
                    <TextInput
                      id={id}
                      value={vaultAddressOverride}
                      onChange={(e) => setVaultAddressOverride(e.target.value)}
                      placeholder="0x... (optional)"
                    />
                  )}
                </Field>
              </div>
            </div>

            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                marginTop: 18,
                paddingTop: 14,
                borderTop: "1px solid var(--rule)",
              }}
            >
              <Button type="button" variant="secondary" onClick={() => setStep(3)}>
                &larr; Back to Liabilities
              </Button>
              <Button type="submit" variant="primary" disabled={savingGovernance}>
                {savingGovernance ? "Saving Governance..." : "Save & Review Activation"}
                <ArrowRight size={15} />
              </Button>
            </div>
          </Panel>
        </form>
      )}

      {/* STEP 5: Review & Activate */}
      {step === 5 && (
        <div style={{ display: "grid", gap: 16 }}>
          <Panel title="5. Review &amp; Activate Autonomous Treasury">
            <p className="bz-muted" style={{ margin: "0 0 14px", fontSize: "0.88rem" }}>
              Confirm your persisted organization profile, operating accounts, funding instructions, recurring liabilities, and approver wallet.
            </p>
            {activateErr && (
              <div style={{ marginBottom: 12 }}>
                <Banner tone="danger" title="Activation Blocked">
                  {activateErr}
                </Banner>
              </div>
            )}

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
                gap: 12,
                marginBottom: 16,
              }}
            >
              <div className="bz-panel" style={{ padding: 14 }}>
                <div className="bz-faint" style={{ fontSize: "0.78rem" }}>Organization</div>
                <strong style={{ fontSize: "1rem" }}>{companyName || "Unnamed Organization"}</strong>
                <div className="bz-muted" style={{ fontSize: "0.82rem", marginTop: 4 }}>
                  {businessType} · {jurisdiction}
                </div>
              </div>
              <div className="bz-panel" style={{ padding: 14 }}>
                <div className="bz-faint" style={{ fontSize: "0.78rem" }}>Operating Accounts</div>
                <strong style={{ fontSize: "1rem" }}>{accountsList.length} Configured</strong>
                <div className="bz-muted" style={{ fontSize: "0.82rem", marginTop: 4 }}>
                  Liquid Total: {formatUsdc(totalLiquidUsdc)}
                </div>
              </div>
              <div className="bz-panel" style={{ padding: 14 }}>
                <div className="bz-faint" style={{ fontSize: "0.78rem" }}>Scheduled Liabilities</div>
                <strong style={{ fontSize: "1rem" }}>{liabilitiesList.length} Obligations</strong>
                <div className="bz-muted" style={{ fontSize: "0.82rem", marginTop: 4 }}>
                  Across {accountsList.length} account(s)
                </div>
              </div>
              <div className="bz-panel" style={{ padding: 14 }}>
                <div className="bz-faint" style={{ fontSize: "0.78rem" }}>EIP-712 Approver</div>
                <strong style={{ fontSize: "0.95rem" }}>
                  {isValidHexAddress(approverWallet)
                    ? `${approverWallet.slice(0, 8)}...${approverWallet.slice(-6)}`
                    : "Not set"}
                </strong>
                <div className="bz-muted" style={{ fontSize: "0.82rem", marginTop: 4 }}>
                  {vaultConfig.chainName}
                </div>
              </div>
            </div>

            <div style={{ display: "grid", gap: 12 }}>
              {accountsList.map((acc) => {
                const count = liabilitiesList.filter((l) => l.accountId === acc.accountId).length;
                const open = reviewFundingId === acc.accountId;
                return (
                  <div
                    key={acc.accountId}
                    style={{
                      border: "1px solid var(--rule)",
                      borderRadius: "var(--r-control)",
                      padding: 14,
                      display: "grid",
                      gap: 10,
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                      <div>
                        <strong>{acc.name}</strong>{" "}
                        <Badge tone="info">{acc.role}</Badge>{" "}
                        <Badge tone="liquid">{count} liabilities</Badge>
                        <div className="bz-faint" style={{ fontSize: "0.82rem", marginTop: 3 }}>
                          Wallet: {acc.walletAddress} · Balance: {formatUsdc(acc.liquidUsdc)} · Floor:{" "}
                          {formatUsdc(acc.minOperatingFloorUsdc)}
                        </div>
                      </div>
                      <Button
                        type="button"
                        variant={open ? "primary" : "secondary"}
                        onClick={() => setReviewFundingId(open ? null : acc.accountId)}
                      >
                        <Building2 size={14} /> {open ? "Hide Deposit Drawer" : "Fund / Deposit Details"}
                      </Button>
                    </div>
                    {open && (
                      <AccountFundingCard
                        accountId={acc.accountId}
                        accountName={acc.name}
                        walletAddress={acc.walletAddress}
                        liquidUsdc={acc.liquidUsdc}
                        initialFundingOptions={acc.fundingOptions}
                        onRefreshBalance={() => loadSession(true)}
                      />
                    )}
                  </div>
                );
              })}
            </div>

            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 10,
                marginTop: 20,
                paddingTop: 14,
                borderTop: "1px solid var(--rule)",
              }}
            >
              <Button type="button" variant="secondary" onClick={() => setStep(4)}>
                &larr; Back to Approver &amp; Vault
              </Button>
              <div style={{ display: "flex", gap: 10 }}>
                <Button type="button" variant="secondary" onClick={() => loadSession(true)}>
                  Refresh Balances
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  disabled={activating || accountsList.length === 0}
                  onClick={handleActivate}
                >
                  <Rocket size={15} />
                  {activating ? "Activating Treasury..." : "Activate Treasury"}
                </Button>
              </div>
            </div>
          </Panel>
        </div>
      )}
    </div>
  );
}
export default OnboardingView;
