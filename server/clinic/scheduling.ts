import { randomInt } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { Conflict } from "../payment_reconciliation/agent.ts";

export const identifier = z.string().trim().min(1).max(100);
const phone = z.string().regex(/^\+[1-9]\d{7,14}$/);
const slot = z.object({ id: identifier, start: z.iso.datetime(), service: identifier, clinician: identifier });
const visit = z.object({ id: identifier, slot: identifier, patient: identifier, payer: identifier,
  phone:phone.optional(), smsConsent:z.boolean().optional(), units: z.number().int().positive().max(1000), bookingCode: z.string().regex(/^\d{6,15}$/), requiredDocs: z.array(identifier).max(20) });
const entry = z.object({ patient: identifier, payer: identifier, service: identifier, clinician: identifier,
  phone:phone.optional(), units: z.number().int().positive().max(1000), consent: z.boolean(), requiredDocs: z.array(identifier).max(20) });
export const schedule = z.object({ slots: z.array(slot).min(1).max(200), visits: z.array(visit).max(200), waitlist: z.array(entry).max(200) });
export const authorization = z.object({ number: identifier, units: z.number().int().positive().max(10000), from: z.iso.date(), through: z.iso.date() }).refine(a => a.from <= a.through);
type Slot = z.infer<typeof slot>;
type Visit = z.infer<typeof visit> & { cancelled?: boolean; docs: Record<string,string>; confirmation?: boolean; reminderDelivery?:string; reminder?: string };
type Entry = z.infer<typeof entry>;
interface Offer { id: string; slot: string; entry: Entry; status: "open"|"accepted"|"closed"; visit?: string; delivery?:string }
interface Grant extends z.infer<typeof authorization> { patient: string; payer: string; service: string }
interface Call { id: string; patient: string; reason: string; reply: string; handoff: boolean; visit: string }
interface Book { slots: Slot[]; visits: Visit[]; waitlist: Entry[]; offers: Offer[]; grants: Grant[]; calls: Call[]; voice?:Record<string,{visit:string; expires:number}> }
const empty = (): Book => ({slots:[], visits:[], waitlist:[], offers:[], grants:[], calls:[]});
const occupied = (b: Book, id: string) => b.visits.find(v => !v.cancelled && v.slot === id);
function slotOf(b: Book, id: string) {
  const s = b.slots.find(s => s.id === id);
  if (!s) throw new Conflict("Unknown appointment slot.");
  return s;
}
function activeVisit(b: Book, id: string) {
  const v = b.visits.find(v => v.id === id && !v.cancelled);
  if (!v) throw new Conflict("Appointment is no longer scheduled.");
  return v;
}
function freeFor(b: Book, s: Slot, patient: string, except?: string) {
  return !occupied(b,s.id) && Date.parse(s.start) > Date.now() &&
    !b.visits.some(v => !v.cancelled && v.id !== except && v.patient === patient && slotOf(b,v.slot).start === s.start);
}
function offerSlot(b: Book, s: Slot) {
  for (const e of b.waitlist) {
    if (e.consent && e.service === s.service && e.clinician === s.clinician && freeFor(b,s,e.patient))
      b.offers.push({ id: crypto.randomUUID(), slot: s.id, entry: e, status: "open" });
  }
}
function unusedBookingCode(b:Book) {
  let code:string;
  do { code = String(randomInt(1000000000,9999999999)); } while (b.visits.some(v => v.bookingCode === code));
  return code;
}
function book(b: Book, v: Visit, s: Slot) {
  if (!freeFor(b,s,v.patient,v.id)) throw new Conflict("The slot is no longer available.");
  v.slot = s.id;
  v.confirmation = false; delete v.reminderDelivery; v.reminder = crypto.randomUUID();
  for (const o of b.offers) if (o.slot === s.id && o.status === "open") o.status = "closed";
}
function scope(g: Grant,v: Visit,s: Slot) {
  const day = s.start.slice(0,10);
  return g.patient === v.patient && g.payer === v.payer && g.service === s.service && g.from <= day && day <= g.through;
}
function review(b: Book, v: Visit) {
  const s = slotOf(b,v.slot), missing = v.requiredDocs.filter(d => !Object.hasOwn(v.docs,d));
  const grant = b.grants.find(g => scope(g,v,s));
  const used = grant ? b.visits.filter(other => !other.cancelled && scope(grant,other,slotOf(b,other.slot)) && slotOf(b,other.slot).start <= s.start)
    .reduce((sum,other) => sum + other.units,0) : 0;
  return { missing, grant, used, status: v.cancelled ? "Cancelled" : missing.length ? "Missing documentation" :
    !grant ? "Authorization required" : used > grant.units ? "Exceeds approved units" : "Authorized" };
}
export class Clinic {
  private db: DatabaseSync;
  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS schedule (id INTEGER PRIMARY KEY, data TEXT NOT NULL)");
  }
  private read(): Book {
    const row = this.db.prepare("SELECT data FROM schedule WHERE id=1").get();
    return row ? JSON.parse(String(row.data)) : empty();
  }
  private change<T>(fn: (b: Book) => T) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const b = this.read(), result = fn(b);
      this.db.prepare("INSERT OR REPLACE INTO schedule VALUES (1,?)").run(JSON.stringify(b));
      this.db.exec("COMMIT"); return result;
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }
  view() {
    const b = this.read();
    return { slots: b.slots, visits: b.visits.map(v => ({id:v.id, patient:v.patient, payer:v.payer, slot:v.slot, units:v.units,
      cancelled:v.cancelled, confirmed:v.confirmation, reminder:v.reminder, smsEligible:!!v.phone && !!v.smsConsent, reminderDelivery:v.reminderDelivery, docs:v.docs, ...review(b,v)})),
      offers:b.offers.map(o => ({id:o.id, slot:o.slot, patient:o.entry.patient, status:o.status,delivery:o.delivery})), calls:b.calls };
  }
  authorizationQueue() {
    const b = this.read();
    return b.visits.filter(v => !v.cancelled).map(v => ({ visit_id:v.id, patient_ref:v.patient, payer:v.payer, units:v.units,
      service:slotOf(b,v.slot).service, scheduled_at:slotOf(b,v.slot).start, ...review(b,v) }));
  }
  intake(input: z.infer<typeof schedule>) {
    return this.change(b => {
      for (const s of input.slots) {
        if (b.slots.some(x => x.id === s.id || (x.clinician === s.clinician && Date.parse(x.start) === Date.parse(s.start)))) throw new Conflict("Duplicate slot or clinician time.");
        b.slots.push({...s,start:new Date(s.start).toISOString()});
      }
      for (const v of input.visits) {
        if (b.visits.some(x => x.id === v.id || x.bookingCode === v.bookingCode) || !freeFor(b,slotOf(b,v.slot),v.patient)) throw new Conflict("Conflicting appointment or booking code.");
        b.visits.push({...v, docs:{}, reminder:crypto.randomUUID()});
      }
      for (const e of input.waitlist) {
        if (b.waitlist.some(x => x.patient === e.patient && x.service === e.service && x.clinician === e.clinician)) throw new Conflict("Duplicate waitlist entry.");
        b.waitlist.push(e);
      }
    });
  }
  document(id: string, name: string, reference: string) {
    this.change(b => {
      const v = activeVisit(b,id);
      if (!v.requiredDocs.includes(name) || ["__proto__","constructor","prototype"].includes(name)) throw new Conflict("Unknown document requirement.");
      v.docs[name] = reference;
    });
  }
  authorize(id: string, input: z.infer<typeof authorization>) {
    this.change(b => {
      const v = activeVisit(b,id), s = slotOf(b,v.slot);
      if (review(b,v).missing.length) throw new Conflict("Attach the required documentation first.");
      const grant = {...input, patient:v.patient,payer:v.payer,service:s.service};
      if (!scope(grant,v,s)) throw new Conflict("The authorization dates must cover this appointment.");
      const prior = b.grants.find(g => g.patient === v.patient && g.payer === v.payer && g.service === s.service && g.from <= grant.through && g.through >= grant.from);
      if (prior && JSON.stringify(prior) !== JSON.stringify(grant)) throw new Conflict("An overlapping authorization already exists.");
      if (!prior) b.grants.push(grant);
    });
  }
  cancel(id: string) {
    this.change(b => { const v = activeVisit(b,id); v.cancelled = true; offerSlot(b,slotOf(b,v.slot)); });
  }
  confirm(id: string) { this.change(b => { activeVisit(b,id).confirmation = true; }); }
  accept(id: string) {
    return this.change(b => {
      const o = b.offers.find(o => o.id === id);
      if (o && Date.parse(slotOf(b,o.slot).start) <= Date.now()) throw new Conflict("Offer has expired.");
      if (o?.status === "accepted") return o.visit;
      if (!o || o.status !== "open") throw new Conflict("Offer has closed.");
      const v: Visit = { ...o.entry, id:crypto.randomUUID(), slot:o.slot, bookingCode:unusedBookingCode(b), docs:{} };
      book(b,v,slotOf(b,o.slot)); b.visits.push(v);
      o.status = "accepted"; o.visit = v.id;
      b.waitlist = b.waitlist.filter(e => !(e.patient === v.patient && e.service === o.entry.service && e.clinician === o.entry.clinician));
      for (const other of b.offers) if (other.status === "open" && other.entry.patient === v.patient && other.entry.service === o.entry.service && other.entry.clinician === o.entry.clinician) other.status = "closed";
      return v.id;
    });
  }
  reminderInfo(token:string) {
    const b = this.read(), v = b.visits.find(v => v.reminder === token && !v.cancelled);
    if (!v) return;
    const {start} = slotOf(b,v.slot);
    return Date.parse(start) > Date.now() ? {start, confirmed:!!v.confirmation} : undefined;
  }
  replyReminder(token:string, cancel:boolean) {
    this.change(b => {
      const v = b.visits.find(v => v.reminder === token && !v.cancelled);
      if (!v || Date.parse(slotOf(b,v.slot).start) <= Date.now()) throw new Conflict("This reminder is no longer active.");
      if (cancel) { v.cancelled = true; offerSlot(b,slotOf(b,v.slot)); } else v.confirmation = true;
    });
  }
  claimReminder(id:string) {
    return this.change(b => {
      const v = activeVisit(b,id);
      if (!v.phone || !v.smsConsent || !v.reminder || Date.parse(slotOf(b,v.slot).start) <= Date.now()) throw new Conflict("A future visit and a consenting SMS recipient are required.");
      if (v.reminderDelivery) throw new Conflict("A reminder delivery has already been recorded for this appointment.");
      v.reminderDelivery = "sending";
      return { id:v.reminder, phone:v.phone };
    });
  }
  finishReminder(token:string,status:string) {
    this.change(b => { const v = b.visits.find(v => v.reminder === token); if (v) v.reminderDelivery = status; });
  }
  claimOfferDeliveries() {
    return this.change(b => b.offers.flatMap(o => {
      if (o.status !== "open" || o.delivery || !o.entry.consent || !o.entry.phone) return [];
      o.delivery = "sending";
      return [{ id:o.id, phone:o.entry.phone }];
    }));
  }
  finishDelivery(id:string,status:string) {
    this.change(b => { const o = b.offers.find(o => o.id === id); if (o) o.delivery = status; });
  }
  verifyVoice(sid:string, digits:string, caller?:string) {
    return this.change(b => {
      const v = b.visits.find(v => !v.cancelled && v.bookingCode === digits && (!v.phone || v.phone === caller) && Date.parse(slotOf(b,v.slot).start) > Date.now());
      if (!v) throw new Conflict("Booking code could not be verified.");
      b.voice ??= {};
      for (const [key,session] of Object.entries(b.voice)) if (session.expires <= Date.now()) delete b.voice[key];
      if (b.voice[sid] && b.voice[sid].visit !== v.id) throw new Conflict("Call is already linked to another visit.");
      b.voice[sid] = {visit:v.id, expires:Date.now()+600000};
      return b.slots.filter(s => s.service === slotOf(b,v.slot).service && s.clinician === slotOf(b,v.slot).clinician && freeFor(b,s,v.patient,v.id)).slice(0,5).map(s => s.id);
    });
  }
  voiceRequest(sid:string,reason:string) {
    const b = this.read(), session = b.voice?.[sid];
    if (!session || session.expires <= Date.now()) throw new Conflict("Call verification expired.");
    return this.call({id:sid,code:activeVisit(b,session.visit).bookingCode,reason});
  }
  offerInfo(id:string) {
    const b = this.read(), o = b.offers.find(o => o.id === id);
    if (!o) return;
    const {start} = slotOf(b,o.slot);
    return Date.parse(start) > Date.now() ? {slot:start, status:o.status} : undefined;
  }
  call(input: {id:string; code:string; reason:string}) {
    return this.change(b => {
      const v = b.visits.find(v => v.bookingCode === input.code && !v.cancelled);
      if (!v) throw new Conflict("Booking code could not be verified.");
      const prior = b.calls.find(c => c.id === input.id);
      if (prior) {
        if (prior.visit !== v.id || prior.reason !== input.reason) throw new Conflict("Call request identifier already used.");
        return prior;
      }
      const old = slotOf(b,v.slot);
      const match = input.reason.trim().match(/^(?:please )?(?:reschedule|move)(?: my (?:appointment|visit))? to (.+?)[.!]?$/i);
      const target = match && b.slots.find(s => s.service === old.service && s.clinician === old.clinician &&
        (s.id.toLowerCase() === match[1].toLowerCase() || s.start === match[1]));
      const ok = target && freeFor(b,target,v.patient,v.id);
      if (ok) { book(b,v,target); offerSlot(b,old); }
      const call = {id:input.id,visit:v.id,patient:v.patient,reason:input.reason,handoff:!ok,
        reply:ok ? "Your appointment is booked for " + target.start + " in " + target.id + "." : "I have sent your request to the practice staff for follow-up."};
      b.calls.push(call); return call;
    });
  }
}
let instance: Clinic;
export const clinic = () => instance ??= new Clinic(process.env.CLINIC_DB || fileURLToPath(new URL("./state/schedule.sqlite",import.meta.url)));
