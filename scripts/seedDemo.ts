import "dotenv/config";
import crypto from "node:crypto";
import { DbClient } from "../src/database/dbClient.js";
import { PasswordHasher } from "../src/security/passwordHasher.js";
import { TreasuryAccountsRepo } from "../src/database/repos/treasuryAccountsRepo.js";
import { VendorMasterRepo } from "../src/database/repos/vendorMasterRepo.js";
import { VendorBankRepo } from "../src/database/repos/vendorBankRepo.js";
import {
  VendorPaymentPreferenceRepo,
  PaymentRailType,
  FiatSubMethodType,
} from "../src/database/repos/vendorPaymentPreferenceRepo.js";
import { MovementPolicyRepo } from "../src/database/repos/movementPolicyRepo.js";
import { MasterJournalRepo } from "../src/database/repos/masterJournalRepo.js";
import { AuditLogRepo } from "../src/database/repos/auditLogRepo.js";
import { CompanyProfileRepo } from "../src/database/repos/companyProfileRepo.js";
import { VectorMemoryService } from "../src/memory/vectorMemoryService.js";
import { TenantRole } from "../src/database/repos/tenantMembershipRepo.js";

const ORG_ID = "org_halcyon";
const ARC_TESTNET_CHAIN_ID = 5042002;
const DEMO_PASSWORD = "BizArc2026!";
const AMARA_WALLET = "0xe40b0976f57d80f683a22a9c40576b4c8b15515a";

function sha256Hex(seed: string): `0x${string}` {
  return `0x${crypto.createHash("sha256").update(seed).digest("hex")}` as `0x${string}`;
}

function daysFromNow(days: number): Date {
  return new Date(Date.now() + days * 86_400_000);
}

async function hasColumn(tableName: string, columnName: string): Promise<boolean> {
  const res = await DbClient.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = $1
         AND column_name = $2
     ) AS exists;`,
    [tableName, columnName]
  );
  return Boolean(res.rows[0]?.exists);
}

async function seedTenantAndProfile(): Promise<void> {
  console.log("[1/10] Seeding Halcyon Robotics tenant & company profile...");

  const settings = {
    baseCurrency: "USDC",
    reportingCurrency: "USD",
    jurisdiction: "US-DE",
    taxId: "84-2917365",
    requireMfa: false,
    defaultReserveRatio: 1.2,
    ownerWallet: AMARA_WALLET,
    approverWallets: [
      {
        address: AMARA_WALLET,
        userId: "usr_halcyon_amara",
        userName: "Amara Okafor",
        label: "Amara Okafor · Owner Signer",
        status: "ACTIVE",
      },
    ],
  };

  await DbClient.query(
    `INSERT INTO tenants (
       tenant_id, slug, name, legal_name, country, status, settings, created_at, updated_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, NOW(), NOW())
     ON CONFLICT (tenant_id) DO UPDATE SET
       slug = EXCLUDED.slug,
       name = EXCLUDED.name,
       legal_name = EXCLUDED.legal_name,
       country = EXCLUDED.country,
       status = EXCLUDED.status,
       settings = EXCLUDED.settings,
       updated_at = NOW();`,
    [
      ORG_ID,
      "halcyon-robotics",
      "Halcyon Robotics Inc.",
      "Halcyon Robotics Inc.",
      "US",
      "ACTIVE",
      JSON.stringify(settings),
    ]
  );

  await CompanyProfileRepo.upsertProfile({
    company_id: ORG_ID,
    company_name: "Halcyon Robotics Inc.",
    business_description:
      "Autonomous warehouse-picking robotics manufacturer. Enterprise contracts billed quarterly; treasury operates on Arc L1 with USDC and USYC yield vaults.",
    connected_apps: ["ODOO", "GOOGLE_WORKSPACE", "CIRCLE_MINT", "ARC_L1"],
    discovered_cost_centers: [
      { accountId: "acc_treasury", name: "Master Treasury", role: "TREASURY_RESERVE", allocatedMonthlySpendUsdc: 250000 },
      { accountId: "acc_payroll", name: "Corporate Payroll Escrow", role: "PAYROLL", allocatedMonthlySpendUsdc: 110000 },
      { accountId: "acc_engineering", name: "Engineering Operations", role: "OPEX_DEV", allocatedMonthlySpendUsdc: 200000 },
      { accountId: "acc_marketing", name: "Marketing & Growth", role: "OPEX_GROWTH", allocatedMonthlySpendUsdc: 60000 },
      { accountId: "acc_legal", name: "Legal & Compliance", role: "OPEX_LEGAL", allocatedMonthlySpendUsdc: 50000 },
      { accountId: "acc_tax", name: "Tax Escrow", role: "TAX_ESCROW", allocatedMonthlySpendUsdc: 31250 },
    ],
    inferred_policies: {
      mathematicalRules: {
        minRunwayMonths: 6,
        monthlyOperatingBurnUsdc: 88400,
        revenueVolatilityBuffer: 0.2,
        cashSafetyBufferMultiplier: 1.25,
        usycYieldSweepRatio: 0.8,
        minSweepBatchUsdc: 50,
      },
      declaredPolicies: {
        cost_center_rules: [
          "Never pay cloud infrastructure or tooling invoices from marketing or payroll accounts.",
          "Corporate payroll escrow is shielded exclusively for salary and contractor disbursements.",
        ],
        anomaly_tolerances: {
          max_price_hike_percentage: 15,
          flag_unregistered_vendors: true,
          require_three_way_match: true,
        },
        tax_holdback_percentage: 15,
      },
    },
    activation_status: "ACTIVATED",
  });
}

async function seedUsersAndMemberships(): Promise<Record<string, string>> {
  console.log("[2/10] Seeding Halcyon users & RBAC memberships...");

  const passwordHash = await PasswordHasher.hashPassword(DEMO_PASSWORD);

  const demoUsers: Array<{
    userId: string;
    membershipId: string;
    email: string;
    fullName: string;
    role: TenantRole;
    isSystemAdmin: boolean;
  }> = [
    {
      userId: "usr_halcyon_amara",
      membershipId: "mem_halcyon_amara",
      email: "amara@halcyon.ai",
      fullName: "Amara Okafor",
      role: "OWNER",
      isSystemAdmin: true,
    },
    {
      userId: "usr_halcyon_marcus",
      membershipId: "mem_halcyon_marcus",
      email: "treasury@halcyon.ai",
      fullName: "Marcus Vance",
      role: "TREASURY_OFFICER",
      isSystemAdmin: false,
    },
    {
      userId: "usr_halcyon_elena",
      membershipId: "mem_halcyon_elena",
      email: "auditor@halcyon.ai",
      fullName: "Elena Rostova",
      role: "AUDITOR_VIEWER",
      isSystemAdmin: false,
    },
  ];

  const userIdsByEmail: Record<string, string> = {};

  for (const u of demoUsers) {
    const res = await DbClient.query<{ user_id: string }>(
      `INSERT INTO users (
         user_id, email, password_hash, full_name, is_system_admin, mfa_enabled, status, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, FALSE, 'ACTIVE', NOW(), NOW())
       ON CONFLICT (email) DO UPDATE SET
         password_hash = EXCLUDED.password_hash,
         full_name = EXCLUDED.full_name,
         is_system_admin = EXCLUDED.is_system_admin,
         status = 'ACTIVE',
         updated_at = NOW()
       RETURNING user_id;`,
      [u.userId, u.email.toLowerCase(), passwordHash, u.fullName, u.isSystemAdmin]
    );

    const resolvedUserId = res.rows[0].user_id;
    userIdsByEmail[u.email] = resolvedUserId;

    await DbClient.query(
      `INSERT INTO tenant_memberships (
         membership_id, tenant_id, user_id, role, status, joined_at
       ) VALUES ($1, $2, $3, $4, 'ACTIVE', NOW())
       ON CONFLICT (tenant_id, user_id) DO UPDATE SET
         role = EXCLUDED.role,
         status = 'ACTIVE';`,
      [u.membershipId, ORG_ID, resolvedUserId, u.role]
    );
  }

  return userIdsByEmail;
}

async function seedOperatingAccountsAndBalances(): Promise<void> {
  console.log("[3/10] Seeding 6 Halcyon operating accounts & tripartite balance snapshots...");

  const accounts = [
    {
      account_id: "acc_treasury",
      name: "Master Treasury",
      role: "TREASURY_RESERVE",
      wallet_address: "0x7a1c000000000000000000000000000000000001" as `0x${string}`,
      min_operating_floor_usdc: 250.0,
      safety_buffer_ratio: 1.2,
      per_tx_cap_usdc: 5000.0,
      daily_cap_usdc: 25000.0,
      weekly_cap_usdc: 100000.0,
      monthly_cap_usdc: 250000.0,
      authorized_categories: ["GENERAL_OPERATIONS", "INTERCOMPANY_TRANSFER"],
      max_autonomous_sweep_usdc: 25000.0,
      exclude_from_waterfall: false,
      account_declared_policies: {
        roleDescription: "Primary corporate liquidity hub and USYC yield anchor.",
      },
      snapshot: {
        liquid: "182400.250000",
        invested: "410000.000000",
        available: "592400.250000",
        targetReserve: "26220.000000",
        safeToInvest: "134330.250000",
        status: "SWEEP_RECOMMENDED",
      },
    },
    {
      account_id: "acc_payroll",
      name: "Corporate Payroll Escrow",
      role: "PAYROLL",
      wallet_address: "0x7a1c000000000000000000000000000000000002" as `0x${string}`,
      min_operating_floor_usdc: 10000.0,
      safety_buffer_ratio: 1.25,
      per_tx_cap_usdc: 100000.0,
      daily_cap_usdc: 110000.0,
      weekly_cap_usdc: 110000.0,
      monthly_cap_usdc: 220000.0,
      authorized_categories: ["PAYROLL", "SALARIES", "CONTRACTOR"],
      max_autonomous_sweep_usdc: 0.0,
      exclude_from_waterfall: true,
      account_declared_policies: {
        payrollShieldEnabled: true,
        shieldReason: "Strictly protected from cross-account borrowing and yield sweeps.",
      },
      snapshot: {
        liquid: "96000.000000",
        invested: "0.000000",
        available: "96000.000000",
        targetReserve: "110500.000000",
        safeToInvest: "0.000000",
        status: "BALANCED",
      },
    },
    {
      account_id: "acc_engineering",
      name: "Engineering Operations",
      role: "OPEX_DEV",
      wallet_address: "0x7a1c000000000000000000000000000000000003" as `0x${string}`,
      min_operating_floor_usdc: 500.0,
      safety_buffer_ratio: 1.2,
      per_tx_cap_usdc: 2500.0,
      daily_cap_usdc: 15000.0,
      weekly_cap_usdc: 50000.0,
      monthly_cap_usdc: 200000.0,
      authorized_categories: ["INFRASTRUCTURE", "DEVELOPER_TOOLS", "SAAS"],
      max_autonomous_sweep_usdc: 5000.0,
      exclude_from_waterfall: false,
      account_declared_policies: {
        roleDescription: "Cloud compute, AI inference, observability, and developer tooling.",
      },
      snapshot: {
        liquid: "18240.500000",
        invested: "42500.000000",
        available: "60740.500000",
        targetReserve: "17076.600000",
        safeToInvest: "1163.900000",
        status: "SWEEP_RECOMMENDED",
      },
    },
    {
      account_id: "acc_marketing",
      name: "Marketing & Growth",
      role: "OPEX_GROWTH",
      wallet_address: "0x7a1c000000000000000000000000000000000004" as `0x${string}`,
      min_operating_floor_usdc: 500.0,
      safety_buffer_ratio: 1.2,
      per_tx_cap_usdc: 1000.0,
      daily_cap_usdc: 5000.0,
      weekly_cap_usdc: 20000.0,
      monthly_cap_usdc: 60000.0,
      authorized_categories: ["MARKETING", "SUBSCRIPTION", "SAAS"],
      max_autonomous_sweep_usdc: 2000.0,
      exclude_from_waterfall: false,
      account_declared_policies: {
        roleDescription: "Demand generation, brand tooling, and growth telemetry.",
      },
      snapshot: {
        liquid: "6120.750000",
        invested: "12000.000000",
        available: "18120.750000",
        targetReserve: "4776.000000",
        safeToInvest: "1344.750000",
        status: "SWEEP_RECOMMENDED",
      },
    },
    {
      account_id: "acc_legal",
      name: "Legal & Compliance",
      role: "OPEX_LEGAL",
      wallet_address: "0x7a1c000000000000000000000000000000000005" as `0x${string}`,
      min_operating_floor_usdc: 500.0,
      safety_buffer_ratio: 1.2,
      per_tx_cap_usdc: 5000.0,
      daily_cap_usdc: 10000.0,
      weekly_cap_usdc: 25000.0,
      monthly_cap_usdc: 50000.0,
      authorized_categories: ["CONTRACTOR", "GENERAL_OPERATIONS"],
      max_autonomous_sweep_usdc: 0.0,
      exclude_from_waterfall: false,
      account_declared_policies: {
        roleDescription: "Outside counsel retainers, IP filings, and compliance audits.",
      },
      snapshot: {
        liquid: "4800.000000",
        invested: "0.000000",
        available: "4800.000000",
        targetReserve: "6240.000000",
        safeToInvest: "0.000000",
        status: "RECALL_REQUIRED",
      },
    },
    {
      account_id: "acc_tax",
      name: "Tax Escrow",
      role: "TAX_ESCROW",
      wallet_address: "0x7a1c000000000000000000000000000000000006" as `0x${string}`,
      min_operating_floor_usdc: 31250.0,
      safety_buffer_ratio: 1.0,
      per_tx_cap_usdc: 50000.0,
      daily_cap_usdc: 50000.0,
      weekly_cap_usdc: 50000.0,
      monthly_cap_usdc: 100000.0,
      authorized_categories: ["GENERAL_OPERATIONS"],
      max_autonomous_sweep_usdc: 0.0,
      exclude_from_waterfall: true,
      account_declared_policies: {
        taxHoldbackShield: true,
        shieldReason: "Ring-fenced quarterly federal & Delaware franchise tax escrow.",
      },
      snapshot: {
        liquid: "31250.000000",
        invested: "0.000000",
        available: "31250.000000",
        targetReserve: "31250.000000",
        safeToInvest: "0.000000",
        status: "BALANCED",
      },
    },
  ];

  for (const acc of accounts) {
    await TreasuryAccountsRepo.upsertAccount({
      account_id: acc.account_id,
      company_id: ORG_ID,
      name: acc.name,
      role: acc.role,
      wallet_address: acc.wallet_address,
      chain_id: ARC_TESTNET_CHAIN_ID,
      min_operating_floor_usdc: acc.min_operating_floor_usdc,
      safety_buffer_ratio: acc.safety_buffer_ratio,
      is_active: true,
      per_tx_cap_usdc: acc.per_tx_cap_usdc,
      daily_cap_usdc: acc.daily_cap_usdc,
      weekly_cap_usdc: acc.weekly_cap_usdc,
      monthly_cap_usdc: acc.monthly_cap_usdc,
      authorized_categories: acc.authorized_categories,
      max_autonomous_sweep_usdc: acc.max_autonomous_sweep_usdc,
      exclude_from_waterfall: acc.exclude_from_waterfall,
      account_declared_policies: acc.account_declared_policies,
    });

    // Idempotent upsert into dynamic_safe_to_invest (update latest row if exists, else insert)
    const existingSnap = await DbClient.query<{ record_id: string }>(
      `SELECT record_id FROM dynamic_safe_to_invest
       WHERE account_id = $1
       ORDER BY record_id DESC
       LIMIT 1;`,
      [acc.account_id]
    );

    if (existingSnap.rows.length > 0) {
      await DbClient.query(
        `UPDATE dynamic_safe_to_invest
         SET liquid_cash_usdc = $1,
             invested_yield_usdc = $2,
             available_balance_usdc = $3,
             target_reserve_usdc = $4,
             safe_to_invest_usdc = $5,
             time_horizon_seconds = $6,
             recall_speed_seconds = $7,
             status = $8
         WHERE record_id = $9;`,
        [
          acc.snapshot.liquid,
          acc.snapshot.invested,
          acc.snapshot.available,
          acc.snapshot.targetReserve,
          acc.snapshot.safeToInvest,
          7 * 86400,
          60,
          acc.snapshot.status,
          existingSnap.rows[0].record_id,
        ]
      );
    } else {
      await DbClient.query(
        `INSERT INTO dynamic_safe_to_invest (
           account_id, liquid_cash_usdc, invested_yield_usdc, available_balance_usdc,
           target_reserve_usdc, safe_to_invest_usdc, time_horizon_seconds, recall_speed_seconds, status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9);`,
        [
          acc.account_id,
          acc.snapshot.liquid,
          acc.snapshot.invested,
          acc.snapshot.available,
          acc.snapshot.targetReserve,
          acc.snapshot.safeToInvest,
          7 * 86400,
          60,
          acc.snapshot.status,
        ]
      );
    }
  }
}

async function seedVendorsBanksAndPreferences(adminUserId: string): Promise<void> {
  console.log("[4/10] Seeding 9 verified vendors, bank accounts & payment preferences...");

  const hasEndpointCol = await hasColumn("vendor_master_registry", "payment_endpoint_url");
  const hasPayoutRailCol = await hasColumn("vendor_master_registry", "payout_rail");

  interface VendorSeed {
    vendorId: string;
    name: string;
    wallet: `0x${string}` | null;
    preferredRail: PaymentRailType;
    subMethod?: FiatSubMethodType | null;
    endpointUrl?: string | null;
    bank?: {
      holder: string;
      ibanOrAccount: string;
      routingSwift: string;
      bankName: string;
      country: string;
      subMethod: FiatSubMethodType;
    };
  }

  const vendors: VendorSeed[] = [
    {
      vendorId: "vendor_aws",
      name: "Amazon Web Services, Inc.",
      wallet: "0xaaaa111111111111111111111111111111111101",
      preferredRail: "DISBURSAL_VAULT",
      bank: {
        holder: "Amazon Web Services, Inc.",
        ibanOrAccount: "021000021445566778",
        routingSwift: "021000021",
        bankName: "Wells Fargo Bank, N.A.",
        country: "US",
        subMethod: "FEDWIRE",
      },
    },
    {
      vendorId: "vendor_deel",
      name: "Deel Global Payroll",
      wallet: "0xdddd444444444444444444444444444444444404",
      preferredRail: "DISBURSAL_VAULT",
      bank: {
        holder: "Deel Inc.",
        ibanOrAccount: "121000358990011223",
        routingSwift: "121000358",
        bankName: "Citibank, N.A.",
        country: "US",
        subMethod: "ACH",
      },
    },
    {
      vendorId: "vendor_datadog",
      name: "Datadog, Inc.",
      wallet: "0xdddd333333333333333333333333333333333301",
      preferredRail: "DISBURSAL_VAULT",
    },
    {
      vendorId: "vendor_github",
      name: "GitHub Enterprise",
      wallet: "0xcccc333333333333333333333333333333333303",
      preferredRail: "MODULAR_SESSION_KEY",
    },
    {
      vendorId: "vendor_openai",
      name: "OpenAI, Inc.",
      wallet: "0xaaaa666666666666666666666666666666666601",
      preferredRail: "GATEWAY_X402",
      endpointUrl: "https://api.openai.example/v1/x402/pay",
    },
    {
      vendorId: "vendor_morrison",
      name: "Morrison & Foerster LLP",
      wallet: null,
      preferredRail: "FIAT_PAYOUT",
      subMethod: "FEDWIRE",
      bank: {
        holder: "Morrison & Foerster LLP",
        ibanOrAccount: "021000021987654321",
        routingSwift: "021000021",
        bankName: "JPMorgan Chase Bank, N.A.",
        country: "US",
        subMethod: "FEDWIRE",
      },
    },
    {
      vendorId: "vendor_buero_berlin",
      name: "Büro Berlin Coworking GmbH",
      wallet: null,
      preferredRail: "FIAT_PAYOUT",
      subMethod: "SEPA",
      bank: {
        holder: "Büro Berlin Coworking GmbH",
        ibanOrAccount: "DE89370400440532013000",
        routingSwift: "COBADEFFXXX",
        bankName: "Commerzbank AG",
        country: "DE",
        subMethod: "SEPA",
      },
    },
    {
      vendorId: "vendor_stripe",
      name: "Stripe, Inc.",
      wallet: "0xbbbb777777777777777777777777777777777701",
      preferredRail: "ERC3009_AUTHORIZATION",
      bank: {
        holder: "Stripe, Inc.",
        ibanOrAccount: "021000021334455667",
        routingSwift: "021000021",
        bankName: "JPMorgan Chase Bank, N.A.",
        country: "US",
        subMethod: "ACH",
      },
    },
    {
      vendorId: "vendor_figma",
      name: "Figma, Inc.",
      wallet: "0xeeeeaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa01",
      preferredRail: "ERC3009_AUTHORIZATION",
    },
  ];

  for (const v of vendors) {
    await VendorMasterRepo.registerVendor({
      vendor_id: v.vendorId,
      company_id: ORG_ID,
      name: v.name,
      verified_payout_address: v.wallet,
      verified_by_admin: adminUserId,
      last_verified_at: new Date(),
      change_lock: true,
    });

    // Populate Phase-0 schema extension columns if migrated
    if (hasEndpointCol && hasPayoutRailCol) {
      await DbClient.query(
        `UPDATE vendor_master_registry
         SET payment_endpoint_url = $1,
             payout_rail = $2
         WHERE vendor_id = $3;`,
        [v.endpointUrl || null, v.preferredRail, v.vendorId]
      );
    }

    let bankAccountId: string | null = null;
    if (v.bank) {
      const bankRecord = await VendorBankRepo.createBankAccount({
        vendor_id: v.vendorId,
        company_id: ORG_ID,
        account_holder_name: v.bank.holder,
        iban_account_number: v.bank.ibanOrAccount,
        routing_swift: v.bank.routingSwift,
        bank_name: v.bank.bankName,
        bank_country: v.bank.country,
        is_verified: true,
        verified_by_admin: adminUserId,
        payment_sub_method: v.bank.subMethod,
      });
      bankAccountId = bankRecord.bank_account_id;
    }

    await VendorPaymentPreferenceRepo.setPreference({
      vendor_id: v.vendorId,
      preferred_rail: v.preferredRail,
      preferred_sub_method: v.subMethod || (v.bank ? v.bank.subMethod : null),
      crypto_wallet_address: v.wallet,
      crypto_chain_id: ARC_TESTNET_CHAIN_ID,
      crypto_token_symbol: "USDC",
      bank_account_id: bankAccountId,
      service_endpoint_url: v.endpointUrl || null,
      configuration_payload: {
        seededBy: "seedDemo",
        companyId: ORG_ID,
      },
    });
  }
}

async function seedLiabilities(): Promise<void> {
  console.log("[5/10] Seeding active & recurring liabilities...");

  const liabilities = [
    {
      id: "0b6f1c2e-5a7d-4c1e-9d3b-000000000001",
      accountId: "acc_engineering",
      vendorId: "vendor_aws",
      title: "AWS Cloud Infrastructure (Monthly)",
      category: "INFRASTRUCTURE",
      amount: "14210.500000",
      dueDate: daysFromNow(3),
      cron: "0 0 1 * *",
      payoutAddress: "0xaaaa111111111111111111111111111111111101",
      poHash: sha256Hex("PO-HALCYON-AWS-2026-10"),
      invHash: sha256Hex("INV-HALCYON-AWS-2026-10"),
      status: "SCHEDULED",
      rail: "DISBURSAL_VAULT",
      subMethod: null,
    },
    {
      id: "0b6f1c2e-5a7d-4c1e-9d3b-000000000002",
      accountId: "acc_engineering",
      vendorId: "vendor_github",
      title: "GitHub Enterprise Seats (Monthly)",
      category: "DEVELOPER_TOOLS",
      amount: "2400.000000",
      dueDate: daysFromNow(9),
      cron: "0 0 1 * *",
      payoutAddress: "0xcccc333333333333333333333333333333333303",
      poHash: sha256Hex("PO-HALCYON-GH-2026-10"),
      invHash: sha256Hex("INV-HALCYON-GH-2026-10"),
      status: "AWAITING_APPROVAL",
      rail: "MODULAR_SESSION_KEY",
      subMethod: null,
    },
    {
      id: "0b6f1c2e-5a7d-4c1e-9d3b-000000000003",
      accountId: "acc_engineering",
      vendorId: "vendor_openai",
      title: "OpenAI API Tier-5 Inference Usage",
      category: "INFRASTRUCTURE",
      amount: "3875.125000",
      dueDate: daysFromNow(5),
      cron: "0 0 1 * *",
      payoutAddress: "0xaaaa666666666666666666666666666666666601",
      poHash: sha256Hex("PO-HALCYON-OAI-2026-10"),
      invHash: sha256Hex("INV-HALCYON-OAI-2026-10"),
      status: "SCHEDULED",
      rail: "GATEWAY_X402",
      subMethod: null,
    },
    {
      id: "0b6f1c2e-5a7d-4c1e-9d3b-000000000004",
      accountId: "acc_engineering",
      vendorId: "vendor_figma",
      title: "Figma Organization Plan",
      category: "SAAS",
      amount: "540.000000",
      dueDate: daysFromNow(12),
      cron: "0 0 15 * *",
      payoutAddress: "0xeeeeaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa01",
      poHash: sha256Hex("PO-HALCYON-FIGMA-2026-10"),
      invHash: sha256Hex("INV-HALCYON-FIGMA-2026-10"),
      status: "SCHEDULED",
      rail: "ERC3009_AUTHORIZATION",
      subMethod: null,
    },
    {
      id: "0b6f1c2e-5a7d-4c1e-9d3b-000000000005",
      accountId: "acc_legal",
      vendorId: "vendor_morrison",
      title: "Morrison & Foerster Q4 Legal Retainer",
      category: "CONTRACTOR",
      amount: "5200.000000",
      dueDate: daysFromNow(2),
      cron: "0 0 1 */3 *",
      payoutAddress: "FEDWIRE:JPMorganChase:4321",
      poHash: sha256Hex("PO-HALCYON-MOFO-2026-Q4"),
      invHash: sha256Hex("INV-HALCYON-MOFO-2210"),
      status: "AWAITING_APPROVAL",
      rail: "FIAT_PAYOUT",
      subMethod: "FEDWIRE",
    },
    {
      id: "0b6f1c2e-5a7d-4c1e-9d3b-000000000006",
      accountId: "acc_payroll",
      vendorId: "vendor_deel",
      title: "Global Payroll Run (Bi-Weekly)",
      category: "PAYROLL",
      amount: "88400.000000",
      dueDate: daysFromNow(1),
      cron: "0 0 1,15 * *",
      payoutAddress: "0xdddd444444444444444444444444444444444404",
      poHash: sha256Hex("PO-HALCYON-DEEL-2026-10"),
      invHash: sha256Hex("INV-HALCYON-DEEL-2026-10"),
      status: "SCHEDULED",
      rail: "DISBURSAL_VAULT",
      subMethod: null,
    },
    {
      id: "0b6f1c2e-5a7d-4c1e-9d3b-000000000007",
      accountId: "acc_marketing",
      vendorId: "vendor_datadog",
      title: "Datadog Pro Observability True-Up",
      category: "SUBSCRIPTION",
      amount: "3980.000000",
      dueDate: daysFromNow(-2),
      cron: "0 0 1 * *",
      payoutAddress: "0xdddd333333333333333333333333333333333301",
      poHash: sha256Hex("PO-HALCYON-DD-2026-Q4"),
      invHash: sha256Hex("INV-88213"),
      status: "FROZEN",
      rail: "DISBURSAL_VAULT",
      subMethod: null,
    },
    {
      id: "0b6f1c2e-5a7d-4c1e-9d3b-000000000008",
      accountId: "acc_treasury",
      vendorId: "vendor_buero_berlin",
      title: "Berlin Robotics Lab Coworking Lease",
      category: "GENERAL_OPERATIONS",
      amount: "2100.000000",
      dueDate: daysFromNow(17),
      cron: "0 0 1 * *",
      payoutAddress: "SEPA:DE89370400440532013000",
      poHash: sha256Hex("PO-HALCYON-BERLIN-2026-11"),
      invHash: sha256Hex("INV-HALCYON-BERLIN-2026-11"),
      status: "SCHEDULED",
      rail: "FIAT_PAYOUT",
      subMethod: "SEPA",
    },
    {
      id: "0b6f1c2e-5a7d-4c1e-9d3b-000000000009",
      accountId: "acc_marketing",
      vendorId: "vendor_stripe",
      title: "Stripe Billing & Tax Processing Fees",
      category: "SUBSCRIPTION",
      amount: "890.000000",
      dueDate: daysFromNow(6),
      cron: "0 0 5 * *",
      payoutAddress: "0xbbbb777777777777777777777777777777777701",
      poHash: sha256Hex("PO-HALCYON-STRIPE-2026-10"),
      invHash: sha256Hex("INV-HALCYON-STRIPE-2026-10"),
      status: "SCHEDULED",
      rail: "ERC3009_AUTHORIZATION",
      subMethod: null,
    },
    {
      id: "0b6f1c2e-5a7d-4c1e-9d3b-000000000010",
      accountId: "acc_engineering",
      vendorId: "vendor_aws",
      title: "AWS Cloud Infrastructure (Prior Month)",
      category: "INFRASTRUCTURE",
      amount: "13980.250000",
      dueDate: daysFromNow(-24),
      cron: "0 0 1 * *",
      payoutAddress: "0xaaaa111111111111111111111111111111111101",
      poHash: sha256Hex("PO-HALCYON-AWS-2026-09"),
      invHash: sha256Hex("INV-HALCYON-AWS-2026-09"),
      status: "DISBURSED",
      rail: "DISBURSAL_VAULT",
      subMethod: null,
    },
  ];

  for (const lia of liabilities) {
    await DbClient.query(
      `INSERT INTO account_liabilities (
         liability_id, company_id, account_id, vendor_id, title, category,
         amount_usdc, due_date, frequency_cron, payout_address,
         source_po_hash, source_invoice_hash, status,
         preferred_payment_rail, payment_sub_method, payment_rail_config, disbursal_rules
       ) VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9, $10,
         $11, $12, $13,
         $14, $15, $16::jsonb, $17::jsonb
       )
       ON CONFLICT (liability_id) DO UPDATE SET
         company_id = EXCLUDED.company_id,
         account_id = EXCLUDED.account_id,
         vendor_id = EXCLUDED.vendor_id,
         title = EXCLUDED.title,
         category = EXCLUDED.category,
         amount_usdc = EXCLUDED.amount_usdc,
         due_date = EXCLUDED.due_date,
         frequency_cron = EXCLUDED.frequency_cron,
         payout_address = EXCLUDED.payout_address,
         source_po_hash = EXCLUDED.source_po_hash,
         source_invoice_hash = EXCLUDED.source_invoice_hash,
         status = EXCLUDED.status,
         preferred_payment_rail = EXCLUDED.preferred_payment_rail,
         payment_sub_method = EXCLUDED.payment_sub_method,
         updated_at = NOW();`,
      [
        lia.id,
        ORG_ID,
        lia.accountId,
        lia.vendorId,
        lia.title,
        lia.category,
        lia.amount,
        lia.dueDate,
        lia.cron,
        lia.payoutAddress,
        lia.poHash,
        lia.invHash,
        lia.status,
        lia.rail,
        lia.subMethod,
        JSON.stringify({ chainId: ARC_TESTNET_CHAIN_ID }),
        JSON.stringify({
          autoPayThresholdUsdc: 2500,
          requireThreeWayMatch: true,
          preFlightLeadTimeHours: 48,
        }),
      ]
    );
  }
}

async function seedPermissionRequests(): Promise<void> {
  console.log("[6/10] Seeding 3 pending SPRS (+ 2 historical decided SPRS)...");

  const requests = [
    {
      requestId: "SPRS-HALCYON-0001",
      actionType: "DISBURSEMENT_PAYMENT",
      reason:
        "Datadog usage true-up invoice INV-88213 claims an unverified payout address that differs from the locked vendor master registry. Liability frozen pending human verification.",
      amountUsdc: "3980.000000",
      status: "PENDING",
      adminInstruction: null,
      decidedAt: null,
      payload: {
        companyId: ORG_ID,
        accountId: "acc_marketing",
        vendorId: "vendor_datadog",
        vendorName: "Datadog, Inc.",
        liabilityId: "0b6f1c2e-5a7d-4c1e-9d3b-000000000007",
        claimedPayoutAddress: "0xdeadbeef00000000000000000000000000009999",
        verifiedPayoutAddress: "0xdddd333333333333333333333333333333333301",
        invoiceRef: "INV-88213",
        poRef: "PO-HALCYON-DD-2026-Q4",
        idempotencyKey: sha256Hex("idem-halcyon-sprs-0001"),
        payeeAddressMatchesHistory: false,
      },
    },
    {
      requestId: "SPRS-HALCYON-0002",
      actionType: "DISBURSEMENT_PAYMENT",
      reason:
        "Morrison & Foerster LLP Q4 legal retainer ($5,200.00 USDC) exceeds Legal & Compliance single-transaction cap ($5,000.00). Verified Fedwire destination on file.",
      amountUsdc: "5200.000000",
      status: "PENDING",
      adminInstruction: null,
      decidedAt: null,
      payload: {
        companyId: ORG_ID,
        accountId: "acc_legal",
        secondaryAccountId: "acc_treasury",
        vendorId: "vendor_morrison",
        vendorName: "Morrison & Foerster LLP",
        liabilityId: "0b6f1c2e-5a7d-4c1e-9d3b-000000000005",
        paymentRail: "FIAT_PAYOUT",
        paymentSubMethod: "FEDWIRE",
        invoiceRef: "INV-HALCYON-MOFO-2210",
        poRef: "PO-HALCYON-MOFO-2026-Q4",
        idempotencyKey: sha256Hex("idem-halcyon-sprs-0002"),
        payeeAddressMatchesHistory: true,
      },
    },
    {
      requestId: "SPRS-HALCYON-0003",
      actionType: "HIGH_VALUE_SWEEP_EXEMPTION",
      reason:
        "Master Treasury holds $134,330.25 in safe-to-invest surplus above target reserve. Sweeping full surplus to USYC vault exceeds the $25,000.00 autonomous sweep cap.",
      amountUsdc: "134330.250000",
      status: "PENDING",
      adminInstruction: null,
      decidedAt: null,
      payload: {
        companyId: ORG_ID,
        accountId: "acc_treasury",
        targetVault: "USYC_ERC4626",
        currentLiquidUsdc: "182400.250000",
        currentInvestedUsyc: "410000.000000",
        autonomousSweepCapUsdc: "25000.000000",
        idempotencyKey: sha256Hex("idem-halcyon-sprs-0003"),
      },
    },
    {
      requestId: "SPRS-HALCYON-0004",
      actionType: "UNREGISTERED_VENDOR_ADDITION",
      reason:
        "Onboard Büro Berlin Coworking GmbH to verified vendor master with SEPA IBAN DE89370400440532013000.",
      amountUsdc: "0.000000",
      status: "EXECUTED",
      adminInstruction: "Verified signed lease and Commerzbank letter. Approved.",
      decidedAt: daysFromNow(-4),
      payload: {
        companyId: ORG_ID,
        vendorId: "vendor_buero_berlin",
        vendorName: "Büro Berlin Coworking GmbH",
        paymentRail: "FIAT_PAYOUT",
        paymentSubMethod: "SEPA",
        idempotencyKey: sha256Hex("idem-halcyon-sprs-0004"),
      },
    },
    {
      requestId: "SPRS-HALCYON-0005",
      actionType: "DISBURSEMENT_PAYMENT",
      reason:
        "OpenAI usage invoice exceeded 6-month baseline by 31% without an active tier amendment.",
      amountUsdc: "5120.000000",
      status: "REJECTED",
      adminInstruction: "Hold until enterprise rate-card amendment is attached to PO.",
      decidedAt: daysFromNow(-6),
      payload: {
        companyId: ORG_ID,
        accountId: "acc_engineering",
        vendorId: "vendor_openai",
        vendorName: "OpenAI, Inc.",
        idempotencyKey: sha256Hex("idem-halcyon-sprs-0005"),
      },
    },
  ];

  for (const r of requests) {
    await DbClient.query(
      `INSERT INTO permission_requests (
         request_id, company_id, action_type, reason, amount_usdc,
         status, admin_instruction, payload, decided_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
       ON CONFLICT (request_id) DO UPDATE SET
         company_id = EXCLUDED.company_id,
         action_type = EXCLUDED.action_type,
         reason = EXCLUDED.reason,
         amount_usdc = EXCLUDED.amount_usdc,
         status = EXCLUDED.status,
         admin_instruction = EXCLUDED.admin_instruction,
         payload = EXCLUDED.payload,
         decided_at = EXCLUDED.decided_at;`,
      [
        r.requestId,
        ORG_ID,
        r.actionType,
        r.reason,
        r.amountUsdc,
        r.status,
        r.adminInstruction,
        JSON.stringify(r.payload),
        r.decidedAt,
      ]
    );
  }
}

async function seedMovementPolicies(): Promise<void> {
  console.log("[7/10] Seeding Halcyon inter-account movement policies...");

  await MovementPolicyRepo.upsertPolicy({
    policy_id: "pol_halcyon_waterfall",
    company_id: ORG_ID,
    name: "Halcyon Robotics Primary Liquidity Waterfall",
    priority_order: ["acc_treasury", "acc_engineering", "acc_marketing", "acc_legal"],
    protected_accounts: ["acc_payroll", "acc_tax"],
    cross_account_borrowing_enabled: true,
    max_borrowing_ratio: 0.5,
    human_approval_threshold_usdc: 5000.0,
  });

  await MovementPolicyRepo.upsertPolicy({
    policy_id: "pol_halcyon_payroll_shield",
    company_id: ORG_ID,
    name: "Halcyon Payroll & Tax Ring-Fence Policy",
    priority_order: ["acc_treasury"],
    protected_accounts: ["acc_payroll", "acc_tax"],
    cross_account_borrowing_enabled: false,
    max_borrowing_ratio: 0.0,
    human_approval_threshold_usdc: 1000.0,
  });
}

async function seedMasterJournal(): Promise<number> {
  console.log("[8/10] Seeding hash-chained master_system_journal entries...");

  const vouchers = [
    {
      account_id: "acc_treasury",
      action_type: "GENESIS_ONBOARDING",
      debit_account: "Asset:Cash:USDC:acc_treasury",
      credit_account: "Equity:GenesisCapital:org_halcyon",
      amount_usdc: 0,
      document_ref: "HALCYON-GENESIS-2026",
    },
    {
      account_id: "acc_treasury",
      action_type: "CUSTOMER_FUNDING",
      debit_account: "Asset:Cash:USDC:acc_treasury",
      credit_account: "Revenue:CustomerReceipts",
      amount_usdc: 592400.25,
      document_ref: "FEDWIRE-HALCYON-MINT-001",
    },
    {
      account_id: "acc_treasury",
      action_type: "AUTONOMOUS_SWEEP",
      debit_account: "Asset:Investments:USYC:acc_treasury",
      credit_account: "Asset:Cash:USDC:acc_treasury",
      amount_usdc: 410000.0,
      document_ref: "SWEEP-HALCYON-USYC-001",
    },
    {
      account_id: "acc_payroll",
      action_type: "CUSTOMER_FUNDING",
      debit_account: "Asset:Cash:USDC:acc_payroll",
      credit_account: "Revenue:CustomerReceipts",
      amount_usdc: 96000.0,
      document_ref: "ACH-HALCYON-PAYROLL-001",
    },
    {
      account_id: "acc_engineering",
      action_type: "CUSTOMER_FUNDING",
      debit_account: "Asset:Cash:USDC:acc_engineering",
      credit_account: "Revenue:CustomerReceipts",
      amount_usdc: 60740.5,
      document_ref: "FEDWIRE-HALCYON-ENG-001",
    },
    {
      account_id: "acc_engineering",
      action_type: "AUTONOMOUS_SWEEP",
      debit_account: "Asset:Investments:USYC:acc_engineering",
      credit_account: "Asset:Cash:USDC:acc_engineering",
      amount_usdc: 42500.0,
      document_ref: "SWEEP-HALCYON-ENG-USYC-001",
    },
    {
      account_id: "acc_engineering",
      action_type: "DISBURSAL_PAYMENT",
      debit_account: "Expense:INFRASTRUCTURE:vendor_aws",
      credit_account: "Asset:Cash:USDC:acc_engineering",
      amount_usdc: 13980.25,
      document_ref: "INV-HALCYON-AWS-2026-09",
    },
    {
      account_id: "acc_legal",
      action_type: "DISBURSAL_PAYMENT",
      debit_account: "Expense:CONTRACTOR:vendor_morrison",
      credit_account: "Asset:Cash:USDC:acc_legal",
      amount_usdc: 4200.0,
      document_ref: "INV-HALCYON-MOFO-2026-09",
    },
  ];

  let appended = 0;
  for (const v of vouchers) {
    const existing = await DbClient.query<{ sequence_id: string }>(
      `SELECT sequence_id FROM master_system_journal
       WHERE company_id = $1 AND document_ref = $2
       LIMIT 1;`,
      [ORG_ID, v.document_ref]
    );

    if (existing.rows.length > 0) {
      continue;
    }

    await MasterJournalRepo.appendEntry({
      company_id: ORG_ID,
      account_id: v.account_id,
      action_type: v.action_type,
      debit_account: v.debit_account,
      credit_account: v.credit_account,
      amount_usdc: v.amount_usdc,
      document_ref: v.document_ref,
    });
    appended++;
  }

  const integrity = await MasterJournalRepo.verifyChainIntegrity();
  if (!integrity.valid) {
    throw new Error(`Master journal hash chain integrity check failed: ${integrity.details}`);
  }
  console.log(
    `       Journal verified: ${integrity.totalEntries} total entries (${appended} newly appended), chain intact.`
  );
  return appended;
}

async function seedAuditLogs(): Promise<number> {
  console.log("[9/10] Seeding account_agent_audit_log entries...");

  const entries = [
    {
      account_id: "acc_treasury",
      action_type: "AUTONOMOUS_SWEEP",
      amount_usdc: 25000.0,
      is_autonomous: true,
      permission_request_id: null,
      tx_hash: sha256Hex("halcyon-tx-sweep-treasury-1"),
      counterparty_address: "0x7a1c000000000000000000000000000000000001",
      reason: "Safe-to-invest surplus exceeded hysteresis band; swept $25,000.00 USDC into USYC within autonomous cap.",
      pre_state_snapshot: { liquidUsdc: "207400.250000", investedUsyc: "385000.000000" },
      post_state_snapshot: { liquidUsdc: "182400.250000", investedUsyc: "410000.000000" },
      actor_agent: "TreasurySentinelAgent",
    },
    {
      account_id: "acc_engineering",
      action_type: "AUTONOMOUS_RECALL",
      amount_usdc: 12000.0,
      is_autonomous: true,
      permission_request_id: null,
      tx_hash: sha256Hex("halcyon-tx-recall-eng-1"),
      counterparty_address: "0x7a1c000000000000000000000000000000000003",
      reason: "Predictive pre-funding recall for upcoming AWS invoice due within 72h lead window.",
      pre_state_snapshot: { liquidUsdc: "6240.500000", investedUsyc: "54500.000000" },
      post_state_snapshot: { liquidUsdc: "18240.500000", investedUsyc: "42500.000000" },
      actor_agent: "TreasurySentinelAgent",
    },
    {
      account_id: "acc_marketing",
      action_type: "PAYEE_SUBSTITUTION_FREEZE",
      amount_usdc: 3980.0,
      is_autonomous: true,
      permission_request_id: "SPRS-HALCYON-0001",
      tx_hash: null,
      counterparty_address: "0xdeadbeef00000000000000000000000000009999",
      reason: "Invoice INV-88213 payout address differed from locked Datadog master address. Liability frozen and escalated via SPRS-HALCYON-0001.",
      pre_state_snapshot: { liabilityStatus: "SCHEDULED" },
      post_state_snapshot: { liabilityStatus: "FROZEN", sprsRequestId: "SPRS-HALCYON-0001" },
      actor_agent: "LiabilityRadarAgent",
    },
    {
      account_id: "acc_legal",
      action_type: "ESCALATE_TO_SPRS",
      amount_usdc: 5200.0,
      is_autonomous: false,
      permission_request_id: "SPRS-HALCYON-0002",
      tx_hash: null,
      counterparty_address: null,
      reason: "Morrison & Foerster retainer exceeds Legal account per-transaction cap ($5,000.00). Routed to human approval gate.",
      pre_state_snapshot: { liquidUsdc: "4800.000000", perTxCapUsdc: "5000.000000" },
      post_state_snapshot: { sprsRequestId: "SPRS-HALCYON-0002", status: "PENDING" },
      actor_agent: "PolicyComplianceAgent",
    },
    {
      account_id: "acc_legal",
      action_type: "FIAT_PAYOUT",
      amount_usdc: 4200.0,
      is_autonomous: false,
      permission_request_id: null,
      tx_hash: sha256Hex("halcyon-tx-fiat-mofo-sep"),
      counterparty_address: null,
      reason: "Prior month Fedwire retainer settled to Morrison & Foerster LLP after EIP-712 approval by Amara Okafor.",
      pre_state_snapshot: { liquidUsdc: "9000.000000" },
      post_state_snapshot: { liquidUsdc: "4800.000000", rail: "FEDWIRE" },
      actor_agent: "DisbursalRouterAgent",
    },
    {
      account_id: "acc_engineering",
      action_type: "DISBURSAL_PAYMENT",
      amount_usdc: 13980.25,
      is_autonomous: true,
      permission_request_id: null,
      tx_hash: sha256Hex("halcyon-tx-aws-sep"),
      counterparty_address: "0xaaaa111111111111111111111111111111111101",
      reason: "3-way match verified (PO + CloudWatch GRN + Invoice) for AWS prior month infrastructure bill.",
      pre_state_snapshot: { liquidUsdc: "32220.750000" },
      post_state_snapshot: { liquidUsdc: "18240.500000", voucherRef: "INV-HALCYON-AWS-2026-09" },
      actor_agent: "LedgerWitnessAgent",
    },
  ];

  let appended = 0;
  for (const e of entries) {
    const existing = await DbClient.query<{ log_id: string }>(
      `SELECT log_id FROM account_agent_audit_log
       WHERE company_id = $1 AND account_id = $2 AND action_type = $3 AND reason = $4
       LIMIT 1;`,
      [ORG_ID, e.account_id, e.action_type, e.reason]
    );

    if (existing.rows.length > 0) {
      continue;
    }

    await AuditLogRepo.appendAuditLog({
      company_id: ORG_ID,
      account_id: e.account_id,
      action_type: e.action_type,
      amount_usdc: e.amount_usdc,
      is_autonomous: e.is_autonomous,
      permission_request_id: e.permission_request_id,
      tx_hash: e.tx_hash,
      counterparty_address: e.counterparty_address,
      reason: e.reason,
      pre_state_snapshot: e.pre_state_snapshot,
      post_state_snapshot: e.post_state_snapshot,
      actor_agent: e.actor_agent,
    });
    appended++;
  }

  return appended;
}

async function seedVectorMemory(): Promise<void> {
  console.log("[10/10] Seeding enterprise vector memory (ground truth + Halcyon Robotics docs)...");

  const vectorMemory = new VectorMemoryService();
  await vectorMemory.seedEnterpriseTruth();

  await vectorMemory.ingestDocument({
    collection: "company_bylaws",
    documentId: "HALCYON-BYLAWS-2026",
    title: "Halcyon Robotics Inc. Autonomous Treasury Policy & Payroll Shield Charter",
    content: `
HALCYON ROBOTICS INC. (EIN: 84-2917365, Delaware C-Corp)
TREASURY GOVERNANCE CHARTER 2026:
1. Master Treasury (acc_treasury) anchors idle liquidity into USYC ERC-4626 tokenized US Treasury yield vaults up to 80% of surplus above target reserve.
2. Corporate Payroll Escrow (acc_payroll) and Tax Escrow (acc_tax) are permanently shielded from cross-account waterfall draws and yield sweeps.
3. All vendor disbursements require a verified 3-way match (Purchase Order + Goods/Telemetry Receipt + Invoice) and locked vendor master payout destination.
4. Single disbursements above $5,000.00 USDC or autonomous sweeps above $25,000.00 USDC require EIP-712 Owner/CFO sign-off from Amara Okafor (${AMARA_WALLET}).
    `,
    metadata: {
      company_id: ORG_ID,
      tax_id: "84-2917365",
      owner_wallet: AMARA_WALLET,
    },
  });

  await vectorMemory.ingestDocument({
    collection: "msas",
    documentId: "HALCYON-MSA-MOFO-2026",
    title: "Morrison & Foerster LLP Outside Counsel Engagement Letter",
    content: `
VENDOR: Morrison & Foerster LLP (vendor_morrison)
SETTLEMENT RAIL: Traditional Fedwire to JPMorgan Chase Bank, N.A. (Routing 021000021, Account ending 4321).
QUARTERLY RETAINER: 5,200.000000 USDC equivalent USD.
APPROVAL GATE: Exceeds Legal & Compliance $5,000.00 single-tx cap; requires SPRS human approval prior to Circle Mint Fedwire payout.
    `,
    metadata: {
      company_id: ORG_ID,
      vendor_id: "vendor_morrison",
      payment_rail: "FIAT_PAYOUT",
      sub_method: "FEDWIRE",
    },
  });

  // Scope Halcyon documents to org_halcyon if IC-1B's company_id column is present
  const hasCompanyIdCol = await hasColumn("enterprise_vector_memory", "company_id");
  if (hasCompanyIdCol) {
    await DbClient.query(
      `UPDATE enterprise_vector_memory
       SET company_id = $1
       WHERE document_id IN ('HALCYON-BYLAWS-2026', 'HALCYON-MSA-MOFO-2026');`,
      [ORG_ID]
    );
  }
}

async function main(): Promise<void> {
  console.log("=== [BizArc] Halcyon Robotics Demo Seed (Idempotent) ===");

  const connected = await DbClient.checkConnection();
  if (!connected) {
    throw new Error("Could not connect to PostgreSQL. Verify DATABASE_URL and that PostgreSQL is running.");
  }

  await seedTenantAndProfile();
  const usersByEmail = await seedUsersAndMemberships();
  await seedOperatingAccountsAndBalances();
  await seedVendorsBanksAndPreferences(usersByEmail["amara@halcyon.ai"]);
  await seedLiabilities();
  await seedPermissionRequests();
  await seedMovementPolicies();
  const newJournalRows = await seedMasterJournal();
  const newAuditRows = await seedAuditLogs();
  await seedVectorMemory();

  console.log("\n=== Halcyon Robotics Demo Seed Summary ===");
  console.log(`Tenant:      ${ORG_ID} (Halcyon Robotics Inc., slug: halcyon-robotics, EIN: 84-2917365)`);
  console.log(`Users:       amara@halcyon.ai (OWNER), treasury@halcyon.ai (TREASURY_OFFICER), auditor@halcyon.ai (AUDITOR_VIEWER)`);
  console.log(`Accounts:    6 operating accounts ($338,811.50 liquid + $464,500.00 USYC = $803,311.50 effective)`);
  console.log(`Vendors:     9 verified vendors + 5 bank accounts + 9 payment preferences`);
  console.log(`Liabilities: 10 liabilities (active, recurring, frozen, disbursed)`);
  console.log(`SPRS:        3 PENDING + 2 decided permission requests`);
  console.log(`Policies:    2 movement policies (waterfall + payroll/tax shield)`);
  console.log(`Journal:     8 Halcyon hash-chained vouchers (${newJournalRows} newly appended)`);
  console.log(`Audit Log:   6 Halcyon agent audit entries (${newAuditRows} newly appended)`);
  console.log(`Vector Mem:  Enterprise truth + 2 Halcyon Robotics governance/MSA documents`);
  console.log("=== Demo Seed Completed Successfully ===");
}

main()
  .catch((err) => {
    console.error("Fatal error during demo seed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await DbClient.closePool();
  });
