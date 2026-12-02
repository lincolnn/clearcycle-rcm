import { deliverOffers, sendReminder } from "../clinic/messages.ts";
import { Router } from "express";
import { z } from "zod";
import { clinic, identifier, authorization, schedule } from "../clinic/scheduling.ts";
export const clinicRoutes = Router();
clinicRoutes.get("/", (_req,res) => res.json(clinic().view()));
const command = z.discriminatedUnion("type", [
  z.object({type:z.literal("import"), schedule}),
  z.object({type:z.literal("document"), visit:identifier, name:identifier, reference:identifier}),
  z.object({type:z.literal("authorize"), visit:identifier, authorization}),
  z.object({type:z.literal("cancel"), visit:identifier}), z.object({type:z.literal("confirm"), visit:identifier}),
  z.object({type:z.literal("remind"), visit:identifier}),
  z.object({type:z.literal("accept"), offer:identifier}),
  z.object({type:z.literal("call"), id:z.uuid(), code:identifier, reason:z.string().min(1).max(2000).refine(s => !!s.trim())}),
]);
clinicRoutes.post("/", async (req,res) => {
  const parsed = command.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({error:"Invalid clinic request at " + parsed.error.issues[0].path.join(".")});
  const c = parsed.data, db = clinic();
  switch(c.type) {
    case "import": db.intake(c.schedule); break;
    case "document": db.document(c.visit,c.name,c.reference); break;
    case "authorize": db.authorize(c.visit,c.authorization); break;
    case "cancel": db.cancel(c.visit); break;
    case "confirm": db.confirm(c.visit); break;
    case "remind": return res.json({reply:await sendReminder(c.visit)});
    case "accept": return res.json({visit:db.accept(c.offer)});
    case "call": { const call = db.call(c); await deliverOffers(); return res.json(call); }
  }
  if (c.type === "cancel") await deliverOffers();
  res.json({success:true});
});
