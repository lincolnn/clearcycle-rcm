import { deliverOffers } from "../clinic/messages.ts";
import express, { Router } from "express";
import rateLimit from "express-rate-limit";
import twilio from "twilio";
import { clinic } from "../clinic/scheduling.ts";
import { Conflict } from "../payment_reconciliation/agent.ts";

// Only these narrow transport endpoints precede dashboard authentication.
export const clinicChannels = Router();
clinicChannels.use(rateLimit({ windowMs:60000, limit:100, standardHeaders:true, legacyHeaders:false }));
// Keep bearer URLs out of search indexes and shared browser/CDN caches.
clinicChannels.use((_req,res,next) => {
  res.set({"Cache-Control":"no-store, private", "X-Robots-Tag":"noindex, nofollow, noarchive"});
  next();
});
clinicChannels.route("/reminder/:token")
  .get((req,res) => {
    const info = clinic().reminderInfo(req.params.token);
    if (!info) return res.sendStatus(404);
    res.set("Referrer-Policy","origin").type("html").send('<!doctype html><meta name="viewport" content="width=device-width"><title>Appointment reminder</title><h1>Appointment reminder</h1><p>' +
      info.start + (info.confirmed ? ' · Confirmed' : '') + '</p><form method="post"><button name="reply" value="confirm">Confirm attendance</button> <button name="reply" value="cancel">Cancel appointment</button></form>');
  })
  .post(express.urlencoded({extended:false,limit:"1kb"}),async (req,res) => {
    if (!["confirm","cancel"].includes(req.body?.reply)) return res.sendStatus(400);
    clinic().replyReminder(req.params.token,req.body.reply === "cancel");
    await deliverOffers();
    res.type("text").send(req.body.reply === "cancel" ? "Appointment cancelled." : "Attendance confirmed.");
  });
clinicChannels.route("/offer/:token")
  .get((req,res) => {
    const o = clinic().offerInfo(req.params.token);
    if (!o) return res.sendStatus(404);
    res.set("Referrer-Policy","origin").type("html").send('<!doctype html><meta name="viewport" content="width=device-width"><title>Appointment offer</title><main><h1>Appointment offer</h1><p>' +
      o.slot + ' · ' + o.status + '</p>' + (o.status === "open" ? '<form method="POST"><button>Accept appointment</button></form>' : '') + '</main>');
  })
  .post((req,res) => {
    try { clinic().accept(req.params.token); res.type("text").send("Appointment confirmed."); }
    catch(e) { if (e instanceof Conflict) return res.status(409).type("text").send(e.message); throw e; }
  });

clinicChannels.post("/voice",express.urlencoded({extended:false,limit:"8kb"}),async (req,res) => {
  const token = process.env.TWILIO_AUTH_TOKEN, url = process.env.TWILIO_VOICE_WEBHOOK_URL;
  if (!token || !url) return res.sendStatus(404);
  if (!req.is("application/x-www-form-urlencoded") || !twilio.validateRequest(token,req.get("X-Twilio-Signature") || "",url,req.body)) return res.sendStatus(403);
  const { CallSid:sid, Digits, SpeechResult } = req.body;
  if (typeof sid !== "string" || !/^CA[a-f0-9]{32}$/i.test(sid)) return res.sendStatus(400);
  const voice = new twilio.twiml.VoiceResponse();
  try {
    if (typeof SpeechResult === "string" && SpeechResult.trim() && SpeechResult.length <= 2000) {
      voice.say(clinic().voiceRequest(sid,SpeechResult).reply);
      await deliverOffers();
    } else if (typeof Digits === "string") {
      const available = clinic().verifyVoice(sid,Digits,req.body.From);
      voice.gather({input:["speech"],action:url,method:"POST",speechTimeout:"auto"}).say("How can we help? To change a visit, say reschedule my appointment to the slot name. Available slots include " + (available.join(", ") || "none") + ".");
      voice.say("No request was received.");
    } else {
      voice.gather({input:["dtmf"],action:url,method:"POST",finishOnKey:"#"}).say("Enter your appointment booking code, then press pound.");
      voice.say("No booking code was received.");
    }
  } catch(e) { if (!(e instanceof Conflict)) throw e; voice.say("We could not complete this request. Please contact the practice."); }
  voice.hangup();
  res.type("text/xml").send(voice.toString());
});
