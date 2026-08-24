/** Minimal provider contract types (mirrors @amolos/integrations providers). */
export type ProviderStatus =
  | "READY"
  | "NOT_CONNECTED"
  | "REQUIRES_CREDENTIALS"
  | "REQUIRES_EXTERNAL_SERVICE"
  | "UNVERIFIED"
  | "UNSUPPORTED"
  | "ERROR";

export type CostClass = "FREE" | "FREE_WITH_LIMITS" | "OPTIONAL_PAID" | "REQUIRED_PAID" | "LOCAL_FREE";

export interface ProviderInfo {
  name: string;
  status: ProviderStatus;
  costClass: CostClass;
  capabilities: string[];
  statusReason?: string;
  configurationRequirements?: string[];
}

export interface ProviderHealth {
  healthy: boolean;
  checkedAt: string;
  detail?: string;
}
