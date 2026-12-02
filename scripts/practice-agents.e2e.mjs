import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import twilio from "twilio";
import { withWorkflowBrowser } from "./workflow-browser.mjs";

const local = () => { throw Error("Unexpected model request"); };
async function schedule(page,base) {
  await page.goto(base,{waitUntil:"domcontentloaded"});
  await page.getByRole("button",{name:"Practice Schedule",exact:true}).click();
  await page.getByLabel("Import schedule and waitlist").setInputFiles(resolve("public/examples/clinic-schedule.json"));
  await page.getByText("Schedule imported.",{exact:true}).waitFor();
}

test("Denials & Appeals Recovery — cited deadline through matched appeal payment", {timeout:45000}, async t => {
  await withWorkflowBrowser(t,31811,local,async ({page,base}) => {
    await page.goto(base,{waitUntil:"domcontentloaded"});
    await page.getByRole("button",{name:"Claim Worklist",exact:true}).click();
    await page.getByText("Denial intake",{exact:true}).click();
    await page.getByLabel("Import denial notice JSON").setInputFiles(resolve("public/examples/denial-notice.json"));
    await page.getByText("Denial notice imported.",{exact:true}).waitFor();
    await page.getByText("2027-01-01",{exact:true}).last().waitFor();
    await page.getByRole("button",{name:"Prepare appeal"}).click();
    await page.getByRole("button",{name:"Review appeal"}).click();
    await page.getByRole("button",{name:"Preview",exact:true}).click();
    const dialog=page.getByRole("dialog");
    assert.match(await dialog.innerText(),/Fictional Kite provider manual, section 4.2/);
    await dialog.getByRole("button",{name:"Approve"}).click();
    await page.getByText("No pending actions",{exact:true}).waitFor();
    await page.getByLabel("Close Action Center").click();
    await page.getByLabel("Event date").fill("2026-12-03");
    await page.getByLabel("Payer reference").fill("FILING-145");
    await page.getByRole("button",{name:"Record appeal submission"}).click();
    await page.getByLabel("Payer decision").selectOption("won");
    await page.getByLabel("Event date").fill("2026-12-10");
    await page.getByLabel("Payer reference").fill("RESPONSE-145");
    await page.getByRole("button",{name:"Record payer response"}).click();
    await page.getByText(/Recorded payer response \(won\)/).waitFor();
    await page.getByText(/Appeal payments \$0.00 of \$145.00/).waitFor();
    await page.getByLabel(/Import remittance JSON/).setInputFiles(resolve("public/examples/appeal-payment.835"));
    await page.getByRole("button",{name:"Match $145.00 from APPEAL-CHECK-145"}).click();
    await page.getByText("Recovery complete",{exact:true}).waitFor();
    await page.reload({waitUntil:"domcontentloaded"});
    await page.getByRole("button",{name:"Claim Worklist",exact:true}).click();
    await page.getByRole("button",{name:"DEMO-APPEAL-145",exact:true}).click();
    await page.getByText(/Appeal payments \$145.00 of \$145.00/).waitFor();
  });
});

test("Insurance Pre-Authorization — missing evidence and cumulative units", {timeout:45000}, async t => {
  await withWorkflowBrowser(t,31812,local,async ({page,base}) => {
    await schedule(page,base);
    const first=page.getByRole("article",{name:"VISIT-01",exact:true});
    await first.getByLabel("Missing visit plan").fill("DOC-PLAN-01");
    await first.getByRole("button",{name:"Record document"}).click();
    await first.getByText("Record authorization",{exact:true}).click();
    await first.getByLabel("Payer authorization number").fill("KITE-AUTH-4");
    await first.getByLabel("Approved units").fill("4");
    await first.getByLabel("Effective from").fill("2030-04-01");
    await first.getByLabel("Effective through").fill("2030-04-30");
    await first.getByRole("button",{name:"Save authorization"}).click();
    await first.getByText(/2 scheduled through this visit \/ 4 approved units/).waitFor();
    const second=page.getByRole("article",{name:"VISIT-02",exact:true});
    await second.getByText(/Exceeds approved units/).waitFor();
    await second.getByText(/KITE-AUTH-4.*5 scheduled/).waitFor();
    await first.getByRole("button",{name:"Cancel visit"}).click();
    await second.getByText(/3 scheduled through this visit \/ 4 approved units/).waitFor();
  });
});

test("Reminders & No-Show Recovery — competing patient offers book exactly once", {timeout:45000}, async t => {
  await withWorkflowBrowser(t,31813,local,async ({page,base}) => {
    await schedule(page,base);
    const reminder = await page.getByRole("article",{name:"VISIT-03"}).getByRole("link",{name:"Patient reminder link"}).getAttribute("href");
    await page.goto(base+reminder);
    const confirmed = page.waitForResponse(r => r.request().method() === "POST" && r.url() === base+reminder);
    await page.getByRole("button",{name:"Confirm attendance"}).click();
    const confirmation = await confirmed;
    assert.equal(confirmation.status(),200,(await confirmation.text()) + " origin=" + confirmation.request().headers().origin);
    await page.getByText("Attendance confirmed.").waitFor();
    await page.goto(base+reminder);
    await page.getByRole("button",{name:"Cancel appointment"}).click();
    await page.getByText("Appointment cancelled.").waitFor();
    await page.goto(base,{waitUntil:"domcontentloaded"});
    await page.getByRole("button",{name:"Practice Schedule",exact:true}).click();
    await page.getByRole("button",{name:"Accept for WAIT-1"}).waitFor();
    const links=await page.getByRole("link",{name:"Patient offer link"}).evaluateAll(els=>els.map(e=>e.href));
    assert.equal(links.length,2);
    const claims=await Promise.all(links.map(link=>page.request.post(link)));
    assert.deepEqual(claims.map(r=>r.status()).sort(),[200,409]);
    const winner=claims.findIndex(r=>r.status()===200);
    assert.equal((await page.request.post(links[winner])).status(),200);
    const state=await (await page.request.get(base+"/api/clinic")).json();
    assert.equal(state.visits.filter(v=>v.slot==="Wednesday" && !v.cancelled).length,1);
    assert.ok(!state.offers.some(o=>o.patient==="WAIT-3"));
  });
});

test("AI Phone Answering — signed voice callbacks reschedule and preserve unresolved words", {timeout:45000}, async t => {
  const port=31814,url="http://127.0.0.1:"+port+"/clinic-channel/voice",token="synthetic-test-token";
  await withWorkflowBrowser(t,port,local,async ({page,base}) => {
    await schedule(page,base);
    const voice=async (sid,fields) => {
      const form={CallSid:sid,...fields};
      const response=await page.request.post(url,{form,headers:{"X-Twilio-Signature":twilio.getExpectedTwilioSignature(token,url,form)}});
      assert.equal(response.status(),200);return response.text();
    };
    const first="CA"+"1".repeat(32),second="CA"+"2".repeat(32);
    assert.equal((await page.request.post(url,{form:{CallSid:first}})).status(),403);
    assert.match(await voice(first,{}),/dtmf/);
    assert.match(await voice(first,{Digits:"7382901"}),/speech/);
    const speech={SpeechResult:"Reschedule my appointment to Friday."};
    assert.match(await voice(first,speech),/booked for .*Friday/);
    assert.match(await voice(first,speech),/booked for .*Friday/);
    const reason="Please ask the billing team to explain the letter I received.";
    await voice(second,{Digits:"7382901"});
    assert.match(await voice(second,{SpeechResult:reason}),/staff for follow-up/);
    await page.reload({waitUntil:"domcontentloaded"});
    await page.getByRole("button",{name:"Practice Schedule",exact:true}).click();
    await page.getByRole("article",{name:"VISIT-01"}).getByText(/MEMBER-01 · Friday/).waitFor();
    await page.getByText("MEMBER-01 · "+reason,{exact:true}).waitFor();
    const state=await (await page.request.get(base+"/api/clinic")).json();
    assert.equal(state.calls.length,2); assert.equal(state.calls[1].reason,reason);
  },{env:{TWILIO_AUTH_TOKEN:token,TWILIO_VOICE_WEBHOOK_URL:url}});
});
