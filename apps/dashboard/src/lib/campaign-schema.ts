import { z } from "zod";
import { PLATFORMS } from "@amolos/core";

/** Manual campaign entry validation (spec §10). */
export const manualCampaignSchema = z.object({
  name: z.string().trim().min(3).max(200),
  sourceUrl: z.string().trim().url().optional().or(z.literal("")),
  description: z.string().trim().max(10000).optional().or(z.literal("")),
  platforms: z.array(z.enum(PLATFORMS)).min(1),
  rewardModel: z.string().trim().max(200).optional().or(z.literal("")),
  /** CPM in DOLLARS (decimal allowed, e.g. 4.5); stored as integer cents. */
  cpmAdvertised: z.coerce.number().min(0).max(10000).optional(),
  deadline: z
    .string()
    .trim()
    .refine((v) => v === "" || !Number.isNaN(Date.parse(v)), "Invalid deadline date")
    .optional()
    .or(z.literal("")),
  requirements: z.string().trim().max(10000).optional().or(z.literal("")),
});

export type ManualCampaignInput = z.infer<typeof manualCampaignSchema>;
