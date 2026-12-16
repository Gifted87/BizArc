import type { DomainRouter, RouteContext } from "./types.js";
import { DbClient } from "../../database/dbClient.js";
import {
  GENESIS_PREVIOUS_HASH,
  MasterJournalRepo,
  type MasterJournalRecord,
} from "../../database/repos/masterJournalRepo.js";

const TX_HASH_REGEX = /^0x[a-fA-F0-9]{64}$/;
const ARC_TESTNET_CHAIN_ID = 5042002;
const ARC_TESTNET_NETWORK = "Arc Network Testnet";
const ARC_TESTNET_EXPLORER_URL = "https://explorer.testnet.arc.io";
const DEFAULT_ARC_RPC_URL = "https://rpc.testnet.arc.io";

function parsePagination(url: URL): { limit: number; offset: number } {
  const rawLimit = Number(url.searchParams.get("limit") ?? 50);
  const rawOffset = Number(url.searchParams.get("offset") ?? 0);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(250, Math.max(1, Math.floor(rawLimit)))
    : 50;
  const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;
  return { limit, offset };
}

function escapeCsvField(value: unknown, isNumeric = false): string {
  if (value === null || value === undefined) return "";
  let str = value instanceof Date ? value.toISOString() : String(value);
  if (!isNumeric && /^[=+\-@]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildJournalWhereClause(
  tenantId: string,
  url: URL
): { whereSql: string; params: any[] } {
  const clauses: string[] = ["company_id = $1"];
  const params: any[] = [tenantId];

  const accountId = url.searchParams.get("accountId")?.trim();
  if (accountId) {
    params.push(accountId);
    clauses.push(`account_id = $${params.length}`);
  }

  const actionType = url.searchParams.get("actionType")?.trim();
  if (actionType) {
    params.push(actionType);
    clauses.push(`action_type = $${params.length}`);
  }

  const search = url.searchParams.get("search")?.trim();
  if (search) {
    params.push(`%${search}%`);
    const p = `$${params.length}`;
    clauses.push(
      `(document_ref ILIKE ${p} OR account_id ILIKE ${p} OR action_type ILIKE ${p} OR current_hash ILIKE ${p})`
    );
  }

  return {
    whereSql: `WHERE ${clauses.join(" AND ")}`,
    params,
  };
}

async function arcRpcCall(
  rpcUrl: string,
  method: string,
  params: unknown[]
): Promise<any> {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params,
    }),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) {
    throw new Error(`Arc RPC HTTP ${res.status}`);
  }
  const payload = (await res.json()) as { result?: any; error?: { message?: string } };
  if (payload.error) {
    throw new Error(payload.error.message || "Arc RPC returned an error");
  }
  return payload.result ?? null;
}

export const auditRoutes: DomainRouter = async (
  ctx: RouteContext
): Promise<boolean> => {
  const { pathname, method, url } = ctx;
  const tenantId =
    ctx.tenantId ||
    ctx.auth.tenant?.tenant_id ||
    ctx.auth.session?.companyId ||
    "default_org";

  // 1. GET /api/audit/journal
  if (pathname === "/api/audit/journal" && method === "GET") {
    try {
      const { limit, offset } = parsePagination(url);
      const { whereSql, params } = buildJournalWhereClause(tenantId, url);

      const countRes = await DbClient.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total FROM master_system_journal ${whereSql};`,
        params
      );
      const total = Number(countRes.rows[0]?.total ?? 0);

      const listParams = [...params, limit, offset];
      const limitIdx = params.length + 1;
      const offsetIdx = params.length + 2;
      const rowsRes = await DbClient.query<MasterJournalRecord>(
        `SELECT * FROM master_system_journal ${whereSql} ORDER BY sequence_id DESC LIMIT $${limitIdx} OFFSET $${offsetIdx};`,
        listParams
      );

      const entries = rowsRes.rows.map((row) => ({
        ...row,
        amount_usdc: Number(row.amount_usdc),
      }));

      ctx.sendJson(200, {
        success: true,
        data: {
          entries,
          total,
          limit,
          offset,
        },
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "AUDIT_JOURNAL_QUERY_FAILED",
        message: err?.message || "Failed to query master system journal.",
      });
    }
    return true;
  }

  // 2. POST /api/audit/journal/verify
  if (pathname === "/api/audit/journal/verify" && method === "POST") {
    try {
      const rowsRes = await DbClient.query<MasterJournalRecord>(
        `SELECT * FROM master_system_journal WHERE company_id = $1 ORDER BY sequence_id ASC;`,
        [tenantId]
      );

      const entries = rowsRes.rows.map((row) => ({
        ...row,
        amount_usdc: Number(row.amount_usdc),
      }));

      const brokenLinks: Array<{
        sequenceId: string;
        expectedHash: string;
        actualHash: string;
        reason: string;
      }> = [];

      let verifiedCount = 0;
      let prevEntry: MasterJournalRecord | null = null;

      for (const entry of entries) {
        const seqId = String(entry.sequence_id ?? "");
        let entryValid = true;

        // Check genesis linkage if this is sequence 1
        if (seqId === "1" && entry.previous_hash !== GENESIS_PREVIOUS_HASH) {
          entryValid = false;
          brokenLinks.push({
            sequenceId: seqId,
            expectedHash: GENESIS_PREVIOUS_HASH,
            actualHash: entry.previous_hash,
            reason: "Genesis entry previous_hash does not match 64-zero genesis hash.",
          });
        }

        // Check direct previous_hash chain linkage for consecutive sequence IDs
        if (prevEntry && prevEntry.sequence_id && entry.sequence_id) {
          try {
            const prevSeq = BigInt(prevEntry.sequence_id);
            const currSeq = BigInt(entry.sequence_id);
            if (currSeq === prevSeq + 1n && entry.previous_hash !== prevEntry.current_hash) {
              entryValid = false;
              brokenLinks.push({
                sequenceId: seqId,
                expectedHash: prevEntry.current_hash,
                actualHash: entry.previous_hash,
                reason: `Previous hash chain broken between sequence ${prevEntry.sequence_id} and ${seqId}.`,
              });
            }
          } catch {
            // Non-numeric sequence_id fallback
          }
        }

        // Recompute SHA-256 hash for the entry
        const expectedHash = MasterJournalRepo.computeHash({
          previousHash: entry.previous_hash,
          accountId: entry.account_id,
          actionType: entry.action_type,
          debitAccount: entry.debit_account,
          creditAccount: entry.credit_account,
          amountUsdc: Number(entry.amount_usdc),
          documentRef: entry.document_ref,
          timestampIso: new Date(entry.timestamp!).toISOString(),
        });

        if (expectedHash !== entry.current_hash) {
          entryValid = false;
          brokenLinks.push({
            sequenceId: seqId,
            expectedHash,
            actualHash: entry.current_hash,
            reason: `SHA-256 content hash mismatch at sequence ${seqId}.`,
          });
        }

        if (entryValid) {
          verifiedCount++;
        }
        prevEntry = entry;
      }

      const headHash =
        entries.length > 0 ? entries[entries.length - 1].current_hash : null;

      ctx.sendJson(200, {
        success: true,
        data: {
          isValid: brokenLinks.length === 0,
          verifiedCount,
          totalCount: entries.length,
          brokenLinks,
          headHash,
          verifiedAt: new Date().toISOString(),
        },
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "AUDIT_JOURNAL_VERIFY_FAILED",
        message: err?.message || "Failed to verify master system journal hash chain.",
      });
    }
    return true;
  }

  // 3. GET /api/audit/journal/export
  if (pathname === "/api/audit/journal/export" && method === "GET") {
    try {
      const { whereSql, params } = buildJournalWhereClause(tenantId, url);
      const rowsRes = await DbClient.query<MasterJournalRecord>(
        `SELECT * FROM master_system_journal ${whereSql} ORDER BY sequence_id ASC;`,
        params
      );

      const header = [
        "sequence_id",
        "timestamp",
        "company_id",
        "account_id",
        "action_type",
        "debit_account",
        "credit_account",
        "amount_usdc",
        "document_ref",
        "previous_hash",
        "current_hash",
      ].join(",");

      const lines = [header];
      for (const row of rowsRes.rows) {
        lines.push(
          [
            escapeCsvField(row.sequence_id, true),
            escapeCsvField(row.timestamp ? new Date(row.timestamp).toISOString() : ""),
            escapeCsvField(row.company_id || tenantId),
            escapeCsvField(row.account_id),
            escapeCsvField(row.action_type),
            escapeCsvField(row.debit_account),
            escapeCsvField(row.credit_account),
            escapeCsvField(Number(row.amount_usdc).toFixed(6), true),
            escapeCsvField(row.document_ref),
            escapeCsvField(row.previous_hash),
            escapeCsvField(row.current_hash),
          ].join(",")
        );
      }

      const safeTenantId = tenantId.replace(/[^a-zA-Z0-9_-]/g, "_");
      const csvBody = lines.join("\r\n") + "\r\n";

      ctx.res.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="bizarc-journal-${safeTenantId}.csv"`,
      });
      ctx.res.end(csvBody);
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "AUDIT_JOURNAL_EXPORT_FAILED",
        message: err?.message || "Failed to export master system journal CSV.",
      });
    }
    return true;
  }

  // 4. GET /api/audit/trail
  if (pathname === "/api/audit/trail" && method === "GET") {
    try {
      const { limit, offset } = parsePagination(url);
      const clauses: string[] = ["company_id = $1"];
      const params: any[] = [tenantId];

      const accountId = url.searchParams.get("accountId")?.trim();
      if (accountId) {
        params.push(accountId);
        clauses.push(`account_id = $${params.length}`);
      }

      const actionType = url.searchParams.get("actionType")?.trim();
      if (actionType) {
        params.push(actionType);
        clauses.push(`action_type = $${params.length}`);
      }

      const actor = url.searchParams.get("actor")?.trim();
      if (actor) {
        params.push(`%${actor}%`);
        clauses.push(`actor_agent ILIKE $${params.length}`);
      }

      const autonomous = url.searchParams.get("autonomous")?.trim().toLowerCase();
      if (autonomous === "true" || autonomous === "false") {
        params.push(autonomous === "true");
        clauses.push(`is_autonomous = $${params.length}`);
      }

      const whereSql = `WHERE ${clauses.join(" AND ")}`;

      const countRes = await DbClient.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total FROM account_agent_audit_log ${whereSql};`,
        params
      );
      const total = Number(countRes.rows[0]?.total ?? 0);

      const listParams = [...params, limit, offset];
      const limitIdx = params.length + 1;
      const offsetIdx = params.length + 2;
      const rowsRes = await DbClient.query(
        `SELECT * FROM account_agent_audit_log ${whereSql} ORDER BY timestamp DESC LIMIT $${limitIdx} OFFSET $${offsetIdx};`,
        listParams
      );

      const events = rowsRes.rows.map((row: any) => ({
        ...row,
        amount_usdc: Number(row.amount_usdc),
      }));

      ctx.sendJson(200, {
        success: true,
        data: {
          events,
          total,
          limit,
          offset,
        },
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "AUDIT_TRAIL_QUERY_FAILED",
        message: err?.message || "Failed to query audit trail.",
      });
    }
    return true;
  }

  // 5. POST /api/audit/verify-tx
  if (pathname === "/api/audit/verify-tx" && method === "POST") {
    try {
      const body = await ctx.parseBody<{ txHash?: string }>();
      const txHash = typeof body.txHash === "string" ? body.txHash.trim() : "";

      if (!txHash || !TX_HASH_REGEX.test(txHash)) {
        ctx.sendJson(400, {
          success: false,
          error: "INVALID_TX_HASH",
          message: "txHash must be a valid 0x-prefixed 64-hex-character transaction hash.",
        });
        return true;
      }

      // Check tenant DB witness records
      const [journalRes, auditRes] = await Promise.all([
        DbClient.query<MasterJournalRecord>(
          `SELECT * FROM master_system_journal WHERE company_id = $1 AND document_ref ILIKE $2 ORDER BY sequence_id DESC;`,
          [tenantId, `%${txHash}%`]
        ),
        DbClient.query(
          `SELECT * FROM account_agent_audit_log WHERE company_id = $1 AND LOWER(tx_hash) = LOWER($2) ORDER BY timestamp DESC;`,
          [tenantId, txHash]
        ),
      ]);

      const journalMatches = journalRes.rows.map((row) => ({
        ...row,
        amount_usdc: Number(row.amount_usdc),
      }));
      const auditLogMatches = auditRes.rows.map((row: any) => ({
        ...row,
        amount_usdc: Number(row.amount_usdc),
      }));
      const dbMatched = journalMatches.length > 0 || auditLogMatches.length > 0;

      // Perform live Arc Testnet JSON-RPC witness check
      const rpcUrl = process.env.ARC_RPC_URL || DEFAULT_ARC_RPC_URL;
      let rpc: {
        reachable: boolean;
        found: boolean;
        status: "SUCCESS" | "REVERTED" | "PENDING" | "NOT_FOUND" | "RPC_ERROR";
        blockNumber: number | null;
        blockHash: string | null;
        from: string | null;
        to: string | null;
        valueWei: string | null;
        gasUsed: string | null;
        logsCount: number;
        error: string | null;
      };

      try {
        const [receipt, tx] = await Promise.all([
          arcRpcCall(rpcUrl, "eth_getTransactionReceipt", [txHash]),
          arcRpcCall(rpcUrl, "eth_getTransactionByHash", [txHash]),
        ]);

        if (receipt) {
          const receiptStatus =
            receipt.status === "0x1"
              ? "SUCCESS"
              : receipt.status === "0x0"
                ? "REVERTED"
                : "SUCCESS";
          rpc = {
            reachable: true,
            found: true,
            status: receiptStatus,
            blockNumber:
              typeof receipt.blockNumber === "string"
                ? Number.parseInt(receipt.blockNumber, 16)
                : null,
            blockHash: receipt.blockHash || tx?.blockHash || null,
            from: receipt.from || tx?.from || null,
            to: receipt.to || tx?.to || null,
            valueWei:
              typeof tx?.value === "string" ? BigInt(tx.value).toString() : null,
            gasUsed:
              typeof receipt.gasUsed === "string"
                ? BigInt(receipt.gasUsed).toString()
                : null,
            logsCount: Array.isArray(receipt.logs) ? receipt.logs.length : 0,
            error: null,
          };
        } else if (tx) {
          rpc = {
            reachable: true,
            found: true,
            status: "PENDING",
            blockNumber:
              typeof tx.blockNumber === "string"
                ? Number.parseInt(tx.blockNumber, 16)
                : null,
            blockHash: tx.blockHash || null,
            from: tx.from || null,
            to: tx.to || null,
            valueWei:
              typeof tx.value === "string" ? BigInt(tx.value).toString() : null,
            gasUsed: null,
            logsCount: 0,
            error: null,
          };
        } else {
          rpc = {
            reachable: true,
            found: false,
            status: "NOT_FOUND",
            blockNumber: null,
            blockHash: null,
            from: null,
            to: null,
            valueWei: null,
            gasUsed: null,
            logsCount: 0,
            error: null,
          };
        }
      } catch (rpcErr: any) {
        rpc = {
          reachable: false,
          found: false,
          status: "RPC_ERROR",
          blockNumber: null,
          blockHash: null,
          from: null,
          to: null,
          valueWei: null,
          gasUsed: null,
          logsCount: 0,
          error: rpcErr?.message || "Arc Testnet RPC request failed.",
        };
      }

      let witnessStatus:
        | "VERIFIED"
        | "ONCHAIN_ONLY"
        | "DB_ONLY"
        | "NOT_FOUND"
        | "RPC_UNAVAILABLE";

      if (!rpc.reachable) {
        witnessStatus = "RPC_UNAVAILABLE";
      } else if (rpc.found && dbMatched) {
        witnessStatus = "VERIFIED";
      } else if (rpc.found && !dbMatched) {
        witnessStatus = "ONCHAIN_ONLY";
      } else if (!rpc.found && dbMatched) {
        witnessStatus = "DB_ONLY";
      } else {
        witnessStatus = "NOT_FOUND";
      }

      ctx.sendJson(200, {
        success: true,
        data: {
          txHash,
          network: ARC_TESTNET_NETWORK,
          chainId: ARC_TESTNET_CHAIN_ID,
          explorerUrl: `${ARC_TESTNET_EXPLORER_URL}/tx/${txHash}`,
          rpc,
          dbWitness: {
            matched: dbMatched,
            journalMatches,
            auditLogMatches,
          },
          witnessStatus,
          checkedAt: new Date().toISOString(),
        },
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "VERIFY_TX_FAILED",
        message: err?.message || "Failed to verify on-chain transaction.",
      });
    }
    return true;
  }

  return false;
};
