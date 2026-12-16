import "server-only";
import type { AgentTotals, CommissionState } from "@/lib/admin/agents";
import { readTimeout } from "@/lib/supabase/config";
import type { createSessionClient } from "@/lib/supabase/session";

/*
 * The signed-in agent's own figures, from the agent_* database functions
 * (supabase/migrations/20261118120200_commission_accounting.sql). They return
 * only this agent's data and nothing about customers.
 */

type SessionClient = Awaited<ReturnType<typeof createSessionClient>>;

export type AgentDashboard = {
  display_name: string;
  username: string;
  code: string;
  code_enabled: boolean;
  discount_bp: number;
  commission_bp: number | null;
  applies_to_sale_items: boolean | null;
  totals: AgentTotals;
  upcoming_releases: { order_number: string; commission_paisa: number; release_at: string }[];
  now: string;
};

export type AgentReferral = {
  order_number: string;
  placed_at: string;
  delivered_at: string | null;
  release_at: string | null;
  eligible_subtotal_paisa: number;
  discount_paisa: number;
  commission_bp: number;
  commission_paisa: number;
  earned_paisa: number;
  reversed_paisa: number;
  state: CommissionState;
  /** What was sold (supabase/migrations/20261216130000_agent_sales_products.sql). */
  products: AgentSoldProduct[];
};

export type AgentSoldProduct = {
  brand: string;
  name: string;
  item_code: string;
  size_eu: number;
  quantity: number;
  line_total_paisa: number;
  discount_paisa: number;
  commission_paisa: number;
  eligible: boolean;
  returned: boolean;
};

export type AgentPayouts = {
  total: number;
  payouts: { amount_paisa: number; paid_on: string; method: string; reference: string | null; orders: number }[];
  adjustments: { amount_paisa: number; reason: string; kind: string; order_number: string | null; created_at: string; settled: boolean }[];
};

export const AGENT_PAGE_SIZE = 20;

async function read<T>(supabase: SessionClient, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args).abortSignal(readTimeout());
  if (error) throw new Error(`${fn} failed (${error.code || "no code"}).`);
  return data as T;
}

export const getDashboard = (supabase: SessionClient) => read<AgentDashboard>(supabase, "agent_dashboard");
export const getReferrals = (supabase: SessionClient, page: number) =>
  read<{ total: number; rows: AgentReferral[] }>(supabase, "agent_referrals", { p_page: page, p_page_size: AGENT_PAGE_SIZE });
export const getPayouts = (supabase: SessionClient, page: number) =>
  read<AgentPayouts>(supabase, "agent_payouts", { p_page: page, p_page_size: AGENT_PAGE_SIZE });

/**
 * Each state in the agent's terms, grouped the simple way the dashboard shows
 * them: pending (not delivered, the 7 days after delivery, the courier's
 * payment, a return being checked), earned (ready to be paid), paid, or no
 * commission (cancelled, returned).
 */
export type AgentStatus = { group: "pending" | "earned" | "paid" | "none"; label: string; detail: string | null };

export function agentStatus(state: CommissionState): AgentStatus {
  switch (state) {
    case "awaiting_delivery":
      return { group: "pending", label: "Pending", detail: "Not delivered yet" };
    case "held":
      return { group: "pending", label: "Pending", detail: "Delivered: 7 days for returns" };
    case "awaiting_payment":
      return { group: "pending", label: "Pending", detail: "Waiting for the courier’s payment" };
    case "on_hold":
      return { group: "pending", label: "Pending", detail: "The shop is checking a return" };
    case "available":
      return { group: "earned", label: "Earned", detail: "Ready to be paid" };
    case "paid":
      return { group: "paid", label: "Paid", detail: null };
    case "reversed":
      return { group: "none", label: "Returned", detail: "No commission" };
    case "cancelled":
      return { group: "none", label: "Cancelled", detail: "No commission" };
    case "no_commission":
      return { group: "none", label: "No commission", detail: null };
  }
}
