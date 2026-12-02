import { Conflict } from "../payment_reconciliation/agent.ts";
import twilio from "twilio";
import { clinic } from "./scheduling.ts";

// Claim each offer before contacting the carrier. An ambiguous carrier response
// needs staff review because an automatic retry could send the offer twice.
function transport() {
  const { TWILIO_ACCOUNT_SID:sid, TWILIO_AUTH_TOKEN:token, TWILIO_SMS_FROM:from, CLINIC_PUBLIC_ORIGIN:origin } = process.env;
  if (!sid || !token || !from || !origin?.startsWith("https://")) return;
  const client = twilio(sid,token,{timeout:8000});
  return async (to:string, path:string, label:string) => {
    try {
      const message = await client.messages.create({from,to,body:label + " " + new URL(path,origin).href});
      return "Submitted " + message.sid;
    } catch { return "Check carrier delivery"; }
  };
}
export async function deliverOffers() {
  const send = transport();
  if (!send) return;
  await Promise.all(clinic().claimOfferDeliveries().map(async o => {
    const status = await send(o.phone,"/clinic-channel/offer/" + o.id,"An appointment is available. Review the offer:");
    clinic().finishDelivery(o.id,status);
  }));
}
export async function sendReminder(visit:string) {
  const send = transport();
  if (!send) throw new Conflict("SMS delivery is not configured for this practice.");
  const reminder = clinic().claimReminder(visit);
  const status = await send(reminder.phone,"/clinic-channel/reminder/" + reminder.id,"Review your appointment reminder:");
  clinic().finishReminder(reminder.id,status);
  return status;
}
