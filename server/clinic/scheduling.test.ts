import test from "node:test";
import assert from "node:assert/strict";
import { Clinic, schedule } from "./scheduling.ts";
import { Conflict } from "../payment_reconciliation/agent.ts";

test("offer delivery respects consent and each recipient can be claimed once", () => {
  const db = new Clinic(":memory:");
  const entry = { phone:"+12025550199", payer:"Test", service:"Therapy", clinician:"A", units:1, requiredDocs:[] };
  db.intake(schedule.parse({slots:[{id:"slot",start:"2099-01-03T09:00:00Z",service:"Therapy",clinician:"A"}],
    visits:[{...entry,slot:"slot",id:"v1",patient:"p1",bookingCode:"12345678",smsConsent:true}],
    waitlist:[{...entry,patient:"eligible",consent:true},{...entry,patient:"no-consent",consent:false},
      {...entry,patient:"wrong-clinician",clinician:"B",consent:true}]}));
  assert.throws(() => db.verifyVoice("call","12345678","+12025550000"),Conflict);
  assert.throws(() => db.verifyVoice("call","12345678"),Conflict);
  db.verifyVoice("call","12345678",entry.phone);
  const reminder = db.claimReminder("v1");
  assert.throws(() => db.claimReminder("v1"),Conflict);
  db.finishReminder(reminder.id,"Submitted");
  db.replyReminder(reminder.id,true);
  const delivery = db.claimOfferDeliveries();
  assert.equal(delivery.length,1);
  assert.deepEqual(db.claimOfferDeliveries(),[]);
  assert.equal(db.view().offers[0].patient,"eligible");
  const winner = db.accept(delivery[0].id);
  assert.equal(db.accept(delivery[0].id),winner);
  assert.equal(db.authorizationQueue().length,1);
  assert.ok(!("reminder" in db.authorizationQueue()[0]));
});
