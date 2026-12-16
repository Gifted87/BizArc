import crypto from "node:crypto";
import type pg from "pg";
import { DbClient } from "../dbClient.js";

export type AuthActionPurpose = "VERIFY_EMAIL" | "PASSWORD_RESET";

export interface AuthActionTokenRecord {
  token_id: string;
  user_id: string;
  purpose: AuthActionPurpose;
  token_hash: string;
  expires_at: Date;
  consumed_at?: Date | null;
  created_at?: Date;
}

export class AuthActionTokenRepo {
  public static async issue(data: {
    userId: string;
    purpose: AuthActionPurpose;
    tokenHash: string;
    expiresAt: Date;
  }): Promise<void> {
    await DbClient.withTransaction(async (client) => {
      await client.query(
        `DELETE FROM auth_action_tokens
         WHERE user_id = $1 AND purpose = $2 AND consumed_at IS NULL;`,
        [data.userId, data.purpose]
      );
      await client.query(
        `INSERT INTO auth_action_tokens (token_id, user_id, purpose, token_hash, expires_at)
         VALUES ($1, $2, $3, $4, $5);`,
        [
          `aat_${crypto.randomUUID()}`,
          data.userId,
          data.purpose,
          data.tokenHash,
          data.expiresAt,
        ]
      );
    });
  }

  public static async consume(
    tokenHash: string,
    purpose: AuthActionPurpose
  ): Promise<string | null> {
    return DbClient.withTransaction(async (client) => {
      return this.consumeWithinTransaction(client, tokenHash, purpose);
    });
  }

  public static async consumeWithinTransaction(
    client: pg.PoolClient,
    tokenHash: string,
    purpose: AuthActionPurpose
  ): Promise<string | null> {
    const result = await client.query<{ user_id: string }>(
      `UPDATE auth_action_tokens
       SET consumed_at = NOW()
       WHERE token_hash = $1
         AND purpose = $2
         AND consumed_at IS NULL
         AND expires_at > NOW()
       RETURNING user_id;`,
      [tokenHash, purpose]
    );
    return result.rows[0]?.user_id ?? null;
  }
}
