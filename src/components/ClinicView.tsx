import { useEffect, useState } from "react";
import type { FormEvent } from "react";

interface Slot { id:string; service:string; clinician:string; start:string }
interface Visit { id:string; slot:string; patient:string; payer:string; units:number; status:string; missing:string[];
  smsEligible?:boolean; reminderDelivery?:string; reminder?:string; confirmed:boolean; cancelled:boolean; grant?:{number:string;units:number}; used:number }
interface State { slots:Slot[]; visits:Visit[]; offers:{id:string;slot:string;patient:string;status:string;delivery?:string}[];
  calls:{id:string;patient:string;reason:string;reply:string;handoff:boolean}[] }
const panel = "space-y-3 rounded-xl border border-line-soft bg-white p-5";
const btn = "rounded-lg bg-ink px-3 py-2 text-sm text-white cursor-pointer disabled:opacity-50";
const field = "block border border-line-soft rounded-lg p-2 mt-1";
const heading = "text-2xl font-display";
async function load():Promise<State> {
  const r = await fetch("/api/clinic"); if (!r.ok) throw Error("Schedule unavailable."); return r.json();
}
function values(e:FormEvent<HTMLFormElement>) { e.preventDefault(); return Object.fromEntries(new FormData(e.currentTarget)); }
export default function ClinicView() {
  const [state,set] = useState<State>(), [error,fail] = useState(""), [notice,notify] = useState(""), [busy,lock] = useState(false);
  useEffect(() => { void load().then(set).catch(e => fail(e.message)); },[]);
  async function run(command:Record<string,unknown>, message:string) {
    lock(true); fail(""); notify("");
    try {
      const r = await fetch("/api/clinic",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(command)});
      const data = await r.json();
      if (!r.ok) throw Error(data.error || "Request failed.");
      set(await load()); notify(data.reply || message);
    } catch (err) { fail(err instanceof Error ? err.message : "Request failed."); }
    finally { lock(false); }
  }
  return <section className="mx-auto max-w-5xl space-y-5 p-8 pb-24">
    <header className="flex items-center justify-between"><h1 className="font-display text-4xl">Practice Schedule</h1>
      <button className={btn} disabled={busy} onClick={() => void load().then(set).catch(e => fail(e.message))}>Refresh schedule</button></header>
    <div className={panel}><label>Import schedule and waitlist<input className={field} type="file" accept=".json" disabled={busy} onChange={async e => {
      const f=e.target.files?.[0]; e.target.value=""; if (!f) return;
      try { await run({type:"import",schedule:JSON.parse(await f.text())},"Schedule imported."); } catch { fail("Invalid schedule file."); }
    }}/></label><a download className="underline" href="/examples/clinic-schedule.json">Sample schedule and caller booking codes</a></div>
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    <h2 className={heading}>Scheduled visits and authorizations</h2>
    {state?.visits.map(v => <article className={panel} key={v.id} aria-label={v.id}>
      <h3 className="font-medium">{v.id} · {v.patient} · {v.slot}</h3>
      <p>{state.slots.find(s => s.id === v.slot)?.start} · {v.payer} · {v.units} requested units · {v.status}</p>
      {v.grant && <p>Authorization {v.grant.number} · {v.used} scheduled through this visit / {v.grant.units} approved units</p>}
      {!v.cancelled && <><div className="flex gap-2">{v.smsEligible && <button className={btn} disabled={busy || !!v.reminderDelivery} onClick={() => run({type:"remind",visit:v.id},"Reminder updated.")}>{v.reminderDelivery || "Send reminder SMS"}</button>}{v.reminder && <a className="underline" href={"/clinic-channel/reminder/" + v.reminder} target="_blank" rel="noreferrer">Patient reminder link</a>}<button className={btn} disabled={busy || v.confirmed} onClick={() => run({type:"confirm",visit:v.id},"Visit confirmed.")}>{v.confirmed ? "Confirmed" : "Confirm attendance"}</button>
        <button className={btn} disabled={busy} onClick={() => run({type:"cancel",visit:v.id},"Visit cancelled. Eligible waitlist offers are ready.")}>Cancel visit</button></div>
        {v.missing.map(name => <form key={name} onSubmit={e => { const data=values(e); void run({type:"document",visit:v.id,name,...data},"Document recorded."); }}>
          <label>Missing {name}<input className={field} required name="reference" placeholder="Document reference"/></label><button className={btn} disabled={busy}>Record document</button></form>)}
        {!v.missing.length && !v.grant && <details><summary className="cursor-pointer">Record authorization</summary>
          <form className="flex flex-wrap items-end gap-2" onSubmit={e => { const a=values(e); void run({type:"authorize",visit:v.id,authorization:{...a,units:Number(a.units)}},"Authorization recorded."); }}>
            <label>Payer authorization number<input required className={field} name="number"/></label>
            <label>Approved units<input required className={field} name="units" type="number" min="1"/></label>
            <label>Effective from<input required className={field} name="from" type="date"/></label>
            <label>Effective through<input required className={field} name="through" type="date"/></label>
            <button className={btn} disabled={busy}>Save authorization</button></form></details>}
      </>}
    </article>)}
    <section className={panel}><h2 className={heading}>Waitlist offers</h2>
      {state?.offers.map(o => <div key={o.id} className="flex gap-3 items-center"><span>{o.patient} · {o.slot} · {o.status} {o.delivery}</span>
        {o.status === "open" && <a className="underline" href={"/clinic-channel/offer/" + o.id} target="_blank" rel="noreferrer">Patient offer link</a>}
        {o.status === "open" && <button className={btn} disabled={busy} onClick={() => run({type:"accept",offer:o.id},"Slot booked.")}>Accept for {o.patient}</button>}</div>)}</section>
    <section className={panel}><h2 className={heading}>Phone answering</h2>
      <p>Test a caller transcript with an appointment booking code. To move a visit, say “Reschedule my appointment to Friday.”</p>
      <form className="space-y-2" onSubmit={e => { const v=values(e); void run({type:"call",id:crypto.randomUUID(),...v},"Call processed."); }}>
        <label>Caller booking code<input required className={field} name="code" type="password"/></label>
        <label>Caller’s words<textarea required className={field} name="reason" maxLength={2000}/></label>
        <button className={btn} disabled={busy}>Answer caller</button></form></section>
    <section className={panel}><h2 className={heading}>Staff callback queue</h2>
      {state?.calls.filter(c => c.handoff).map(c => <p key={c.id}>{c.patient} · {c.reason}</p>)}</section>
  </section>;
}
