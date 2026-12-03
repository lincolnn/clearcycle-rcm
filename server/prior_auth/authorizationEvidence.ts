import { z } from "zod";

export const boundedText = z.string().trim().min(1).max(160);
export const serviceFields = {
  member: boundedText, payer: boundedText, service: boundedText, date: z.iso.date(),
};
export const authorization = z.strictObject({
  kind: z.literal("authorization"), recordId: boundedText,
  member: boundedText, payer: boundedText, service: boundedText,
  from: z.iso.date(), through: z.iso.date(), status: z.enum(["approved", "pending", "denied"]),
}).refine(a => a.from <= a.through, "Authorization dates are reversed");

export function coversVisit(a: z.infer<typeof authorization>, visit: {
  member: string; payer: string; service: string; date: string;
}) {
  return a.status === "approved" && a.member === visit.member && a.payer === visit.payer &&
    a.service === visit.service && a.from <= visit.date && visit.date <= a.through;
}
