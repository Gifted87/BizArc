/**
 * BizArc Typed HTTP Client
 * Centralizes Bearer token injection, active tenant companyId scoping,
 * JSON response normalization, and 401 unauthorized handling.
 */

export const TOKEN_KEY = "bizarc_token";
export const COMPANY_KEY = "bizarc_company_id";

export interface ApiResponse<T = any> {
  success: boolean;
  data?: T;
  error?: string;
  [key: string]: any;
}

let onUnauthorizedCallback: (() => void) | null = null;

export function getAuthToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setAuthToken(token: string | null): void {
  try {
    if (token) {
      window.localStorage.setItem(TOKEN_KEY, token);
    } else {
      window.localStorage.removeItem(TOKEN_KEY);
    }
  } catch {
    // Ignore storage errors in restricted environments
  }
}

export function getActiveCompanyId(): string | null {
  try {
    return window.localStorage.getItem(COMPANY_KEY);
  } catch {
    return null;
  }
}

export function setActiveCompanyId(companyId: string | null): void {
  try {
    if (companyId) {
      window.localStorage.setItem(COMPANY_KEY, companyId);
    } else {
      window.localStorage.removeItem(COMPANY_KEY);
    }
  } catch {
    // Ignore storage errors in restricted environments
  }
}

export function setOnUnauthorized(cb: (() => void) | null): void {
  onUnauthorizedCallback = cb;
}

export async function apiRequest<T = any>(
  path: string,
  opts?: RequestInit & { companyId?: string | null; skipAuth?: boolean }
): Promise<ApiResponse<T>> {
  const { companyId: optCompanyId, skipAuth = false, headers: optHeaders, ...fetchOpts } = opts ?? {};

  const headers: Record<string, string> = {
    ...(optHeaders as Record<string, string> | undefined),
  };

  const isFormData = typeof FormData !== "undefined" && fetchOpts.body instanceof FormData;
  if (!isFormData && !headers["Content-Type"] && !headers["content-type"]) {
    headers["Content-Type"] = "application/json";
  }

  if (!skipAuth) {
    const token = getAuthToken();
    if (token && !headers["Authorization"] && !headers["authorization"]) {
      headers["Authorization"] = `Bearer ${token}`;
    }
  }

  let url = path;
  const isAuthPath = path.startsWith("/api/auth/") || path === "/api/auth";
  const effectiveCompanyId = optCompanyId !== undefined ? optCompanyId : getActiveCompanyId();

  if (!isAuthPath && effectiveCompanyId && !url.includes("companyId=")) {
    const sep = url.includes("?") ? "&" : "?";
    url = `${url}${sep}companyId=${encodeURIComponent(effectiveCompanyId)}`;
  }

  try {
    const res = await fetch(url, {
      ...fetchOpts,
      headers,
    });

    if (res.status === 401 && !skipAuth && onUnauthorizedCallback) {
      try {
        onUnauthorizedCallback();
      } catch {
        // Ignore callback error
      }
    }

    const contentType = res.headers.get("content-type") || "";
    let parsed: any = null;

    if (res.status !== 204) {
      if (contentType.includes("application/json")) {
        try {
          parsed = await res.json();
        } catch {
          parsed = null;
        }
      } else {
        const text = await res.text().catch(() => "");
        if (text) {
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = { message: text };
          }
        }
      }
    }

    if (!res.ok) {
      const errorMsg =
        parsed?.message ||
        parsed?.error ||
        `Request failed with status ${res.status}`;
      return {
        ...(parsed && typeof parsed === "object" ? parsed : {}),
        success: false,
        error: typeof errorMsg === "string" ? errorMsg : String(errorMsg),
        status: res.status,
      };
    }

    if (parsed && typeof parsed === "object") {
      return {
        success: typeof parsed.success === "boolean" ? parsed.success : true,
        ...parsed,
      };
    }

    return {
      success: true,
      data: parsed as T,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || "Network request failed",
    };
  }
}
