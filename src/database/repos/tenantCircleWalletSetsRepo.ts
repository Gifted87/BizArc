import { DbClient } from "../dbClient.js";

/** One Circle wallet set per BizArc tenant, created lazily and shared by that tenant's accounts. */
export class TenantCircleWalletSetsRepo {
  public static async getOrCreate(
    companyId: string,
    blockchain: string,
    createWalletSet: () => Promise<string>
  ): Promise<string> {
    return DbClient.withTransaction(async (client) => {
      // Serialize first-time provisioning for this tenant across backend instances.
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`circle-wallet-set:${companyId}`]);
      const existing = await client.query(
        "SELECT wallet_set_id FROM tenant_circle_wallet_sets WHERE company_id = $1",
        [companyId]
      );
      if (existing.rows[0]?.wallet_set_id) return String(existing.rows[0].wallet_set_id);

      const walletSetId = await createWalletSet();
      await client.query(
        `INSERT INTO tenant_circle_wallet_sets (company_id, wallet_set_id, blockchain)
         VALUES ($1, $2, $3)`,
        [companyId, walletSetId, blockchain]
      );
      return walletSetId;
    });
  }
}
